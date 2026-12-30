// Familista — AI Agent worker (Phase C)
// ─────────────────────────────────────────────────────────────────────────
// Polling worker that drains AIAgentJob rows in PENDING status.
//
// Per tick:
//   1. Pick one PENDING job (oldest first), mark RUNNING in a CAS-style
//      update guarded by `where: { status: PENDING }` so two workers can
//      coexist safely (we ship single-instance for Phase C but the lock
//      is correct either way).
//   2. Build the system prompt by agent kind.
//   3. Call llmCall(...).
//   4. Persist output + status + cost.
//
// Lives in-process inside the API container — fine for Phase C. Phase D
// can lift this into a dedicated worker dyno without code change because
// the table is the only contract.

import { AIAgent, AutomationStatus, Prisma } from '@prisma/client';
import { prisma } from '../config/database';
import { logger } from '../utils/logger';
import { llmCall, llmStatus } from '../services/llm-adapter.service';
import {
  publishAIAgentStarted, publishAIAgentCompleted, publishAIAgentFailed,
} from '../fabric/producers/ai.producer';
import { runDeterministicHandler } from './agent-handlers';
import { runInClubContext } from '../security/db-context';
import { getJobApproval, requestApproval } from '../security/ai-approval.service';
import { authorizeAgentJob, jobLoopId } from '../platform/intelligence/agent-jobs';
import {
  readStopNow, verdictFor, guardEffect, StoppedError,
  type StopEffect, type StopSubject, type StopVerdict,
} from '../platform/intelligence/emergency-stop';
import { withEffectScope, type EffectScope } from './agent-effects';
import { logSecurityEvent } from '../security/security-event.service';
import { recordDecision, impactFor } from '../services/ai-agent-decision.service';
import {
  publishSystemServiceStarted, publishSystemServiceStopped,
} from '../fabric/producers/system.producer';

const TICK_MS = 4_000;
const STALE_RUNNING_MS = 10 * 60 * 1000;   // a job running > 10 min is considered stalled

let _running = false;
let _timer:   ReturnType<typeof setTimeout> | null = null;

// ─────────────────────────────────────────────────────────────────────────
// Per-agent system prompts — short, opinionated, deterministic ordering.
// Worker passes job.input verbatim as the user prompt; agent decides shape.
// ─────────────────────────────────────────────────────────────────────────
const SYSTEM_BY_AGENT: Record<AIAgent, string> = {
  CLUB_MANAGER:
    'You are the Familista Club Manager agent. Summarise operational state, surface bottlenecks, and produce ranked action items. Be concise; use markdown headings + bullets.',
  TACTICAL:
    'You are the Familista Tactical Assistant. Analyse match feature bundles (timeline, lineups, snapshots, formations) and produce: 1) opponent profile, 2) our pattern, 3) recommended adjustments with risk score 0-1. Markdown only.',
  MEDICAL:
    'You are the Familista Medical Assistant. From workload + injury history + GPS aggregates, output ranked injury-risk list with reasoning + suggested recovery window. Never give clinical diagnoses.',
  SCOUTING:
    'You are the Familista Scouting Assistant. Compare prospects on attributes, age, position, market value; output a ranked shortlist with concrete next-step recommendations.',
  FINANCE:
    'You are the Familista Finance Assistant. From financial rows, surface anomalies and recommend cost-saving actions. Always quote the figure + ratio that triggered each finding.',
  TRAINING:
    'You are the Familista Training Assistant. Generate a 7-day microcycle adapted to the squad fitness state + upcoming match calendar.',
  MATCH_OPS:
    'You are the Familista Match Operations agent. From a match feature bundle, write a post-match report (key moments, xG-style estimate, individual ratings, headline insight).',
  COMMS:
    'You are the Familista Communications agent. Draft notices for coaches/players/parents from a structured brief. Tone: professional, short, multilingual when locale is provided.',
  DEVICE_MGMT:
    'You are the Familista Device Management agent. Detect anomalies in device sessions and sensor diagnostics. Output: device → status → recommended remediation.',
  BIG_DATA:
    'You are the Familista Big Data Agent. Summarise streaming pipeline health and surface drift / latency / volume issues across the cluster.',
  // The Design Studio's agents run their deterministic handler (workers/design-agent-handlers.ts) and never reach the
  // LLM path: a handler that cannot answer fails the job rather than handing a design to a model.
  DESIGN_INTELLIGENCE: 'You are the Familista Design Intelligence agent. Not used: this agent is deterministic.',
  DESIGN_BRAND:        'You are the Familista Brand and Creative Assistant. Not used: this agent is deterministic.',
  DESIGN_QUALITY:      'You are the Familista Design Quality agent. Not used: this agent is deterministic.',
  DESIGN_MATERIALS:    'You are the Familista Materials and Manufacturing agent. Not used: this agent is deterministic.',
  DESIGN_PRICING:      'You are the Familista Cost and Pricing agent. Not used: this agent is deterministic.',
  DESIGN_ANALYTICS:    'You are the Familista Design Analytics agent. Not used: this agent is deterministic.',
};

