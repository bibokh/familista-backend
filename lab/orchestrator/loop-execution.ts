// Loop execution — a registered loop, run in the Lab to exactly one terminal state
// ─────────────────────────────────────────────────────────────────────────────
// FLEAO L2 (docs/fleao/ARCHITECTURE.md §4.2 and §5; ROADMAP L2, criteria 2–5
// and 7). A loop (src/platform/loops) is a validated, frozen manifest; this is
// how the Lab runs one. It reuses what AI-0.4 controlled execution already
// enforces — the LAB operator roster, the agents' LAB identities, the tool
// registry's authorizeTool, the global kill switch, the security-context digest
// and the hash-chained trace — and adds what a loop needs:
//
//   budgets      five finite levels, checked before every attempt. Tokens, euros
//                and wall-clock time are consumed only up to what remains: the
//                gateway cuts an attempt at the cap, and the run ends
//                BUDGET_EXHAUSTED naming the level. A step that fails more often
//                than its retries allow ends BUDGET_EXHAUSTED (maxRetriesPerStep).
//                An objective still unmet after maxIterations ends
//                ITERATION_LIMIT (§5), which names maxIterations.
//   failures     the same failure signature twice ends the run REPEATED_FAILURE,
//                and no third attempt is made (CLAUDE.md rule 6, as policy).
//   approvals    a gated step waits (WAITING_APPROVAL) before it happens. Only a
//                gate's approver, of the run's own club or the Platform Owner for
//                a platform loop, decides it, never the requester. An approval
//                past 24 hours is EXPIRED, never approved by default; one given
//                after the security context changed is not applied
//                (CONTEXT_CHANGED); the kill switch halts the run (STOPPED).
//
// The agents' work and the objective's evaluator are a LoopWorld the caller
// gives: in the Lab, a deterministic simulation. Nothing here reads a clock,
// draws a random number, calls a model or touches a database, so the same loop,
// inputs and world give the same record, byte for byte (criterion 7). A run is
// a value the caller keeps; durable run records are the L2 migration's, which
// waits for its own approval.

import {
  authorizeTool, killSwitchEngaged, killSwitchReason, tool, type StopGate,
} from '../../src/platform/intelligence/agents';
import { currentEnvironment, type FamilistaEnvironment } from '../../src/platform/environment';
import { chainHash, digestOf, sha256, verifyChainFrom, type ChainedEvent } from '../../src/platform/agents/trace-chain';
import type { BudgetLevel } from '../../src/platform/loops/manifest';
import type { LoopRegistry, RegisteredLoop } from '../../src/platform/loops/registry';
import { LAB_REF, type PlanScope } from './contracts';
import { labIdentity } from './engine';
import { securityContext } from './execution';
import type { OperationCatalog } from './operations';
import { authorizeOperator, LAB_OPERATORS, type LabOperator } from './operators';

export const LOOP_RUN_CONTRACT = 'familista.loop-run/v1' as const;
export const LOOP_RUN_GENESIS = sha256(LOOP_RUN_CONTRACT);
/** A pending approval lapses after 24 hours (ARCHITECTURE §4.6, §5). */
export const APPROVAL_TTL_MS = 86_400_000;

export const TERMINAL_STATES = [
  'SUCCEEDED', 'REJECTED', 'EXPIRED', 'BUDGET_EXHAUSTED', 'REPEATED_FAILURE', 'ITERATION_LIMIT', 'STOPPED', 'CONTEXT_CHANGED', 'REFUSED',
] as const;
export type TerminalState = typeof TERMINAL_STATES[number];
export type LoopRunState = TerminalState | 'WAITING_APPROVAL';
export const isTerminal = (s: LoopRunState): s is TerminalState => (TERMINAL_STATES as readonly string[]).includes(s);

export interface Person { userId: string; role: string }
export interface Decider extends Person { clubId: string | null }

/** What is left of each consumable budget when an attempt starts: the attempt is capped there. */
export interface Remaining { tokens: number; eur: number; wallClockMs: number }

export interface AttemptRequest {
  stepId: string; operation: string; agentId: string; iteration: number; attempt: number; remaining: Remaining;
}

