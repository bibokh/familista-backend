// The agents' emergency stop: one authoritative record, every process, fail-closed
// ─────────────────────────────────────────────────────────────────────────────
// FLEAO L1. Before this file the stop was one variable in agents.ts. It lived in
// the process that served the Owner's request, so the agent worker in another
// process never saw it, and a restart or a deploy released it in silence
// (docs/fleao/AUDIT.md F-1; tests/agent-emergency-stop.integration.test.ts
// reproduces both). The stop now works like this:
//
//   RECORD     Every engage and release is one row in the platform audit log
//              (PlatformAuditLog: append-only, never purged, no new table). The
//              state is what those rows add up to, read in version order. Each
//              row carries a version and a hash of the row before it, so a gap,
//              an edit or a row written by anything else is detected, and then
//              the state is UNAVAILABLE.
//   SCOPES     GLOBAL, one AGENT (a registry manifest id) or one LOOP. Two
//              strengths: ACTIONS refuses every WRITE (today's meaning: reading
//              and recommending continue), HALT refuses everything the agent
//              would do. Stops add up: a narrower release never lifts a wider
//              stop, so GLOBAL always takes precedence.
//   EVERY      Each process keeps a copy, re-read from the database every
//   PROCESS    POLL_MS and at once when another process announces a change on
//              Redis. A copy older than STALE_AFTER_MS counts as unknown.
//   FAIL-      Unknown means stopped. When the state cannot be read (the
//   CLOSED     database is down, the chain does not verify, a production
//              process never started this module), agents do not act.
//   NO RACE    A side effect an agent causes runs as guardEffect(): one
//              transaction that takes the stop's fence lock in SHARE mode,
//              reads the state and then writes. An engage takes the same lock
//              EXCLUSIVE before it writes its row, so every guarded write either
//              commits before the stop or sees it.
//   NO RESUME  Work that existed when a stop covering it was engaged never runs,
//              even after the stop is released. A release resumes nothing.
//
// Only the Platform Owner changes the stop, with a reason, and every change and
// every refused attempt is an audit row (src/controllers/system.controller.ts).
// LAB and unit tests that never start this module keep the in-memory switch in
// agents.ts, exactly as before.

import { createHash } from 'crypto';
import type { Prisma, PrismaClient } from '@prisma/client';
import { prisma } from '../../config/database';
import { getRedis, redisConfigured, rkey } from '../../infra/redis';
import { INSTANCE_ID } from '../../infra/leader';
import { logger } from '../../utils/logger';
import { kickPlatformAuditChain } from '../governance/platform-audit-chainer';
import { BadRequestError, ConflictError } from '../../utils/errors';
import { runAsSystem } from '../../security/db-context';
import { currentEnvironment } from '../environment';
import { stopTargets } from './agent-jobs';
import { installStopGate, killSwitchEngaged, killSwitchReason, type AgentIdentity, type ToolDefinition } from './agents';

export const STOP_CONTRACT = 'familista.agent-stop/v1' as const;
/** The only two audit actions the state is read from. Nothing else may write them (tests/agent-emergency-stop.unit.test.ts). */
export const STOP_ENGAGED = 'agents.stop.engaged' as const;
export const STOP_RELEASED = 'agents.stop.released' as const;
/** A refused attempt to change the stop. Recorded, never read into the state. */
export const STOP_REFUSED = 'agents.stop.refused' as const;

/** How often every process re-reads the record, whatever Redis says. */
export const POLL_MS = 2_000;
/** A copy older than this is not trusted: the process treats the state as unknown, and so as stopped. */
export const STALE_AFTER_MS = 6_000;
/** How long an engage waits for guarded writes already in progress before it writes anyway. */
export const FENCE_WAIT_MS = 3_000;

const FENCE_KEY = 'familista:agent-stop:fence';
const WRITER_KEY = 'familista:agent-stop:writer';
const CHANNEL = () => rkey('ch', 'agent-stop');
const GENESIS = '0'.repeat(64);
const MANIFEST_ID = /^(club|platform)\.[a-z][a-z0-9-]{1,40}$/;