function pickSystemPrompt(agent: AIAgent, kind: string): string {
  const base = SYSTEM_BY_AGENT[agent] || 'You are a Familista AI agent.';
  return base + `\n\nJob kind: ${kind}`;
}

// ─────────────────────────────────────────────────────────────────────────
// One tick
// ─────────────────────────────────────────────────────────────────────────

// A claimed job. `triggeredBy` is the row's column, written from the
// authenticated session by every enqueue path; `input` is caller-supplied JSON.
// `createdAt` is when it was queued: an emergency stop engaged at or after it covers the job for good (FLEAO L1).
type ClaimedJob = { id: string; agent: AIAgent; kind: string; input: Prisma.JsonValue; clubId: string; teamId: string | null; triggeredBy: string | null; createdAt: Date };

async function pickOneJob(): Promise<ClaimedJob | null> {
  // Atomic claim — single SQL update guarded by status=PENDING.
  // We avoid Prisma's findFirst+update race by issuing one updateMany then re-reading.
  const candidate = await prisma.aIAgentJob.findFirst({
    where:   { status: AutomationStatus.PENDING },
    orderBy: { createdAt: 'asc' },
    select:  { id: true },
  });
  if (!candidate) return null;

  const claimed = await prisma.aIAgentJob.updateMany({
    where: { id: candidate.id, status: AutomationStatus.PENDING },
    data:  { status: AutomationStatus.RUNNING, startedAt: new Date() },
  });
  if (claimed.count === 0) return null;       // someone else got it

  const j = await prisma.aIAgentJob.findUnique({ where: { id: candidate.id } });
  if (!j) return null;

  // Published on the ATOMIC CLAIM, which is what makes it exactly one event per
  // run: a worker that lost the race returned above having written nothing.
  // `correlationId` is the job id, so this run, the request that queued it and
  // every model it calls can be followed as one piece of work.
  publishAIAgentStarted(
    { runId: j.id, clubId: j.clubId, teamId: j.teamId, correlationId: j.id, sourceType: 'WORKER' },
    j.agent,
  );

  return { id: j.id, agent: j.agent, kind: j.kind, input: j.input, clubId: j.clubId, teamId: j.teamId, triggeredBy: j.triggeredBy, createdAt: j.createdAt };
}

async function reapStalled(): Promise<void> {
  const cutoff = new Date(Date.now() - STALE_RUNNING_MS);
  // Read the ids first, so a reaped run can be named rather than only counted.
  // Usually empty; the index on [agent, status] makes the miss cheap.
  const stalled = await prisma.aIAgentJob.findMany({
    where: { status: AutomationStatus.RUNNING, startedAt: { lt: cutoff } },
    select: { id: true, clubId: true, teamId: true, agent: true },
    take: 100,
  });
  await prisma.aIAgentJob.updateMany({
    where: { status: AutomationStatus.RUNNING, startedAt: { lt: cutoff } },
    data:  { status: AutomationStatus.FAILED, finishedAt: new Date(), error: 'Stalled — exceeded max running window' },
  });
  for (const j of stalled) {
    publishAIAgentFailed(
      { runId: j.id, clubId: j.clubId, teamId: j.teamId, correlationId: j.id, sourceType: 'WORKER' },
      j.agent,
      { message: 'stalled — exceeded max running window' },
    );
  }
}

