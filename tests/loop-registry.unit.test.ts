/**
 * FLEAO L2 — the familista.loop/v1 contract and the Loop Registry
 * (docs/fleao/ROADMAP.md L2, acceptance criteria 1 and 8; ARCHITECTURE §3, §4.1).
 *
 * Every refusal is shown against a manifest that is otherwise valid, and that
 * manifest is first shown to pass (the negative control), so each test proves
 * one rule and nothing else: the mutation alone produces exactly the code named.
 */
import * as fs from 'fs';
import * as path from 'path';
import { AutonomyLevel, PROTECTED_PLATFORM_ACTIONS, TOOLS } from '../src/platform/intelligence/agents';
import type { AgentManifest } from '../src/platform/agents/manifest';
import { AgentRegistry } from '../src/platform/agents/registry';
import { runtimeAgentRegistry, RUNTIME_AGENT_MANIFESTS } from '../src/platform/agents/catalog';
import {
  BUDGET_LEVELS, LOOP_CONTRACT, LOOP_LIMITS, LOOP_OPERATION_KEY, LoopManifestError, stepOrder, validateLoopManifest,
  type LoopIssueCode, type LoopManifest,
} from '../src/platform/loops/manifest';
import { LoopRegistry } from '../src/platform/loops/registry';
import { OPERATION_KEY } from '../lab/orchestrator/contracts';
import { labExecutionOperations } from '../lab/orchestrator/operations';

const ROOT = path.resolve(__dirname, '..');

/** Two LAB probe agents beside the runtime ones: a club agent below APPROVE, and a platform agent. */
const PROBES: AgentManifest[] = [
  {
    id: 'club.loop-probe', version: '1.0.0', title: 'Loop probe', purpose: 'A LAB agent with a PREPARE ceiling, for loop validation tests.',
    domain: 'CLUB_OPERATIONS', scope: 'CLUB', lifecycle: 'LAB', autonomyCeiling: AutonomyLevel.PREPARE,
    tools: ['getClub', 'createReport'], data: { reads: ['PUBLIC', 'INTERNAL'], writes: ['INTERNAL'] }, outputs: [], supervisor: 'CLUB_ADMIN',
  },
  {
    id: 'platform.loop-probe', version: '1.0.0', title: 'Platform loop probe', purpose: 'A LAB platform agent, for loop validation tests.',
    domain: 'PLATFORM_OPERATIONS', scope: 'PLATFORM', lifecycle: 'LAB', autonomyCeiling: AutonomyLevel.PREPARE,
    tools: ['createReport'], data: { reads: ['PUBLIC', 'INTERNAL'], writes: ['INTERNAL'] }, outputs: [], supervisor: 'PLATFORM_OWNER',
  },
];

/** A fresh registry of the runtime manifests (runtimeAgentRegistry() is the process's shared one: never add to it). */
function agents(extra: AgentManifest[] = PROBES): AgentRegistry {
  const r = new AgentRegistry();
  for (const m of [...RUNTIME_AGENT_MANIFESTS, ...extra]) r.register(m);
  return r;
}

/** A valid club loop over the agents the platform runs: the LAB's matchday workflow, with the notice gated. */
const clubLoop = (): LoopManifest => ({
  contract: LOOP_CONTRACT,
  id: 'club.matchday-brief',
  version: '0.1.0',
  title: 'Matchday brief',
  purpose: 'Profile the opponent, draft the session and brief the staff; the staff notice waits for the head coach.',
  scope: 'CLUB',
  domain: 'MULTI_AGENT_ORCHESTRATION',
  objective: { metric: 'brief.accepted', target: '== true', evaluator: 'HUMAN' },
  steps: [
    { id: 'opponent', agent: 'club.tactical', tool: 'analyzeOpponent', operation: 'tactics.opponent-profile@1', dependsOn: [] },
    { id: 'session', agent: 'club.training', tool: 'createTrainingDraft', operation: 'training.session-draft@1', dependsOn: ['opponent'] },
    { id: 'briefing', agent: 'club.club-manager', tool: 'createReport', operation: 'operations.match-briefing@1', dependsOn: ['opponent', 'session'] },
    { id: 'notice', agent: 'club.club-manager', tool: 'sendNotification', operation: 'operations.staff-notice@1', dependsOn: ['briefing'] },
  ],
  budgets: { maxIterations: 3, maxRetriesPerStep: 2, maxTokens: 50_000, maxEur: 0, maxWallClockMs: 600_000 },
  termination: { sameFailureTwice: 'STOP_AND_ESCALATE', onBudgetExhausted: 'STOP_AND_ESCALATE' },
  gates: [{ step: 'notice', approvers: ['HEAD_COACH'] }],
  dataClasses: { reads: ['PUBLIC', 'INTERNAL'], writes: ['INTERNAL'] },
  supervisor: 'HEAD_COACH',
  lifecycle: 'LAB',
});

