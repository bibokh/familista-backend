/**
 * The AI Agents Office, milestone 2 (slice A): read-only platform tools; milestone 3 adds three delivery tools.
 *
 * The eight tools as the one tool registry declares them, who holds them (least privilege), the reads the
 * loop declares per kind of objective and the validation that refuses a wrong one, the readers on the
 * platform's real generated evidence, and what the agents make of a reading: findings, follow-up work,
 * Quality Assurance's checks for each kind, and the provenance check that traces every cited reading back
 * to its record. Negative controls throughout. The readers on real PostgreSQL, the refusals (a tool not
 * held, a write tool, a HALT, outside the Lab) and the whole run: tests/agents-office.integration.test.ts.
 */
import { OFFICE_AGENT_MANIFESTS, officeAgentRegistry } from '../src/platform/office/organisation';
import { OBJECTIVE_KINDS, OFFICE_READS, OFFICE_STEPS, officeReadIssues, readsFor } from '../src/platform/office/loop';
import { factsOn, runOperation, withReading, type Objective, type PlatformFacts, type StepOutputs } from '../src/platform/office/operations';
import { OFFICE_READ_TOOLS, readTool, readingOf, type PostureReading, type RuntimeReading, type LoopRunsReading } from '../src/platform/office/tools';
import { AutonomyLevel, tool } from '../src/platform/intelligence/agents';
import { postureEvidence } from '../src/cyber-defense/control-plane/posture-source';
import { SYSTEM_MODULES } from '../src/platform/system-modules';
import type { CiReading, DeploymentReading, GitHubWorkReading } from '../src/platform/office/delivery';

// No database: the readers that need one are exercised on real PostgreSQL in the integration suite.
jest.mock('../src/config/database', () => ({ prisma: new Proxy({}, { get: () => { throw new Error('no database in this suite'); } }) }));

const OBJ = (kind: Objective['kind']): Objective => ({
  title: 'Assess the platform for the next release', description: 'Review what the platform reports about itself before a release.',
  priority: 'HIGH', deadline: '2027-03-11', kind,
  successCriteria: ['0 absent security controls', '0 failed agent jobs in 24 hours'], constraints: [],
});
const CLEAN_POSTURE: PostureReading = {
  generatedAt: '2027-01-01T00:00:00.000Z', controls: { total: 10, present: 10, partial: 0, absent: 0 }, gaps: [],
  tenancy: { idParameters: 50, guarded: 45, exempt: 5, unguarded: 0 }, handlers: 300, publicHandlers: 20,
};
const CLEAN_RUNTIME: RuntimeReading = {
  windowHours: 24, killSwitch: false, queue: { state: 'CLEAR', pending: 0, running: 0, stalled: 0 },
  totals: { queued: 12, succeeded: 12, failed: 0, cancelled: 0, inFlight: 0, approvalsPending: 0 },
  failures: { registry: 0, authorization: 0, approval: 0, stalled: 0, execution: 0 },
};
const CLEAN_RUNS: LoopRunsReading = { windowDays: 7, runs: 3, byState: { SUCCEEDED: 3 }, endedBadly: 0, pendingDecisions: 0, expiredUndecided: 0, oldestPendingDays: null };
const HEAD = 'a'.repeat(40);
const CLEAN_GITHUB: GitHubWorkReading = { repository: 'bibokh/familista-backend', pulls: [], issues: [], pageSize: { pulls: 10, issues: 10 }, morePulls: false, moreIssues: false, requests: 2 };
const CLEAN_CI: CiReading = { branch: 'main', commit: HEAD, checks: [{ name: 'validate', status: 'completed', conclusion: 'success', app: 'github-actions' }],
  summary: { total: 1, passed: 1, failed: 0, pending: 0, waiting: 0, skipped: 0 }, failures: [], unexplained: 0, requests: 2 };