export type StopStrength = 'ACTIONS' | 'HALT';
export type StopScopeKind = 'GLOBAL' | 'AGENT' | 'LOOP';
export type StopEffect = ToolDefinition['effect'];
export type StopCause = 'NOT_STARTED' | 'NOT_LOADED' | 'READ_FAILED' | 'STALE' | 'INTEGRITY';

export interface ActiveStop {
  scope: string;
  kind: StopScopeKind;
  id: string | null;
  strength: StopStrength;
  reason: string;
  engagedAt: string;
  version: number;
}

/**
 * Every engagement ever recorded, with when it was released (null while it is
 * in force), so that work queued before a release, whether before the stop was
 * engaged or while it was in force, never runs after it.
 */
interface Engagement { scope: string; strength: StopStrength; at: number; until: number | null }

export interface StopState {
  status: 'KNOWN' | 'UNAVAILABLE';
  source: 'DATABASE' | 'MEMORY';
  cause: StopCause | null;
  version: number;
  head: string | null;
  active: ActiveStop[];
  engagements: Engagement[];
  readAt: string | null;
}

/** Who or what a decision is about. */
export interface StopSubject {
  /** A registry manifest id (`club.tactical`), a runtime identity (`agent:TACTICAL`) or a LAB one (`lab:id@version`). */
  agentId?: string | null;
  loopId?: string | null;
  /** When the work was queued. A stop that covered it at any time before its release covers it for good. */
  createdAt?: Date | null;
}

export interface StopVerdict {
  stopped: boolean;
  reason?: string;
  scope?: string;
  strength?: StopStrength;
  cause?: StopCause;
}

// ── scopes ───────────────────────────────────────────────────────────────────

export function parseScope(raw: unknown): { scope: string; kind: StopScopeKind; id: string | null } {
  const s = String(raw ?? '').trim();
  if (s === 'global') return { scope: s, kind: 'GLOBAL', id: null };
  const [kind, ...rest] = s.split(':');
  const id = rest.join(':');
  if (kind === 'agent') {
    if (!MANIFEST_ID.test(id) || !stopTargets().some((t) => t.id === id)) {
      throw new BadRequestError(`No agent in the registry is "${id}"`);
    }
    return { scope: s, kind: 'AGENT', id };
  }
  if (kind === 'loop') {
    if (!MANIFEST_ID.test(id)) throw new BadRequestError(`"${id}" is not a loop id (club.… or platform.…)`);
    return { scope: s, kind: 'LOOP', id };
  }
  throw new BadRequestError('The scope is "global", "agent:<manifest id>" or "loop:<loop id>"');
}

/** The registry manifest an identity stands for, or null. */
export function manifestIdOf(agentId: string | null | undefined): string | null {
  if (!agentId) return null;
  if (agentId.startsWith('agent:')) {
    const legacy = agentId.slice('agent:'.length);
    const m = stopTargets().find((t) => t.legacyAgent === legacy);
    return m ? m.id : null;
  }
  if (agentId.startsWith('lab:')) return agentId.slice(4).split('@')[0] || null;
  return MANIFEST_ID.test(agentId) ? agentId : null;
}

function applies(scope: string, subject: StopSubject): boolean {
  if (scope === 'global') return true;
  if (scope.startsWith('agent:')) return manifestIdOf(subject.agentId ?? null) === scope.slice(6);
  if (scope.startsWith('loop:')) return !!subject.loopId && subject.loopId === scope.slice(5);
  return false;
}

const BREADTH: Record<StopScopeKind, number> = { GLOBAL: 0, LOOP: 1, AGENT: 2 };
const kindOf = (scope: string): StopScopeKind => (scope === 'global' ? 'GLOBAL' : scope.startsWith('loop:') ? 'LOOP' : 'AGENT');

/**
 * Is this subject stopped for this effect? Pure. The widest applicable stop
 * answers, and a HALT before an ACTIONS stop, so the reason a refused agent
 * reports is always the one that would still hold after a narrower release.
 */
