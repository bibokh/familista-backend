/**
 * FLEAO L2 — loops run in the Lab (lab/orchestrator/loop-execution.ts):
 * ROADMAP L2 acceptance criteria 2 (a guaranteed end), 3 (repeated failure),
 * 4 (budgets), 5 (context change) and 7 (replay), and the LAB side of the
 * approval rules. Every refusal or ending is shown beside the same run without
 * its cause, which does not end that way (the negative control).
 */
import { z } from 'zod';
import { createHash } from 'crypto';
import { engageKillSwitch, killSwitchEngaged, releaseKillSwitch } from '../src/platform/intelligence/agents';
import type { LoopManifest } from '../src/platform/loops/manifest';
import { LoopRegistry, type RegisteredLoop } from '../src/platform/loops/registry';
import { labExecutionOperations, type LabOperation } from '../lab/orchestrator/operations';
import {
  APPROVAL_TTL_MS, decideLoopApproval, expireLoopApproval, isTerminal, startLoopRun, verifyLoopRun,
  type AttemptOutcome, type AttemptRequest, type Decider, type LoopRunDeps, type LoopRunRecord, type LoopWorld,
} from '../lab/orchestrator/loop-execution';
import { agents, clubLoop, mutate, platformLoop, PROBES } from './helpers/loop-fixtures';

const NORTH = 'lab-club-north';
const HEAD_COACH = { userId: 'lab-user-head-coach', role: 'HEAD_COACH' };
const PLATFORM = { userId: 'lab-operator-platform', role: 'SUPER_ADMIN' };
const NORTH_ADMIN: Decider = { userId: 'lab-user-north-admin', role: 'CLUB_ADMIN', clubId: NORTH };
const OWNER: Decider = { userId: 'lab-user-owner', role: 'SUPER_ADMIN', clubId: null };

/** The club loop without its notice: no gate, so a run goes from start to end in one call. */
const ungated = (change: (m: any) => void = () => undefined): LoopManifest => mutate(clubLoop, (m) => { m.steps = m.steps.slice(0, 3); m.gates = []; change(m); });

/** A platform loop over a platform operation the test registers: one report, gated for the Owner. */
const platformGated = (): LoopManifest => mutate(platformLoop, (m) => {
  m.steps[0].operation = 'platform.quality-report@1';
  m.gates = [{ step: 'report', approvers: ['PLATFORM_OWNER'] }];
});
const qualityReport: LabOperation = {
  key: 'platform.quality-report@1', title: 'A quality report for the Owner', tool: 'createReport', domain: null, output: 'INTERNAL',
  input: z.object({}).strict(), result: z.object({}).strict(), consumes: [], run: () => ({}),
};

/** A world from a table: what each step's attempts answer, by step and attempt number; success otherwise. */
function scripted(table: Record<string, Array<Partial<AttemptOutcome> & { fail?: string }>> = {}, evaluate: (it: number) => boolean = () => true) {
  const calls: AttemptRequest[] = [];
  const world: LoopWorld = {
    attempt(req) {
      calls.push(req);
      const row = table[req.stepId]?.[req.attempt - 1] ?? table[req.stepId]?.[table[req.stepId].length - 1] ?? {};
      const base = { tokens: row.tokens ?? 100, eur: row.eur ?? 0, elapsedMs: row.elapsedMs ?? 1_000 };
      return row.fail ? { ok: false, signature: row.fail, ...base } : { ok: true, ...base };
    },
    evaluate,
  };
  return { world, calls };
}

function setup(manifests: LoopManifest[] = [clubLoop()], world: LoopWorld = scripted().world, extra: Partial<LoopRunDeps> = {}) {
  const loops = new LoopRegistry(agents());
  for (const m of manifests) loops.register(m);
  const operations = labExecutionOperations();
  operations.register(qualityReport);
  const deps: LoopRunDeps = { loops, operations, world, environment: 'LAB', ...extra };
  return { deps, loops };
}

