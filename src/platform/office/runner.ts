// The office loop, run: in the Lab, recorded, stopped by the emergency stop, decided by the Owner
// ─────────────────────────────────────────────────────────────────────────────
// The only code under src/ that writes FLEAO L2 records, and it does so only in a
// LAB process: every export that writes calls assertOfficeLab() first, and each
// step is also authorised as a LAB agent identity, which authorizeTool refuses in
// any other environment. L2 stays LAB-only.
//
// One objective is one platform loop run (LoopRun, scope PLATFORM). It is started
// under runAsOwner by the Owner, in person, as its requester (the database's
// LoopRun_guard insists), and every step is hash-chained LoopRunEvents. Before
// each step the emergency stop is read and the step's report tool is authorised,
// then each read-only tool the step needs for this kind of objective (loop.ts
// OFFICE_READS) is stopped, authorised and read in turn, and every reading is
// recorded as a tool.read event before the step's operation uses it. A HALT on
// everything, or on this loop, ends the run STOPPED; a tool the agent does not
// hold, or any other refusal, ends it REFUSED. Either is recorded at that step.
//
// The consolidated report waits at the loop's gate as a PlatformApprovalRequest,
// requested by the Executive Director agent on a named system path. The Owner
// alone decides it (runAsOwner and the database's guard), and the decision closes
// the run SUCCEEDED or REJECTED. Nothing runs after it: the follow-up work it
// lists is for people to carry out.

import { randomUUID } from 'crypto';
import type { PrismaClient } from '@prisma/client';
import { currentEnvironment, isLab } from '../environment';
import { authorizeTool, type AgentIdentity } from '../intelligence/agents';
import { readStopNow, verdictFor } from '../intelligence/emergency-stop';
import { chainHash, digestOf } from '../agents/trace-chain';
import { LOOP_RUN_CONTRACT, LOOP_RUN_GENESIS, loadLoopRun, persistLoopRun, type StoredLoopRun } from '../loop-runs/run-store';
import { decidePlatformApproval, requestPlatformApproval, type DecisionResult } from '../loop-runs/platform-approvals';
import { runAsOwner, runAsSystem } from '../../security/db-context';
import { inContextTransaction } from '../../security/rls-client';
import { ConflictError, NotFoundError } from '../../utils/errors';
import { OFFICE_CONTRACT, officeAgentRegistry } from './organisation';
import { OFFICE_LOOP_ID, officeLoop, readsFor, type OfficeStepId } from './loop';
import { factsOn, runOperation, withReading, type Objective, type StepOutputs } from './operations';
import { inputFor } from './development';
import { readTool, type ReadInput, type ToolReading } from './tools';

/** Who requests the Owner's decision: the Executive Director agent, never the Owner (no one decides their own request). */
export const OFFICE_APPROVAL_REQUESTER = 'platform.office-executive' as const;
export const OWNER_ROLE = 'PLATFORM_OWNER' as const;

/** Refuses outside the Lab. Every writing export calls this first. */
export function assertOfficeLab(env: NodeJS.ProcessEnv = process.env): void {
  if (!isLab(env)) throw new ConflictError(`The office runs objectives in the Lab only; this server is ${currentEnvironment(env)}.`);
}

/** The security context an approval is asked and decided in: the office's agents and its loop, by digest. */
export function officeContextDigest(): string {
  const loop = officeLoop();
  return digestOf({ contract: OFFICE_CONTRACT, agents: officeAgentRegistry().digest(), loop: `${loop.id}@${loop.version}:${loop.digest}` });
}

/** The date the work is planned from, on the database's clock. Everything else the agents know, their tools read. */
export async function readToday(db: PrismaClient): Promise<string> {
  const [{ now }] = await db.$queryRaw<Array<{ now: Date }>>`SELECT now() AS now`;
  return now.toISOString().slice(0, 10);
}

export type ReadOutcome = { refused: { code: 'STOPPED' | 'REFUSED'; reason: string } } | { reading: ToolReading };

/**
 * One agent reads with one tool: the emergency stop first (a HALT stops reading too), then authorizeTool (the tool is
 * registered, held, LAB in the Lab, within the agent's autonomy), then the read. Nothing is read when either refuses.
 */
export async function readAsAgent(
  db: PrismaClient, identity: AgentIdentity, toolKey: string, loopId: string = OFFICE_LOOP_ID, input: ReadInput | null = null,
): Promise<ReadOutcome> {
  const stop = verdictFor(await readStopNow(), { agentId: identity.agentId, loopId }, 'READ');
  if (stop.stopped) return { refused: { code: 'STOPPED', reason: stop.reason ?? 'Stopped by the emergency stop' } };
  const allowed = authorizeTool(identity, toolKey, currentEnvironment(), { loopId });
  if (!allowed.allowed) return { refused: { code: 'REFUSED', reason: allowed.reason ?? 'Refused' } };
  return { reading: await readTool(db, toolKey, input) };
}