export function verdictFor(state: StopState, subject: StopSubject, effect: StopEffect): StopVerdict {
  if (state.status !== 'KNOWN') {
    return {
      stopped: true, cause: state.cause ?? 'NOT_LOADED',
      reason: `The emergency stop's state cannot be confirmed (${(state.cause ?? 'NOT_LOADED').toLowerCase().replace(/_/g, ' ')}), so agents are stopped: fail-closed`,
    };
  }
  const hits = state.active.filter((a) => applies(a.scope, subject) && (a.strength === 'HALT' || effect === 'WRITE'))
    .sort((a, b) => BREADTH[a.kind] - BREADTH[b.kind] || (a.strength === 'HALT' ? -1 : 1) - (b.strength === 'HALT' ? -1 : 1));
  if (hits.length) {
    const h = hits[0];
    const what = h.strength === 'HALT' ? 'Agents are halted' : 'Autonomous actions are stopped';
    const where = h.kind === 'GLOBAL' ? '' : ` for ${h.scope}`;
    return { stopped: true, scope: h.scope, strength: h.strength, reason: `${what}${where} by the emergency stop: ${h.reason}` };
  }
  if (subject.createdAt) {
    const queued = subject.createdAt.getTime();
    // Only a released engagement can be left here (one in force answered above): it covers what was queued before its release.
    const earlier = state.engagements.find((e) => e.until !== null && e.until >= queued && applies(e.scope, subject) && (e.strength === 'HALT' || effect === 'WRITE'));
    if (earlier) {
      return {
        stopped: true, scope: earlier.scope, strength: earlier.strength,
        reason: `An emergency stop (${earlier.scope}) covered this work before it was released; stopped work is never resumed`,
      };
    }
  }
  return { stopped: false };
}

// ── the record ───────────────────────────────────────────────────────────────

interface StopEvent {
  contract: typeof STOP_CONTRACT;
  version: number;
  state: 'ENGAGED' | 'RELEASED';
  scope: string;
  strength: StopStrength | null;
  reason: string;
  at: string;
  prevHash: string;
  hash: string;
}

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
function hashOf(e: Omit<StopEvent, 'hash'>): string {
  return sha256(JSON.stringify([e.contract, e.version, e.state, e.scope, e.strength, e.reason, e.at, e.prevHash]));
}

type Db = Pick<PrismaClient, 'platformAuditLog'> | Prisma.TransactionClient;

async function readEvents(db: Db): Promise<unknown[]> {
  const rows = await (db as Prisma.TransactionClient).platformAuditLog.findMany({
    where: { action: { in: [STOP_ENGAGED, STOP_RELEASED] } },
    select: { metadata: true },
  });
  return rows.map((r) => r.metadata);
}

/** Add the record up. Any break in it (a gap, a bad hash, a foreign row) makes the whole state UNAVAILABLE. */
export function fold(raw: unknown[], readAt: Date = new Date()): StopState {
  const unavailable = (cause: StopCause): StopState => ({
    status: 'UNAVAILABLE', source: 'DATABASE', cause, version: 0, head: null, active: [], engagements: [], readAt: readAt.toISOString(),
  });
  const events: StopEvent[] = [];
  for (const m of raw) {
    const e = m as StopEvent | null;
    if (!e || e.contract !== STOP_CONTRACT || !Number.isInteger(e.version)) return unavailable('INTEGRITY');
    events.push(e);
  }
  events.sort((a, b) => a.version - b.version);
  const active = new Map<string, ActiveStop>();
  const engagements: Engagement[] = [];
  let prev = GENESIS;
  for (let i = 0; i < events.length; i++) {
    const e = events[i];
    if (e.version !== i + 1 || e.prevHash !== prev) return unavailable('INTEGRITY');
    const { hash, ...body } = e;
    if (hashOf(body) !== hash) return unavailable('INTEGRITY');
    prev = hash;
    if (e.state === 'ENGAGED') {
      if (e.strength !== 'ACTIONS' && e.strength !== 'HALT') return unavailable('INTEGRITY');
      const kind = kindOf(e.scope);
      active.set(e.scope, {
        scope: e.scope, kind, id: kind === 'GLOBAL' ? null : e.scope.slice(e.scope.indexOf(':') + 1),
        strength: e.strength, reason: e.reason, engagedAt: e.at, version: e.version,
      });
      engagements.push({ scope: e.scope, strength: e.strength, at: Date.parse(e.at), until: null });
    } else if (e.state === 'RELEASED') {
      active.delete(e.scope);
      const releasedAt = Date.parse(e.at);
      for (const g of engagements) if (g.scope === e.scope && g.until === null) g.until = releasedAt;
    } else {
      return unavailable('INTEGRITY');
    }
  }
  return {
    status: 'KNOWN', source: 'DATABASE', cause: null, version: events.length, head: events.length ? prev : null,
    active: [...active.values()].sort((a, b) => BREADTH[a.kind] - BREADTH[b.kind] || a.scope.localeCompare(b.scope)),
    engagements, readAt: readAt.toISOString(),
  };
}