const start = (deps: LoopRunDeps, loopId = 'club.matchday-brief', key = 'run-1', requester = HEAD_COACH, clubId: string | null = NORTH) =>
  startLoopRun({ loopId, key, requester, clubId }, deps);
const types = (r: LoopRunRecord) => r.events.map((e) => e.type);
const loopOf = (deps: LoopRunDeps, id = 'club.matchday-brief'): RegisteredLoop => deps.loops.get(id)!;

beforeEach(() => { if (killSwitchEngaged()) releaseKillSwitch(); });
afterAll(() => { if (killSwitchEngaged()) releaseKillSwitch(); });

describe('a loop runs to exactly one end (negative controls first)', () => {
  it('the matchday loop waits for the notice\'s approver, then succeeds; the trace verifies', () => {
    const { world, calls } = scripted();
    const { deps } = setup([clubLoop()], world);
    const started = start(deps);
    expect([started.status, started.record?.state, started.record?.pending]).toEqual(['STARTED', 'WAITING_APPROVAL', { stepId: 'notice', approvers: ['HEAD_COACH', 'CLUB_ADMIN'] }]);
    expect(calls.map((c) => c.stepId)).toEqual(['opponent', 'session', 'briefing']);
    const done = decideLoopApproval(started.record!, { by: NORTH_ADMIN, decision: 'APPROVED', waitedMs: 60_000 }, deps);
    expect(done.record?.state).toBe('SUCCEEDED');
    expect(calls.map((c) => c.stepId)).toEqual(['opponent', 'session', 'briefing', 'notice']);
    expect(done.record!.usage).toEqual({ iterations: 1, attempts: 4, tokens: 400, eur: 0, wallClockMs: 64_000 });
    expect(verifyLoopRun(done.record!, loopOf(deps))).toEqual([]);
    expect(types(done.record!)).toEqual(['RUN_REQUESTED', 'ITERATION_STARTED', 'ATTEMPT_SUCCEEDED', 'ATTEMPT_SUCCEEDED', 'ATTEMPT_SUCCEEDED',
      'APPROVAL_REQUESTED', 'DECISION_RECEIVED', 'APPROVAL_APPLIED', 'ATTEMPT_SUCCEEDED', 'ITERATION_EVALUATED', 'RUN_ENDED']);
  });

  it('the record is a value: deciding returns a new record and leaves the old one as it was', () => {
    const { deps } = setup();
    const waiting = start(deps).record!;
    const before = JSON.stringify(waiting);
    decideLoopApproval(waiting, { by: NORTH_ADMIN, decision: 'APPROVED', waitedMs: 1 }, deps);
    expect(JSON.stringify(waiting)).toBe(before);
  });
});

describe('AC3 · the same failure twice ends in REPEATED_FAILURE, and no third attempt is made', () => {
  it('two failures with one signature, retries still left', () => {
    const { world, calls } = scripted({ session: [{ fail: 'E_TIMEOUT' }, { fail: 'E_TIMEOUT' }, {}] });
    const { deps } = setup([ungated((m) => { m.budgets.maxRetriesPerStep = 2; })], world);
    const r = start(deps).record!;
    expect([r.state, r.ending?.code]).toEqual(['REPEATED_FAILURE', 'REPEATED_FAILURE']);
    expect(calls.filter((c) => c.stepId === 'session').map((c) => c.attempt)).toEqual([1, 2]);
    expect(verifyLoopRun(r, loopOf(deps))).toEqual([]);
  });

  it('negative control: two different failures are retried, and the third attempt runs', () => {
    const { world, calls } = scripted({ session: [{ fail: 'E_TIMEOUT' }, { fail: 'E_SCHEMA' }, {}] });
    const { deps } = setup([ungated()], world);
    expect(start(deps).record!.state).toBe('SUCCEEDED');
    expect(calls.filter((c) => c.stepId === 'session').map((c) => c.attempt)).toEqual([1, 2, 3]);
  });

  it('the signature counts across steps and iterations', () => {
    const { world } = scripted({ opponent: [{ fail: 'E_GATEWAY' }, {}], briefing: [{ fail: 'E_GATEWAY' }, {}] });
    const { deps } = setup([ungated()], world);
    expect(start(deps).record!.state).toBe('REPEATED_FAILURE');
  });
});

