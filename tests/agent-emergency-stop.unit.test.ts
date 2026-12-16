/**
 * The agents' emergency stop, as pure decisions (FLEAO L1): what is stopped, by which stop, for which effect; what a
 * record must be to be believed; what a change must say; and which actions no agent ever takes.
 *
 * The behaviour across real processes, PostgreSQL and Redis is tests/agent-emergency-stop.integration.test.ts.
 */
import { createHash } from 'crypto';
import {
  fold, verdictFor, validateChange, currentStopState, manifestIdOf, refreshStop, STOP_CONTRACT, type StopState,
} from '../src/platform/intelligence/emergency-stop';
import {
  authorizeTool, tool, AutonomyLevel, PROTECTED_PLATFORM_ACTIONS, type AgentIdentity,
} from '../src/platform/intelligence/agents';
import { AGENT_PROFILES, agentIdentity } from '../src/platform/intelligence/agent-jobs';
import { afterCommit, withAfterCommit } from '../src/infra/after-commit';
import { platformAgentRegistry, runtimeAgentRegistry } from '../src/platform/agents/catalog';

const GENESIS = '0'.repeat(64);
type Ev = Record<string, unknown> & { hash: string };

function chain(steps: Array<[state: 'ENGAGED' | 'RELEASED', scope: string, strength: 'ACTIONS' | 'HALT' | null, at: string]>): Ev[] {
  const out: Ev[] = [];
  let prev = GENESIS;
  steps.forEach(([state, scope, strength, at], i) => {
    const body = { contract: STOP_CONTRACT, version: i + 1, state, scope, strength, reason: `reason ${i + 1}`, at, prevHash: prev };
    const hash = createHash('sha256').update(JSON.stringify([body.contract, body.version, body.state, body.scope, body.strength, body.reason, body.at, body.prevHash])).digest('hex');
    out.push({ ...body, hash });
    prev = hash;
  });
  return out;
}

const T0 = '2026-12-16T10:00:00.000Z';
const T1 = '2026-12-16T10:05:00.000Z';
const T2 = '2026-12-16T10:10:00.000Z';

describe('fold: a record is believed only whole', () => {
  it('adds up a valid chain into the stops in force', () => {
    const s = fold(chain([['ENGAGED', 'global', 'ACTIONS', T0], ['ENGAGED', 'agent:club.tactical', 'HALT', T1], ['RELEASED', 'global', null, T2]]));
    expect([s.status, s.version, s.active.map((a) => `${a.scope}/${a.strength}`)]).toEqual(['KNOWN', 3, ['agent:club.tactical/HALT']]);
    expect(s.engagements.length).toBe(2);
  });

  it.each([
    ['a gap in the versions', (e: Ev[]) => { e.push(...chain([['ENGAGED', 'global', 'HALT', T0], ['RELEASED', 'global', null, T1], ['ENGAGED', 'global', 'ACTIONS', T2]]).slice(2)); e.splice(1, 1); }],
    ['an altered reason', (e: Ev[]) => { e[0].reason = 'quietly changed'; }],
    ['a broken link to the previous entry', (e: Ev[]) => { e[1].prevHash = GENESIS; }],
    ['another contract', (e: Ev[]) => { e[0].contract = 'someone-else/v1'; }],
    ['a forged release appended', (e: Ev[]) => { e.push({ ...e[0], version: 3, state: 'RELEASED', strength: null, hash: 'f'.repeat(64), prevHash: e[1].hash }); }],
    ['something that is not an entry', (e: Ev[]) => { (e as unknown[]).push('not an entry'); }],
  ])('stops every agent on %s (INTEGRITY)', (_what, tamper) => {
    const events = chain([['ENGAGED', 'global', 'HALT', T0], ['RELEASED', 'global', null, T1]]);
    tamper(events);
    const s = fold(events);
    expect([s.status, s.cause]).toEqual(['UNAVAILABLE', 'INTEGRITY']);
    for (const effect of ['READ', 'DRAFT', 'WRITE'] as const) expect(verdictFor(s, { agentId: 'agent:CLUB_MANAGER' }, effect).stopped).toBe(true);
  });
});