const CLEAN_DEPLOY: DeploymentReading = { workflow: 'deploy.yml',
  lastRun: { state: 'READ', value: { status: 'completed', conclusion: 'success', commit: HEAD, event: 'workflow_run', startedAt: '2027-01-09T10:00:00Z', updatedAt: '2027-01-09T10:05:00Z' } },
  mainCommit: { state: 'READ', value: HEAD }, deployedIsMainHead: true,
  health: { state: 'READ', value: { status: 200, ok: true, env: 'production', uptimeSec: 3600, ms: 120 } }, runningCommit: { state: 'NOT_PUBLISHED' }, requests: 3 };

/** Runs the loop's steps the way the runner does: each step's reads recorded (as events 1, 2, …) before it runs. */
function run(o: Objective, readers: Partial<Record<string, unknown | null>>): { out: Required<StepOutputs>; facts: PlatformFacts } {
  let f = factsOn('2027-01-10');
  let seq = 1; // run.started
  const out: StepOutputs = {};
  for (const step of OFFICE_STEPS) {
    for (const t of readsFor(o.kind ?? 'GENERAL', step)) {
      const value = Object.prototype.hasOwnProperty.call(readers, t) ? readers[t] : null;
      seq += 1;
      f = withReading(f, readingOf(t, value as never, value === null ? 'UNREADABLE' : null), seq);
    }
    seq += 1;
    (out as Record<string, unknown>)[step] = runOperation(step, o, f, out);
  }
  return { out: out as Required<StepOutputs>, facts: f };
}
const ALL_CLEAN = {
  readModuleCatalogue: SYSTEM_MODULES.map((m) => ({ key: m.key, label: m.label, group: m.group, readiness: m.readiness, backing: m.backing })),
  readCommercialPlans: [{ key: 'club-pro', audience: 'CLUB', name: 'Club Pro', features: ['analytics'], priced: true }],
  readSecurityPosture: CLEAN_POSTURE, readAgentRuntime: CLEAN_RUNTIME, readLoopRuns: CLEAN_RUNS,
  readGitHubWork: CLEAN_GITHUB, readCiResults: CLEAN_CI, readDeployment: CLEAN_DEPLOY,
};
const failed = (out: Required<StepOutputs>) => out.review.checks.filter((c) => !c.ok).map((c) => `${c.code}:${c.severity}`).sort();