describe('AC4 · each budget level, exhausted on its own, names itself', () => {
  const ending = (m: LoopManifest, world: LoopWorld) => {
    const { deps } = setup([m], world);
    const r = start(deps).record!;
    expect(verifyLoopRun(r, loopOf(deps))).toEqual([]);
    return { state: r.state, level: r.ending?.level ?? null, usage: r.usage };
  };

  it('maxTokens: an attempt is cut at the cap, and nothing past it is spent', () => {
    const e = ending(ungated((m) => { m.budgets.maxTokens = 250; }), scripted().world);
    expect([e.state, e.level, e.usage.tokens]).toEqual(['BUDGET_EXHAUSTED', 'maxTokens', 250]);
    const exact = ending(ungated((m) => { m.budgets.maxTokens = 200; }), scripted().world);
    expect([exact.state, exact.level, exact.usage.tokens, exact.usage.attempts]).toEqual(['BUDGET_EXHAUSTED', 'maxTokens', 200, 2]);
    expect(ending(ungated((m) => { m.budgets.maxTokens = 300; }), scripted().world).state).toBe('SUCCEEDED');
  });

  it('maxEur: any spend is refused while the budget is 0 (D4), and nothing is spent', () => {
    const e = ending(ungated(), scripted({ session: [{ eur: 1 }] }).world);
    expect([e.state, e.level, e.usage.eur]).toEqual(['BUDGET_EXHAUSTED', 'maxEur', 0]);
    expect(ending(ungated(), scripted({ session: [{ eur: 0 }] }).world).state).toBe('SUCCEEDED');
  });

  it('maxWallClockMs: time is consumed only up to the budget', () => {
    const e = ending(ungated((m) => { m.budgets.maxWallClockMs = 2_500; }), scripted().world);
    expect([e.state, e.level, e.usage.wallClockMs]).toEqual(['BUDGET_EXHAUSTED', 'maxWallClockMs', 2_500]);
    expect(ending(ungated((m) => { m.budgets.maxWallClockMs = 3_000; }), scripted().world).state).toBe('SUCCEEDED');
  });

  it('maxRetriesPerStep: different failures beyond the retries allowed', () => {
    const e = ending(ungated((m) => { m.budgets.maxRetriesPerStep = 1; }), scripted({ session: [{ fail: 'E_A' }, { fail: 'E_B' }, {}] }).world);
    expect([e.state, e.level, e.usage.attempts]).toEqual(['BUDGET_EXHAUSTED', 'maxRetriesPerStep', 3]);
    expect(ending(ungated((m) => { m.budgets.maxRetriesPerStep = 2; }), scripted({ session: [{ fail: 'E_A' }, { fail: 'E_B' }, {}] }).world).state).toBe('SUCCEEDED');
  });

  it('maxIterations: an objective still unmet ends ITERATION_LIMIT (ARCHITECTURE §5), naming the level', () => {
    const e = ending(ungated((m) => { m.budgets.maxIterations = 2; }), scripted({}, () => false).world);
    expect([e.state, e.level, e.usage.iterations, e.usage.attempts]).toEqual(['ITERATION_LIMIT', 'maxIterations', 2, 6]);
    expect(ending(ungated((m) => { m.budgets.maxIterations = 2; }), scripted({}, (it) => it === 2).world).state).toBe('SUCCEEDED');
  });

  it('a wait for approval spends wall-clock time too', () => {
    const { deps } = setup([mutate(clubLoop, (m) => { m.budgets.maxWallClockMs = 10_000; })]);
    const late = decideLoopApproval(start(deps).record!, { by: NORTH_ADMIN, decision: 'APPROVED', waitedMs: 8_000 }, deps).record!;
    expect([late.state, late.ending?.level, late.usage.wallClockMs]).toEqual(['BUDGET_EXHAUSTED', 'maxWallClockMs', 10_000]);
  });
});

