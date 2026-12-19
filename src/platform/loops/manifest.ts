// The Loop Manifest — what a loop IS, declared before it may run
// ─────────────────────────────────────────────────────────────────────────────
// FLEAO L2 (docs/fleao/ARCHITECTURE.md §3, §4.1, §5). A loop is a bounded,
// supervised workflow over agents the Agent Registry already holds. It is
// declared in one manifest (familista.loop/v1), the same pattern as an agent
// manifest: validated, frozen and digested, and changed only by a reviewed pull
// request on this code-owned path. A manifest says:
//
//   identity     a namespaced id (`club.…` or `platform.…`) and a semver version;
//   scope        CLUB runs inside one club, PLATFORM under the Platform Owner;
//   domain       the area of the Familista lifecycle it serves (ARCHITECTURE §6),
//                which caps the autonomy its agents may hold;
//   objective    a measurable metric, a target and the evaluator that decides it;
//   steps        an acyclic graph, each step routed to a registry agent, a tool
//                that agent holds and a declared LAB operation;
//   budgets      five finite levels: iterations, retries per step, tokens, euros
//                and wall-clock time. Euros are 0 until the Owner approves a
//                budget (decision D4);
//   termination  the same failure twice, or any budget reached, stops the run
//                and escalates (CLAUDE.md rule 6, as policy);
//   gates        which step outcomes wait for whom: every effectful step has one;
//   data         the data classes it reads and writes, covering what its tools reach;
//   supervisor   the person accountable;
//   lifecycle    DRAFT / LAB / RUNNING / RETIRED. RUNNING is refused: no loop runs
//                outside the LAB until the milestones that allow it (ROADMAP L1.1
//                and L8) are delivered and the Owner approves.
//
// Validation is pure and deterministic: no database, no network, no clock. Every
// refusal carries a stable code and says why, because a loop refused with
// "invalid" cannot be fixed. It reads the Agent Registry and the tool registry and
// changes neither. Running a loop is the executor's (lab/orchestrator); nothing
// here starts one.

import type { UserRole } from '@prisma/client';
import { AutonomyLevel, tool } from '../intelligence/agents';
import { highest, type DataClass } from '../intelligence/data-classes';
import { CLUB_SUPERVISORS, MANIFEST_ID, type AgentLifecycle, type AgentScope } from '../agents/manifest';
import type { AgentRegistry } from '../agents/registry';
import { APPROVER_ROLES } from '../../security/approver-roles';

export const LOOP_CONTRACT = 'familista.loop/v1' as const;

/**
 * The areas a loop can serve, each with the highest autonomy its agents may hold
 * there (ARCHITECTURE §6). Owner Governance is the Owner's own surface, not a loop.
 */
export const LOOP_DOMAIN_CEILINGS: Readonly<Record<string, AutonomyLevel>> = Object.freeze({
  RESEARCH_INNOVATION:        AutonomyLevel.PREPARE,
  STRATEGIC_PLANNING:         AutonomyLevel.PREPARE,
  SOFTWARE_ENGINEERING:       AutonomyLevel.APPROVE,
  HARDWARE_ENGINEERING:       AutonomyLevel.PREPARE,
  PROMPT_ENGINEERING:         AutonomyLevel.PREPARE,
  CONTEXT_ENGINEERING:        AutonomyLevel.OBSERVE,
  HARNESS_ENGINEERING:        AutonomyLevel.OBSERVE,
  LOOP_ENGINEERING:           AutonomyLevel.OBSERVE,
  MULTI_AGENT_ORCHESTRATION:  AutonomyLevel.APPROVE,
  QUALITY_ASSURANCE:          AutonomyLevel.PREPARE,
  CYBERSECURITY:              AutonomyLevel.PREPARE,
  INFRASTRUCTURE_MANAGEMENT:  AutonomyLevel.RECOMMEND,
  PERFORMANCE_OPTIMISATION:   AutonomyLevel.PREPARE,
  OPERATIONS_RESEARCH:        AutonomyLevel.PREPARE,
  PRODUCT_MANAGEMENT:         AutonomyLevel.PREPARE,
  BUSINESS_INTELLIGENCE:      AutonomyLevel.PREPARE,
  LEGAL_COMPLIANCE:           AutonomyLevel.RECOMMEND,
  MANUFACTURING_SUPPLY_CHAIN: AutonomyLevel.PREPARE,
  MARKETING_SALES:            AutonomyLevel.PREPARE,
  FINANCIAL_COST_MANAGEMENT:  AutonomyLevel.OBSERVE,
});
export type LoopDomain = keyof typeof LOOP_DOMAIN_CEILINGS;

