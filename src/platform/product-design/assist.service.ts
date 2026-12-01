/**
 * Familista Design Studio — design assistance in a club's studio: the Design Studio's agents, asked by the club's own
 * designers, run by the platform's one agent runtime.
 *
 * A request becomes an AIAgentJob (the table every agent job is), and runs at once through the worker's own claim and
 * run path (runAgentJobNow): the Agent Registry authorises it, the handler reads the club's records in the club's
 * database context, and the result is the job's output, with its start, end and cost (0: deterministic). The AI Agents
 * Operations Room counts it like every other job; Design System Control reads it.
 *
 * Guarded before anything is written: the club's assistant part (Design System Control's design-specific stop, through
 * the studio's release keys), the design or collection belonging to the club, and the club's daily budget of design
 * jobs. Nothing here orders, pays or contacts a supplier: the agents' tools are a read and a report.
 */
import type { AIAgent, Prisma } from '@prisma/client';
import { prisma } from '../../config/database';
import { BadRequestError, NotFoundError, TooManyRequestsError } from '../../utils/errors';
import { DESIGN_AGENTS, DESIGN_AGENT_INPUT } from '../../workers/design-agent-handlers';
import { runAgentJobNow } from '../../workers/ai-agent.worker';
import { publishAIRequestCreated } from '../../fabric/producers/ai.producer';

/** Design jobs one club may start in 24 hours: the agents' budget (deterministic, so the budget is load, not money). */
export const DESIGN_JOBS_PER_DAY = 200;
const DAY = 86_400_000;
const JOB_SELECT = { id: true, agent: true, kind: true, status: true, output: true, error: true, createdAt: true, startedAt: true, finishedAt: true, costCents: true } as const;

export interface AssistTarget { projectId?: string; collectionId?: string }

export async function requestAssist(actor: { userId: string; clubId: string }, agent: string, target: AssistTarget) {
  if (!(DESIGN_AGENTS as readonly string[]).includes(agent)) throw new BadRequestError('Not a Design Studio agent');
  const need = DESIGN_AGENT_INPUT[agent];
  const input: Record<string, string> = {};
  if (need === 'project') {
    if (!target.projectId) throw new BadRequestError('This agent analyses a design: name its projectId');
    const p = await prisma.designProject.findFirst({ where: { id: target.projectId, clubId: actor.clubId, archivedAt: null }, select: { id: true } });
    if (!p) throw new NotFoundError('Design');
    input.projectId = p.id;
  } else if (need === 'collection') {
    if (!target.collectionId) throw new BadRequestError('This agent analyses a collection: name its collectionId');
    const c = await prisma.designCollection.findFirst({ where: { id: target.collectionId, clubId: actor.clubId, archivedAt: null }, select: { id: true } });
    if (!c) throw new NotFoundError('Collection');
    input.collectionId = c.id;
  }
  const used = await prisma.aIAgentJob.count({ where: { clubId: actor.clubId, agent: { in: [...DESIGN_AGENTS] }, createdAt: { gte: new Date(Date.now() - DAY) } } });
  if (used >= DESIGN_JOBS_PER_DAY) throw new TooManyRequestsError(`The club has used its ${DESIGN_JOBS_PER_DAY} design analyses for today`);
  const job = await prisma.aIAgentJob.create({
    data: { clubId: actor.clubId, agent: agent as AIAgent, kind: `DESIGN.${agent.slice('DESIGN_'.length)}`, input: input as Prisma.InputJsonValue, status: 'PENDING', triggeredBy: actor.userId },
    select: { id: true, agent: true },
  });
  publishAIRequestCreated({ runId: job.id, clubId: actor.clubId, teamId: null, correlationId: job.id, actorUserId: actor.userId, sourceType: 'USER' }, job.agent);
  await runAgentJobNow(job.id);
  return readJob(actor.clubId, job.id);
}

export async function readJob(clubId: string, id: string) {
  const j = await prisma.aIAgentJob.findFirst({ where: { id, clubId, agent: { in: [...DESIGN_AGENTS] } }, select: JOB_SELECT });
  if (!j) throw new NotFoundError('Design analysis');
  return j;
}

export async function listJobs(clubId: string) {
  const [jobs, used] = await Promise.all([
    prisma.aIAgentJob.findMany({ where: { clubId, agent: { in: [...DESIGN_AGENTS] } }, orderBy: { createdAt: 'desc' }, take: 20, select: JOB_SELECT }),
    prisma.aIAgentJob.count({ where: { clubId, agent: { in: [...DESIGN_AGENTS] }, createdAt: { gte: new Date(Date.now() - DAY) } } }),
  ]);
  return { jobs, budget: { perDay: DESIGN_JOBS_PER_DAY, used } };
}