export type AttemptOutcome =
  | { ok: true; tokens: number; eur: number; elapsedMs: number }
  | { ok: false; signature: string; tokens: number; eur: number; elapsedMs: number };

/** The agents' work and the evaluator, as the Lab simulates them. It must be deterministic. */
export interface LoopWorld {
  attempt(request: AttemptRequest): AttemptOutcome;
  /** Whether the objective's target is met after an iteration in which every step succeeded. */
  evaluate(iteration: number): boolean;
}

export interface LoopRunDeps {
  loops: LoopRegistry;
  operations: OperationCatalog;
  world: LoopWorld;
  /** Defaults to this process's own environment. */
  environment?: FamilistaEnvironment;
  /** Defaults to the LAB roster. */
  operators?: readonly LabOperator[];
  /** A scoped emergency stop (L1), asked before every attempt beside the global kill switch. */
  stopGate?: Pick<StopGate, 'verdict'> | null;
}

export type LoopRunEvent = ChainedEvent;

export interface LoopRunRecord {
  contract: typeof LOOP_RUN_CONTRACT;
  runId: string;
  loop: { id: string; version: string; digest: string };
  scope: PlanScope;
  requester: Person;
  key: string;
  /** The security context the run started under: the LAB's, and the Loop Registry's. */
  context: string;
  state: LoopRunState;
  ending: { code: string; level: BudgetLevel | null; message: string } | null;
  usage: { iterations: number; attempts: number; tokens: number; eur: number; wallClockMs: number };
  cursor: { iteration: number; index: number; attempt: number; approved: boolean };
  signatures: string[];
  pending: { stepId: string; approvers: string[] } | null;
  events: LoopRunEvent[];
}

export type LoopRunResult =
  | { status: 'STARTED' | 'UPDATED'; code: null; message: string; record: LoopRunRecord }
  | { status: 'REFUSED'; code: string; message: string; record: LoopRunRecord | null };

const RUN_KEY = /^[a-z0-9][a-z0-9-]{0,62}$/;
const cap = (s: string, n = 200) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const whole = (n: unknown): number => (typeof n === 'number' && Number.isFinite(n) && n > 0 ? Math.ceil(n) : 0);
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

function contextOf(deps: LoopRunDeps, loop: RegisteredLoop): string {
  return digestOf({
    lab: securityContext(deps.loops.agents, deps.operations, deps.operators ?? LAB_OPERATORS).digest,
    loops: deps.loops.digest(),
    loop: loop.digest,
  });
}

function emit(r: LoopRunRecord, type: string, stepId: string | null, agentId: string | null, code: string | null, detail: string): void {
  const prev = r.events.length > 0 ? r.events[r.events.length - 1].hash : LOOP_RUN_GENESIS;
  const e = { seq: r.events.length + 1, type, taskId: stepId, agentId, code, detail: cap(detail), prev };
  r.events.push({ ...e, hash: chainHash(e) });
}

function end(r: LoopRunRecord, state: TerminalState, code: string, message: string, level: BudgetLevel | null = null): void {
  r.state = state;
  r.pending = null;
  r.ending = { code, level, message: cap(message) };
  emit(r, 'RUN_ENDED', null, null, state, level ? `${code} (${level}): ${message}` : `${code}: ${message}`);
}

function remainingOf(r: LoopRunRecord, loop: RegisteredLoop): Remaining {
  return {
    tokens: loop.budgets.maxTokens - r.usage.tokens,
    eur: loop.budgets.maxEur - r.usage.eur,
    wallClockMs: loop.budgets.maxWallClockMs - r.usage.wallClockMs,
  };
}