// ── this process's copy ──────────────────────────────────────────────────────

let started = false;
let copy: StopState | null = null;
let copyAt = 0;
let poll: ReturnType<typeof setInterval> | null = null;
let subscribed = false;
let lastFailureLog = 0;
/** The longest record this process has verified. A hash chain cannot see its own tail cut off; this process can. */
let highestSeen = 0;

const MEMORY_STATE: StopState = Object.freeze({
  status: 'KNOWN', source: 'MEMORY', cause: null, version: 0, head: null, active: [], engagements: [], readAt: null,
}) as StopState;

function unknown(cause: StopCause): StopState {
  return { status: 'UNAVAILABLE', source: 'DATABASE', cause, version: copy?.version ?? 0, head: copy?.head ?? null, active: copy?.active ?? [], engagements: copy?.engagements ?? [], readAt: copy?.readAt ?? null };
}

/**
 * The state this process acts on now. In a process that started this module, the
 * last copy read from the database, or UNAVAILABLE when it is missing or stale.
 * In a production process that never started it, UNAVAILABLE as well: the
 * in-memory switch is for the Lab and tests only.
 */
export function currentStopState(now = Date.now()): StopState {
  if (!started) return currentEnvironment() === 'PRODUCTION' ? unknown('NOT_STARTED') : MEMORY_STATE;
  if (!copy) return unknown('NOT_LOADED');
  if (copy.status !== 'KNOWN') return copy;
  if (now - copyAt > STALE_AFTER_MS) return unknown('STALE');
  return copy;
}

/** Read the record now, keep it as this process's copy and return it. Never throws. */
export async function refreshStop(db: Db = prisma): Promise<StopState> {
  try {
    let state = fold(await readEvents(db));
    if (state.status === 'KNOWN' && state.version < highestSeen) {
      state = { ...state, status: 'UNAVAILABLE', cause: 'INTEGRITY' };
    } else if (state.status === 'KNOWN') {
      highestSeen = state.version;
    }
    copy = state;
    copyAt = Date.now();
    if (state.status !== 'KNOWN') logger.error('[agent-stop] the stop record does not verify: agents are stopped until it does', { cause: state.cause });
    return state;
  } catch (err) {
    const now = Date.now();
    if (now - lastFailureLog > 30_000) {
      lastFailureLog = now;
      logger.error('[agent-stop] the stop record cannot be read: agents are stopped until it can', { err: (err as Error).message });
    }
    copy = { ...unknown('READ_FAILED') };
    copyAt = now;
    return copy;
  }
}

/** The state from the database itself, for a decision that is about to have an effect. */
export async function readStopNow(): Promise<StopState> {
  if (!started) return currentStopState();
  return refreshStop();
}

/** For the test harness and the Operations Room: this process's copy, as it is. */
export function localStopSnapshot(): StopState & { started: boolean; ageMs: number | null } {
  return { ...currentStopState(), started, ageMs: copy ? Date.now() - copyAt : null };
}

function subscribe(): void {
  if (subscribed || !redisConfigured()) return;
  const sub = getRedis('sub');
  if (!sub) return;
  subscribed = true;
  sub.on('message', (channel: string, raw: string) => {
    if (channel !== CHANNEL()) return;
    let origin: string | null = null;
    try { origin = (JSON.parse(raw) as { origin?: string }).origin ?? null; } catch { /* a refresh costs one read */ }
    if (origin !== INSTANCE_ID) void refreshStop();
  });
  const doSubscribe = () => {
    sub.subscribe(CHANNEL()).catch((err: Error) => logger.warn('[agent-stop] subscribe failed; polling continues', { err: err.message }));
  };
  if (sub.status === 'ready') doSubscribe();
  sub.on('ready', doSubscribe);
}

