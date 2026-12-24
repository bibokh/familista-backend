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
//
// While it waits, the Owner may ask for the result of a check run they started by
// hand on GitHub (Office M4b-1). Quality Assurance reads it with its one read-only
// tool, under the same stop and authorisation, and the reading is appended to the
// same chain. The prepared values come from the recorded brief, never from the
// caller, and a decided objective takes no further reading: its record is final.
//
// An approved development brief may be handed to a separate Claude Code session
// (Office M5-1). The hand-off is an office run of its own, started by the Owner from
// the approved objective: the same steps write one text, which the Owner carries to
// the session themselves. While that run waits, the Owner may ask for a follow-up:
// the pull request that carries the hand-off and the checks on its head are read with
// the read-only tools, judged by fixed rules (handoff.ts) and appended to the chain.
// Nothing here starts a session, opens, approves, merges or re-runs anything.

import { randomUUID } from 'crypto';
import type { PrismaClient } from '@prisma/client';
import { currentEnvironment, isLab } from '../environment';
import { authorizeTool, type AgentIdentity } from '../intelligence/agents';
import { readStopNow, verdictFor } from '../intelligence/emergency-stop';
import { chainHash } from '../agents/trace-chain';
import { LOOP_RUN_CONTRACT, LOOP_RUN_GENESIS, loadLoopRun, persistLoopRun, type StoredLoopRun } from '../loop-runs/run-store';
import { decidePlatformApproval, expirePlatformApprovals, requestPlatformApproval, type DecisionResult } from '../loop-runs/platform-approvals';
import { runAsOwner, runAsSystem } from '../../security/db-context';
import { inContextTransaction } from '../../security/rls-client';
import { ConflictError, NotFoundError } from '../../utils/errors';
import { officeAgentRegistry } from './organisation';
import { OFFICE_LOOP_ID, officeContextDigest, officeLoop, readsFor, SETTABLE_KINDS, type OfficeStepId } from './loop';
import { factsOn, runOperation, withReading, type Objective, type StepOutputs } from './operations';
import type { CiReading, ImplementationReading } from './delivery';
import { inputFor } from './development';
import { FOLLOW_UPS_PER_HANDOFF, handoffRefusal, judgeFollowUp, type FollowUp, type HandoffRefusal } from './handoff';
import { approvedBrief, detailOf, engineeringIn, FOLLOW_UP_EVENT, followUpsIn, handoffKeyPrefix, handoffsOf, lapsedApproval, objectiveIn } from './handoff-store';
import { checkedRequest, type ReproduceRequest } from './reproduce';
import { readTool, type ReadInput, type ToolReading } from './tools';

/** Who requests the Owner's decision: the Executive Director agent, never the Owner (no one decides their own request). */
export const OFFICE_APPROVAL_REQUESTER = 'platform.office-executive' as const;
export const OWNER_ROLE = 'PLATFORM_OWNER' as const;

/** Refuses outside the Lab. Every writing export calls this first. */
export function assertOfficeLab(env: NodeJS.ProcessEnv = process.env): void {
  if (!isLab(env)) throw new ConflictError(`The office runs objectives in the Lab only; this server is ${currentEnvironment(env)}.`);
}

export { officeContextDigest } from './loop';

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

/** The stored record gained an event, or was closed, after this one was loaded: run-store.ts refuses to write over it. */
const recordMoved = (err: unknown): boolean => /does not extend the stored chain|which is final/.test((err as Error)?.message ?? '');

/**
 * Add a reading to a stored record. Of readings made at the same moment one is recorded and every other is refused, also
 * when they are identical byte for byte: the store is idempotent and accepts the repeat without adding it, so the caller
 * that added nothing did not record this reading, and must not act (ask the Owner again) as if it had. The store retries
 * only transactions the database rolled back, so a caller never takes its own write for another's.
 */
