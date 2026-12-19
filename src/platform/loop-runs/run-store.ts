// Loop runs, persisted: one row per run, one append-only chained row per event
// ─────────────────────────────────────────────────────────────────────────────
// FLEAO L2 (docs/fleao/L2-MIGRATION.md §3). A run record is the LAB executor's
// LoopRunRecord (lab/orchestrator/loop-execution.ts); it is written here and
// read back byte for byte, so the replay digest of a reloaded record is the
// LAB's own (AC7). The database keeps what this module also assumes: events
// numbered 1 … eventCount with no gap, each linked to the run's last hash; an
// event of the run's own scope and club; a run whose identity never changes and
// whose terminal state is final.
//
// Its governance audit entries (a run started, a run ended) are chained after the
// commit, by the chain's worker, as the emergency stop's are: a club's run is
// written in that club's context, which cannot reach the system-only chain head.
//
// Context: a club run is written in that club's context (or a named system
// path); a platform run is started under runAsOwner by the Owner who requests
// it, and continued on a named system path. LAB and tests only in L2: nothing
// under src/ calls this module yet (a test pins it).

import { Prisma, type LoopRunState, type PrismaClient } from '@prisma/client';
import { inContextTransaction } from '../../security/rls-client';
import { sha256 } from '../agents/trace-chain';
import { kickPlatformAuditChain } from '../governance/platform-audit-chainer';

export const LOOP_RUN_CONTRACT = 'familista.loop-run/v1' as const;
/** The first `prev` of every run; the migration's LoopRun_guard requires it at insert. */
export const LOOP_RUN_GENESIS = sha256(LOOP_RUN_CONTRACT);

const LIVE: ReadonlySet<string> = new Set(['RUNNING', 'WAITING_APPROVAL']);
export const isTerminalState = (s: string): boolean => !LIVE.has(s);

/** The persisted shape of lab/orchestrator/loop-execution.ts LoopRunRecord, field for field and in its order. */
export interface StoredLoopRun {
  contract: typeof LOOP_RUN_CONTRACT;
  runId: string;
  loop: { id: string; version: string; digest: string };
  scope: { kind: 'CLUB'; clubId: string } | { kind: 'PLATFORM' };
  requester: { userId: string; role: string };
  key: string;
  context: string;
  state: string;
  ending: { code: string; level: string | null; message: string } | null;
  usage: { iterations: number; attempts: number; tokens: number; eur: number; wallClockMs: number };
  cursor: { iteration: number; index: number; attempt: number; approved: boolean };
  signatures: string[];
  pending: { stepId: string; approvers: string[] } | null;
  events: Array<{ seq: number; type: string; taskId: string | null; agentId: string | null; code: string | null; detail: string; prev: string; hash: string }>;
}

export interface PersistResult { created: boolean; appended: number; state: string }

type Tx = Prisma.TransactionClient;

/** Errors worth one more try: a writer that lost a race for the same run. */
const retryable = (err: unknown): boolean => {
  const code = (err as { code?: string })?.code;
  const msg = (err as Error)?.message ?? '';
  return code === 'P2002' || code === 'P2034' || /LoopRunEvent_append|could not serialize|deadlock/.test(msg);
};

/**
 * Write a run record: create the run if new, append the events the database does
 * not have yet, and update its state. Idempotent: writing the same record twice
 * appends nothing. Retries a lost race up to `maxAttempts` times, then throws.
 */
export async function persistLoopRun(db: PrismaClient, record: StoredLoopRun, opts: { maxAttempts?: number } = {}): Promise<PersistResult> {
  const maxAttempts = Math.max(1, Math.min(opts.maxAttempts ?? 3, 10));
  for (let attempt = 1; ; attempt += 1) {
    try {
      const result = await inContextTransaction(db, (tx) => writeOnce(tx, record), { maxWait: 10_000, timeout: 30_000 });
      if (result.created || isTerminalState(result.state)) kickPlatformAuditChain();
      return result;
    } catch (err) {
      if (attempt >= maxAttempts || !retryable(err)) throw err;
    }
  }
}