describe('a running process never believes a record that shrinks', () => {
  it('reads a shorter record than it has already seen as INTEGRITY: a deleted engagement does not release a stop', async () => {
    const full = chain([['ENGAGED', 'global', 'HALT', T0], ['ENGAGED', 'agent:club.tactical', 'HALT', T1]]);
    const rows = (events: Ev[]) => ({ platformAuditLog: { findMany: async () => events.map((metadata) => ({ metadata })) } });
    expect((await refreshStop(rows(full) as never)).status).toBe('KNOWN');
    const truncated = await refreshStop(rows(full.slice(0, 1)) as never);
    expect([truncated.status, truncated.cause]).toEqual(['UNAVAILABLE', 'INTEGRITY']);
    expect((await refreshStop(rows(full) as never)).status).toBe('KNOWN');
  });
});

describe('verdictFor: who is stopped, by what, for which effect', () => {
  const state = (steps: Parameters<typeof chain>[0]): StopState => fold(chain(steps));

  it('fails closed when the state cannot be confirmed', () => {
    const unknown: StopState = { ...state([]), status: 'UNAVAILABLE', cause: 'READ_FAILED' };
    for (const effect of ['READ', 'DRAFT', 'WRITE'] as const) {
      const v = verdictFor(unknown, { agentId: 'agent:CLUB_MANAGER' }, effect);
      expect([v.stopped, v.cause]).toEqual([true, 'READ_FAILED']);
      expect(v.reason).toMatch(/cannot be confirmed.*fail-closed/);
    }
  });

  it('"stop actions" refuses writes and lets reading and drafting continue; "halt" refuses everything', () => {
    const actions = state([['ENGAGED', 'global', 'ACTIONS', T0]]);
    expect(['READ', 'DRAFT', 'WRITE'].map((e) => verdictFor(actions, {}, e as 'READ').stopped)).toEqual([false, false, true]);
    const halt = state([['ENGAGED', 'global', 'HALT', T0]]);
    expect(['READ', 'DRAFT', 'WRITE'].map((e) => verdictFor(halt, {}, e as 'READ').stopped)).toEqual([true, true, true]);
  });

  it('a per-agent stop names one agent, whichever identity it runs under', () => {
    const s = state([['ENGAGED', 'agent:club.tactical', 'HALT', T0]]);
    expect(manifestIdOf('agent:TACTICAL')).toBe('club.tactical');
    expect(verdictFor(s, { agentId: 'agent:TACTICAL' }, 'READ').stopped).toBe(true);
    expect(verdictFor(s, { agentId: 'club.tactical' }, 'READ').stopped).toBe(true);
    expect(verdictFor(s, { agentId: 'agent:CLUB_MANAGER' }, 'READ').stopped).toBe(false);
    expect(verdictFor(s, {}, 'READ').stopped).toBe(false);
  });

  it('a per-loop stop names one loop and nothing outside it', () => {
    const s = state([['ENGAGED', 'loop:club.weekly-review', 'HALT', T0]]);
    expect(verdictFor(s, { agentId: 'agent:CLUB_MANAGER', loopId: 'club.weekly-review' }, 'DRAFT').stopped).toBe(true);
    expect(verdictFor(s, { agentId: 'agent:CLUB_MANAGER', loopId: 'club.other-loop' }, 'DRAFT').stopped).toBe(false);
    expect(verdictFor(s, { agentId: 'agent:CLUB_MANAGER' }, 'DRAFT').stopped).toBe(false);
  });

  it('overlapping stops add up; the widest answers, so a narrower release never lifts a wider stop', () => {
    const both = state([['ENGAGED', 'agent:club.tactical', 'HALT', T0], ['ENGAGED', 'global', 'HALT', T1]]);
    const v = verdictFor(both, { agentId: 'agent:TACTICAL' }, 'READ');
    expect([v.scope, v.reason]).toEqual(['global', 'Agents are halted by the emergency stop: reason 2']);
    const narrowerReleased = state([['ENGAGED', 'agent:club.tactical', 'HALT', T0], ['ENGAGED', 'global', 'HALT', T1], ['RELEASED', 'agent:club.tactical', null, T2]]);
    expect(verdictFor(narrowerReleased, { agentId: 'agent:TACTICAL' }, 'READ').scope).toBe('global');
    // A global "stop actions" and an agent halt: a write meets the global stop, a draft the agent's halt.
    const mixed = state([['ENGAGED', 'global', 'ACTIONS', T0], ['ENGAGED', 'agent:club.tactical', 'HALT', T1]]);
    expect(verdictFor(mixed, { agentId: 'agent:TACTICAL' }, 'WRITE').scope).toBe('global');
    expect(verdictFor(mixed, { agentId: 'agent:TACTICAL' }, 'DRAFT').scope).toBe('agent:club.tactical');
  });

  it('never resumes: work queued before a stop is released stays stopped after it; work queued after runs', () => {
    const released = state([['ENGAGED', 'global', 'HALT', T1], ['RELEASED', 'global', null, T2]]);
    const before = verdictFor(released, { agentId: 'agent:CLUB_MANAGER', createdAt: new Date(T0) }, 'DRAFT');
    expect([before.stopped, before.reason]).toEqual([true, expect.stringMatching(/never resumed/)]);
    expect(verdictFor(released, { agentId: 'agent:CLUB_MANAGER', createdAt: new Date('2026-12-16T10:15:00Z') }, 'DRAFT').stopped).toBe(false);
    // Work queued while the halt was in force, and left waiting because nothing ran it then, stays stopped too.
    const during = verdictFor(released, { agentId: 'agent:CLUB_MANAGER', createdAt: new Date('2026-12-16T10:07:00Z') }, 'DRAFT');
    expect([during.stopped, during.scope, during.reason]).toEqual([true, 'global', expect.stringMatching(/never resumed/)]);
    // A stop engaged, released and engaged again: each window covers only what was queued before its own release.
    const twice = state([['ENGAGED', 'global', 'HALT', T0], ['RELEASED', 'global', null, T1], ['ENGAGED', 'global', 'HALT', T2], ['RELEASED', 'global', null, '2026-12-16T10:20:00.000Z']]);
    expect(verdictFor(twice, { createdAt: new Date('2026-12-16T10:06:00Z') }, 'DRAFT').stopped).toBe(true);
    expect(verdictFor(twice, { createdAt: new Date('2026-12-16T10:25:00Z') }, 'DRAFT').stopped).toBe(false);
    // A released "stop actions" covers only the writes it stopped.
    const actions = state([['ENGAGED', 'global', 'ACTIONS', T1], ['RELEASED', 'global', null, T2]]);
    expect(verdictFor(actions, { createdAt: new Date(T0) }, 'DRAFT').stopped).toBe(false);
    expect(verdictFor(actions, { createdAt: new Date(T0) }, 'WRITE').stopped).toBe(true);
  });
});