describe('AC5 · a context change ends the run, and a late approval is not applied', () => {
  it('a changed Agent Registry during WAITING_APPROVAL → CONTEXT_CHANGED; the notice never runs', () => {
    const { world, calls } = scripted();
    const { deps, loops } = setup([clubLoop()], world);
    const waiting = start(deps).record!;
    loops.agents.register({ ...PROBES[0], id: 'club.late-probe' });
    const r = decideLoopApproval(waiting, { by: NORTH_ADMIN, decision: 'APPROVED', waitedMs: 1_000 }, deps).record!;
    expect([r.state, r.ending?.code]).toEqual(['CONTEXT_CHANGED', 'APPROVAL_CONTEXT_CHANGED']);
    expect(types(r)).toContain('APPROVAL_DISCARDED');
    expect(types(r)).not.toContain('APPROVAL_APPLIED');
    expect(calls.some((c) => c.stepId === 'notice')).toBe(false);
  });

  it('a changed operation catalogue, or another loop registered, changes the context as well', () => {
    for (const change of [
      (d: LoopRunDeps) => d.operations.register({ ...qualityReport, key: 'platform.other-report@1' }),
      (d: LoopRunDeps) => d.loops.register({ ...ungated(), id: 'club.another-loop' }),
    ]) {
      const { deps } = setup();
      const waiting = start(deps).record!;
      change(deps);
      expect(decideLoopApproval(waiting, { by: NORTH_ADMIN, decision: 'APPROVED', waitedMs: 1 }, deps).record!.state).toBe('CONTEXT_CHANGED');
    }
  });

  it('a change mid-run, between two steps, ends it before the next step', () => {
    const holder: { deps?: LoopRunDeps } = {};
    const world: LoopWorld = {
      attempt(req) { if (req.stepId === 'opponent') holder.deps!.loops.agents.register({ ...PROBES[0], id: 'club.mid-probe' }); return { ok: true, tokens: 1, eur: 0, elapsedMs: 1 }; },
      evaluate: () => true,
    };
    const { deps } = setup([ungated()], world);
    holder.deps = deps;
    const r = start(deps).record!;
    expect([r.state, r.usage.attempts]).toEqual(['CONTEXT_CHANGED', 1]);
  });
});