export const LOOP_EVALUATORS = ['CI', 'REPLAY', 'METRIC', 'HUMAN'] as const;
export type LoopEvaluator = typeof LOOP_EVALUATORS[number];

/** The five budget levels, in the order a run checks them. */
export const BUDGET_LEVELS = ['maxIterations', 'maxRetriesPerStep', 'maxTokens', 'maxEur', 'maxWallClockMs'] as const;
export type BudgetLevel = typeof BUDGET_LEVELS[number];

/**
 * The contract's own bounds. A manifest may ask for less, never more; raising one
 * is a reviewed change to this file. Euros are bounded at 0 until the Owner
 * approves a budget (D4).
 */
export const LOOP_LIMITS = Object.freeze({
  maxSteps: 16,
  budgets: Object.freeze({
    maxIterations:     { min: 1, max: 10 },
    maxRetriesPerStep: { min: 0, max: 2 },
    maxTokens:         { min: 1, max: 1_000_000 },
    maxEur:            { min: 0, max: 0 },
    maxWallClockMs:    { min: 1, max: 86_400_000 },
  } as const satisfies Record<BudgetLevel, { min: number; max: number }>),
});

/** The LAB operation key, the same pattern as lab/orchestrator/contracts.ts (a test keeps the two equal). */
export const LOOP_OPERATION_KEY = /^[a-z]+\.[a-z][a-z-]{1,40}@[1-9]\d*$/;
const STEP_ID = /^[a-z][a-z0-9-]{1,40}$/;
const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const METRIC = /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/;
const TARGET = /^(==|!=|>=|<=|>|<) (true|false|-?\d+(\.\d+)?)$/;
const DATA_CLASSES: readonly DataClass[] = ['PUBLIC', 'INTERNAL', 'CONFIDENTIAL', 'RESTRICTED'];
const ORDER: Record<DataClass, number> = { PUBLIC: 0, INTERNAL: 1, CONFIDENTIAL: 2, RESTRICTED: 3 };
const LIFECYCLES: readonly AgentLifecycle[] = ['DRAFT', 'LAB', 'RUNNING', 'RETIRED'];
/** A step routes only to an agent that is in the LAB or running, as the LAB router does. */
const ROUTABLE: readonly AgentLifecycle[] = ['LAB', 'RUNNING'];
const STOP_AND_ESCALATE = 'STOP_AND_ESCALATE' as const;

export type LoopSupervisor = 'PLATFORM_OWNER' | UserRole;

export interface LoopStep {
  id:        string;
  /** A manifest id in the Agent Registry. */
  agent:     string;
  /** A tool key the agent holds. */
  tool:      string;
  /** A LAB operation key; the executor checks it against the operation catalogue. */
  operation: string;
  dependsOn: string[];
}

export interface ApprovalGate {
  /** The step whose outcome waits. */
  step:      string;
  approvers: LoopSupervisor[];
}

export interface LoopManifest {
  contract:    typeof LOOP_CONTRACT;
  id:          string;
  version:     string;
  title:       string;
  purpose:     string;
  scope:       AgentScope;
  domain:      LoopDomain;
  objective:   { metric: string; target: string; evaluator: LoopEvaluator };
  steps:       LoopStep[];
  budgets:     Record<BudgetLevel, number>;
  termination: { sameFailureTwice: typeof STOP_AND_ESCALATE; onBudgetExhausted: typeof STOP_AND_ESCALATE };
  gates:       ApprovalGate[];
  dataClasses: { reads: DataClass[]; writes: DataClass[] };
  supervisor:  LoopSupervisor;
  lifecycle:   AgentLifecycle;
}