async function recordReading(db: PrismaClient, record: StoredLoopRun): Promise<void> {
  const { appended } = await persistLoopRun(db, record);
  if (appended === 0) throw new Error(`loop run ${record.runId}: the record does not extend the stored chain (this reading is already stored)`);
}

export interface StartResult { runId: string; state: string; approvalId: string | null; verdict: string | null }

/**
 * The Owner sets an objective; the office runs it to its gate. The steps are computed first, each after the
 * stop and its tool allow it, then the run is written in one transaction as the Owner, then the decision is requested.
 */
export async function startObjective(db: PrismaClient, owner: { userId: string }, objective: Objective, now: () => number = Date.now): Promise<StartResult> {
  assertOfficeLab();
  // A hand-off starts from an approved brief (handOffObjective), never as an objective of its own.
  if (!(SETTABLE_KINDS as readonly string[]).includes(objective.kind ?? 'GENERAL') || objective.source !== undefined) throw new ConflictError('This kind of objective is not set directly.');
  return runObjective(db, owner, objective, now, null);
}

async function runObjective(db: PrismaClient, owner: { userId: string }, objective: Objective, now: () => number, key: string | null): Promise<StartResult> {
  const loop = officeLoop();
  const kind = objective.kind ?? 'GENERAL';
  const runId = randomUUID();
  let facts = factsOn(await runAsSystem('office-read-facts', () => readToday(db)), runId);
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
      detail: { question: outputs.report?.decision.code ?? 'APPROVE_PLAN', verdict: outputs.report?.verdict ?? null, recommendation: outputs.report?.recommendation ?? null } });
  }

  const record: StoredLoopRun = {
    contract: LOOP_RUN_CONTRACT, runId,
    loop: { id: loop.id, version: loop.version, digest: loop.digest },
    scope: { kind: 'PLATFORM' },
    requester: { userId: owner.userId, role: OWNER_ROLE },
    key: key ?? `office-${facts.today.replace(/-/g, '')}-${runId.slice(0, 8)}`,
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

/** At most this many result readings in one objective's record: each is up to three requests to GitHub. */
export const RESULT_READS_PER_OBJECTIVE = 12;
export const RESULT_READER = 'platform.office-quality' as const;

/** The prepared run an objective's recorded brief holds under this request id, or null. */
function preparedIn(events: Event[], requestId: string): ReproduceRequest | null {
  return checkedRequest(engineeringIn(events)?.output.brief?.runs?.items.find((x) => x.id === requestId) ?? null);
}

export type ResultRead =
  | { status: 'READ'; seq: number; available: boolean; reason: string | null; outcome: string | null }
  | { status: 'REFUSED'; seq: number; code: 'STOPPED' | 'REFUSED'; reason: string };

/**
 * One reading of a prepared run's result, asked for by the Owner and recorded in the objective it belongs to. It
 * reads; it starts, repeats and cancels nothing on GitHub.
 */
export async function readObjectiveResult(db: PrismaClient, runId: string, requestId: string, now: () => number = Date.now): Promise<ResultRead> {
  assertOfficeLab();
  const run = await runAsSystem('office-objective-read', () => loadLoopRun(db, runId));
  if (!run || run.loop.id !== OFFICE_LOOP_ID) throw new NotFoundError('Office objective');
  const request = preparedIn(run.events, requestId);
  if (!request) throw new NotFoundError('Prepared check run');
  if (run.state !== 'WAITING_APPROVAL') throw new ConflictError('This objective is closed: its record takes no further reading.');
  const reads = run.events.filter((e) => e.taskId === 'review' && e.code === 'readDispatchResult').length;
  if (reads >= RESULT_READS_PER_OBJECTIVE) throw new ConflictError(`This objective holds ${reads} result readings, the most it takes.`);

  const events = [...run.events];
  const t0 = now();
  const read = await readAsAgent(db, identityOf(RESULT_READER), 'readDispatchResult', OFFICE_LOOP_ID, { dispatch: request });
  let result: ResultRead;
  if ('refused' in read) {
    const { code, reason } = read.refused;
    append(events, { type: 'tool.refused', taskId: 'review', agentId: RESULT_READER, code: 'readDispatchResult',
      detail: { tool: 'readDispatchResult', refused: code, reason, request: request.id, askedBy: OWNER_ROLE } });
    result = { status: 'REFUSED', seq: events.length, code, reason };
  } else {
    const { tool, source, available, reason, digest, value, input } = read.reading;
    append(events, { type: 'tool.read', taskId: 'review', agentId: RESULT_READER, code: tool,
      detail: { tool, source, available, reason, digest, value, ...(input ? { input } : {}), askedBy: OWNER_ROLE, ms: Math.max(0, now() - t0) } });
    result = { status: 'READ', seq: events.length, available, reason, outcome: (value as { outcome?: string } | null)?.outcome ?? null };
  }
  try {
    await runAsSystem('office-objective-result', () => recordReading(db, { ...run, events }));
  } catch (err) {
    // Decided, or read a second time, while GitHub was answering: the stored record stands and this reading is dropped.
    if (recordMoved(err)) throw new ConflictError('The objective changed while the result was being read. Nothing was recorded; read it again.');
    throw err;
  }
  return result;
}

// ── the hand-off of an approved brief, and its pull request (Office M5-1) ─────

const HANDOFF_REFUSED: Readonly<Record<HandoffRefusal, string>> = Object.freeze({
  NOT_A_BRIEF: 'This objective wrote no development brief.',
  NOT_APPROVED: 'Only a brief the Owner approved is handed off.',
  RECORD_BROKEN: 'The recorded history of this brief does not verify.',
  CONTEXT_CHANGED: 'This brief was approved for another version of the office: set the objective again.',
  NO_START_COMMIT: 'This brief names no commit of this repository to start from.',
  ALREADY_OPEN: 'A hand-off of this brief is still open.',
  ALREADY_DONE: 'This brief was handed off, and its follow-up is closed as done.',
});

/**
 * The Owner hands off a brief they approved. The brief, its approval and the hand-offs already made of it are read from
 * the L2 record; what the caller sends is only which objective. The run's key is the source's id and a number, which the
 * database holds once, so two requests at the same moment record one hand-off.
 */
export async function handOffObjective(db: PrismaClient, owner: { userId: string }, sourceRunId: string, now: () => number = Date.now): Promise<StartResult> {
  assertOfficeLab();
  const { source, earlier } = await runAsSystem('office-handoff-check', async () => {
    const found = await approvedBrief(db, sourceRunId);
    return { source: found, earlier: found ? await handoffsOf(db, found.runId) : [] };
  });
  if (!source) throw new NotFoundError('Office objective');
  const refused = handoffRefusal(source, earlier);
  if (refused) throw new ConflictError(HANDOFF_REFUSED[refused]);
  try {
    return await runObjective(db, owner, { ...source.objective, kind: 'IMPLEMENTATION', source: source.runId }, now, `${handoffKeyPrefix(source.runId)}${earlier.length + 1}`);
  } catch (err) {
    if ((err as { code?: string })?.code === 'P2002') throw new ConflictError(HANDOFF_REFUSED.ALREADY_OPEN);
    throw err;
  }
}

const FOLLOWER = 'platform.office-project' as const;
const CHECKS_READER = 'platform.office-engineering' as const;
const JUDGE = 'platform.office-quality' as const;

export type FollowUpRead =
  | { status: 'READ'; seq: number; outcome: FollowUp['outcome']; reason: string | null; askedAgain: boolean }
  | { status: 'REFUSED'; seq: number; code: 'STOPPED' | 'REFUSED'; reason: string };

/**
 * One follow-up of a hand-off, asked for by the Owner: the Project Manager reads the pull request, Software Engineering
 * the checks on its head, Quality Assurance judges. Each reading is stopped by the emergency stop, authorised and
 * recorded like every other; a refusal is recorded and ends the follow-up there. One request, one follow-up: nothing is
 * polled or repeated, and GitHub is only read.
 */
export async function followHandoff(db: PrismaClient, runId: string, now: () => number = Date.now): Promise<FollowUpRead> {
  assertOfficeLab();
  const { run, lapsed } = await runAsSystem('office-handoff-read', async () => {
    const found = await loadLoopRun(db, runId);
    return { run: found, lapsed: found && found.loop.id === OFFICE_LOOP_ID ? await lapsedApproval(db, runId) : null };
  });
  if (!run || run.loop.id !== OFFICE_LOOP_ID) throw new NotFoundError('Office objective');
  const handoff = engineeringIn(run.events)?.output.handoff ?? null;
  if (!handoff) throw new NotFoundError('Hand-off');
  if (run.state !== 'WAITING_APPROVAL') throw new ConflictError('This follow-up is closed: its record takes no further reading.');
  if (!handoff.digest) throw new ConflictError('Nothing was handed off: the brief\'s subject changed after it was approved.');
  const reads = run.events.filter((e) => e.code === 'readImplementation').length;
  if (reads >= FOLLOW_UPS_PER_HANDOFF) throw new ConflictError(`This follow-up holds ${reads} readings, the most it takes.`);

  const events = [...run.events];
  let result: FollowUpRead | null = null;
  const read = async (agentId: string, taskId: string, tool: string, input: ReadInput): Promise<ToolReading | null> => {
    const t0 = now();
    const got = await readAsAgent(db, identityOf(agentId), tool, OFFICE_LOOP_ID, input);
    if ('refused' in got) {
      const { code, reason } = got.refused;
      append(events, { type: 'tool.refused', taskId, agentId, code: tool, detail: { tool, refused: code, reason, handoff: handoff.id, askedBy: OWNER_ROLE } });
      result = { status: 'REFUSED', seq: events.length, code, reason };
      return null;
    }
    const { source, available, reason, digest, value, input: asked } = got.reading;
    append(events, { type: 'tool.read', taskId, agentId, code: tool,
      detail: { tool, source, available, reason, digest, value, ...(asked ? { input: asked } : {}), askedBy: OWNER_ROLE, ms: Math.max(0, now() - t0) } });
    return got.reading;
  };
  const cite = (r: ToolReading, seq: number) => ({ tool: r.tool, seq, digest: r.digest, available: r.available });

  const pull = await read(FOLLOWER, 'organise', 'readImplementation', { handoff: { id: handoff.id, branch: handoff.branch, digest: handoff.digest } });
  const citations = pull ? [cite(pull, events.length)] : [];
  const found = pull?.available ? (pull.value as ImplementationReading) : null;
  let ci: ToolReading | null = null;
  if (found?.pull) {
    ci = await read(CHECKS_READER, 'engineering', 'readCiResults', { commit: found.pull.headSha });
    if (ci) citations.push(cite(ci, events.length));
  }
  if (!result && pull) {
    const stop = verdictFor(await readStopNow(), { agentId: identityOf(JUDGE).agentId, loopId: OFFICE_LOOP_ID }, 'DRAFT');
    const allowed = stop.stopped ? null : authorizeTool(identityOf(JUDGE), 'createReport', currentEnvironment(), { loopId: OFFICE_LOOP_ID });
    if (stop.stopped || !allowed?.allowed) {
      const code = stop.stopped ? 'STOPPED' : 'REFUSED';
      const reason = stop.stopped ? (stop.reason ?? 'Stopped by the emergency stop') : (allowed?.reason ?? 'Refused');
      append(events, { type: 'tool.refused', taskId: 'review', agentId: JUDGE, code: 'createReport', detail: { tool: 'createReport', refused: code, reason, handoff: handoff.id, askedBy: OWNER_ROLE } });
      result = { status: 'REFUSED', seq: events.length, code, reason };
    } else {
      const followUp = judgeFollowUp(handoff, found ?? { gap: pull.reason ?? 'UNREADABLE' },
        ci ? (ci.available ? (ci.value as CiReading) : { gap: ci.reason ?? 'UNREADABLE' }) : null, followUpsIn(run.events), citations);
      append(events, { type: FOLLOW_UP_EVENT, taskId: 'review', agentId: JUDGE, code: followUp.outcome, detail: { handoff: handoff.id, followUp, askedBy: OWNER_ROLE } });
      result = { status: 'READ', seq: events.length, outcome: followUp.outcome, reason: followUp.reason, askedAgain: !!lapsed };
      // A decision is asked for at most 24 hours (the database's rule), and a pull request can take longer. The Owner
      // is asked again on what was just read; the lapsed request stays in the record as expired.
      if (lapsed) {
        append(events, { type: 'approval.requested', taskId: 'report', agentId: OFFICE_APPROVAL_REQUESTER, code: OWNER_ROLE,
          detail: { question: 'CLOSE_FOLLOW_UP', askedAgain: true, outcome: followUp.outcome } });
      }
    }
  }
  if (!result) throw new Error('A follow-up ended without a result');
  const done: FollowUpRead = result;
  try {
    await runAsSystem('office-handoff-follow', () => recordReading(db, { ...run, events }));
  } catch (err) {
    if (recordMoved(err)) throw new ConflictError('The follow-up changed while the pull request was being read. Nothing was recorded; read it again.');
    throw err;
  }
  if (lapsed && done.status === 'READ') {
    const objective = objectiveIn(run.events);
    await runAsSystem('office-approval-request', async () => {
      await expirePlatformApprovals(db, lapsed);
      await requestPlatformApproval(db, {
        kind: 'PLATFORM_CHANGE', agentId: OFFICE_APPROVAL_REQUESTER, loopId: OFFICE_LOOP_ID, loopRunId: runId,
        requesterId: OFFICE_APPROVAL_REQUESTER, contextDigest: run.context,
        dossier: { objective: (objective?.title ?? '').slice(0, 120), ...(objective?.subject ? { subject: objective.subject } : {}), handoff: handoff.id, outcome: done.outcome },
      });
    });
  }
  return done;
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
  // A result reading may be recorded between loading the run and closing it. The decision is already made, so the
  // record is loaded again and closed on top of it, a bounded number of times.
  const close = async (): Promise<string> => {
    const run = await loadLoopRun(db, runId);
    if (!run) throw new NotFoundError('Office objective');
    if (run.state !== 'WAITING_APPROVAL') return run.state;
    const events = [...run.events];
    append(events, { type: 'approval.decided', taskId: 'report', agentId: null, code: closing,
      detail: { approvalId, decidedBy: closing === 'EXPIRED' ? null : OWNER_ROLE, reason: closing === 'REJECTED' ? (reason ?? '').slice(0, 500) : null,
        // What a hand-off's pull request amounted to when its follow-up was closed; null when it was never read.
        ...(objectiveIn(run.events)?.kind === 'IMPLEMENTATION' ? { outcome: followUpsIn(run.events).pop()?.outcome ?? null } : {}) } });
    const state = closing === 'APPROVED' ? 'SUCCEEDED' : closing;
    await persistLoopRun(db, { ...run, events, state, pending: null,
      cursor: { ...run.cursor, approved: closing === 'APPROVED' },
      ending: closing === 'APPROVED' ? null : { code: closing, level: 'gate', message: closing === 'REJECTED' ? 'Rejected by the Owner' : 'The decision expired' } });
    return state;
  };
  const runState = await runAsSystem('office-objective-close', async () => {
    for (let attempt = 1; ; attempt += 1) {
      try { return await close(); } catch (err) { if (attempt >= 4 || !recordMoved(err)) throw err; }
    }
  });
  return { decision: result, runState };
}