describe('validateChange: every change says what, where and why', () => {
  it.each([
    [{ action: 'PAUSE', scope: 'global', reason: 'why not' }, /ENGAGE or RELEASE/],
    [{ action: 'ENGAGE', scope: 'global', strength: 'ACTIONS' }, /Say why/],
    [{ action: 'RELEASE', scope: 'global', reason: 'ok' }, /Say why/],
    [{ action: 'ENGAGE', scope: 'global', strength: 'SOFT', reason: 'a reason' }, /ACTIONS .* or HALT/],
    [{ action: 'ENGAGE', scope: 'agent:club.no-such-agent', strength: 'HALT', reason: 'a reason' }, /./],
    [{ action: 'ENGAGE', scope: 'loop:Not A Loop', strength: 'HALT', reason: 'a reason' }, /./],
    [{ action: 'ENGAGE', scope: 'global', strength: 'HALT', reason: 'x'.repeat(501) }, /500/],
  ])('refuses %j', (body, message) => {
    expect(() => validateChange(body)).toThrow(message);
  });

  it('accepts a release with a reason and an engage with a strength', () => {
    expect(validateChange({ action: 'release', scope: 'global', reason: 'review complete' })).toEqual({ action: 'RELEASE', scope: 'global', reason: 'review complete' });
    expect(validateChange({ action: 'ENGAGE', scope: 'agent:club.tactical', strength: 'halt', reason: 'under review' }))
      .toEqual({ action: 'ENGAGE', scope: 'agent:club.tactical', strength: 'HALT', reason: 'under review' });
  });
});

describe('fail-closed in production: a process that never started the stop runs no agent', () => {
  const saved = process.env.FAMILISTA_ENV;
  afterEach(() => { if (saved === undefined) delete process.env.FAMILISTA_ENV; else process.env.FAMILISTA_ENV = saved; });

  it('answers UNAVAILABLE (NOT_STARTED), and authorizeTool refuses even a read', () => {
    process.env.FAMILISTA_ENV = 'PRODUCTION';
    expect([currentStopState().status, currentStopState().cause]).toEqual(['UNAVAILABLE', 'NOT_STARTED']);
    const d = authorizeTool(agentIdentity('CLUB_MANAGER', 'club-1'), 'createReport', 'PRODUCTION');
    expect([d.allowed, d.reason]).toEqual([false, expect.stringMatching(/cannot be confirmed.*fail-closed/)]);
  });

  it('outside production, unstarted, it adds nothing to the in-memory switch the Lab and tests use', () => {
    process.env.FAMILISTA_ENV = 'PREVIEW';
    expect(currentStopState().status).toBe('KNOWN');
    expect(authorizeTool(agentIdentity('CLUB_MANAGER', 'club-1'), 'createReport', 'PREVIEW').allowed).toBe(true);
  });
});