function announce(version: number): void {
  const pub = redisConfigured() ? getRedis('pub') : null;
  if (!pub) return;
  pub.publish(CHANNEL(), JSON.stringify({ origin: INSTANCE_ID, version })).catch((err: Error) => {
    logger.warn('[agent-stop] announce failed; other processes see the change at their next poll', { err: err.message });
  });
}

// ── the gate agents.ts asks ──────────────────────────────────────────────────

function installGate(): void {
  installStopGate({
    verdict(agent: AgentIdentity, effect: StopEffect, loopId: string | null) {
      return verdictFor(currentStopState(), { agentId: agent.agentId, loopId }, effect);
    },
    global() {
      const s = currentStopState();
      if (s.status !== 'KNOWN') return { engaged: true, reason: verdictFor(s, {}, 'READ').reason ?? null };
      const g = s.active.find((a) => a.kind === 'GLOBAL');
      return { engaged: !!g, reason: g ? g.reason : null };
    },
  });
}

// Installed when the module loads, not when it starts: a production process
// that imports this module and never starts it is stopped (NOT_STARTED), in
// authorizeTool as in the worker. Elsewhere, unstarted, it is the Lab's and the
// tests' in-memory state and adds nothing to the in-memory switch.
installGate();

/**
 * Make the record this process's authority: read it, keep reading it, listen
 * for changes. Called once at boot by every process (src/server.ts) before the
 * workers start. Idempotent. It never throws: a first read that fails leaves the
 * process stopped (fail-closed) and polling until it can read.
 */
export async function startEmergencyStop(): Promise<void> {
  if (started) return;
  started = true;
  installGate();
  subscribe();
  await refreshStop();
  poll = setInterval(() => { void refreshStop(); }, POLL_MS);
  poll.unref?.();
}

/** Whether this process reads the stop from the database (true in every server process after boot). */
export function stopAuthoritative(): boolean {
  return started;
}

/** For shutdown and tests. */
export function stopEmergencyStopSync(): void {
  if (poll) clearInterval(poll);
  poll = null;
}

// ── guarded side effects ─────────────────────────────────────────────────────

export class StoppedError extends Error {
  constructor(readonly verdict: StopVerdict) { super(verdict.reason ?? 'Stopped by the emergency stop'); this.name = 'StoppedError'; }
}

/**
 * Run one side effect an agent causes, atomically with the stop check.
 *
 * In one transaction: take the fence lock in SHARE mode, read the record, and
 * write only if the subject is not stopped for this effect. An engage takes the
 * fence EXCLUSIVE before writing its row, so this write either commits before
 * the stop or sees it. Throws StoppedError when stopped, and when the record
 * cannot be read (fail-closed). `write` must use the client it is given.
 */
export async function guardEffect<T>(subject: StopSubject, effect: StopEffect, write: (db: Prisma.TransactionClient) => Promise<T>): Promise<T> {
  if (!started) {
    const v = verdictFor(currentStopState(), subject, effect);
    if (v.stopped) throw new StoppedError(v);
    return write(prisma);
  }
  let verdict: StopVerdict | null = null;
  try {
    return await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock_shared(hashtextextended(${FENCE_KEY}, 0))`;
      const state = fold(await readEvents(tx));
      verdict = verdictFor(state, subject, effect);
      if (verdict.stopped) throw new StoppedError(verdict);
      return write(tx);
    }, { maxWait: 5_000, timeout: 20_000 });
  } catch (err) {
    if (err instanceof StoppedError) throw err;
    if (verdict === null) {
      // The record could not be read or the fence not taken: fail-closed.
      throw new StoppedError({ stopped: true, cause: 'READ_FAILED', reason: `The emergency stop's state cannot be confirmed (${(err as Error).message.slice(0, 120)}), so agents are stopped: fail-closed` });
    }
    throw err;
  }
}