export const identityOf = (agentId: string): AgentIdentity => {
  const a = officeAgentRegistry().get(agentId);
  if (!a) throw new Error(`No office agent is registered as "${agentId}"`);
  return { agentId: `lab:${a.id}@${a.version}`, type: a.domain, name: a.title, status: 'ACTIVE', environment: 'LAB',
    scope: { clubId: null }, tools: [...a.tools], autonomy: a.autonomyCeiling, ownerUserId: null };
};

type Event = StoredLoopRun['events'][number];
function append(events: Event[], e: { type: string; taskId: string | null; agentId: string | null; code: string | null; detail: unknown }): void {
  const prev = events.length ? events[events.length - 1].hash : LOOP_RUN_GENESIS;
  const base = { seq: events.length + 1, type: e.type, taskId: e.taskId, agentId: e.agentId, code: e.code, detail: JSON.stringify(e.detail), prev };
  events.push({ ...base, hash: chainHash(base) });
}

export interface StartResult { runId: string; state: string; approvalId: string | null; verdict: string | null }

/**
 * The Owner sets an objective; the office runs it to its gate. The steps are computed first, each after the
 * stop and its tool allow it, then the run is written in one transaction as the Owner, then the decision is requested.
 */
export async function startObjective(db: PrismaClient, owner: { userId: string }, objective: Objective, now: () => number = Date.now): Promise<StartResult> {
  assertOfficeLab();
  const loop = officeLoop();
  const kind = objective.kind ?? 'GENERAL';
  let facts = factsOn(await runAsSystem('office-read-facts', () => readToday(db)));
  const events: Event[] = [];
  append(events, { type: 'run.started', taskId: null, agentId: null, code: 'OBJECTIVE', detail: { objective: { ...objective, kind }, facts: { today: facts.today, kind } } });

  const outputs: StepOutputs = {};
  const started = now();
  let state: StoredLoopRun['state'] = 'WAITING_APPROVAL';
  let ending: StoredLoopRun['ending'] = null;
  let done = 0;
  for (const stepId of loop.order as OfficeStepId[]) {
    const step = loop.steps.find((s) => s.id === stepId);
    if (!step) throw new Error(`The office loop has no step "${stepId}"`);
    const identity = identityOf(step.agent);
    const stop = verdictFor(await readStopNow(), { agentId: identity.agentId, loopId: loop.id }, 'DRAFT');
    const allowed = stop.stopped ? null : authorizeTool(identity, step.tool, currentEnvironment(), { loopId: loop.id });
    if (stop.stopped || !allowed?.allowed) {
      const code = stop.stopped ? 'STOPPED' : 'REFUSED';
      const reason = stop.stopped ? (stop.reason ?? 'Stopped by the emergency stop') : (allowed?.reason ?? 'Refused');
      append(events, { type: 'step.refused', taskId: stepId, agentId: step.agent, code, detail: { reason } });
      state = code; ending = { code, level: 'step', message: `${stepId}: ${reason}`.slice(0, 500) };
      break;
    }
    const t0 = now();
    let refusal: { code: 'STOPPED' | 'REFUSED'; reason: string; tool: string } | null = null;
    for (const toolKey of readsFor(kind, stepId, objective)) {
      const r0 = now();
      // A development tool's input comes from the objective and the readings before it, never from what the subject says.
      const read = await readAsAgent(db, identity, toolKey, loop.id, inputFor(toolKey, { ...objective, kind }, facts));
      if ('refused' in read) { refusal = { ...read.refused, tool: toolKey }; break; }
      const { tool, source, available, reason, digest, value, input } = read.reading;
      append(events, { type: 'tool.read', taskId: stepId, agentId: step.agent, code: tool,
        detail: { tool, source, available, reason, digest, value, ...(input ? { input } : {}), ms: Math.max(0, now() - r0) } });
      facts = withReading(facts, read.reading, events.length);
    }
    if (refusal) {
      append(events, { type: 'step.refused', taskId: stepId, agentId: step.agent, code: refusal.code, detail: { reason: refusal.reason, tool: refusal.tool } });
      state = refusal.code; ending = { code: refusal.code, level: 'step', message: `${stepId}: ${refusal.tool}: ${refusal.reason}`.slice(0, 500) };
      break;
    }
    const output = runOperation(stepId, objective, facts, outputs);
    (outputs as Record<string, unknown>)[stepId] = output;
    append(events, { type: 'step.completed', taskId: stepId, agentId: step.agent, code: step.operation,
      detail: { inputs: step.dependsOn, output, ms: Math.max(0, now() - t0) } });
    done += 1;
    if (now() - started > loop.budgets.maxWallClockMs) {
      state = 'BUDGET_EXHAUSTED'; ending = { code: 'BUDGET_EXHAUSTED', level: 'maxWallClockMs', message: `over ${loop.budgets.maxWallClockMs} ms` };
      break;
    }
  }
  const gated = state === 'WAITING_APPROVAL';
  if (gated) {
    append(events, { type: 'approval.requested', taskId: 'report', agentId: OFFICE_APPROVAL_REQUESTER, code: OWNER_ROLE,
      detail: { question: 'APPROVE_PLAN', verdict: outputs.report?.verdict ?? null, recommendation: outputs.report?.recommendation ?? null } });
  }

  const runId = randomUUID();
  const record: StoredLoopRun = {
    contract: LOOP_RUN_CONTRACT, runId,
    loop: { id: loop.id, version: loop.version, digest: loop.digest },
    scope: { kind: 'PLATFORM' },
    requester: { userId: owner.userId, role: OWNER_ROLE },
    key: `office-${facts.today.replace(/-/g, '')}-${runId.slice(0, 8)}`,
    context: officeContextDigest(),
    state, ending,
    usage: { iterations: 1, attempts: done, tokens: 0, eur: 0, wallClockMs: Math.max(0, now() - started) },
    cursor: { iteration: 1, index: done, attempt: 0, approved: false },
    signatures: [],
    pending: gated ? { stepId: 'report', approvers: [OWNER_ROLE] } : null,
    events,
  };
  await runAsOwner('office-objective-start', owner, () => persistLoopRun(db, record));

  let approvalId: string | null = null;
  if (gated) {
    const req = await runAsSystem('office-approval-request', () => requestPlatformApproval(db, {
      kind: 'PLATFORM_CHANGE', agentId: OFFICE_APPROVAL_REQUESTER, loopId: loop.id, loopRunId: runId,
      requesterId: OFFICE_APPROVAL_REQUESTER, contextDigest: record.context,
      dossier: { objective: objective.title.slice(0, 120), ...(objective.subject ? { subject: objective.subject } : {}), verdict: outputs.report?.verdict ?? null,
        recommendation: outputs.report?.recommendation ?? null, followUps: outputs.report?.followUps.length ?? 0 },
    }));
    approvalId = req.id;
  }
  return { runId, state, approvalId, verdict: outputs.report?.verdict ?? outputs.review?.verdict ?? null };
}

