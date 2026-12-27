// Familista — AI Operations controller (Phase E)
// REST endpoints for alerts / recommendations / reports.

import type { Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import { prisma } from '../config/database';
import * as svc from '../services/ai-ops.service';
import * as anomaly from '../services/anomaly-detector.service';
import { sendSuccess, sendCreated, sendPaginated } from '../utils/response';
import { BadRequestError, ForbiddenError, NotFoundError } from '../utils/errors';
import { AIReader, accessTier, assertNotDeclaredKind, presentJob, tierFor } from '../security/ai-read-policy';
import { teamsReadAsActing } from '../middleware/team-scope.middleware';
import type { Prisma } from '@prisma/client';
import { publishAIRequestCreated } from '../fabric/producers/ai.producer';

// The reader every AI read is decided for: src/security/ai-read-policy.ts.
const readerOf = (req: Request): AIReader => ({ userId: req.user!.id, clubId: req.user!.clubId, role: req.user!.role });
// A list also covers only the reader's teams.
const listReaderOf = async (req: Request): Promise<AIReader> => ({ ...readerOf(req), teamIds: await teamsReadAsActing(req) });
// The match lists are also served under /matches/:id, where the path names the match.
const listQueryOf = (req: Request): Record<string, unknown> => (req.params.id ? { ...req.query, matchId: req.params.id } : req.query);

const AGENTS = ['CLUB_MANAGER','TACTICAL','MEDICAL','SCOUTING','FINANCE','TRAINING','MATCH_OPS','COMMS','DEVICE_MGMT','BIG_DATA'] as const;
const SEVERITIES = ['INFO','WARN','CRITICAL'] as const;
const STATUSES = ['OPEN','ACK','RESOLVED','MUTED'] as const;

function zerr(err: z.ZodError): BadRequestError {
  return new BadRequestError(
    err.issues.map((e) => `${e.path.slice(1).join('.') || String(e.path[0] || 'body')}: ${e.message}`).join(', '),
  );
}

// ── Alerts ──────────────────────────────────────────────────────────────

const createAlertSchema = z.object({
  body: z.object({
    matchId:  z.string().guid().nullable().optional(),
    teamId:   z.string().guid().nullable().optional(),
    playerId: z.string().guid().nullable().optional(),
    agent:    z.enum(AGENTS).nullable().optional(),
    kind:     z.string().trim().min(1).max(80),
    severity: z.enum(SEVERITIES).optional(),
    title:    z.string().trim().max(200).optional(),
    message:  z.string().trim().max(2000).optional(),
    payload:  z.any().optional(),
  }),
});

const listAlertSchema = z.object({
  query: z.object({
    matchId:  z.string().guid().optional(),
    status:   z.enum(STATUSES).optional(),
    severity: z.enum(SEVERITIES).optional(),
    kind:     z.string().optional(),
    page:     z.coerce.number().int().min(1).max(10_000).optional(),
    limit:    z.coerce.number().int().min(1).max(200).optional(),
  }),
});

export async function createAlert(req: Request, res: Response, next: NextFunction) {
  try {
    const parsed = createAlertSchema.safeParse({ body: req.body });
    if (!parsed.success) throw zerr(parsed.error);
    // A hand-written alert cannot pass as one a platform producer wrote.
    assertNotDeclaredKind('alert', parsed.data.body.agent, parsed.data.body.kind);
    const a = await svc.createAlert({ ...parsed.data.body, clubId: req.user!.clubId });
    return sendCreated(res, a);
  } catch (err) { return next(err); }
}

export async function listAlerts(req: Request, res: Response, next: NextFunction) {
  try {
    const parsed = listAlertSchema.safeParse({ query: listQueryOf(req) });
    if (!parsed.success) throw zerr(parsed.error);
    const out = await svc.listAlerts(await listReaderOf(req), parsed.data.query);
    return sendPaginated(res, out.items, out.total, out.page, out.limit);
  } catch (err) { return next(err); }
}

export async function ackAlert(req: Request, res: Response, next: NextFunction) {
  try {
    const a = await svc.ackAlert({ userId: req.user!.id, clubId: req.user!.clubId, role: req.user!.role }, req.params.id);
    return sendSuccess(res, a, 'Acknowledged');
  } catch (err) { return next(err); }
}

export async function resolveAlert(req: Request, res: Response, next: NextFunction) {
  try {
    const a = await svc.resolveAlert({ userId: req.user!.id, clubId: req.user!.clubId, role: req.user!.role }, req.params.id);
    return sendSuccess(res, a, 'Resolved');
  } catch (err) { return next(err); }
}

export async function muteAlert(req: Request, res: Response, next: NextFunction) {
  try {
    const a = await svc.muteAlert({ userId: req.user!.id, clubId: req.user!.clubId, role: req.user!.role }, req.params.id);
    return sendSuccess(res, a, 'Muted');
  } catch (err) { return next(err); }
}

// ── Recommendations ─────────────────────────────────────────────────────

const createRecSchema = z.object({
  body: z.object({
    matchId:  z.string().guid().nullable().optional(),
    teamId:   z.string().guid().nullable().optional(),
    playerId: z.string().guid().nullable().optional(),
    agent:    z.enum(AGENTS),
    kind:     z.string().trim().min(1).max(80),
    title:    z.string().trim().max(200).optional(),
    content:  z.any().optional(),
    score:    z.number().min(0).max(1).optional(),
  }).refine((v) => v.content !== undefined && v.content !== null, { message: 'content is required', path: ['content'] }),
});

const listRecSchema = z.object({
  query: z.object({
    matchId: z.string().guid().optional(),
    status:  z.enum(STATUSES).optional(),
    agent:   z.enum(AGENTS).optional(),
    page:    z.coerce.number().int().min(1).max(10_000).optional(),
    limit:   z.coerce.number().int().min(1).max(200).optional(),
  }),
});

export async function createRecommendation(req: Request, res: Response, next: NextFunction) {
  try {
    const parsed = createRecSchema.safeParse({ body: req.body });
    if (!parsed.success) throw zerr(parsed.error);
    const body = parsed.data.body;
    assertNotDeclaredKind('recommendation', body.agent, body.kind);
    const r = await svc.createRecommendation({
      ...body,
      clubId:  req.user!.clubId,
      content: body.content as never,
    });
    return sendCreated(res, r);
  } catch (err) { return next(err); }
}

export async function listRecommendations(req: Request, res: Response, next: NextFunction) {
  try {
    const parsed = listRecSchema.safeParse({ query: listQueryOf(req) });
    if (!parsed.success) throw zerr(parsed.error);
    const out = await svc.listRecommendations(await listReaderOf(req), parsed.data.query);
    return sendPaginated(res, out.items, out.total, out.page, out.limit);
  } catch (err) { return next(err); }
}

export async function ackRecommendation(req: Request, res: Response, next: NextFunction) {
  try {
    const r = await svc.ackRecommendation({ userId: req.user!.id, clubId: req.user!.clubId, role: req.user!.role }, req.params.id);
    return sendSuccess(res, r, 'Acknowledged');
  } catch (err) { return next(err); }
}

// ── Reports ─────────────────────────────────────────────────────────────

const createReportSchema = z.object({
  body: z.object({
    matchId: z.string().guid().nullable().optional(),
    teamId:  z.string().guid().nullable().optional(),
    agent:   z.enum(AGENTS),
    kind:    z.string().trim().min(1).max(80),
    title:   z.string().trim().min(1).max(200),
    content: z.string().min(1),
    payload: z.any().optional(),
  }),
});

const listReportSchema = z.object({
  query: z.object({
    matchId: z.string().guid().optional(),
    agent:   z.enum(AGENTS).optional(),
    kind:    z.string().optional(),
    page:    z.coerce.number().int().min(1).max(10_000).optional(),
    limit:   z.coerce.number().int().min(1).max(200).optional(),
  }),
});

export async function createReport(req: Request, res: Response, next: NextFunction) {
  try {
    const parsed = createReportSchema.safeParse({ body: req.body });
    if (!parsed.success) throw zerr(parsed.error);
    assertNotDeclaredKind('report', parsed.data.body.agent, parsed.data.body.kind);
    const r = await svc.createReport({ ...parsed.data.body, clubId: req.user!.clubId });
    return sendCreated(res, r);
  } catch (err) { return next(err); }
}

export async function listReports(req: Request, res: Response, next: NextFunction) {
  try {
    const parsed = listReportSchema.safeParse({ query: listQueryOf(req) });
    if (!parsed.success) throw zerr(parsed.error);
    const out = await svc.listReports(await listReaderOf(req), parsed.data.query);
    return sendPaginated(res, out.items, out.total, out.page, out.limit);
  } catch (err) { return next(err); }
}

export async function getReport(req: Request, res: Response, next: NextFunction) {
  try {
    const r = await svc.getReport({ userId: req.user!.id, clubId: req.user!.clubId, role: req.user!.role }, req.params.id);
    return sendSuccess(res, r);
  } catch (err) { return next(err); }
}

// ─────────────────────────────────────────────────────────────────────────
// Phase F · Agent run + anomaly endpoints
// ─────────────────────────────────────────────────────────────────────────

const runAgentSchema = z.object({
  body: z.object({
    kind:    z.string().trim().min(1).max(80).default('AD_HOC'),
    teamId:  z.string().guid().optional(),
    matchId: z.string().guid().optional(),
    input:   z.any().optional(),
  }),
});

export async function runAgent(req: Request, res: Response, next: NextFunction) {
  try {
    const agentParam = String(req.params.agent || '').toUpperCase();
    if (!(AGENTS as readonly string[]).includes(agentParam)) {
      throw new BadRequestError(`Unknown agent: ${agentParam}. Allowed: ${AGENTS.join(', ')}`);
    }
    const parsed = runAgentSchema.safeParse({ body: req.body ?? {} });
    if (!parsed.success) throw zerr(parsed.error);
    const body = parsed.data.body;
    // A job's input here is whatever the caller sent; it cannot pass as one
    // whose input the server assembled.
    assertNotDeclaredKind('job', agentParam, body.kind);

    // Enqueue an AIAgentJob — the worker will pick it up on its next tick
    // (deterministic handler first, LLM fallback only if configured).
    // Started for a match alone, the job is that match's team's.
    const teamId = body.teamId ?? (body.matchId ? (await prisma.match.findUnique({ where: { id: body.matchId }, select: { teamId: true } }))?.teamId : null) ?? null;
    const job = await prisma.aIAgentJob.create({
      data: {
        clubId: req.user!.clubId,
        teamId,
        agent:  agentParam as never,
        kind:   body.kind,
        input:  (body.input ?? { matchId: body.matchId, teamId: body.teamId, kind: body.kind }) as Prisma.InputJsonValue,
        status: 'PENDING',
        triggeredBy: req.user!.id,
      },
      select: { id: true, agent: true, kind: true, status: true, createdAt: true },
    });
    publishAIRequestCreated(
      {
        runId: job.id, clubId: req.user!.clubId, teamId,
        correlationId: job.id, actorUserId: req.user!.id, sourceType: 'USER',
      },
      job.agent,
    );
    return sendCreated(res, job, `Enqueued ${agentParam} job`);
  } catch (err) { return next(err); }
}

export async function getAgentJob(req: Request, res: Response, next: NextFunction) {
  try {
    const j = await prisma.aIAgentJob.findUnique({ where: { id: req.params.id } });
    if (!j) throw new NotFoundError('AIAgentJob');
    return sendSuccess(res, presentJob(j, accessTier(readerOf(req), 'job', j, 'AIAgentJob'), 'detail'));
  } catch (err) { return next(err); }
}

export async function scanAnomalies(req: Request, res: Response, next: NextFunction) {
  try {
    // An anomaly scan is about the platform's own operation: operational access.
    if (tierFor(req.user!.role, 'OPERATIONAL') !== 'FULL') throw new ForbiddenError('This role may not read operational AI records');
    const report = await anomaly.scanClub(req.user!.clubId);
    return sendSuccess(res, report);
  } catch (err) { return next(err); }
}

export async function materialiseAnomalies(req: Request, res: Response, next: NextFunction) {
  try {
    const report = await anomaly.scanClub(req.user!.clubId);
    const out = await anomaly.materialiseAlerts(req.user!.clubId, report);
    return sendSuccess(res, { ...out, scanned: report.anomalies.length });
  } catch (err) { return next(err); }
}