// ── changing it: the Platform Owner only (the controller asserts it) ─────────

export interface StopChange {
  action: 'ENGAGE' | 'RELEASE';
  scope: string;
  strength?: StopStrength;
  reason: string;
}

export interface StopChangeResult {
  changed: boolean;
  /** True when every guarded write in progress finished before the row was written. */
  fenced: boolean;
  /** Agent jobs running when the change was made; each meets the stop at its next checkpoint. */
  runningJobs: number | null;
  state: StopState;
}

export function validateChange(body: unknown): StopChange {
  const b = (body ?? {}) as Record<string, unknown>;
  const action = String(b.action ?? '').toUpperCase();
  if (action !== 'ENGAGE' && action !== 'RELEASE') throw new BadRequestError('The action is ENGAGE or RELEASE');
  const { scope } = parseScope(b.scope);
  const reason = String(b.reason ?? '').trim();
  if (reason.length < 3) throw new BadRequestError('Say why: the reason is recorded and shown to anyone who finds an agent stopped.');
  if (reason.length > 500) throw new BadRequestError('The reason is at most 500 characters');
  if (action === 'RELEASE') return { action, scope, reason };
  const strength = String(b.strength ?? '').toUpperCase();
  if (strength !== 'ACTIONS' && strength !== 'HALT') throw new BadRequestError('The strength is ACTIONS (stop actions) or HALT (halt agents)');
  return { action, scope, strength, reason };
}

/** Engage or release a stop. The caller has asserted the Platform Owner. */
export async function changeStop(actor: { userId: string }, change: StopChange): Promise<StopChangeResult> {
  if (!started) throw new ConflictError('The emergency stop is not running in this process, so it cannot be changed here');
  const result = await prisma.$transaction(async (tx) => {
    // Wait briefly for guarded writes already in progress; then write regardless. A stop is never delayed for long.
    let fenced = true;
    // set_config(…, true) is SET LOCAL, with the value bound rather than written into the statement.
    await tx.$executeRaw`SELECT set_config('lock_timeout', ${`${FENCE_WAIT_MS}ms`}, true)`;
    await tx.$executeRaw`SAVEPOINT agent_stop_fence`;
    try {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${FENCE_KEY}, 0))`;
    } catch {
      fenced = false;
      await tx.$executeRaw`ROLLBACK TO SAVEPOINT agent_stop_fence`;
    }
    await tx.$executeRaw`SELECT set_config('lock_timeout', ${'30s'}, true)`;
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${WRITER_KEY}, 0))`;
    // The clock now, after both locks, not the transaction's start: every guarded write the fence waited for
    // committed before this instant, so work queued at or after it is covered by the stop.
    const [{ now }] = await tx.$queryRaw<Array<{ now: Date }>>`SELECT clock_timestamp() AS now`;
    const state = fold(await readEvents(tx), now);
    if (state.status !== 'KNOWN') {
      throw new ConflictError('The stop record does not verify, so agents are already stopped (fail-closed). It must be repaired before it can change.');
    }
    const current = state.active.find((a) => a.scope === change.scope);
    if (change.action === 'ENGAGE' && current && current.strength === change.strength) return { changed: false, fenced, state };
    // Weakening a halt is a release in all but name, so it is one: released first, with its own reason.
    if (change.action === 'ENGAGE' && current && current.strength === 'HALT' && change.strength === 'ACTIONS') {
      throw new ConflictError(`${change.scope} is halted. Release the halt first; a halt is never weakened in place.`);
    }
    if (change.action === 'RELEASE' && !current) throw new ConflictError(`No stop is engaged for ${change.scope}`);

    const body: Omit<StopEvent, 'hash'> = {
      contract: STOP_CONTRACT, version: state.version + 1, state: change.action === 'ENGAGE' ? 'ENGAGED' : 'RELEASED',
      scope: change.scope, strength: change.action === 'ENGAGE' ? change.strength ?? null : null,
      reason: change.reason, at: now.toISOString(), prevHash: state.head ?? GENESIS,
    };
    const event: StopEvent = { ...body, hash: hashOf(body) };
    await tx.platformAuditLog.create({ data: {
      userId: actor.userId, action: change.action === 'ENGAGE' ? STOP_ENGAGED : STOP_RELEASED, category: 'PLATFORM_ADMIN',
      resourceType: 'agent-stop', resourceId: change.scope, metadata: event as unknown as Prisma.InputJsonValue,
      result: 'SUCCESS', message: change.reason,
    } });
    return { changed: true, fenced, state: fold([...(await readEvents(tx))], now) };
  }, { maxWait: 10_000, timeout: 60_000 });

  // FLEAO L2: the committed entry joins the governance chain afterwards. Never awaited and never throws, so the
  // chain being slow or unavailable cannot delay or undo a stop (ARCHITECTURE §4.6, post-commit chaining).
  if (result.changed) kickPlatformAuditChain();
  if (result.changed) announce(result.state.version);
  await refreshStop();
  const runningJobs = await runAsSystem('agent-stop-running-jobs', () => prisma.aIAgentJob.count({ where: { status: 'RUNNING' } }))
    .catch(() => null);
  return { ...result, runningJobs, state: currentStopState() };
}