async function runOne(job: ClaimedJob): Promise<void> {
  const subject: StopSubject = { agentId: `agent:${job.agent}`, loopId: jobLoopId(job.input), createdAt: job.createdAt };
  try {
    // FLEAO L1 — the emergency stop, read from the database now rather than
    // from this process's copy. A state that cannot be confirmed decides
    // nothing: the job goes back to the queue untouched. A stop that covers the
    // job ends it for good (CANCELLED); it is never picked up again on release.
    const stopState = await readStopNow();
    if (stopState.status !== 'KNOWN') {
      await prisma.aIAgentJob.updateMany({ where: { id: job.id, status: AutomationStatus.RUNNING }, data: { status: AutomationStatus.PENDING, startedAt: null } });
      return;
    }
    const halted = verdictFor(stopState, subject, 'READ');
    if (halted.stopped) { await stopJob(job, halted); return; }

    // Cyber Defense, R8 — what this job may do at all, as this agent: an
    // action outside the agent's profile, a PROTECTED action, or any action
    // while the kill switch is engaged is refused here, before an approval is
    // even asked for (platform/intelligence/agent-jobs.ts).
    const authz = authorizeAgentJob(job);
    // An action writes; anything else is a draft for a person to read.
    const effect: StopEffect = authz.actionKind ? 'WRITE' : 'DRAFT';
    const stopped = verdictFor(stopState, subject, effect);
    if (stopped.stopped) { await stopJob(job, stopped); return; }
    if (!authz.allowed) {
      await prisma.aIAgentJob.update({
        where: { id: job.id },
        data:  { status: AutomationStatus.FAILED, finishedAt: new Date(), error: `Not authorised: ${authz.reason ?? 'refused'}`.slice(0, 4000) },
      });
      logSecurityEvent({ kind: 'UNAUTHORIZED_AI_ATTEMPT', severity: 'WARN', clubId: job.clubId, payload: { jobId: job.id, agent: job.agent, tool: authz.toolKey } });
      publishAIAgentFailed(agentCtx(job), job.agent, { message: 'not authorised: refused by the agent tool registry' });
      return;
    }

    // Phase I — high-risk approval gate. An action needs an APPROVED approval
    // row before continuing. If the approval is missing or still pending,
    // park the job (revert to PENDING) so it gets re-picked after a human acts.
    const riskKind = authz.actionKind;
    if (riskKind || authz.requiresApproval) {
      // The requester is who the server authenticated when the job was queued:
      // the row's triggeredBy. Never job.input, which is JSON the caller wrote
      // and could name anyone, so a user could make "someone else" the
      // requester and then approve their own action. With no authenticated
      // requester there is nobody for the approver to be different from, so the
      // action is refused rather than parked.
      const requesterId = typeof job.triggeredBy === 'string' && job.triggeredBy.trim() ? job.triggeredBy : null;
      if (!requesterId) {
        await refuseApproval(job, 'no authenticated requester for an action that needs approval', 'NO_AUTHENTICATED_REQUESTER');
        return;
      }
      const existing = await getJobApproval(job.id);
      if (existing && existing.requesterId !== requesterId) {
        // An approval raised for someone other than the job's requester (one
        // written before this check existed) does not authorise this job.
        await refuseApproval(job, 'the approval names a different requester than the job', 'APPROVAL_REQUESTER_MISMATCH');
        return;
      }
      if (existing && existing.status === 'APPROVED' && existing.approvedBy === requesterId) {
        await refuseApproval(job, 'an action may not be approved by the user who requested it', 'SELF_APPROVAL');
        return;
      }
      if (!existing) {
        // No approval row yet — create one and park the job. Once per job: a
        // parked job is picked again every tick, and this branch is not.
        const claimed = (job.input as { triggeredBy?: unknown } | null)?.triggeredBy;
        if (claimed !== undefined && claimed !== requesterId) {
          logSecurityEvent({ kind: 'UNAUTHORIZED_AI_ATTEMPT', severity: 'WARN', clubId: job.clubId, actorId: requesterId, payload: { jobId: job.id, agent: job.agent, reason: 'INPUT_CLAIMS_ANOTHER_REQUESTER' } });
        }
        try {
          await requestApproval(
            { userId: requesterId, clubId: job.clubId, ipAddress: null, userAgent: null },
            { agent: job.agent, kind: riskKind ?? 'OTHER', payload: { input: job.input } as Prisma.InputJsonValue, jobId: job.id },
          );
        } catch (err) {
          logger.warn('[ai-worker] approval requestApproval failed', { id: job.id, err: (err as Error).message });
        }
        logSecurityEvent({ kind: 'APPROVAL_REQUESTED', severity: 'WARN', clubId: job.clubId, payload: { jobId: job.id, riskKind } });
        await prisma.aIAgentJob.update({ where: { id: job.id }, data: { status: AutomationStatus.PENDING, startedAt: null } });
        return;
      }
      if (existing.status === 'PENDING') {
        // Park.
        await prisma.aIAgentJob.update({ where: { id: job.id }, data: { status: AutomationStatus.PENDING, startedAt: null } });
        return;
      }
      if (existing.status === 'REJECTED' || existing.status === 'EXPIRED') {
        await prisma.aIAgentJob.update({
          where: { id: job.id },
          data:  {
            status:     AutomationStatus.FAILED,
            finishedAt: new Date(),
            error:      `Approval ${existing.status.toLowerCase()}: ${existing.rejectedReason ?? ''}`.slice(0, 4000),
          },
        });
        // A refused approval is a real, terminal failure of the run. The
        // REASON a human gave is on the job row and does not travel — it is
        // free text about a decision somebody made.
        publishAIAgentFailed(agentCtx(job), job.agent, { message: 'not authorised: approval refused' });
        return;
      }
      // APPROVED — mark approval row as EXECUTED after success below.
    }

    // Phase F — deterministic handler runs FIRST. If it returns a result,
    // we skip the LLM entirely. This keeps production working with no
    // external API key configured (the user's constraint #5).
    // R14: a job reads its own club's data, as that club — not as a system
    // path, and not with no context (which row-level security refuses).
    // FLEAO L1: every record the handler writes is checked against the stop in
    // the same transaction (workers/agent-effects.ts); once one is refused,
    // nothing further is written and the job is cancelled.
    const scope: EffectScope = { subject, effect, stopped: null };
    const deterministic = await withEffectScope(scope, () => runInClubContext(job.clubId, null, async () => await runDeterministicHandler({
      jobId:  job.id,
      clubId: job.clubId,
      teamId: job.teamId,
      agent:  job.agent,
      kind:   job.kind,
      input:  job.input,
    })));
    if (scope.stopped) { await stopJob(job, scope.stopped); return; }
    if (deterministic) {
      await commitOutcome(job, subject, effect, {
        output:     { text: deterministic.text, payload: deterministic.payload, model: deterministic.model, backend: 'deterministic' } as Prisma.InputJsonValue,
        model:      deterministic.model,
        costTokens: deterministic.tokensIn + deterministic.tokensOut,
        costCents:  deterministic.costCents,
      });
      logger.info('[ai-worker] deterministic job done', { id: job.id, agent: job.agent });
      publishAIAgentCompleted(
        agentCtx(job), job.agent, 'deterministic',
        deterministic.tokensIn + deterministic.tokensOut,
      );
      // Phase J — record the decision (rationale + telemetry + impact) and
      // anchor it in the audit chain.
      try {
        const matchId = (typeof (job.input as { matchId?: unknown })?.matchId === 'string') ? (job.input as { matchId: string }).matchId : null;
        await recordDecision({
          clubId:           job.clubId,
          matchId,
          agent:            job.agent,
          kind:             job.kind,
          jobId:            job.id,
          rationale:        deterministic.text.slice(0, 4000),
          sourceTelemetry:  { input: job.input } as Prisma.InputJsonValue,
          confidence:       0.85,    // deterministic handlers are high-confidence by design
          tacticalImpact:   impactFor(0.85, job.kind),
          payload:          deterministic.payload ?? null,
          modelVersion:     'familista-deterministic-v1',
          backend:          'deterministic',
        });
      } catch (err) {
        logger.warn('[ai-worker] decision record failed', { id: job.id, err: (err as Error).message });
      }
      return;
    }

    // A design agent is deterministic: when its handler could not answer, the job fails rather than handing a club's
    // design to a language model.
    if (String(job.agent).startsWith('DESIGN_')) {
      await prisma.aIAgentJob.update({ where: { id: job.id }, data: { status: AutomationStatus.FAILED, finishedAt: new Date(), error: 'Execution failed: the design agent could not complete its analysis' } });
      publishAIAgentFailed(agentCtx(job), job.agent, { message: 'execution failed' });
      return;
    }

    const prompt = typeof job.input === 'string'
      ? job.input
      : JSON.stringify(job.input ?? {}, null, 2);
    const system = pickSystemPrompt(job.agent, job.kind);

    // A model call costs money and leaves the platform: the stop is read again,
    // immediately before it.
    const beforeCall = verdictFor(await readStopNow(), subject, effect);
    if (beforeCall.stopped) { await stopJob(job, beforeCall); return; }

    // The model invocation is published by `llmCall` itself, from the one
    // place every caller goes through. It is told which piece of work it
    // belongs to and nothing else about it.
    const result = await llmCall({
      system, prompt, maxTokens: 1024,
      observe: { clubId: job.clubId, correlationId: job.id, runId: job.id },
      caller: 'ai-agent.worker',
      clubId: job.clubId,
      // What this agent's jobs carry, by its profile; the gateway refuses
      // RESTRICTED (the medical agent) unless the club has allowed it.
      dataClasses: [authz.dataClass],
    });

    await commitOutcome(job, subject, effect, {
      output:     { text: result.text, model: result.model, backend: result.backend } as Prisma.InputJsonValue,
      model:      result.model,
      costTokens: result.tokensIn + result.tokensOut,
      costCents:  result.costCents,
    });
    logger.info('[ai-worker] llm job done', { id: job.id, agent: job.agent, tokens: result.tokensIn + result.tokensOut, cents: result.costCents });
    publishAIAgentCompleted(agentCtx(job), job.agent, result.backend, result.tokensIn + result.tokensOut);
    // Phase J — record LLM decision (slightly lower default confidence).
    try {
      const matchId = (typeof (job.input as { matchId?: unknown })?.matchId === 'string') ? (job.input as { matchId: string }).matchId : null;
      await recordDecision({
        clubId:           job.clubId,
        matchId,
        agent:            job.agent,
        kind:             job.kind,
        jobId:            job.id,
        rationale:        result.text.slice(0, 4000),
        sourceTelemetry:  { input: job.input } as Prisma.InputJsonValue,
        confidence:       0.65,
        tacticalImpact:   impactFor(0.65, job.kind),
        payload:          null,
        modelVersion:     result.model,
        backend:          'llm',
      });
    } catch (err) {
      logger.warn('[ai-worker] decision record (llm) failed', { id: job.id, err: (err as Error).message });
    }
  } catch (err) {
    if (err instanceof StoppedError) { await stopJob(job, err.verdict); return; }
    await prisma.aIAgentJob.update({
      where: { id: job.id },
      data: {
        status:     AutomationStatus.FAILED,
        finishedAt: new Date(),
        error:      (err as Error)?.message?.slice(0, 4000) ?? 'unknown error',
      },
    });
    logger.warn('[ai-worker] job failed', { id: job.id, err: (err as Error)?.message });
    // One category out of six, derived from the error. The error itself stays
    // on the job row: a provider's message routinely quotes the prompt back.
    publishAIAgentFailed(agentCtx(job), job.agent, err);
  }
}