describe('the office\'s read-only tools', () => {
  it('are thirteen READ tools in the one registry: lowest autonomy, INTERNAL data, nothing that writes', () => {
    expect(OFFICE_READ_TOOLS).toHaveLength(13);
    for (const key of OFFICE_READ_TOOLS) {
      expect(tool(key)).toMatchObject({ key, effect: 'READ', minAutonomy: AutonomyLevel.OBSERVE, classification: 'INTERNAL' });
    }
  });

  it('are held only by the agent whose work needs them, and no office agent holds a tool that writes', () => {
    const held = Object.fromEntries(officeAgentRegistry().list().map((a) => [a.id, a.tools]));
    expect(held).toEqual({
      'platform.office-executive': ['createReport'],
      'platform.office-project': ['createReport', 'readLoopRuns', 'readGitHubWork', 'readWorkItem', 'readApprovedBrief', 'readImplementation'],
      'platform.office-engineering': ['createReport', 'readModuleCatalogue', 'readSecurityPosture', 'readAgentRuntime', 'readCiResults', 'readDeployment', 'readCodebaseMap'],
      'platform.office-quality': ['createReport', 'readDispatchResult'],
      'platform.office-business': ['createReport', 'readCommercialPlans'],
      // These do recorded work as Claude Code agents: on the server they hold no tool that reads.
      ...Object.fromEntries(['security', 'design', 'architect', 'frontend', 'mobile', 'ml', 'embedded'].map((a) => [`platform.office-${a}`, ['createReport']])),
    });
    for (const m of OFFICE_AGENT_MANIFESTS) for (const t of m.tools) expect(['READ', 'DRAFT']).toContain(tool(t)?.effect);
    // Every tool an agent holds is one it reads with for some kind of objective: nothing granted and never used.
    // One is read on the Owner's request instead of in a step: a check run's result, by Quality Assurance alone.
    const used = new Set([...OBJECTIVE_KINDS.flatMap((k) => Object.values(OFFICE_READS[k]).flat()), 'readDispatchResult' as const, 'readImplementation' as const]);
    for (const asked of ['readDispatchResult', 'readImplementation']) expect(OBJECTIVE_KINDS.some((k) => Object.values(OFFICE_READS[k]).flat().includes(asked as never))).toBe(false);
    for (const m of OFFICE_AGENT_MANIFESTS) for (const t of m.tools.slice(1)) expect(used.has(t as never)).toBe(true);
  });

  it('are declared per kind of objective, and a read that is not held, not READ or not registered does not validate', () => {
    expect(officeReadIssues()).toEqual([]);
    const withRead = (step: string, key: string) => ({ ...OFFICE_READS, GENERAL: { ...OFFICE_READS.GENERAL, [step]: [key] } }) as never;
    expect(officeReadIssues(withRead('commercial', 'readSecurityPosture')).join()).toMatch(/does not hold "readSecurityPosture"/);
    expect(officeReadIssues(withRead('engineering', 'sendNotification')).join()).toMatch(/"sendNotification" is WRITE, not READ/);
    expect(officeReadIssues(withRead('engineering', 'readEverything')).join()).toMatch(/no tool is registered as "readEverything"/);
    expect(officeReadIssues(withRead('review', 'readSecurityPosture')).join()).toMatch(/does not hold/);
  });

  it('read the platform\'s real evidence: the generated security manifest and the module catalogue, digested stably', async () => {
    const db = {} as never;
    const posture = await readTool(db, 'readSecurityPosture');
    const loaded = postureEvidence();
    expect(loaded.state).toBe('READY');
    if (loaded.state !== 'READY') return;
    const p = posture.value as PostureReading;
    expect(posture).toMatchObject({ tool: 'readSecurityPosture', available: true, reason: null, source: 'cyber-defense/generated/security-manifest.json' });
    expect(p.generatedAt).toBe(loaded.value.generatedAt);
    expect(p.controls).toEqual({
      total: loaded.value.controls.length,
      present: loaded.value.controls.filter((c) => c.status === 'PRESENT').length,
      partial: loaded.value.controls.filter((c) => c.status === 'PARTIAL').length,
      absent: loaded.value.controls.filter((c) => c.status === 'ABSENT').length,
    });
    expect(p.gaps.map((g) => g.id).sort()).toEqual(loaded.value.controls.filter((c) => c.status !== 'PRESENT').map((c) => c.id).sort());
    expect(p.tenancy).toEqual(loaded.value.api.tenancy);
    // Control ids and totals only: no file path of the evidence, no note, no secret name leaves the reader.
    expect(JSON.stringify(p)).not.toMatch(/evidence|"note"|secretNamed/);
    expect((await readTool(db, 'readSecurityPosture')).digest).toBe(posture.digest);

    const modules = await readTool(db, 'readModuleCatalogue');
    expect(modules.value).toHaveLength(SYSTEM_MODULES.length);
    expect(modules.available).toBe(true);
  });

  it('refuse a key that is not an office read tool, whatever authorised it', async () => {
    await expect(readTool({} as never, 'sendNotification')).rejects.toThrow(/not an office read tool/);
    await expect(readTool({} as never, 'getPlayers')).rejects.toThrow(/not an office read tool/);
    await expect(readTool({} as never, 'deleteData')).rejects.toThrow(/not an office read tool/);
  });

  it('say a reading is unavailable rather than answer zero', async () => {
    const r = await readTool({} as never, 'readCommercialPlans'); // the database this suite does not have
    expect(r).toMatchObject({ available: false, reason: 'UNREADABLE', value: null });
  });
});