/** Run until the loop ends or a step waits for a person. */
function advance(r: LoopRunRecord, loop: RegisteredLoop, deps: LoopRunDeps, environment: FamilistaEnvironment): void {
  const steps = new Map(loop.steps.map((s) => [s.id, s]));
  for (;;) {
    // ── an iteration's end: the evaluator decides
    if (r.cursor.index >= loop.order.length) {
      const it = r.cursor.iteration;
      const met = deps.world.evaluate(it) === true;
      emit(r, 'ITERATION_EVALUATED', null, null, met ? 'MET' : 'NOT_MET',
        `iteration ${it}: ${loop.objective.metric} ${loop.objective.target} ${met ? 'met' : 'not met'} (${loop.objective.evaluator})`);
      if (met) return end(r, 'SUCCEEDED', 'OBJECTIVE_MET', `${loop.objective.metric} ${loop.objective.target} after ${it} iteration(s)`);
      if (it >= loop.budgets.maxIterations) {
        return end(r, 'ITERATION_LIMIT', 'ITERATION_LIMIT', `the objective is unmet after ${it} of ${loop.budgets.maxIterations} iterations`, 'maxIterations');
      }
      r.cursor = { iteration: it + 1, index: 0, attempt: 0, approved: false };
      r.usage.iterations = it + 1;
      emit(r, 'ITERATION_STARTED', null, null, null, `iteration ${it + 1} of at most ${loop.budgets.maxIterations}`);
      continue;
    }

    const step = steps.get(loop.order[r.cursor.index])!;
    const agent = deps.loops.agents.get(step.agent);
    // ── the context it started under
    if (!agent || contextOf(deps, loop) !== r.context) {
      return end(r, 'CONTEXT_CHANGED', 'APPROVAL_CONTEXT_CHANGED', 'the security context changed mid-run: what was validated no longer holds');
    }
    const identity = labIdentity(agent, r.scope);
    const effect = tool(step.tool)!.effect;
    // ── the stop: global, then scoped to this loop or agent
    if (killSwitchEngaged()) return end(r, 'STOPPED', 'KILL_SWITCH', `the global kill switch is engaged (${killSwitchReason() ?? 'no reason given'})`);
    const scoped = deps.stopGate?.verdict(identity, effect, loop.id);
    if (scoped?.stopped) return end(r, 'STOPPED', 'EMERGENCY_STOP', scoped.reason ?? 'stopped by the emergency stop');
    // ── the budgets already spent
    const remaining = remainingOf(r, loop);
    if (remaining.tokens <= 0) return end(r, 'BUDGET_EXHAUSTED', 'BUDGET_EXHAUSTED', `${loop.budgets.maxTokens} tokens are spent`, 'maxTokens');
    if (remaining.wallClockMs <= 0) return end(r, 'BUDGET_EXHAUSTED', 'BUDGET_EXHAUSTED', `${loop.budgets.maxWallClockMs} ms have passed`, 'maxWallClockMs');
    // ── authorization, as production decides it
    const decision = authorizeTool(identity, step.tool, environment, { loopId: loop.id });
    if (!decision.allowed) return end(r, 'REFUSED', 'TOOL_REFUSED', `step "${step.id}": ${decision.reason ?? 'refused'}`);
    // ── the gate: a person approves the action before it happens
    const gate = loop.gates.find((g) => g.step === step.id);
    if ((gate || decision.requiresApproval) && !r.cursor.approved) {
      r.state = 'WAITING_APPROVAL';
      r.pending = { stepId: step.id, approvers: [...(gate?.approvers ?? [loop.supervisor])] };
      emit(r, 'APPROVAL_REQUESTED', step.id, agent.id, null, `waits for ${r.pending.approvers.join(' or ')}`);
      return;
    }

    // ── the attempt, capped at what remains
    const attempt = r.cursor.attempt + 1;
    const out = deps.world.attempt({ stepId: step.id, operation: step.operation, agentId: agent.id, iteration: r.cursor.iteration, attempt, remaining });
    const spent = { tokens: whole(out.tokens), eur: whole(out.eur), wallClockMs: whole(out.elapsedMs) };
    r.usage.attempts += 1;
    r.usage.tokens += Math.min(spent.tokens, remaining.tokens);
    r.usage.eur += Math.min(spent.eur, remaining.eur);
    r.usage.wallClockMs += Math.min(spent.wallClockMs, remaining.wallClockMs);
    const signature = out.ok ? null : cap(String(out.signature || 'unspecified'), 120);
    emit(r, out.ok ? 'ATTEMPT_SUCCEEDED' : 'ATTEMPT_FAILED', step.id, agent.id, signature,
      `iteration ${r.cursor.iteration}, attempt ${attempt}: ${spent.tokens} tokens, ${spent.eur} EUR, ${spent.wallClockMs} ms`);
    const over = ([['maxTokens', 'tokens'], ['maxEur', 'eur'], ['maxWallClockMs', 'wallClockMs']] as const).find(([, k]) => spent[k] > remaining[k]);
    if (over) {
      return end(r, 'BUDGET_EXHAUSTED', 'BUDGET_EXHAUSTED', `step "${step.id}" was cut at the ${over[0]} budget (${loop.budgets[over[0]]}); its result is not used`, over[0]);
    }
    if (out.ok) { r.cursor = { iteration: r.cursor.iteration, index: r.cursor.index + 1, attempt: 0, approved: false }; continue; }

    // ── a failure: the same one twice stops it; otherwise a retry, while any are left
    if (r.signatures.includes(signature!)) {
      return end(r, 'REPEATED_FAILURE', 'REPEATED_FAILURE', `"${signature}" occurred twice; no further attempt is made`);
    }
    r.signatures.push(signature!);
    if (attempt > loop.budgets.maxRetriesPerStep) {
      return end(r, 'BUDGET_EXHAUSTED', 'BUDGET_EXHAUSTED', `step "${step.id}" failed ${attempt} time(s); ${loop.budgets.maxRetriesPerStep} retr${loop.budgets.maxRetriesPerStep === 1 ? 'y is' : 'ies are'} allowed`, 'maxRetriesPerStep');
    }
    r.cursor.attempt = attempt;
  }
}