/** A valid platform loop: one draft step by a platform agent, answered for by the Owner. */
const platformLoop = (): LoopManifest => ({
  ...clubLoop(),
  id: 'platform.quality-watch',
  title: 'Quality watch',
  purpose: 'A report on the audit ratchets for the Owner to read; nothing commits.',
  scope: 'PLATFORM',
  domain: 'QUALITY_ASSURANCE',
  objective: { metric: 'report.delivered', target: '== true', evaluator: 'HUMAN' },
  steps: [{ id: 'report', agent: 'platform.loop-probe', tool: 'createReport', operation: 'operations.match-briefing@1', dependsOn: [] }],
  gates: [],
  supervisor: 'PLATFORM_OWNER',
});

const codes = (m: LoopManifest, r = agents()): LoopIssueCode[] => [...new Set(validateLoopManifest(m, r).map((i) => i.code))].sort();
/** A fixture with one change. The change is untyped on purpose: it writes what the contract's types forbid. */
const mutate = (base: () => LoopManifest, change: (m: any) => void): LoopManifest => {
  const m = base();
  change(m);
  return m;
};

describe('the familista.loop/v1 contract (negative controls)', () => {
  it('the club and platform fixtures are valid loops, so every refusal below is caused by its mutation alone', () => {
    expect(validateLoopManifest(clubLoop(), agents())).toEqual([]);
    expect(validateLoopManifest(platformLoop(), agents())).toEqual([]);
  });

  it('the fixtures route to real LAB operations, with the tool each operation exercises', () => {
    const ops = labExecutionOperations();
    for (const s of [...clubLoop().steps, ...platformLoop().steps]) expect([s.operation, ops.get(s.operation)?.tool]).toEqual([s.operation, s.tool]);
  });

  it('the operation key is the LAB\'s own pattern (src/ cannot import lab/, so a test keeps the two equal)', () => {
    expect(LOOP_OPERATION_KEY.source).toBe(OPERATION_KEY.source);
    expect(LOOP_OPERATION_KEY.flags).toBe(OPERATION_KEY.flags);
  });
});