export type LoopIssueCode =
  | 'CONTRACT_UNKNOWN' | 'LOOP_ID_FORMAT' | 'LOOP_ID_SCOPE_PREFIX' | 'LOOP_ID_DUPLICATE' | 'VERSION_FORMAT' | 'TEXT_REQUIRED'
  | 'SCOPE_UNKNOWN' | 'DOMAIN_UNKNOWN' | 'LIFECYCLE_UNKNOWN' | 'LIFECYCLE_RUNNING_NOT_ENABLED'
  | 'OBJECTIVE_METRIC_FORMAT' | 'OBJECTIVE_TARGET_FORMAT' | 'OBJECTIVE_NO_EVALUATOR' | 'OBJECTIVE_EVALUATOR_UNKNOWN'
  | 'STEPS_REQUIRED' | 'STEPS_LIMIT' | 'STEP_ID_FORMAT' | 'STEP_ID_DUPLICATE'
  | 'STEP_AGENT_UNKNOWN' | 'STEP_AGENT_SCOPE' | 'STEP_AGENT_LIFECYCLE' | 'STEP_AGENT_ABOVE_DOMAIN_CEILING'
  | 'STEP_TOOL_UNKNOWN' | 'STEP_TOOL_PROTECTED' | 'STEP_TOOL_ABOVE_CEILING' | 'STEP_TOOL_NOT_HELD'
  | 'STEP_OPERATION_FORMAT' | 'STEP_DEPENDS_UNKNOWN' | 'STEP_GRAPH_CYCLE' | 'STEP_EFFECT_UNGATED'
  | 'BUDGET_MISSING' | 'BUDGET_INVALID' | 'BUDGET_ABOVE_LIMIT' | 'BUDGET_SPEND_UNAPPROVED'
  | 'TERMINATION_POLICY'
  | 'GATE_STEP_UNKNOWN' | 'GATE_DUPLICATE' | 'GATE_NO_APPROVER' | 'GATE_APPROVER_NOT_ALLOWED'
  | 'DATA_CLASS_UNKNOWN' | 'DATA_DOES_NOT_COVER_STEPS' | 'DATA_PLATFORM_PERSONAL'
  | 'SUPERVISOR_SCOPE';

export interface LoopIssue { code: LoopIssueCode; message: string }

type Loose = Record<string, unknown>;
const isRecord = (v: unknown): v is Loose => !!v && typeof v === 'object' && !Array.isArray(v);
const list = <T>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : []);
const levelName = (n: number) => AutonomyLevel[n] ?? String(n);

/**
 * The steps in the order a run takes them: every step after the steps it depends
 * on, ties broken by declared order. Steps on a cycle, or depending on one, are
 * left out; `cyclic` names them.
 */
export function stepOrder(steps: readonly Pick<LoopStep, 'id' | 'dependsOn'>[]): { order: string[]; cyclic: string[] } {
  const ids = steps.map((s) => s.id);
  const known = new Set(ids);
  const pending = new Map(steps.map((s) => [s.id, new Set(list<string>(s.dependsOn).filter((d) => known.has(d)))]));
  const order: string[] = [];
  for (let progressed = true; progressed;) {
    progressed = false;
    for (const id of ids) {
      const deps = pending.get(id);
      if (!deps || deps.size > 0) continue;
      order.push(id);
      pending.delete(id);
      for (const rest of pending.values()) rest.delete(id);
      progressed = true;
      break;
    }
  }
  return { order, cyclic: ids.filter((id) => pending.has(id)) };
}

