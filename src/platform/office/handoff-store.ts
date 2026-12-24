// What the L2 records hold about a brief and its hand-offs (Office M5-1)
// ─────────────────────────────────────────────────────────────────────────────
// Reads only, and only the office loop's platform runs. The caller opens the named
// system path (runAsSystem): the readApprovedBrief tool, the runner's check before a
// hand-off, and the Owner's view. A run of any other loop reads as absent.
//
// A hand-off is a run of its own, because an approved objective's record is final.
// Its key names the run it hands off and a number, handoff-<run id>-<n>, and the
// database holds each key once per loop: two hand-offs prepared at the same moment
// cannot both be recorded.

import type { PrismaClient } from '@prisma/client';
import { digestOf, verifyChainFrom } from '../agents/trace-chain';
import { LOOP_RUN_GENESIS, loadLoopRun, type StoredLoopRun } from '../loop-runs/run-store';
import { inContextTransaction } from '../../security/rls-client';
import { isDevelopment, type DevelopmentBrief } from './development';
import type { ApprovedBriefReading, FollowUp, Handoff } from './handoff';
import { OFFICE_LOOP_ID, officeContextDigest } from './loop';
import type { Objective } from './operations';

type Event = StoredLoopRun['events'][number];
export const detailOf = (e: Pick<Event, 'detail'> | undefined): Record<string, unknown> => {
  try { return e ? (JSON.parse(e.detail) as Record<string, unknown>) : {}; } catch { return {}; }
};

export const handoffKeyPrefix = (sourceRunId: string): string => `handoff-${sourceRunId}-`;
export const FOLLOW_UP_EVENT = 'follow-up.judged' as const;

/** The objective a run was started with. */
export const objectiveIn = (events: Event[]): Objective | null => (detailOf(events.find((e) => e.type === 'run.started')).objective as Objective | undefined) ?? null;
/** What the engineering step of a run wrote. */
export function engineeringIn(events: Event[]): { seq: number; output: { brief?: DevelopmentBrief; handoff?: Handoff | null } } | null {
  const e = events.find((x) => x.type === 'step.completed' && x.taskId === 'engineering');
  const output = detailOf(e).output as { brief?: DevelopmentBrief; handoff?: Handoff | null } | undefined;
  return e && output ? { seq: e.seq, output } : null;
}
/** The follow-ups a hand-off's record holds, oldest first. */
export const followUpsIn = (events: Event[]): FollowUp[] => events.filter((e) => e.type === FOLLOW_UP_EVENT)
  .map((e) => detailOf(e).followUp as FollowUp | undefined).filter((x): x is FollowUp => !!x);

/** One objective's brief with its approval, as recorded; null when no office run has this id. */
export async function approvedBrief(db: PrismaClient, runId: string): Promise<ApprovedBriefReading | null> {
  const run = await loadLoopRun(db, runId);
  const objective = run ? objectiveIn(run.events) : null;
  if (!run || run.loop.id !== OFFICE_LOOP_ID || !objective) return null;
  const approval = await inContextTransaction(db, (tx) => tx.platformApprovalRequest.findFirst({
    where: { loopRunId: run.runId, loopId: OFFICE_LOOP_ID }, orderBy: { createdAt: 'desc' }, select: { id: true, status: true, decidedAt: true },
  }));
  const written = isDevelopment(objective) ? engineeringIn(run.events) : null;
  const brief = written?.output.brief ?? null;
  return {
    runId: run.runId, key: run.key, state: run.state, objective,
    chain: { ok: verifyChainFrom(run.events, LOOP_RUN_GENESIS).ok, events: run.events.length, head: run.events[run.events.length - 1]?.hash ?? LOOP_RUN_GENESIS },
    approval: approval ? { id: approval.id, status: approval.status, decidedAt: approval.decidedAt?.toISOString() ?? null } : null,
    contextHolds: run.context === officeContextDigest(),
    brief, briefSeq: brief && written ? written.seq : null, briefDigest: brief ? digestOf(brief) : null,
  };
}

export interface HandoffRun { runId: string; key: string; state: string; createdAt: string; outcome: string | null }

/** The hand-offs already made of one objective's brief, oldest first, each with the last outcome recorded for it. */
export async function handoffsOf(db: PrismaClient, sourceRunId: string): Promise<HandoffRun[]> {
  return inContextTransaction(db, async (tx) => {
    const runs = await tx.loopRun.findMany({
      where: { loopId: OFFICE_LOOP_ID, runKey: { startsWith: handoffKeyPrefix(sourceRunId) } }, orderBy: { createdAt: 'asc' }, take: 50,
      select: { id: true, runKey: true, state: true, createdAt: true },
    });
    const last = runs.length === 0 ? [] : await tx.loopRunEvent.findMany({
      where: { runId: { in: runs.map((r) => r.id) }, type: FOLLOW_UP_EVENT }, orderBy: { seq: 'desc' }, select: { runId: true, code: true },
    });
    return runs.map((r) => ({ runId: r.id, key: r.runKey, state: String(r.state), createdAt: r.createdAt.toISOString(), outcome: last.find((e) => e.runId === r.id)?.code ?? null }));
  });
}

/** The request a hand-off waits on, when it is still undecided after its expiry; null otherwise. On the database's clock. */
export async function lapsedApproval(db: PrismaClient, runId: string): Promise<string | null> {
  return inContextTransaction(db, async (tx) => {
    const [{ now }] = await tx.$queryRaw<Array<{ now: Date }>>`SELECT now() AS now`;
    const row = await tx.platformApprovalRequest.findFirst({
      where: { loopRunId: runId, loopId: OFFICE_LOOP_ID }, orderBy: { createdAt: 'desc' }, select: { id: true, status: true, expiresAt: true },
    });
    return row && row.status === 'PENDING' && row.expiresAt <= now ? row.id : null;
  });
}