async function writeOnce(tx: Tx, r: StoredLoopRun): Promise<PersistResult> {
  const clubId = r.scope.kind === 'CLUB' ? r.scope.clubId : null;
  let created = false;
  let rows = await tx.$queryRaw<Array<{ eventCount: number; lastHash: string; state: LoopRunState }>>`
    SELECT "eventCount", "lastHash", "state" FROM "LoopRun" WHERE "id" = ${r.runId} FOR UPDATE`;
  if (rows.length === 0) {
    await tx.loopRun.create({ data: {
      id: r.runId, scope: r.scope.kind, clubId, loopId: r.loop.id, loopVersion: r.loop.version, loopDigest: r.loop.digest,
      runKey: r.key, requesterId: r.requester.userId, requesterRole: r.requester.role, contextDigest: r.context,
      state: 'RUNNING', usage: r.usage as unknown as Prisma.InputJsonValue, cursor: r.cursor as unknown as Prisma.InputJsonValue,
      signatures: [], lastHash: LOOP_RUN_GENESIS,
    } });
    await tx.platformAuditLog.create({ data: {
      userId: r.requester.userId, clubId: null, action: 'loop.run.started', category: 'PLATFORM_ADMIN', resourceType: 'loop-run',
      resourceId: r.runId, result: 'SUCCESS', message: `${r.loop.id}@${r.loop.version}`,
      metadata: { scope: r.scope.kind, runClubId: clubId, loopDigest: r.loop.digest, runKey: r.key } as Prisma.InputJsonValue,
    } });
    created = true;
    rows = [{ eventCount: 0, lastHash: LOOP_RUN_GENESIS, state: 'RUNNING' }];
  }
  const stored = rows[0];
  const storedHashes = stored.eventCount === 0 ? [] : (await tx.loopRunEvent.findMany({
    where: { runId: r.runId }, orderBy: { seq: 'asc' }, select: { hash: true },
  })).map((e) => e.hash);
  if (stored.eventCount > r.events.length || storedHashes.some((h, i) => r.events[i].hash !== h)) {
    throw new Error(`loop run ${r.runId}: the record does not extend the stored chain (stored ${stored.eventCount} events)`);
  }
  let appended = 0;
  if (!isTerminalState(stored.state)) {
    for (const e of r.events.slice(stored.eventCount)) {
      await tx.loopRunEvent.create({ data: {
        runId: r.runId, seq: e.seq, scope: r.scope.kind, clubId, type: e.type, stepId: e.taskId, agentId: e.agentId,
        code: e.code, detail: e.detail, prev: e.prev, hash: e.hash,
      } });
      appended += 1;
    }
    const ending = isTerminalState(r.state);
    await tx.loopRun.update({ where: { id: r.runId }, data: {
      state: r.state as LoopRunState, endingCode: r.ending?.code ?? null, endingLevel: r.ending?.level ?? null,
      endingMessage: r.ending?.message ?? null, usage: r.usage as unknown as Prisma.InputJsonValue,
      cursor: r.cursor as unknown as Prisma.InputJsonValue, signatures: r.signatures,
      pending: r.pending === null ? Prisma.DbNull : (r.pending as unknown as Prisma.InputJsonValue),
      endedAt: ending ? new Date() : null,
    } });
    if (ending) {
      await tx.platformAuditLog.create({ data: {
        userId: r.requester.userId, action: 'loop.run.ended', category: 'PLATFORM_ADMIN', resourceType: 'loop-run',
        resourceId: r.runId, result: 'SUCCESS', message: `${r.state}${r.ending ? `: ${r.ending.code}` : ''}`.slice(0, 500),
        metadata: { state: r.state, code: r.ending?.code ?? null, level: r.ending?.level ?? null, events: r.events.length } as Prisma.InputJsonValue,
      } });
    }
  } else if (r.events.length !== stored.eventCount || r.state !== stored.state) {
    throw new Error(`loop run ${r.runId} is ${stored.state}, which is final`);
  }
  return { created, appended, state: r.state };
}

const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

/** Read a run back as the LAB's record, keys in the LAB's order, so its replay digest is the LAB's. */
export async function loadLoopRun(db: PrismaClient, runId: string): Promise<StoredLoopRun | null> {
  return inContextTransaction(db, async (tx) => {
    const run = await tx.loopRun.findUnique({ where: { id: runId } });
    if (!run) return null;
    const events = await tx.loopRunEvent.findMany({ where: { runId }, orderBy: { seq: 'asc' } });
    const u = (run.usage ?? {}) as Record<string, unknown>;
    const c = (run.cursor ?? {}) as Record<string, unknown>;
    const p = run.pending as { stepId?: unknown; approvers?: unknown } | null;
    return {
      contract: LOOP_RUN_CONTRACT,
      runId: run.id,
      loop: { id: run.loopId, version: run.loopVersion, digest: run.loopDigest },
      scope: run.scope === 'CLUB' ? { kind: 'CLUB', clubId: String(run.clubId) } : { kind: 'PLATFORM' },
      requester: { userId: run.requesterId, role: run.requesterRole },
      key: run.runKey,
      context: run.contextDigest,
      state: run.state,
      ending: run.endingCode === null ? null : { code: run.endingCode, level: run.endingLevel, message: run.endingMessage ?? '' },
      usage: { iterations: num(u.iterations), attempts: num(u.attempts), tokens: num(u.tokens), eur: num(u.eur), wallClockMs: num(u.wallClockMs) },
      cursor: { iteration: num(c.iteration), index: num(c.index), attempt: num(c.attempt), approved: c.approved === true },
      signatures: run.signatures ?? [],
      pending: p ? { stepId: String(p.stepId), approvers: Array.isArray(p.approvers) ? p.approvers.map(String) : [] } : null,
      events: events.map((e) => ({ seq: e.seq, type: e.type, taskId: e.stepId, agentId: e.agentId, code: e.code, detail: e.detail, prev: e.prev, hash: e.hash })),
    };
  });
}