describe('approvals in the Lab: who decides, and what a decision cannot do', () => {
  it('the requester cannot approve their own run: refused, recorded, nothing else changes', () => {
    const { deps } = setup();
    const waiting = start(deps).record!;
    const self = decideLoopApproval(waiting, { by: { ...HEAD_COACH, clubId: NORTH }, decision: 'APPROVED', waitedMs: 1 }, deps);
    expect([self.status, self.code, self.record?.state]).toEqual(['REFUSED', 'SELF_APPROVAL', 'WAITING_APPROVAL']);
    expect(types(self.record!).slice(-1)).toEqual(['DECISION_REFUSED']);
    expect(decideLoopApproval(self.record!, { by: NORTH_ADMIN, decision: 'APPROVED', waitedMs: 1 }, deps).record!.state).toBe('SUCCEEDED');
  });

  it('a role the gate does not name, or another club\'s approver, is refused', () => {
    const { deps } = setup();
    const waiting = start(deps).record!;
    for (const by of [{ ...NORTH_ADMIN, role: 'ANALYST' }, { ...NORTH_ADMIN, clubId: 'lab-club-south' }, OWNER]) {
      const r = decideLoopApproval(waiting, { by, decision: 'APPROVED', waitedMs: 1 }, deps);
      expect([r.code, r.record?.state]).toEqual(['NOT_APPROVER', 'WAITING_APPROVAL']);
    }
  });

  it('a platform loop is decided by the Platform Owner only, never a club administrator', () => {
    const { deps } = setup([platformGated()]);
    const waiting = startLoopRun({ loopId: 'platform.quality-watch', key: 'p-1', requester: PLATFORM, clubId: null }, deps).record!;
    expect(waiting.pending).toEqual({ stepId: 'report', approvers: ['PLATFORM_OWNER'] });
    const admin = decideLoopApproval(waiting, { by: NORTH_ADMIN, decision: 'APPROVED', waitedMs: 1 }, deps);
    expect([admin.code, admin.record?.state]).toEqual(['NOT_APPROVER', 'WAITING_APPROVAL']);
    const self = decideLoopApproval(admin.record!, { by: { ...PLATFORM, clubId: null }, decision: 'APPROVED', waitedMs: 1 }, deps);
    expect(self.code).toBe('SELF_APPROVAL');
    expect(decideLoopApproval(self.record!, { by: OWNER, decision: 'APPROVED', waitedMs: 1 }, deps).record!.state).toBe('SUCCEEDED');
  });

  it('a rejection ends it REJECTED and the step never runs', () => {
    const { world, calls } = scripted();
    const { deps } = setup([clubLoop()], world);
    const r = decideLoopApproval(start(deps).record!, { by: NORTH_ADMIN, decision: 'REJECTED', waitedMs: 1 }, deps).record!;
    expect(r.state).toBe('REJECTED');
    expect(calls.some((c) => c.stepId === 'notice')).toBe(false);
  });

  it('an approval past 24 hours is EXPIRED, never approved by default', () => {
    const { deps } = setup([mutate(clubLoop, (m) => { m.budgets.maxWallClockMs = 86_400_000; })]);
    const waiting = start(deps).record!;
    expect(decideLoopApproval(waiting, { by: NORTH_ADMIN, decision: 'APPROVED', waitedMs: APPROVAL_TTL_MS + 1 }, deps).record!.state).toBe('EXPIRED');
    expect(expireLoopApproval(waiting, APPROVAL_TTL_MS).code).toBe('NOT_EXPIRED');
    expect(expireLoopApproval(waiting, APPROVAL_TTL_MS + 1).record!.state).toBe('EXPIRED');
  });

  it('the kill switch stops a waiting run; releasing it resumes nothing', () => {
    const { deps } = setup();
    const waiting = start(deps).record!;
    engageKillSwitch('test: L2 loop stop');
    try {
      const r = decideLoopApproval(waiting, { by: NORTH_ADMIN, decision: 'APPROVED', waitedMs: 1 }, deps).record!;
      expect([r.state, r.ending?.code]).toEqual(['STOPPED', 'KILL_SWITCH']);
      releaseKillSwitch();
      expect(decideLoopApproval(r, { by: NORTH_ADMIN, decision: 'APPROVED', waitedMs: 1 }, deps).code).toBe('NOT_WAITING');
    } finally { if (killSwitchEngaged()) releaseKillSwitch(); }
  });

  it('the kill switch engaged mid-run stops it before the next step', () => {
    const calls: string[] = [];
    const world: LoopWorld = {
      attempt(req) { calls.push(req.stepId); if (req.stepId === 'opponent') engageKillSwitch('test: mid-run stop'); return { ok: true, tokens: 1, eur: 0, elapsedMs: 1 }; },
      evaluate: () => true,
    };
    try {
      const r = start(setup([ungated()], world).deps).record!;
      expect([r.state, r.ending?.code, calls]).toEqual(['STOPPED', 'KILL_SWITCH', ['opponent']]);
    } finally { if (killSwitchEngaged()) releaseKillSwitch(); }
  });

  it('a scoped stop on this loop ends it STOPPED before the first attempt; a stop on another loop does not', () => {
    const stopFor = (loopId: string) => ({ verdict: (_a: unknown, _e: unknown, l: string | null) => ({ stopped: l === loopId, reason: `loop ${loopId} is stopped` }) });
    const a = scripted();
    const stopped = start(setup([ungated()], a.world, { stopGate: stopFor('club.matchday-brief') }).deps).record!;
    expect([stopped.state, stopped.ending?.code, a.calls.length]).toEqual(['STOPPED', 'EMERGENCY_STOP', 0]);
    expect(start(setup([ungated()], scripted().world, { stopGate: stopFor('club.other') }).deps).record!.state).toBe('SUCCEEDED');
  });
});