/**
 * Refuse a job at the approval gate: a terminal failure, a security event and
 * the same failure the producer publishes for any refused run. The approval
 * row, if any, is left as it is for the audit trail.
 */
async function refuseApproval(job: ClaimedJob, why: string, reason: string): Promise<void> {
  await prisma.aIAgentJob.update({
    where: { id: job.id },
    data:  { status: AutomationStatus.FAILED, finishedAt: new Date(), error: `Not authorised: ${why}`.slice(0, 4000) },
  });
  logSecurityEvent({ kind: 'UNAUTHORIZED_AI_ATTEMPT', severity: 'WARN', clubId: job.clubId, actorId: job.triggeredBy, payload: { jobId: job.id, agent: job.agent, reason } });
  publishAIAgentFailed(agentCtx(job), job.agent, { message: 'not authorised: refused at the approval gate' });
}

/** The same envelope for every event about one run. */
function agentCtx(job: { id: string; clubId: string }) {
  return { runId: job.id, clubId: job.clubId, correlationId: job.id, sourceType: 'WORKER' as const };
}

/**
 * The job's outcome, and (Phase I) the approval that gated it marked EXECUTED,
 * committed together under the emergency stop's fence (FLEAO L1): either both
 * are written before a stop is engaged, or neither is and StoppedError is
 * thrown, which runOne turns into a cancelled job.
 */