/** Record a refused attempt to change the stop. Never read into the state. */
export async function recordStopRefusal(actor: { userId: string | null }, attempted: unknown, code: string): Promise<void> {
  const a = (attempted ?? {}) as Record<string, unknown>;
  try {
    await prisma.platformAuditLog.create({ data: {
      userId: actor.userId, action: STOP_REFUSED, category: 'PLATFORM_ADMIN', resourceType: 'agent-stop',
      resourceId: typeof a.scope === 'string' ? a.scope.slice(0, 120) : null,
      metadata: { code, action: typeof a.action === 'string' ? a.action.slice(0, 16) : null } as Prisma.InputJsonValue,
      result: 'REJECTED', message: code,
    } });
    kickPlatformAuditChain();
  } catch (err) {
    logger.error('[agent-stop] a refused change could not be recorded', { err: (err as Error).message });
  }
}

// ── what the Operations Room shows ───────────────────────────────────────────

export interface StopView {
  mode: 'AUTHORITATIVE' | 'MEMORY';
  status: 'KNOWN' | 'UNAVAILABLE';
  cause: StopCause | null;
  /** The effective stop on every agent, whatever narrower stops say. */
  global: { engaged: boolean; strength: StopStrength | null; reason: string | null };
  active: ActiveStop[];
  version: number;
  head: string | null;
  readAt: string | null;
  ageMs: number | null;
  pollMs: number;
  staleAfterMs: number;
  sync: 'REDIS_AND_POLL' | 'POLL' | 'NONE';
  /** Agents in the registry, for the scope picker: ids and titles only. */
  agents: Array<{ id: string; title: string }>;
}

export function stopView(): StopView {
  const base = currentStopState();
  // Unstarted (the Lab and tests), the in-memory switch is the stop: shown as the global "stop actions" it is.
  const s: StopState = !started && base.status === 'KNOWN' && killSwitchEngaged()
    ? { ...base, active: [{ scope: 'global', kind: 'GLOBAL', id: null, strength: 'ACTIONS', reason: killSwitchReason() ?? '', engagedAt: '', version: 0 }] }
    : base;
  const g = s.active.find((a) => a.kind === 'GLOBAL') ?? null;
  return {
    mode: started ? 'AUTHORITATIVE' : 'MEMORY',
    status: s.status,
    cause: s.cause,
    global: s.status !== 'KNOWN'
      ? { engaged: true, strength: 'HALT', reason: verdictFor(s, {}, 'READ').reason ?? null }
      : { engaged: !!g, strength: g ? g.strength : null, reason: g ? g.reason : null },
    active: s.active,
    version: s.version,
    head: s.head,
    readAt: s.readAt,
    ageMs: started && copy ? Date.now() - copyAt : null,
    pollMs: POLL_MS,
    staleAfterMs: STALE_AFTER_MS,
    sync: !started ? 'NONE' : (redisConfigured() ? 'REDIS_AND_POLL' : 'POLL'),
    agents: stopTargets().map((a) => ({ id: a.id, title: a.title })),
  };
}