const refusedResult = (code: string, message: string, record: LoopRunRecord | null = null): LoopRunResult =>
  ({ status: 'REFUSED', code, message, record });

/** Start a registered loop. Everything that would refuse it is checked before its first step. */
export function startLoopRun(
  input: { loopId: string; key: string; requester: Person; clubId?: string | null },
  deps: LoopRunDeps,
): LoopRunResult {
  const environment = deps.environment ?? currentEnvironment();
  const operators = deps.operators ?? LAB_OPERATORS;
  if (environment !== 'LAB') return refusedResult('ENVIRONMENT_NOT_LAB', `loops run in the Lab only; this process is ${environment}`);
  const loop = deps.loops.get(input.loopId);
  if (!loop) return refusedResult('LOOP_UNKNOWN', `no loop is registered as "${input.loopId}"`);
  if (typeof input.key !== 'string' || !RUN_KEY.test(input.key)) return refusedResult('KEY_INVALID', 'the run key is 1–63 lowercase letters, digits and hyphens');

  const clubId = input.clubId ?? null;
  const scope: PlanScope = loop.scope === 'CLUB' ? { kind: 'CLUB', clubId: String(clubId) } : { kind: 'PLATFORM' };
  const runId = `loop-${sha256(`${loop.id}@${loop.version}:${loop.digest}\n${input.key}\n${input.requester.userId}`).slice(0, 24)}`;
  const r: LoopRunRecord = {
    contract: LOOP_RUN_CONTRACT, runId, loop: { id: loop.id, version: loop.version, digest: loop.digest }, scope,
    requester: { userId: String(input.requester.userId), role: String(input.requester.role) }, key: input.key,
    context: contextOf(deps, loop), state: 'WAITING_APPROVAL', ending: null,
    usage: { iterations: 1, attempts: 0, tokens: 0, eur: 0, wallClockMs: 0 },
    cursor: { iteration: 1, index: 0, attempt: 0, approved: false }, signatures: [], pending: null, events: [],
  };
  emit(r, 'RUN_REQUESTED', null, null, null, `${loop.id}@${loop.version} by ${r.requester.role} ${r.requester.userId}`);
  const refuse = (code: string, message: string): LoopRunResult => { end(r, 'REFUSED', code, message); return refusedResult(code, message, r); };

  if (killSwitchEngaged()) return refuse('KILL_SWITCH', `the global kill switch is engaged (${killSwitchReason() ?? 'no reason given'}): nothing starts`);
  if (loop.lifecycle !== 'LAB') return refuse('LOOP_NOT_IN_LAB', `"${loop.id}" is ${loop.lifecycle}; only a LAB loop runs, and only in the Lab`);
  if (loop.scope === 'CLUB' ? !(typeof clubId === 'string' && LAB_REF.test(clubId)) : clubId !== null) {
    return refuse('SCOPE_INVALID', loop.scope === 'CLUB' ? 'a club loop runs for one synthetic lab-… club' : 'a platform loop runs for no club');
  }
  const denied = authorizeOperator(operators, r.requester, 'SUBMIT', scope);
  if (denied) return refuse(denied.code, denied.message);
  for (const s of loop.steps) {
    const op = deps.operations.get(s.operation);
    const agent = deps.loops.agents.get(s.agent);
    if (!op) return refuse('OPERATION_UNKNOWN', `step "${s.id}": no LAB operation is registered as "${s.operation}"`);
    if (op.tool !== s.tool) return refuse('OPERATION_TOOL_MISMATCH', `step "${s.id}": "${s.operation}" exercises "${op.tool}", not "${s.tool}"`);
    if (op.domain !== null && agent && op.domain !== agent.domain) {
      return refuse('OPERATION_DOMAIN_MISMATCH', `step "${s.id}": "${s.operation}" belongs to ${op.domain}; "${agent.id}" serves ${agent.domain}`);
    }
  }

  emit(r, 'ITERATION_STARTED', null, null, null, `iteration 1 of at most ${loop.budgets.maxIterations}`);
  advance(r, loop, deps, environment);
  return { status: 'STARTED', code: null, message: r.state, record: r };
}