describe('what refuses a run before its first step', () => {
  const refusal = (deps: LoopRunDeps, input: Partial<Parameters<typeof startLoopRun>[0]> = {}) => {
    const r = startLoopRun({ loopId: 'club.matchday-brief', key: 'run-1', requester: HEAD_COACH, clubId: NORTH, ...input }, deps);
    return [r.status, r.code, r.record?.state ?? null];
  };
  it.each([
    ['outside the Lab', () => setup([clubLoop()], scripted().world, { environment: 'PREVIEW' }).deps, {}, 'ENVIRONMENT_NOT_LAB', null],
    ['an unknown loop', () => setup().deps, { loopId: 'club.nothing' }, 'LOOP_UNKNOWN', null],
    ['a malformed key', () => setup().deps, { key: 'Run 1' }, 'KEY_INVALID', null],
    ['a DRAFT loop', () => setup([mutate(clubLoop, (m) => { m.lifecycle = 'DRAFT'; })]).deps, {}, 'LOOP_NOT_IN_LAB', 'REFUSED'],
    ['a club loop with no club', () => setup().deps, { clubId: null }, 'SCOPE_INVALID', 'REFUSED'],
    ['an operator of another club', () => setup().deps, { requester: { userId: 'lab-operator-south', role: 'HEAD_COACH' } }, 'OPERATOR_SCOPE', 'REFUSED'],
    ['an operator who may not submit', () => setup().deps, { requester: { userId: 'lab-user-analyst', role: 'ANALYST' } }, 'OPERATOR_NOT_PERMITTED', 'REFUSED'],
    ['an operation the Lab does not have', () => setup([mutate(clubLoop, (m) => { m.steps[0].operation = 'tactics.nothing@1'; })]).deps, {}, 'OPERATION_UNKNOWN', 'REFUSED'],
    ['an operation for another tool', () => setup([mutate(clubLoop, (m) => { m.steps[2].operation = 'training.session-draft@1'; })]).deps, {}, 'OPERATION_TOOL_MISMATCH', 'REFUSED'],
    ['an operation of another domain', () => setup([mutate(clubLoop, (m) => { m.steps[1].operation = 'tactics.opponent-profile@1'; m.steps[1].tool = 'analyzeOpponent'; })]).deps, {}, 'OPERATION_DOMAIN_MISMATCH', 'REFUSED'],
  ] as const)('%s', (_n, deps, input, code, state) => {
    expect(refusal(deps(), input as never)).toEqual(['REFUSED', code, state]);
  });

  it('an engaged kill switch: nothing starts', () => {
    const { world, calls } = scripted();
    const { deps } = setup([clubLoop()], world);
    engageKillSwitch('test: nothing starts');
    try { expect(refusal(deps)).toEqual(['REFUSED', 'KILL_SWITCH', 'REFUSED']); } finally { releaseKillSwitch(); }
    expect(calls).toHaveLength(0);
    expect(refusal(deps)).toEqual(['STARTED', null, 'WAITING_APPROVAL']);
  });
});

// ── AC2 and AC7: random loops and failing worlds, all bounded, all replayable ─────

const h = (...parts: Array<string | number>) => parseInt(createHash('sha256').update(parts.join('|')).digest('hex').slice(0, 8), 16) / 2 ** 32;
const POOL = [
  { operation: 'tactics.opponent-profile@1', agent: 'club.tactical', tool: 'analyzeOpponent' },
  { operation: 'training.session-draft@1', agent: 'club.training', tool: 'createTrainingDraft' },
  { operation: 'operations.match-briefing@1', agent: 'club.club-manager', tool: 'createReport' },
  { operation: 'operations.staff-notice@1', agent: 'club.club-manager', tool: 'sendNotification' },
  { operation: 'tactics.live-change@1', agent: 'club.tactical', tool: 'changeTacticsLive' },
];
const WRITES = new Set(['sendNotification', 'changeTacticsLive']);

