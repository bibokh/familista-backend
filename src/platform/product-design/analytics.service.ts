/**
 * Familista Design Studio — design analytics, permission-aware: the Platform Owner's view of every workspace (Design
 * System Control), or one club's view of its own (the club's studio). Two kinds of figure, never mixed:
 *
 *   historical  counts of the rows the studio holds now (designs, versions, templates used, approvals, requests). They
 *               cover everything since the studio began, and say nothing about when.
 *   recorded    the studio's events as the Data Fabric stored them (design.*, src/fabric/producers/design.producer.ts),
 *               in a 30-day window, by type and by day. Recording began with that producer; `since` is the first one.
 *
 * And the Design Studio's agents as the runtime recorded them (AIAgentJob): jobs by agent and outcome, duration, and
 * the print validation verdicts their reports hold. Counts, ids and tokens only: no design, name or price.
 */
import { prisma } from '../../config/database';
import { DESIGN_EVENT_TYPES } from '../../fabric/producers/design.producer';
import { DESIGN_AGENTS } from '../../workers/design-agent-handlers';

export const ANALYTICS_WINDOW_DAYS = 30;
const DAY = 86_400_000;

const countBy = (rows: Array<{ _count: { _all: number } } & Record<string, unknown>>, key: string) =>
  Object.fromEntries(rows.map((r) => [String(r[key]), r._count._all]));

/** `clubId` set: one club's analytics, read on the club's own route; unset: the platform's, on the Owner's. */
export async function designAnalytics(scope: { clubId?: string } = {}) {
  const since = new Date(Date.now() - ANALYTICS_WINDOW_DAYS * DAY);
  const club = scope.clubId ?? null;
  const own = club ? { clubId: club } : {};
  const events = { eventType: { in: [...DESIGN_EVENT_TYPES] }, ...(club ? { clubId: club } : {}) };
  const [projects, revisions, templates, approvals, comments, requests, collections,
    byType, first, perDay, workspaces, jobs, durations, validations] = await Promise.all([
    prisma.designProject.groupBy({ by: ['ownerKind'], where: { ...own, archivedAt: null }, _count: { _all: true } }),
    club ? prisma.designRevision.count({ where: { project: { clubId: club } } }) : prisma.designRevision.count(),
    prisma.designProject.groupBy({ by: ['templateKey'], where: { ...own, archivedAt: null }, _count: { _all: true } }),
    prisma.designApproval.count({ where: own }),
    prisma.designReviewComment.count({ where: own }),
    prisma.manufacturingRequest.groupBy({ by: ['status'], where: own, _count: { _all: true } }),
    prisma.designCollection.count({ where: { ...own, archivedAt: null } }),
    prisma.fabricEventHistory.groupBy({ by: ['eventType'], where: { ...events, occurredAt: { gte: since } }, _count: { _all: true } }),
    prisma.fabricEventHistory.findFirst({ where: events, orderBy: { occurredAt: 'asc' }, select: { occurredAt: true } }),
    club
      ? prisma.$queryRaw<Array<{ day: Date; n: number }>>`SELECT date_trunc('day', "occurredAt") AS day, count(*)::int AS n FROM "FabricEventHistory"
          WHERE "eventType" = ANY(${[...DESIGN_EVENT_TYPES]}) AND "occurredAt" >= ${since} AND "clubId" = ${club} GROUP BY 1 ORDER BY 1`
      : prisma.$queryRaw<Array<{ day: Date; n: number }>>`SELECT date_trunc('day', "occurredAt") AS day, count(*)::int AS n FROM "FabricEventHistory"
          WHERE "eventType" = ANY(${[...DESIGN_EVENT_TYPES]}) AND "occurredAt" >= ${since} GROUP BY 1 ORDER BY 1`,
    club ? Promise.resolve([]) : prisma.$queryRaw<Array<{ kind: string; n: number }>>`SELECT CASE WHEN "clubId" IS NOT NULL THEN 'club' WHEN "entityType" = 'PLATFORM' THEN 'platform' ELSE 'creator' END AS kind,
          count(DISTINCT COALESCE("clubId", "entityType"))::int AS n FROM "FabricEventHistory"
          WHERE "eventType" = ANY(${[...DESIGN_EVENT_TYPES]}) AND "occurredAt" >= ${since} GROUP BY 1`,
    prisma.aIAgentJob.groupBy({ by: ['agent', 'status'], where: { ...own, agent: { in: [...DESIGN_AGENTS] }, createdAt: { gte: since } }, _count: { _all: true } }),
    club
      ? prisma.$queryRaw<Array<{ ms: number | null }>>`SELECT avg(EXTRACT(EPOCH FROM ("finishedAt" - "startedAt")) * 1000)::float AS ms FROM "AIAgentJob"
          WHERE "agent"::text LIKE 'DESIGN\\_%' AND "status" = 'SUCCESS' AND "createdAt" >= ${since} AND "clubId" = ${club}`
      : prisma.$queryRaw<Array<{ ms: number | null }>>`SELECT avg(EXTRACT(EPOCH FROM ("finishedAt" - "startedAt")) * 1000)::float AS ms FROM "AIAgentJob"
          WHERE "agent"::text LIKE 'DESIGN\\_%' AND "status" = 'SUCCESS' AND "createdAt" >= ${since}`,
    prisma.aIAgentJob.findMany({ where: { ...own, agent: 'DESIGN_QUALITY', status: 'SUCCESS', createdAt: { gte: since } }, select: { output: true }, take: 2000 }),
  ]);
  const verdicts: Record<string, number> = { ready: 0, warnings: 0, blocked: 0 };
  let blockers = 0, warnings = 0;
  for (const v of validations) {
    const p = (v.output as { payload?: { verdict?: string; blockers?: number; warnings?: number } } | null)?.payload;
    if (!p || !p.verdict || !(p.verdict in verdicts)) continue;
    verdicts[p.verdict] += 1; blockers += Number(p.blockers ?? 0); warnings += Number(p.warnings ?? 0);
  }
  const agents: Record<string, Record<string, number>> = {};
  for (const j of jobs) (agents[j.agent] = agents[j.agent] ?? {})[j.status] = j._count._all;
  const recordedByType = countBy(byType as never, 'eventType');
  return {
    scope: club ? 'club' : 'platform',
    historical: {
      designs: countBy(projects as never, 'ownerKind'), revisions, collections, approvals, reviewComments: comments,
      templates: countBy(templates as never, 'templateKey'), manufacturingRequests: countBy(requests as never, 'status'),
    },
    recorded: {
      windowDays: ANALYTICS_WINDOW_DAYS, since: first?.occurredAt ?? null,
      byType: Object.fromEntries(DESIGN_EVENT_TYPES.map((t) => [t, recordedByType[t] ?? 0])),
      perDay: perDay.map((d) => ({ day: new Date(d.day).toISOString().slice(0, 10), events: d.n })),
      activeWorkspaces: club ? null : Object.fromEntries((workspaces as Array<{ kind: string; n: number }>).map((w) => [w.kind, w.n])),
    },
    agents: {
      windowDays: ANALYTICS_WINDOW_DAYS, byAgent: agents,
      averageMs: durations[0]?.ms === null || durations[0]?.ms === undefined ? null : Math.round(durations[0].ms),
      validation: { verdicts, blockers, warnings, reports: verdicts.ready + verdicts.warnings + verdicts.blocked },
    },
  };
}