export interface DecideResult { decision: DecisionResult; runState: string | null }

/**
 * The Owner decides an office approval. The decision itself is the L2 service's (Owner only, never the requester,
 * never after expiry, never in another context); this closes the run it belongs to with what was decided.
 */
export async function decideObjective(
  db: PrismaClient, owner: { userId: string }, approvalId: string, decision: 'APPROVED' | 'REJECTED', reason: string | null,
): Promise<DecideResult> {
  assertOfficeLab();
  const row = await runAsSystem('office-approval-read', () => inContextTransaction(db, (tx) => tx.platformApprovalRequest.findUnique({
    where: { id: approvalId }, select: { id: true, loopId: true, loopRunId: true },
  })));
  if (!row || row.loopId !== OFFICE_LOOP_ID || !row.loopRunId) throw new NotFoundError('Office decision');
  const result = await decidePlatformApproval(db, owner, { id: approvalId, decision, reason, contextNow: officeContextDigest() });
  const closing = result.status === 'DECIDED' ? result.decision : result.code === 'APPROVAL_EXPIRED' ? 'EXPIRED' : null;
  if (!closing) return { decision: result, runState: null };
  const runId = row.loopRunId;
  const runState = await runAsSystem('office-objective-close', async () => {
    const run = await loadLoopRun(db, runId);
    if (!run) throw new NotFoundError('Office objective');
    if (run.state !== 'WAITING_APPROVAL') return run.state;
    const events = [...run.events];
    append(events, { type: 'approval.decided', taskId: 'report', agentId: null, code: closing,
      detail: { approvalId, decidedBy: closing === 'EXPIRED' ? null : OWNER_ROLE, reason: closing === 'REJECTED' ? (reason ?? '').slice(0, 500) : null } });
    const state = closing === 'APPROVED' ? 'SUCCEEDED' : closing;
    await persistLoopRun(db, { ...run, events, state, pending: null,
      cursor: { ...run.cursor, approved: closing === 'APPROVED' },
      ending: closing === 'APPROVED' ? null : { code: closing, level: 'gate', message: closing === 'REJECTED' ? 'Rejected by the Owner' : 'The decision expired' } });
    return state;
  });
  return { decision: result, runState };
}