function randomLoop(seed: number): LoopManifest {
  const n = 1 + Math.floor(h(seed, 'n') * 6);
  const steps = Array.from({ length: n }, (_, i) => {
    const pick = POOL[Math.floor(h(seed, 'op', i) * POOL.length)];
    const dependsOn = Array.from({ length: i }, (_, j) => `s${j}`).filter((_, j) => h(seed, 'dep', i, j) < 0.4);
    return { id: `s${i}`, ...pick, dependsOn };
  });
  const approvers = h(seed, 'appr') < 0.5 ? ['HEAD_COACH'] : ['HEAD_COACH', 'CLUB_ADMIN'];
  const gates = steps.filter((s, i) => WRITES.has(s.tool) || h(seed, 'gate', i) < 0.15).map((s) => ({ step: s.id, approvers }));
  return mutate(clubLoop, (m) => {
    m.id = `club.prop-${seed}`;
    m.steps = steps;
    m.gates = gates;
    m.budgets = {
      maxIterations: 1 + Math.floor(h(seed, 'it') * 4), maxRetriesPerStep: Math.floor(h(seed, 'rt') * 3),
      maxTokens: 1 + Math.floor(h(seed, 'tk') * 3_000), maxEur: 0, maxWallClockMs: 1 + Math.floor(h(seed, 'wc') * 60_000),
    };
  });
}

function randomWorld(seed: number): LoopWorld {
  return {
    attempt(req) {
      const r = (k: string) => h(seed, k, req.stepId, req.iteration, req.attempt);
      const base = { tokens: Math.floor(r('t') * 400), eur: r('e') < 0.03 ? 1 : 0, elapsedMs: Math.floor(r('w') * 5_000) };
      return r('f') < 0.3 ? { ok: false, signature: `E_${Math.floor(r('s') * 4)}`, ...base } : { ok: true, ...base };
    },
    evaluate: (it) => h(seed, 'eval', it) < 0.5,
  };
}

/** Drive a run to its end with random decisions, some of them refused, and return it with the decision count. */
function drive(seed: number) {
  const { deps } = setup([randomLoop(seed)], randomWorld(seed));
  let res = start(deps, `club.prop-${seed}`, `k-${seed}`);
  let decisions = 0;
  while (res.record && res.record.state === 'WAITING_APPROVAL') {
    decisions += 1;
    if (decisions > 200) throw new Error(`seed ${seed}: no end after 200 decisions`);
    const roll = h(seed, 'decide', decisions);
    const waitedMs = h(seed, 'late', decisions) < 0.06 ? APPROVAL_TTL_MS + 1 : Math.floor(h(seed, 'wait', decisions) * 20_000);
    const by: Decider = roll < 0.15 ? { ...HEAD_COACH, clubId: NORTH } : roll < 0.2 ? { ...NORTH_ADMIN, role: 'ANALYST' } : { ...NORTH_ADMIN, role: res.record.pending!.approvers.at(-1)! };
    res = decideLoopApproval(res.record, { by, decision: roll > 0.9 ? 'REJECTED' : 'APPROVED', waitedMs }, deps);
  }
  return { record: res.record!, loop: loopOf(deps, `club.prop-${seed}`), decisions };
}