describe('what the agents make of a reading', () => {
  it('a release readiness review on a clean platform passes, and every reading is cited and traced', () => {
    const { out, facts } = run(OBJ('RELEASE_READINESS'), ALL_CLEAN);
    expect(facts.readings.map((r) => r.tool)).toEqual(['readLoopRuns', 'readGitHubWork', 'readModuleCatalogue', 'readSecurityPosture', 'readAgentRuntime',
      'readCiResults', 'readDeployment', 'readCommercialPlans']);
    expect(failed(out)).toEqual([]);
    expect(out.review.verdict).toBe('PASS');
    expect(out.report.recommendation).toBe('APPROVE');
    expect(out.review.checks.find((c) => c.code === 'EVERY_READING_TRACED')).toMatchObject({ ok: true, params: { cited: 8, recorded: 8, untraced: [], uncited: [] } });
    expect(out.engineering.findings).toEqual(expect.arrayContaining([
      { code: 'SECURITY_CONTROLS', present: 10, total: 10, partial: 0, absent: 0 },
      { code: 'TENANCY_ALL_GUARDED', guarded: 45, exempt: 5 },
      { code: 'AGENT_JOBS', queued: 12, succeeded: 12, failed: 0, hours: 24 },
    ]));
  });

  it('a release readiness review fails on an absent control or an unguarded id, and proposes the work that closes each', () => {
    const posture: PostureReading = { ...CLEAN_POSTURE, controls: { total: 10, present: 8, partial: 1, absent: 1 },
      gaps: [{ id: 'refresh-token-rotation', status: 'ABSENT' }, { id: 'mfa-required', status: 'PARTIAL' }],
      tenancy: { ...CLEAN_POSTURE.tenancy, unguarded: 2 } };
    const { out } = run(OBJ('RELEASE_READINESS'), { ...ALL_CLEAN, readSecurityPosture: posture });
    expect(failed(out)).toEqual(['NO_ABSENT_SECURITY_CONTROL:BLOCKING', 'NO_PARTIAL_SECURITY_CONTROL:WARNING', 'TENANCY_GUARDED:BLOCKING']);
    expect(out.review.verdict).toBe('FAIL');
    expect(out.report.recommendation).toBe('REVISE');
    expect(out.engineering.workItems.filter((w) => w.control || w.code === 'GUARD_TENANCY').map((w) => [w.code, w.control ?? null])).toEqual([
      ['CLOSE_SECURITY_GAP', 'refresh-token-rotation'], ['COMPLETE_SECURITY_CONTROL', 'mfa-required'], ['GUARD_TENANCY', null],
    ]);
    // The report carries the follow-up work to the Owner; nothing is carried out.
    expect(out.report.followUps.map((f) => f.code)).toEqual(expect.arrayContaining(['CLOSE_SECURITY_GAP', 'GUARD_TENANCY']));
    expect(out.report.limitations).toEqual([{ code: 'NOTHING_EXECUTED' }]);
  });

  it('an agent health review fails on failed or stalled jobs and warns on a kill switch or badly ended runs', () => {
    const runtime: RuntimeReading = { ...CLEAN_RUNTIME, killSwitch: true, queue: { ...CLEAN_RUNTIME.queue!, stalled: 2 },
      totals: { ...CLEAN_RUNTIME.totals!, failed: 3 } };
    const { out } = run(OBJ('AGENT_HEALTH'), { ...ALL_CLEAN, readAgentRuntime: runtime, readLoopRuns: { ...CLEAN_RUNS, endedBadly: 1, byState: { SUCCEEDED: 2, STOPPED: 1 } } });
    expect(failed(out)).toEqual(['AGENT_JOBS_NOT_FAILING:BLOCKING', 'AGENT_QUEUE_NOT_STALLED:BLOCKING', 'KILL_SWITCH_RELEASED:WARNING', 'LOOP_RUNS_ENDED_CLEANLY:WARNING']);
    expect(out.engineering.workItems.map((w) => w.code)).toEqual(expect.arrayContaining(['INVESTIGATE_AGENT_FAILURES', 'CLEAR_STALLED_JOBS']));
    expect(out.organise.findings).toEqual(expect.arrayContaining([{ code: 'RUNS_ENDED_BADLY', count: 1, days: 7 }]));
    // The same runtime under an agent health review that is clean passes: the failures, not the kind, failed it.
    expect(run(OBJ('AGENT_HEALTH'), ALL_CLEAN).out.review.verdict).toBe('PASS');
  });

  it('a review with no reading gives no verdict but FAIL; a general objective only notes what could not be read', () => {
    const { out } = run(OBJ('RELEASE_READINESS'), { ...ALL_CLEAN, readSecurityPosture: null });
    expect(out.review.checks.find((c) => c.code === 'READINGS_AVAILABLE')).toMatchObject({ ok: false, severity: 'BLOCKING', params: { tools: ['readSecurityPosture'] } });
    expect(out.review.verdict).toBe('FAIL');
    expect(out.engineering.findings).toEqual(expect.arrayContaining([{ code: 'READING_UNAVAILABLE', tool: 'readSecurityPosture' }]));
    const general = run(OBJ('GENERAL'), { ...ALL_CLEAN, readCommercialPlans: null }).out;
    expect(general.review.checks.find((c) => c.code === 'READINGS_AVAILABLE')).toBeUndefined();
    expect(general.review.checks.find((c) => c.code === 'COMMERCIAL_EVIDENCE_READ')).toMatchObject({ ok: false, severity: 'WARNING' });
    // A general objective reads only what it needs: no security posture, no agent runtime.
    expect(run(OBJ('GENERAL'), ALL_CLEAN).facts.readings.map((r) => r.tool)).toEqual(['readLoopRuns', 'readModuleCatalogue', 'readCommercialPlans']);
  });

  it('the Project Manager reports the decisions already waiting on the Owner', () => {
    const { out } = run(OBJ('GENERAL'), { ...ALL_CLEAN, readLoopRuns: { ...CLEAN_RUNS, pendingDecisions: 2, oldestPendingDays: 3, expiredUndecided: 1 } });
    expect(out.organise.findings).toEqual([{ code: 'DECISIONS_WAITING', count: 2, days: 3 }, { code: 'DECISIONS_EXPIRED', count: 1 }]);
    expect(run(OBJ('GENERAL'), ALL_CLEAN).out.organise.findings).toEqual([{ code: 'NO_DECISION_WAITING' }]);
  });

  it('Quality Assurance fails a citation that does not match its record, and a reading nobody cited (negative controls)', () => {
    const o = OBJ('RELEASE_READINESS');
    const { out, facts } = run(o, ALL_CLEAN);
    const tampered: StepOutputs = JSON.parse(JSON.stringify(out));
    const c = tampered.engineering!.evidence.find((e) => e.code === 'TOOL_READING' && e.tool === 'readSecurityPosture')!;
    c.digest = '0'.repeat(64);
    const r1 = runOperation('review', o, facts, tampered) as Required<StepOutputs>['review'];
    expect(r1.checks.find((x) => x.code === 'EVERY_READING_TRACED')).toMatchObject({ ok: false, severity: 'BLOCKING', params: { untraced: [c.seq] } });
    expect(r1.verdict).toBe('FAIL');
    const extra = withReading(facts, readingOf('readLoopRuns', CLEAN_RUNS), 99);
    const r2 = runOperation('review', o, extra, out) as Required<StepOutputs>['review'];
    expect(r2.checks.find((x) => x.code === 'EVERY_READING_TRACED')).toMatchObject({ ok: false, params: { uncited: [99] } });
  });

  it('is deterministic: the same objective and readings give the same deliverables', () => {
    expect(JSON.stringify(run(OBJ('RELEASE_READINESS'), ALL_CLEAN).out)).toBe(JSON.stringify(run(OBJ('RELEASE_READINESS'), ALL_CLEAN).out));
  });
});