/** Every reason this manifest is not a loop. Empty means it is one. */
export function validateLoopManifest(m: LoopManifest, agents: AgentRegistry): LoopIssue[] {
  const issues: LoopIssue[] = [];
  const fail = (code: LoopIssueCode, message: string) => issues.push({ code, message });
  const raw = m as unknown as Record<string, unknown>;

  // ── identity
  if (m.contract !== LOOP_CONTRACT) fail('CONTRACT_UNKNOWN', `The contract is "${LOOP_CONTRACT}", not "${String(m.contract)}"`);
  const scopeKnown = m.scope === 'CLUB' || m.scope === 'PLATFORM';
  if (!scopeKnown) fail('SCOPE_UNKNOWN', `"${String(m.scope)}" is neither CLUB nor PLATFORM`);
  const prefix = m.scope === 'PLATFORM' ? 'platform' : 'club';
  if (typeof m.id !== 'string' || !MANIFEST_ID.test(m.id)) fail('LOOP_ID_FORMAT', `"${String(m.id)}" is not <club|platform>.<lowercase-name>`);
  else if (scopeKnown && !m.id.startsWith(`${prefix}.`)) fail('LOOP_ID_SCOPE_PREFIX', `A ${m.scope} loop's id starts with "${prefix}."`);
  if (typeof m.version !== 'string' || !SEMVER.test(m.version)) fail('VERSION_FORMAT', `"${String(m.version)}" is not a MAJOR.MINOR.PATCH version`);
  for (const [field, max] of [['title', 80], ['purpose', 400]] as const) {
    const value = raw[field];
    if (typeof value !== 'string' || value.trim().length === 0 || value.length > max) fail('TEXT_REQUIRED', `${field} must be 1–${max} characters`);
  }
  const domainCeiling = Object.prototype.hasOwnProperty.call(LOOP_DOMAIN_CEILINGS, m.domain) ? LOOP_DOMAIN_CEILINGS[m.domain] : undefined;
  if (domainCeiling === undefined) fail('DOMAIN_UNKNOWN', `"${String(m.domain)}" is not a loop domain`);
  if (!LIFECYCLES.includes(m.lifecycle)) fail('LIFECYCLE_UNKNOWN', `"${String(m.lifecycle)}" is not a lifecycle state`);
  else if (m.lifecycle === 'RUNNING') {
    fail('LIFECYCLE_RUNNING_NOT_ENABLED', 'No loop runs outside the LAB: that waits for ROADMAP L1.1 and L8, and the Owner\'s approval');
  }

  // ── objective
  const objective: Loose | null = isRecord(m.objective) ? m.objective : null;
  if (!objective || typeof objective.metric !== 'string' || !METRIC.test(objective.metric)) {
    fail('OBJECTIVE_METRIC_FORMAT', 'The objective names a metric as <area>.<name>, e.g. ci.required_checks_green');
  }
  if (!objective || typeof objective.target !== 'string' || !TARGET.test(objective.target)) {
    fail('OBJECTIVE_TARGET_FORMAT', 'The objective\'s target is a comparison and a value, e.g. "== true" or ">= 0.95"');
  }
  if (!objective || objective.evaluator === undefined || objective.evaluator === null || objective.evaluator === '') {
    fail('OBJECTIVE_NO_EVALUATOR', 'An objective nobody evaluates is not measurable: name CI, REPLAY, METRIC or HUMAN');
  } else if (!(LOOP_EVALUATORS as readonly unknown[]).includes(objective.evaluator)) {
    fail('OBJECTIVE_EVALUATOR_UNKNOWN', `"${String(objective.evaluator)}" is not an evaluator (${LOOP_EVALUATORS.join(', ')})`);
  }

  // ── steps
  const steps = list<LoopStep>(m.steps).filter(isRecord) as LoopStep[];
  if (steps.length === 0) fail('STEPS_REQUIRED', 'A loop has at least one step');
  if (steps.length > LOOP_LIMITS.maxSteps) fail('STEPS_LIMIT', `${steps.length} steps; at most ${LOOP_LIMITS.maxSteps}`);
  const stepIds = new Set<string>();
  const ungatedCandidates: string[] = [];
  const reached: DataClass[] = [];
  for (const s of steps) {
    if (typeof s.id !== 'string' || !STEP_ID.test(s.id)) fail('STEP_ID_FORMAT', `"${String(s.id)}" is not a lowercase step id`);
    else if (stepIds.has(s.id)) fail('STEP_ID_DUPLICATE', `Step "${s.id}" is declared twice`);
    else stepIds.add(s.id);
    if (typeof s.operation !== 'string' || !LOOP_OPERATION_KEY.test(s.operation)) {
      fail('STEP_OPERATION_FORMAT', `Step "${s.id}": "${String(s.operation)}" is not <area>.<name>@<version>`);
    }

    const agent = typeof s.agent === 'string' ? agents.get(s.agent) : undefined;
    if (!agent) { fail('STEP_AGENT_UNKNOWN', `Step "${s.id}": no agent is registered as "${String(s.agent)}"`); }
    else {
      if (scopeKnown && agent.scope !== m.scope) fail('STEP_AGENT_SCOPE', `Step "${s.id}": "${agent.id}" is a ${agent.scope} agent in a ${m.scope} loop`);
      if (!ROUTABLE.includes(agent.lifecycle)) fail('STEP_AGENT_LIFECYCLE', `Step "${s.id}": "${agent.id}" is ${agent.lifecycle}; a loop routes only to LAB or RUNNING agents`);
      if (domainCeiling !== undefined && agent.autonomyCeiling > domainCeiling) {
        fail('STEP_AGENT_ABOVE_DOMAIN_CEILING', `Step "${s.id}": "${agent.id}" holds ${levelName(agent.autonomyCeiling)}, above ${levelName(domainCeiling)} for ${m.domain}`);
      }
    }

    const t = typeof s.tool === 'string' ? tool(s.tool) : undefined;
    if (!t) fail('STEP_TOOL_UNKNOWN', `Step "${s.id}": no tool is registered as "${String(s.tool)}"`);
    else if (t.effect === 'PROTECTED') fail('STEP_TOOL_PROTECTED', `Step "${s.id}": "${t.key}" is protected: a person does this, or nobody does`);
    else {
      reached.push(t.classification);
      if (agent && t.minAutonomy > agent.autonomyCeiling) {
        fail('STEP_TOOL_ABOVE_CEILING', `Step "${s.id}": "${t.key}" needs ${levelName(t.minAutonomy)}, above "${agent.id}"'s ceiling ${levelName(agent.autonomyCeiling)}`);
      } else if (agent && !agent.tools.includes(t.key)) {
        fail('STEP_TOOL_NOT_HELD', `Step "${s.id}": "${agent.id}" does not hold "${t.key}"`);
      }
      if (t.effect === 'WRITE' && typeof s.id === 'string') ungatedCandidates.push(s.id);
    }
  }
  for (const s of steps) {
    if (!Array.isArray(s.dependsOn)) { fail('STEP_DEPENDS_UNKNOWN', `Step "${String(s.id)}": dependsOn is a list of step ids`); continue; }
    for (const d of s.dependsOn) if (!stepIds.has(d)) fail('STEP_DEPENDS_UNKNOWN', `Step "${String(s.id)}" depends on "${String(d)}", which is not a step`);
  }
  const { cyclic } = stepOrder(steps.filter((s) => typeof s.id === 'string'));
  if (cyclic.length > 0) fail('STEP_GRAPH_CYCLE', `The step graph is not acyclic: ${cyclic.join(', ')} can never start`);

  // ── budgets
  const budgets: Loose = isRecord(m.budgets) ? m.budgets : {};
  for (const level of BUDGET_LEVELS) {
    const value = budgets[level];
    const { min, max } = LOOP_LIMITS.budgets[level];
    if (value === undefined || value === null) { fail('BUDGET_MISSING', `The ${level} budget is missing: every level is finite and declared`); continue; }
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min) { fail('BUDGET_INVALID', `${level} is a whole number from ${min}`); continue; }
    if (level === 'maxEur' && value > 0) { fail('BUDGET_SPEND_UNAPPROVED', 'maxEur is 0: no expenditure without the Owner\'s approval (D4)'); continue; }
    if (value > max) fail('BUDGET_ABOVE_LIMIT', `${level} is ${value}; the contract allows at most ${max}`);
  }

  // ── termination
  const termination: Loose = isRecord(m.termination) ? m.termination : {};
  for (const key of ['sameFailureTwice', 'onBudgetExhausted'] as const) {
    if (termination[key] !== STOP_AND_ESCALATE) fail('TERMINATION_POLICY', `termination.${key} is ${STOP_AND_ESCALATE}`);
  }

  // ── gates
  const allowed: readonly string[] = m.scope === 'PLATFORM' ? ['PLATFORM_OWNER'] : APPROVER_ROLES;
  const gated = new Set<string>();
  for (const g of list<ApprovalGate>(m.gates)) {
    if (!isRecord(g) || typeof g.step !== 'string' || !stepIds.has(g.step)) { fail('GATE_STEP_UNKNOWN', `A gate names "${String(isRecord(g) ? g.step : g)}", which is not a step`); continue; }
    if (gated.has(g.step)) fail('GATE_DUPLICATE', `Step "${g.step}" has two gates`);
    gated.add(g.step);
    const approvers = list<string>(g.approvers);
    if (approvers.length === 0) { fail('GATE_NO_APPROVER', `The gate on "${g.step}" names no approver role`); continue; }
    for (const a of approvers) {
      if (!allowed.includes(a)) fail('GATE_APPROVER_NOT_ALLOWED', `"${String(a)}" may not decide a ${m.scope} loop's approvals (${allowed.join(', ')})`);
    }
  }
  for (const id of ungatedCandidates) if (!gated.has(id)) fail('STEP_EFFECT_UNGATED', `Step "${id}" changes something, so a person approves it: add a gate`);

  // ── data
  const data: Loose = isRecord(m.dataClasses) ? m.dataClasses : {};
  const reads = list<DataClass>(data.reads);
  const all = [...reads, ...list<DataClass>(data.writes)];
  for (const c of all) if (!DATA_CLASSES.includes(c)) fail('DATA_CLASS_UNKNOWN', `"${String(c)}" is not a data class`);
  const known = (cs: DataClass[]) => cs.filter((c) => DATA_CLASSES.includes(c));
  const readCeiling = highest(known(reads));
  const above = [...new Set(reached.filter((c) => ORDER[c] > ORDER[readCeiling]))];
  if (above.length > 0) fail('DATA_DOES_NOT_COVER_STEPS', `The steps reach ${above.join(', ')} data, above what the loop declares it reads (${readCeiling})`);
  if (m.scope === 'PLATFORM' && ORDER[highest(known(all))] > ORDER.INTERNAL) fail('DATA_PLATFORM_PERSONAL', 'A platform loop reads and writes no personal data: INTERNAL at most');

  // ── supervisor
  if (m.scope === 'PLATFORM' && m.supervisor !== 'PLATFORM_OWNER') fail('SUPERVISOR_SCOPE', 'A platform loop answers to the Platform Owner');
  if (m.scope === 'CLUB' && !CLUB_SUPERVISORS.includes(m.supervisor)) fail('SUPERVISOR_SCOPE', `A club loop answers to a club staff role, not "${String(m.supervisor)}"`);

  return issues;
}

/** A manifest that did not validate, with every reason. */
export class LoopManifestError extends Error {
  constructor(readonly loopId: string, readonly issues: LoopIssue[]) {
    super(`Loop manifest "${loopId}" is not valid: ${issues.map((i) => i.code).join(', ')}`);
    this.name = 'LoopManifestError';
  }
}