describe('AC2 · a guaranteed end: random valid loops and failing worlds', () => {
  const SEEDS = Array.from({ length: 300 }, (_, i) => i + 1);

  it('every run reaches one terminal state within its budgets, attempts bounded by the manifest', () => {
    const seen = new Set<string>();
    for (const seed of SEEDS) {
      const { record, loop } = drive(seed);
      seen.add(record.state);
      expect([seed, isTerminal(record.state)]).toEqual([seed, true]);
      expect([seed, verifyLoopRun(record, loop)]).toEqual([seed, []]);
      const b = loop.budgets;
      expect(record.usage.attempts).toBeLessThanOrEqual(b.maxIterations * loop.steps.length * (b.maxRetriesPerStep + 1));
      // per step and iteration, never more attempts than 1 + its retries
      const perStep = new Map<string, number>();
      let iteration = 1;
      for (const e of record.events) {
        if (e.type === 'ITERATION_STARTED') iteration = Number(/iteration (\d+)/.exec(e.detail)?.[1] ?? iteration);
        if (e.type.startsWith('ATTEMPT_')) perStep.set(`${iteration}:${e.taskId}`, (perStep.get(`${iteration}:${e.taskId}`) ?? 0) + 1);
      }
      for (const [k, v] of perStep) expect([seed, k, v <= b.maxRetriesPerStep + 1]).toEqual([seed, k, true]);
      // a repeated signature is the run's last attempt: nothing is attempted after it
      const attempts = record.events.filter((e) => e.type.startsWith('ATTEMPT_'));
      const repeatAt = attempts.findIndex((e, i) => e.type === 'ATTEMPT_FAILED' && attempts.slice(0, i).some((p) => p.type === 'ATTEMPT_FAILED' && p.code === e.code));
      if (repeatAt >= 0) expect([seed, repeatAt === attempts.length - 1, ['REPEATED_FAILURE', 'BUDGET_EXHAUSTED'].includes(record.state)]).toEqual([seed, true, true]);
      else expect([seed, record.state]).not.toEqual([seed, 'REPEATED_FAILURE']);
    }
    // the generator reaches the endings that matter, so the property is not vacuous
    for (const s of ['SUCCEEDED', 'REPEATED_FAILURE', 'BUDGET_EXHAUSTED', 'ITERATION_LIMIT', 'REJECTED', 'EXPIRED']) expect([s, seen.has(s)]).toEqual([s, true]);
  });

  it('AC7 · the same loop, inputs and world give a byte-identical record', () => {
    for (const seed of SEEDS.slice(0, 60)) expect(JSON.stringify(drive(seed).record)).toBe(JSON.stringify(drive(seed).record));
  });
});

describe('AC7 · replay against the recorded evidence', () => {
  /** The matchday run's record digest, recorded when this test was written. A change to the executor, the
   *  registries or the policy changes it: that is a reviewed change to this line, with the reason. */
  // Office M2 (slice A): five READ tools joined the tool registry, which the Lab security context digests
  // (lab/orchestrator/execution.ts securityContext: every tool's key, effect, autonomy and class). With the
  // previous registry this run still replays to 8a07f6ed66080a1926e7d478951772f41a05894e7184126229119f88099cd7d8.
  // Office M3: three more READ tools (readGitHubWork, readCiResults, readDeployment) joined the registry, so the
  // security context moved again; with M2's registry this run replays to ab9cbf9398a4f97c5554b269300d6723f8c11cfbf0529d14fb799a818ac78c03.
  const RECORDED = 'f518beb5235f0e54fe1fefb510ff0e5cf01b1ae3427b147c9791cfaca5018ddf';
  const matchday = () => {
    const { deps } = setup([clubLoop()], scripted({ session: [{ fail: 'E_TIMEOUT' }, {}] }).world);
    return decideLoopApproval(start(deps).record!, { by: NORTH_ADMIN, decision: 'APPROVED', waitedMs: 90_000 }, deps).record!;
  };
  const digest = (r: LoopRunRecord) => createHash('sha256').update(JSON.stringify(r)).digest('hex');

  it('the matchday run replays to the recorded digest', () => {
    expect(digest(matchday())).toBe(RECORDED);
  });

  it('negative control: a tampered trace no longer verifies', () => {
    const { deps } = setup();
    const r = matchday();
    expect(verifyLoopRun(r, loopOf(deps))).toEqual([]);
    const forged = JSON.parse(JSON.stringify(r)) as LoopRunRecord;
    forged.events[3].detail = 'iteration 1, attempt 1: 0 tokens, 0 EUR, 0 ms';
    expect(verifyLoopRun(forged, loopOf(deps))[0]).toMatch(/chain breaks at event 4/);
  });
});