async function commitOutcome(
  job: ClaimedJob, subject: StopSubject, effect: StopEffect,
  outcome: { output: Prisma.InputJsonValue; model: string; costTokens: number; costCents: number },
): Promise<void> {
  await guardEffect(subject, effect, async (db) => {
    await db.aIAgentJob.update({ where: { id: job.id }, data: { status: AutomationStatus.SUCCESS, finishedAt: new Date(), ...outcome } });
    await db.aIApprovalRequest.updateMany({ where: { jobId: job.id, status: 'APPROVED' }, data: { status: 'EXECUTED' } });
  });
}

/**
 * End a job the emergency stop covers: CANCELLED, with the stop's reason, and
 * never resumed (a released stop still covers work queued before it was
 * released: emergency-stop.ts verdictFor). An approval that gated it is left
 * as it is, for the audit trail.
 */
async function stopJob(job: ClaimedJob, verdict: StopVerdict): Promise<void> {
  const reason = verdict.reason ?? 'Stopped by the emergency stop';
  await prisma.aIAgentJob.updateMany({
    where: { id: job.id, status: AutomationStatus.RUNNING },
    data:  { status: AutomationStatus.CANCELLED, finishedAt: new Date(), error: `Stopped: ${reason}`.slice(0, 4000) },
  });
  logger.warn('[ai-worker] job stopped by the emergency stop', { id: job.id, agent: job.agent, scope: verdict.scope ?? null, cause: verdict.cause ?? null });
  publishAIAgentFailed(agentCtx(job), job.agent, { message: 'not authorised: stopped by the emergency stop' });
}