/**
 * A person's decision on the step a run waits for. A decision from someone who
 * may not decide it is refused and recorded, and changes nothing else.
 */
export function decideLoopApproval(
  record: LoopRunRecord,
  input: { by: Decider; decision: 'APPROVED' | 'REJECTED'; waitedMs: number },
  deps: LoopRunDeps,
): LoopRunResult {
  const environment = deps.environment ?? currentEnvironment();
  if (environment !== 'LAB') return refusedResult('ENVIRONMENT_NOT_LAB', `decisions are taken in the Lab only; this process is ${environment}`);
  if (record.state !== 'WAITING_APPROVAL' || !record.pending) return refusedResult('NOT_WAITING', `run ${record.runId} is ${record.state}; nothing waits for a decision`, record);
  const r = clone(record);
  const pending = r.pending!;
  const by = input.by;
  const who = `${String(input.decision).toLowerCase()} on "${pending.stepId}" by ${String(by?.role)} ${String(by?.userId)}`;
  const refuse = (code: string, message: string): LoopRunResult => {
    emit(r, 'DECISION_REFUSED', pending.stepId, null, code, `${who}: ${message}`);
    return refusedResult(code, message, r);
  };

  // ── who may decide: the gate's approvers, of this run's scope, never the requester
  if (input.decision !== 'APPROVED' && input.decision !== 'REJECTED') return refuse('DECISION_INVALID', 'a decision is APPROVED or REJECTED');
  if (typeof by?.userId !== 'string' || !LAB_REF.test(by.userId)) return refuse('DECIDER_INVALID', 'a decider is a synthetic lab-… person');
  if (by.userId === r.requester.userId) return refuse('SELF_APPROVAL', `${by.userId} requested this run and does not decide it`);
  const owner = pending.approvers.includes('PLATFORM_OWNER') && by.role === 'SUPER_ADMIN' && by.clubId === null;
  const member = r.scope.kind === 'CLUB' && by.clubId === r.scope.clubId && pending.approvers.includes(by.role);
  if (!owner && !member) {
    return refuse('NOT_APPROVER', `${by.role}${by.clubId ? ` of ${by.clubId}` : ''} may not decide this; it waits for ${pending.approvers.join(' or ')}${r.scope.kind === 'CLUB' ? ` of ${r.scope.clubId}` : ''}`);
  }

  // ── what has happened while it waited
  const loop = deps.loops.get(r.loop.id);
  const waited = whole(input.waitedMs);
  emit(r, 'DECISION_RECEIVED', pending.stepId, null, input.decision, `${who}, after ${waited} ms`);
  if (killSwitchEngaged()) {
    end(r, 'STOPPED', 'KILL_SWITCH', `the global kill switch is engaged (${killSwitchReason() ?? 'no reason given'}): the decision is not applied`);
    return { status: 'UPDATED', code: null, message: r.state, record: r };
  }
  if (waited > APPROVAL_TTL_MS) {
    end(r, 'EXPIRED', 'APPROVAL_EXPIRED', `the decision came ${waited} ms after the request; an approval lapses after ${APPROVAL_TTL_MS} ms and is never approved by default`);
    return { status: 'UPDATED', code: null, message: r.state, record: r };
  }
  if (!loop || loop.digest !== r.loop.digest || contextOf(deps, loop) !== r.context) {
    emit(r, 'APPROVAL_DISCARDED', pending.stepId, null, 'APPROVAL_CONTEXT_CHANGED', `${who}: not applied`);
    end(r, 'CONTEXT_CHANGED', 'APPROVAL_CONTEXT_CHANGED', 'the security context changed while the run waited: the late decision is not applied');
    return { status: 'UPDATED', code: null, message: r.state, record: r };
  }
  const wallLeft = loop.budgets.maxWallClockMs - r.usage.wallClockMs;
  r.usage.wallClockMs += Math.min(waited, Math.max(0, wallLeft));
  if (waited > wallLeft) {
    end(r, 'BUDGET_EXHAUSTED', 'BUDGET_EXHAUSTED', `the wait outlasted the ${loop.budgets.maxWallClockMs} ms budget`, 'maxWallClockMs');
    return { status: 'UPDATED', code: null, message: r.state, record: r };
  }
  if (input.decision === 'REJECTED') {
    end(r, 'REJECTED', 'APPROVAL_REJECTED', `${by.role} ${by.userId} rejected step "${pending.stepId}"`);
    return { status: 'UPDATED', code: null, message: r.state, record: r };
  }

  emit(r, 'APPROVAL_APPLIED', pending.stepId, null, null, who);
  r.pending = null;
  r.cursor.approved = true;
  advance(r, loop, deps, environment);
  return { status: 'UPDATED', code: null, message: r.state, record: r };
}