describe('protected actions: merging, deploying, authorising spend and changing permissions are never an agent\'s', () => {
  const ENVIRONMENTS = ['PRODUCTION', 'PREVIEW', 'LAB'] as const;
  const PERMANENT = [...PROTECTED_PLATFORM_ACTIONS, 'changeGlobalPermissions'];

  it('each is a registered PROTECTED tool', () => {
    expect([...PROTECTED_PLATFORM_ACTIONS].sort()).toEqual(['authorizeSpend', 'changeAgentPermissions', 'deployRelease', 'mergePullRequest']);
    for (const key of PERMANENT) expect([key, tool(key)?.effect]).toEqual([key, 'PROTECTED']);
  });

  it('is refused to an agent that holds it, at the highest autonomy, in every environment, with no approval offered', () => {
    for (const env of ENVIRONMENTS) {
      for (const key of PERMANENT) {
        const forged: AgentIdentity = {
          agentId: 'agent:FORGED', type: 'FORGED', name: 'Forged', status: 'ACTIVE', environment: env,
          scope: { clubId: 'club-1' }, tools: [key], autonomy: AutonomyLevel.PROTECTED, ownerUserId: null,
        };
        const d = authorizeTool(forged, key, env);
        expect([env, key, d.allowed, d.requiresApproval]).toEqual([env, key, false, false]);
        expect(d.reason).toMatch(/protected: a person does this, or nobody does/);
      }
    }
  });

  it('no agent in either registry holds one, and no runtime agent profile does', () => {
    for (const reg of [platformAgentRegistry(), runtimeAgentRegistry()]) {
      for (const m of reg.list()) for (const key of PERMANENT) expect([m.id, m.tools.includes(key)]).toEqual([m.id, false]);
    }
    for (const [agent, profile] of Object.entries(AGENT_PROFILES)) for (const key of PERMANENT) expect([agent, profile!.tools.includes(key)]).toEqual([agent, false]);
  });

  it('starting a payment, the one spending tool an agent profile lists, always waits for a person\'s approval', () => {
    // The agent may propose it; a person authorises it (the approval gate, which refuses self-approval), and
    // authorising spend is itself the PROTECTED tool above.
    for (const agent of Object.keys(AGENT_PROFILES)) {
      const d = authorizeTool(agentIdentity(agent as never, 'club-1'), 'initiatePayment', 'PREVIEW');
      expect([agent, d.allowed && !d.requiresApproval]).toEqual([agent, false]);
    }
  });
});

describe('what a guarded write announces goes out only once it is committed', () => {
  it('outside a transaction, an announcement goes out at once, as before', () => {
    const seen: string[] = [];
    afterCommit(() => seen.push('now'));
    expect(seen).toEqual(['now']);
  });

  it('inside one, it waits for the commit, and keeps its order', async () => {
    const seen: string[] = [];
    const result = await withAfterCommit(async () => {
      afterCommit(() => seen.push('first'));
      await Promise.resolve();
      afterCommit(() => seen.push('second'));
      expect(seen).toEqual([]);
      return 'committed';
    });
    expect([result, seen]).toEqual(['committed', ['first', 'second']]);
  });

  it('a transaction that does not commit announces nothing (a rollback, or a stop refusing the write)', async () => {
    const seen: string[] = [];
    await expect(withAfterCommit(async () => {
      afterCommit(() => seen.push('never'));
      throw new Error('rolled back');
    })).rejects.toThrow('rolled back');
    expect(seen).toEqual([]);
  });

  it('a failed announcement does not undo the commit, and the rest still go out', async () => {
    const seen: string[] = [];
    const result = await withAfterCommit(async () => {
      afterCommit(() => { throw new Error('subscriber down'); });
      afterCommit(() => seen.push('still'));
      return 1;
    });
    expect([result, seen]).toEqual([1, ['still']]);
  });
});