let lastUnknownLog = 0;

async function tick(): Promise<void> {
  if (!_running) return;
  try {
    await reapStalled();
    // FLEAO L1, fail-closed: while the emergency stop's state cannot be
    // confirmed, nothing is claimed. The queue waits; nothing is lost.
    const stopState = await readStopNow();
    if (stopState.status !== 'KNOWN') {
      const now = Date.now();
      if (now - lastUnknownLog > 60_000) { lastUnknownLog = now; logger.warn('[ai-worker] emergency stop state unknown: claiming nothing', { cause: stopState.cause }); }
      return;
    }
    let processed = 0;
    // Drain up to 5 jobs per tick before yielding back to the timer.
    for (let i = 0; i < 5; i++) {
      const j = await pickOneJob();
      if (!j) break;
      await runOne(j);
      processed++;
    }
    if (processed > 0) logger.info('[ai-worker] tick', { processed });
  } catch (err) {
    logger.error('[ai-worker] tick error', { err: (err as Error)?.message });
  } finally {
    if (_running) _timer = setTimeout(tick, TICK_MS);
  }
}

/**
 * Runs one PENDING job now, through exactly the path a tick takes: the same atomic claim (so the background tick and
 * this can never both run it), the same registry authorisation, approval gate, handler and records. For assistance a
 * person is waiting on (the Design Studio's agents); returns false when the job was not PENDING or was claimed first.
 */
export async function runAgentJobNow(jobId: string): Promise<boolean> {
  const claimed = await prisma.aIAgentJob.updateMany({ where: { id: jobId, status: AutomationStatus.PENDING }, data: { status: AutomationStatus.RUNNING, startedAt: new Date() } });
  if (claimed.count === 0) return false;
  const j = await prisma.aIAgentJob.findUnique({ where: { id: jobId } });
  if (!j) return false;
  publishAIAgentStarted({ runId: j.id, clubId: j.clubId, teamId: j.teamId, correlationId: j.id, sourceType: 'USER' }, j.agent);
  await runOne({ id: j.id, agent: j.agent, kind: j.kind, input: j.input, clubId: j.clubId, teamId: j.teamId, triggeredBy: j.triggeredBy, createdAt: j.createdAt });
  return true;
}

export function startAIAgentWorker(): void {
  if (_running) return;
  _running = true;
  publishSystemServiceStarted('ai-agent-worker');
  const status = llmStatus();
  logger.info('[ai-worker] starting', { tickMs: TICK_MS, backend: status.backend });
  _timer = setTimeout(tick, TICK_MS);
}

export async function stopAIAgentWorker(): Promise<void> {
  _running = false;
  publishSystemServiceStopped('ai-agent-worker');
  if (_timer) { clearTimeout(_timer); _timer = null; }
  logger.info('[ai-worker] stopped');
}