/** A run that waited longer than an approval lives ends EXPIRED; it is never approved by default. */
export function expireLoopApproval(record: LoopRunRecord, waitedMs: number): LoopRunResult {
  if (record.state !== 'WAITING_APPROVAL') return refusedResult('NOT_WAITING', `run ${record.runId} is ${record.state}`, record);
  if (whole(waitedMs) <= APPROVAL_TTL_MS) return refusedResult('NOT_EXPIRED', `an approval lives ${APPROVAL_TTL_MS} ms`, record);
  const r = clone(record);
  end(r, 'EXPIRED', 'APPROVAL_EXPIRED', `no decision within ${APPROVAL_TTL_MS} ms; nothing is approved by default`);
  return { status: 'UPDATED', code: null, message: r.state, record: r };
}

/** Every reason this record is not a well-formed run: a broken chain, more than one end, usage past its budgets. */
export function verifyLoopRun(record: LoopRunRecord, loop: Pick<RegisteredLoop, 'budgets'>): string[] {
  const reasons: string[] = [];
  const chain = verifyChainFrom(record.events, LOOP_RUN_GENESIS);
  if (!chain.ok) reasons.push(`the trace chain breaks at event ${chain.brokenAt}`);
  const ends = record.events.filter((e) => e.type === 'RUN_ENDED');
  if (isTerminal(record.state) ? ends.length !== 1 || ends[0].code !== record.state : ends.length !== 0) {
    reasons.push(`a ${record.state} run has ${ends.length} end event(s)`);
  }
  if (isTerminal(record.state) && ends.length === 1 && record.events[record.events.length - 1] !== ends[0]) reasons.push('events follow the end');
  const b = loop.budgets;
  if (record.usage.tokens > b.maxTokens) reasons.push('tokens exceed the budget');
  if (record.usage.eur > b.maxEur) reasons.push('euros exceed the budget');
  if (record.usage.wallClockMs > b.maxWallClockMs) reasons.push('wall-clock time exceeds the budget');
  if (record.usage.iterations > b.maxIterations) reasons.push('iterations exceed the budget');
  return reasons;
}