describe('AC1 · validation refuses each of these with a stable code', () => {
  it('a missing budget → BUDGET_MISSING, for each of the five levels, and for no budgets at all', () => {
    for (const level of BUDGET_LEVELS) {
      expect([level, codes(mutate(clubLoop, (m) => { delete m.budgets[level]; }))]).toEqual([level, ['BUDGET_MISSING']]);
    }
    const none = mutate(clubLoop, (m) => { delete m.budgets; });
    expect(codes(none)).toEqual(['BUDGET_MISSING']);
    expect(validateLoopManifest(none, agents()).filter((i) => i.code === 'BUDGET_MISSING')).toHaveLength(BUDGET_LEVELS.length);
  });

  it('a cyclic step graph → STEP_GRAPH_CYCLE, for a long cycle and a step that depends on itself', () => {
    expect(codes(mutate(clubLoop, (m) => { m.steps[0].dependsOn = ['notice']; }))).toEqual(['STEP_GRAPH_CYCLE']);
    expect(codes(mutate(clubLoop, (m) => { m.steps[1].dependsOn = ['session']; }))).toEqual(['STEP_GRAPH_CYCLE']);
  });

  it('an unknown agent → STEP_AGENT_UNKNOWN', () => {
    expect(codes(mutate(clubLoop, (m) => { m.steps[0].agent = 'club.nobody'; }))).toEqual(['STEP_AGENT_UNKNOWN']);
  });

  it('a tool above the agent\'s ceiling → STEP_TOOL_ABOVE_CEILING', () => {
    // The notice step is gated, so moving it to the PREPARE agent changes only the ceiling.
    const m = mutate(clubLoop, (x) => { x.steps[3].agent = 'club.loop-probe'; });
    expect(codes(m)).toEqual(['STEP_TOOL_ABOVE_CEILING']);
    expect(validateLoopManifest(m, agents())[0].message).toMatch(/needs ACT, above "club\.loop-probe"'s ceiling PREPARE/);
  });

  it('any PROTECTED tool → STEP_TOOL_PROTECTED, for every protected tool the registry holds', () => {
    const protectedTools = TOOLS.filter((t) => t.effect === 'PROTECTED').map((t) => t.key);
    expect(protectedTools).toEqual(expect.arrayContaining([...PROTECTED_PLATFORM_ACTIONS]));
    for (const key of protectedTools) {
      expect([key, codes(mutate(clubLoop, (m) => { m.steps[3].tool = key; }))]).toEqual([key, ['STEP_TOOL_PROTECTED']]);
    }
  });

  it('an objective with no evaluator → OBJECTIVE_NO_EVALUATOR, whether absent, null or empty', () => {
    expect(codes(mutate(clubLoop, (m) => { delete m.objective.evaluator; }))).toEqual(['OBJECTIVE_NO_EVALUATOR']);
    expect(codes(mutate(clubLoop, (m) => { m.objective.evaluator = null; }))).toEqual(['OBJECTIVE_NO_EVALUATOR']);
    expect(codes(mutate(clubLoop, (m) => { m.objective.evaluator = ''; }))).toEqual(['OBJECTIVE_NO_EVALUATOR']);
    expect(codes(mutate(clubLoop, (m) => { m.objective.evaluator = 'VIBES'; }))).toEqual(['OBJECTIVE_EVALUATOR_UNKNOWN']);
  });
});

describe('governance written into the contract', () => {
  const cases: Array<[string, () => LoopManifest, LoopIssueCode[]]> = [
    ['RUNNING is refused until L1.1 and L8 (the L1.1 safety gate)', () => mutate(clubLoop, (m) => { m.lifecycle = 'RUNNING'; }), ['LIFECYCLE_RUNNING_NOT_ENABLED']],
    ['any euro budget is refused until the Owner approves one (D4)', () => mutate(clubLoop, (m) => { m.budgets.maxEur = 1; }), ['BUDGET_SPEND_UNAPPROVED']],
    ['more than two retries per step', () => mutate(clubLoop, (m) => { m.budgets.maxRetriesPerStep = 3; }), ['BUDGET_ABOVE_LIMIT']],
    ['a budget above the contract\'s bound', () => mutate(clubLoop, (m) => { m.budgets.maxWallClockMs = LOOP_LIMITS.budgets.maxWallClockMs.max + 1; }), ['BUDGET_ABOVE_LIMIT']],
    ['a zero iteration budget', () => mutate(clubLoop, (m) => { m.budgets.maxIterations = 0; }), ['BUDGET_INVALID']],
    ['a fractional budget', () => mutate(clubLoop, (m) => { m.budgets.maxTokens = 1.5; }), ['BUDGET_INVALID']],
    ['an infinite budget', () => mutate(clubLoop, (m) => { m.budgets.maxTokens = Infinity; }), ['BUDGET_INVALID']],
    ['a termination rule other than stop and escalate', () => mutate(clubLoop, (m) => { m.termination.sameFailureTwice = 'RETRY'; }), ['TERMINATION_POLICY']],
    ['an effectful step without a gate', () => mutate(clubLoop, (m) => { m.gates = []; }), ['STEP_EFFECT_UNGATED']],
    ['a gate that names no approver role', () => mutate(clubLoop, (m) => { m.gates[0].approvers = []; }), ['GATE_NO_APPROVER']],
    ['a gate on a step that does not exist', () => mutate(clubLoop, (m) => { m.gates.push({ step: 'ghost', approvers: ['HEAD_COACH'] }); }), ['GATE_STEP_UNKNOWN']],
    ['two gates on one step', () => mutate(clubLoop, (m) => { m.gates.push({ step: 'notice', approvers: ['CLUB_ADMIN'] }); }), ['GATE_DUPLICATE']],
    ['a club loop approved by the Platform Owner role', () => mutate(clubLoop, (m) => { m.gates[0].approvers = ['PLATFORM_OWNER']; }), ['GATE_APPROVER_NOT_ALLOWED']],
    ['a club loop approved by a role that is not an approver', () => mutate(clubLoop, (m) => { m.gates[0].approvers = ['PLAYER']; }), ['GATE_APPROVER_NOT_ALLOWED']],
    ['a platform loop approved by a club role', () => mutate(platformLoop, (m) => { m.gates = [{ step: 'report', approvers: ['CLUB_ADMIN'] }]; }), ['GATE_APPROVER_NOT_ALLOWED']],
    ['a tool the agent does not hold', () => mutate(clubLoop, (m) => { m.steps[3].tool = 'changeTacticsLive'; }), ['STEP_TOOL_NOT_HELD']],
    ['a tool that does not exist', () => mutate(clubLoop, (m) => { m.steps[0].tool = 'readMinds'; }), ['STEP_TOOL_UNKNOWN']],
    ['a club agent in a platform loop', () => mutate(platformLoop, (m) => { m.steps[0].agent = 'club.loop-probe'; }), ['STEP_AGENT_SCOPE']],
    ['an agent above the domain\'s ceiling (ARCHITECTURE §6)', () => mutate(clubLoop, (m) => { m.domain = 'LOOP_ENGINEERING'; }), ['STEP_AGENT_ABOVE_DOMAIN_CEILING']],
    ['steps that reach data the loop does not declare', () => mutate(clubLoop, (m) => { m.dataClasses.reads = ['PUBLIC']; }), ['DATA_DOES_NOT_COVER_STEPS']],
    ['a platform loop with personal data', () => mutate(platformLoop, (m) => { m.dataClasses.reads = ['PUBLIC', 'INTERNAL', 'CONFIDENTIAL']; }), ['DATA_PLATFORM_PERSONAL']],
    ['a platform loop not answered for by the Owner', () => mutate(platformLoop, (m) => { m.supervisor = 'CLUB_ADMIN'; }), ['SUPERVISOR_SCOPE']],
    ['a club loop answered for by a player', () => mutate(clubLoop, (m) => { m.supervisor = 'PLAYER'; }), ['SUPERVISOR_SCOPE']],
    ['a dependency on a step that does not exist (not a cycle)', () => mutate(clubLoop, (m) => { m.steps[1].dependsOn = ['ghost']; }), ['STEP_DEPENDS_UNKNOWN']],
    ['a step id used twice', () => mutate(clubLoop, (m) => { m.steps[2].id = 'session'; m.steps[2].dependsOn = ['opponent']; m.steps[3].dependsOn = ['session']; m.gates = [{ step: 'notice', approvers: ['HEAD_COACH'] }]; }), ['STEP_ID_DUPLICATE']],
    ['an operation that is not a LAB operation key', () => mutate(clubLoop, (m) => { m.steps[0].operation = 'opponent profile'; }), ['STEP_OPERATION_FORMAT']],
    ['more steps than the contract allows', () => mutate(clubLoop, (m) => {
      m.steps = Array.from({ length: LOOP_LIMITS.maxSteps + 1 }, (_, i) => ({ id: `s-${i}`, agent: 'club.tactical', tool: 'analyzeOpponent', operation: 'tactics.opponent-profile@1', dependsOn: [] }));
      m.gates = [];
    }), ['STEPS_LIMIT']],
    ['no steps', () => mutate(clubLoop, (m) => { m.steps = []; m.gates = []; }), ['STEPS_REQUIRED']],
    ['an unmeasurable target', () => mutate(clubLoop, (m) => { m.objective.target = 'better'; }), ['OBJECTIVE_TARGET_FORMAT']],
    ['a metric that names no area', () => mutate(clubLoop, (m) => { m.objective.metric = 'quality'; }), ['OBJECTIVE_METRIC_FORMAT']],
    ['an unknown domain', () => mutate(clubLoop, (m) => { m.domain = 'OWNER_GOVERNANCE'; }), ['DOMAIN_UNKNOWN']],
    ['an id outside its scope\'s namespace', () => mutate(clubLoop, (m) => { m.id = 'platform.matchday-brief'; }), ['LOOP_ID_SCOPE_PREFIX']],
    ['another contract', () => mutate(clubLoop, (m) => { m.contract = 'familista.loop/v2'; }), ['CONTRACT_UNKNOWN']],
  ];
  it.each(cases)('%s', (_name, build, expected) => {
    expect(codes(build())).toEqual([...expected].sort());
  });

  it('a step may route only to a LAB or RUNNING agent', () => {
    const r = agents([...PROBES, { ...PROBES[0], id: 'club.draft-probe', lifecycle: 'DRAFT' }]);
    expect(codes(mutate(clubLoop, (m) => { m.steps[2].agent = 'club.draft-probe'; }), r)).toEqual(['STEP_AGENT_LIFECYCLE']);
  });

  it('never throws on malformed input: it answers with reasons', () => {
    const shapes: unknown[] = [{}, { steps: 'x', budgets: 3, gates: {}, dataClasses: null, objective: [] },
      { ...clubLoop(), steps: [null, 1, { id: 7 }] }, { ...clubLoop(), gates: [null, 'notice'] }];
    for (const s of shapes) {
      const issues = validateLoopManifest(s as LoopManifest, agents());
      expect(issues.length).toBeGreaterThan(0);
      for (const i of issues) expect(i.code).toMatch(/^[A-Z][A-Z_]+$/);
    }
  });

  it('is deterministic and leaves its input untouched', () => {
    const m = mutate(clubLoop, (x) => { x.steps[0].dependsOn = ['notice']; x.budgets.maxEur = 5; });
    const before = JSON.stringify(m);
    const r = agents();
    expect(validateLoopManifest(m, r)).toEqual(validateLoopManifest(m, r));
    expect(JSON.stringify(m)).toBe(before);
  });
});

describe('stepOrder', () => {
  it('puts every step after its dependencies, ties in declared order', () => {
    expect(stepOrder(clubLoop().steps)).toEqual({ order: ['opponent', 'session', 'briefing', 'notice'], cyclic: [] });
    expect(stepOrder([{ id: 'b', dependsOn: ['a'] }, { id: 'c', dependsOn: [] }, { id: 'a', dependsOn: [] }]).order).toEqual(['c', 'a', 'b']);
  });
  it('names the steps on a cycle and those that wait on one', () => {
    expect(stepOrder([{ id: 'a', dependsOn: ['b'] }, { id: 'b', dependsOn: ['a'] }, { id: 'c', dependsOn: ['a'] }, { id: 'd', dependsOn: [] }]))
      .toEqual({ order: ['d'], cyclic: ['a', 'b', 'c'] });
  });
});

describe('the Loop Registry', () => {
  it('keeps a frozen copy with its digest and run order', () => {
    const reg = new LoopRegistry(agents());
    const source = clubLoop();
    const entry = reg.register(source);
    expect(entry.order).toEqual(['opponent', 'session', 'briefing', 'notice']);
    expect(entry.digest).toMatch(/^[0-9a-f]{64}$/);
    expect(Object.isFrozen(entry) && Object.isFrozen(entry.steps[0]) && Object.isFrozen(entry.budgets)).toBe(true);
    expect(() => { (entry.budgets as Record<string, number>).maxEur = 100; }).toThrow(TypeError);
    source.budgets.maxIterations = 9;
    expect(reg.get('club.matchday-brief')?.budgets.maxIterations).toBe(3);
  });

  it('refuses an invalid manifest with every reason and keeps nothing', () => {
    const reg = new LoopRegistry(agents());
    let caught: unknown;
    try { reg.register(mutate(clubLoop, (m) => { m.lifecycle = 'RUNNING'; m.steps[3].tool = 'deployRelease'; })); } catch (e) { caught = e; }
    expect(caught).toBeInstanceOf(LoopManifestError);
    expect((caught as LoopManifestError).issues.map((i) => i.code).sort()).toEqual(['LIFECYCLE_RUNNING_NOT_ENABLED', 'STEP_TOOL_PROTECTED']);
    expect(reg.size).toBe(0);
  });

  it('refuses a second loop with the same id', () => {
    const reg = new LoopRegistry(agents());
    reg.register(clubLoop());
    expect(() => reg.register({ ...clubLoop(), version: '0.2.0' })).toThrow(/LOOP_ID_DUPLICATE/);
    expect(reg.size).toBe(1);
  });

  it('has one digest whatever the registration order, and it commits to the Agent Registry beneath', () => {
    const a = new LoopRegistry(agents()); a.register(clubLoop()); a.register(platformLoop());
    const b = new LoopRegistry(agents()); b.register(platformLoop()); b.register(clubLoop());
    expect(a.digest()).toBe(b.digest());
    expect(a.list().map((l) => l.id)).toEqual(['club.matchday-brief', 'platform.quality-watch']);
    expect(a.byScope('PLATFORM').map((l) => l.id)).toEqual(['platform.quality-watch']);
    expect(a.byDomain('MULTI_AGENT_ORCHESTRATION').map((l) => l.id)).toEqual(['club.matchday-brief']);

    const moreAgents = agents([...PROBES, { ...PROBES[0], id: 'club.other-probe' }]);
    const c = new LoopRegistry(moreAgents); c.register(clubLoop()); c.register(platformLoop());
    expect(c.digest()).not.toBe(a.digest());
    const d = new LoopRegistry(agents()); d.register({ ...clubLoop(), version: '0.1.1' }); d.register(platformLoop());
    expect(d.digest()).not.toBe(a.digest());
  });

  it('a registry over the runtime agents alone refuses the probe loops (the probes are test fixtures, not agents)', () => {
    const reg = new LoopRegistry(runtimeAgentRegistry());
    expect(() => reg.register(platformLoop())).toThrow(/STEP_AGENT_UNKNOWN/);
    expect(reg.register(clubLoop()).id).toBe('club.matchday-brief');
    expect(runtimeAgentRegistry().list().some((a) => a.id.includes('probe'))).toBe(false);
    expect(runtimeAgentRegistry().digest()).toBe(agents([]).digest());
  });
});

describe('AC8 · separation and ownership', () => {
  const dir = path.join(ROOT, 'src', 'platform', 'loops');
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.ts'));
  const ALLOWED = new Set(['../intelligence/agents', '../intelligence/data-classes', '../agents/manifest', '../agents/registry',
    '../agents/trace-chain', '../../security/approver-roles', './manifest']);

  it('the loop module imports only the registries it validates against: no lab/, database, network or clock', () => {
    expect(files.sort()).toEqual(['manifest.ts', 'registry.ts']);
    for (const f of files) {
      const text = fs.readFileSync(path.join(dir, f), 'utf8');
      const imports = [...text.matchAll(/^import\s+(type\s+)?[^'"]*from\s+'([^']+)'/gm)].map((m) => ({ typeOnly: !!m[1], from: m[2] }));
      for (const i of imports) {
        const ok = ALLOWED.has(i.from) || (i.typeOnly && i.from === '@prisma/client');
        expect(`${f}: ${i.from}${i.typeOnly ? ' (type)' : ''} ${ok ? 'allowed' : 'NOT ALLOWED'}`).toMatch(/ allowed$/);
      }
      expect(text).not.toMatch(/require\(|Date\.now|new Date\(|Math\.random|process\.env/);
    }
  });

  it('the loop module is code-owned by the Owner', () => {
    const rules = fs.readFileSync(path.join(ROOT, '.github', 'CODEOWNERS'), 'utf8').split('\n')
      .filter((l) => l.trim() && !l.startsWith('#')).map((l) => l.trim().split(/\s+/));
    expect(rules.find((r) => r[0] === '/src/platform/loops/')).toEqual(['/src/platform/loops/', '@bibokh']);
  });
});
