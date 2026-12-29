import { Request, Response, NextFunction } from 'express';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import * as trainingService from '../services/training.service';
import * as teamAccess from '../identity/team-access.service';
import { importSquadForClub, verifyForClub } from '../services/squad-import.service';
import { prisma } from '../config/database';
import { sendSuccess, sendCreated, sendNoContent, sendPaginated } from '../utils/response';
import { sheetWithRecorded } from '../services/player-recorded';
import { BadRequestError } from '../utils/errors';
import { presentAttendance, presentTrainingReport, presentTrainingSession } from '../security/player-record';

// Matches the DrillType enum in prisma/schema.prisma — no runtime Prisma dependency.
const DRILLS = [
  'TECHNICAL_PASSING', 'SPRINT_INTERVALS', 'SHOOTING_PRACTICE', 'DEFENSIVE_SHAPE',
  'TRANSITION_PLAY', 'RECOVERY', 'SET_PIECES', 'POSSESSION', 'PRESSING', 'CUSTOM',
] as const;

const DATE_OR_ISO = z.string().datetime({ offset: true }).or(z.string().regex(/^\d{4}-\d{2}-\d{2}/));

const createSchema = z.object({
  body: z.object({
    title:       z.string().trim().min(1).max(200),
    description: z.string().max(4000).optional(),
    location:    z.string().trim().max(200).optional(),
    scheduledAt: DATE_OR_ISO,
    duration:    z.number().int().min(1).max(480),
    drills:      z.array(z.enum(DRILLS)).optional(),
    playerIds:   z.array(z.string().guid()).optional(),
    // The team whose session this is. Parsed here; authorized in the route.
    teamId:      z.string().guid().nullable().optional(),
  }),
});

const updateSchema = z.object({
  body: z.object({
    title:       z.string().trim().min(1).max(200).optional(),
    description: z.string().max(4000).optional(),
    location:    z.string().trim().max(200).optional(),
    scheduledAt: DATE_OR_ISO.optional(),
    duration:    z.number().int().min(1).max(480).optional(),
    drills:      z.array(z.enum(DRILLS)).optional(),
    playerIds:   z.array(z.string().guid()).optional(),
    teamId:      z.string().guid().nullable().optional(),
  }).refine((b) => Object.keys(b).length > 0, { message: 'No fields supplied to update' }),
});

const ATTENDANCE_MARKS = ['PRESENT', 'ABSENT', 'LATE', 'EXCUSED', 'INJURED'] as const;
const attendanceSchema = z.object({
  body: z.object({
    marks: z.array(z.object({
      playerId: z.string().guid(),
      mark:     z.enum(ATTENDANCE_MARKS),
      notes:    z.string().max(500).optional(),
    })).min(1),
  }),
});

/** The team-access actor, from the session and never from the request body. */
function teamActorOf(req: Request): teamAccess.TeamActor {
  const u = req.user as unknown as { id?: string; userId?: string; role?: string; currentClubId?: string; clubId?: string } | undefined;
  return {
    userId: u?.id ?? u?.userId ?? '',
    clubId: u?.currentClubId ?? u?.clubId ?? '',
    role: u?.role,
  };
}

/**
 * The team this request is about, and the scope every read is narrowed by.
 *
 * A named team is checked here — `assertCanViewTeamPrivate` throws 403 — so a
 * team id typed into a query string is refused before a session is read. With
 * no team named, the answer is every session the caller works on, which for a
 * coach assigned to one team is that team's week and not the club's calendar.
 */
async function trainingScope(req: Request, named?: string | null): Promise<{
  teamId: string | null;
  scope: teamAccess.PrivateTeamScope;
}> {
  const actor = teamActorOf(req);
  const teamId = named ?? (typeof req.query.teamId === 'string' && req.query.teamId ? req.query.teamId : null);
  if (teamId) await teamAccess.assertCanViewTeamPrivate(actor, teamId);
  return { teamId, scope: await teamAccess.privateTeamScope(actor) };
}

function zerr(err: z.ZodError): BadRequestError {
  return new BadRequestError(
    err.issues.map((e) => `${e.path.slice(1).join('.') || String(e.path[0] || 'body')}: ${e.message}`).join(', '),
  );
}

// ─── New clean Create Session flow ────────────────────────────────────────
// Independent of the legacy createSchema / createSession path so nothing in
// the old code interferes. `notes` maps to TrainingSession.description.
const newSessionSchema = z.object({
  body: z.object({
    title:         z.string().trim().min(1).max(200),
    scheduledAt:   DATE_OR_ISO,
    duration:      z.number().int().min(1).max(480),
    location:      z.string().trim().max(200).optional(),
    notes:         z.string().max(4000).optional(),
    drills:        z.array(z.enum(DRILLS)).optional(),
    playerIds:     z.array(z.string().guid()).optional(),
    teamId:        z.string().guid().nullable().optional(),
    startTime:     z.string().trim().max(10).optional(),
    sessionType:   z.string().trim().max(40).optional(),
    objective:     z.string().trim().max(500).optional(),
    tacticalFocus: z.string().trim().max(60).optional(),
    formation:     z.string().trim().max(20).optional(),
    intensity:     z.string().trim().max(20).optional(),
    pitch:         z.string().trim().max(60).optional(),
    weather:       z.string().trim().max(40).optional(),
    temperature:   z.string().trim().max(20).optional(),
    equipment:     z.string().trim().max(200).optional(),
    coachName:     z.string().trim().max(80).optional(),
  }),
});

// ── Stage 2: performance / completion / reports ─────────────────────────────
const performanceSchema = z.object({
  body: z.object({
    marks: z.array(z.object({
      playerId:      z.string().guid(),
      rating:        z.number().min(0).max(10).nullable().optional(),
      participation: z.enum(['full', 'partial']).nullable().optional(),
      notes:         z.string().max(500).nullable().optional(),
    })).min(1),
  }),
});

const completeSchema = z.object({
  body: z.object({
    sessionRating: z.number().min(0).max(10).nullable().optional(),
    bestPlayerId:  z.string().guid().nullable().optional(),
    coachNote:     z.string().max(2000).nullable().optional(),
    performance:   z.array(z.object({
      playerId:      z.string().guid(),
      rating:        z.number().min(0).max(10).nullable().optional(),
      participation: z.enum(['full', 'partial']).nullable().optional(),
      notes:         z.string().max(500).nullable().optional(),
    })).optional(),
  }),
});

const reportSchema = z.object({
  query: z.object({
    range: z.enum(['daily', 'weekly', 'monthly', 'season']).optional(),
  }),
});

export async function savePerformance(req: Request, res: Response, next: NextFunction) {
  try {
    const parsed = performanceSchema.safeParse({ body: req.body });
    if (!parsed.success) throw zerr(parsed.error);
    const result = await trainingService.savePerformance(req.params.id, req.user!.clubId, parsed.data.body.marks);
    return sendSuccess(res, await sheetWithRecorded(result), 'Performance saved');
  } catch (err) { return next(err); }
}

export async function completeSession(req: Request, res: Response, next: NextFunction) {
  try {
    const parsed = completeSchema.safeParse({ body: req.body });
    if (!parsed.success) throw zerr(parsed.error);
    const result = await trainingService.completeSession(req.params.id, req.user!.clubId, parsed.data.body);
    return sendSuccess(res, await sheetWithRecorded(result), 'Session completed');
  } catch (err) { return next(err); }
}

export async function getReport(req: Request, res: Response, next: NextFunction) {
  try {
    const parsed = reportSchema.safeParse({ query: req.query });
    if (!parsed.success) throw zerr(parsed.error);
    const { teamId, scope } = await trainingScope(req);
    const report = await trainingService.getTrainingReport(req.user!.clubId, parsed.data.query.range ?? 'weekly', { teamId, scope });
    const teams = teamId ? [teamId] : scope.unrestricted ? null : scope.teamIds;
    return sendSuccess(res, presentTrainingReport(req.user, teams, report));
  } catch (err) { return next(err); }
}

// ── One-time CLUB_ADMIN Squad import + verification ─────────────────────────
// Self-disabling: once the club has imported players (Player.legacyId present),
// this endpoint refuses to import again and only returns the current report, so
// it cannot mutate data a second time. The import itself is idempotent (upsert
// on legacyId) and rollback-safe (prisma/seeds/import-squad.ts --rollback).
export async function seedSquadOnce(req: Request, res: Response, next: NextFunction) {
  try {
    const clubId = req.user!.clubId;
    if (!clubId) throw new BadRequestError('No active club context');

    const already = await prisma.player.count({ where: { clubId, legacyId: { not: null } } });
    if (already > 0) {
      const report = await verifyForClub(clubId);
      return sendSuccess(res, {
        status: 'disabled',
        reason: 'Squad already imported for this club — endpoint is now inert (no data changed).',
        report,
      }, 'Import endpoint disabled (already imported)');
    }

    const importResult = await importSquadForClub(clubId);
    const report = await verifyForClub(clubId);
    return sendSuccess(res, {
      status: 'imported',
      import: { created: importResult.created, updated: importResult.updated, total: importResult.total, viceId: importResult.viceId },
      mapping: importResult.mapping,
      report,
      note: 'Import successful. This endpoint is now self-disabled: further calls will not re-import (Player.legacyId already present).',
    }, 'Squad imported and verified');
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError) {
      const meta = err.meta ? ` ${JSON.stringify(err.meta)}` : '';
      return next(new BadRequestError(`Squad import failed [${err.code}]${meta}`));
    }
    return next(err);
  }
}

export async function createNewSession(req: Request, res: Response, next: NextFunction) {
  try {
    if (!req.user?.clubId) throw new BadRequestError('No active club context');
    const parsed = newSessionSchema.safeParse({ body: req.body });
    if (!parsed.success) throw zerr(parsed.error);
    // The team this session belongs to: the one named, or — for somebody who
    // manages exactly one team — theirs. Resolved from their memberships, not
    // from the request, and authorised by the route before this ran.
    const teamId = parsed.data.body.teamId ?? await teamAccess.soleManagedTeamId(teamActorOf(req));
    const session = await trainingService.createCleanSession(req.user.clubId, { ...parsed.data.body, teamId });
    return sendCreated(res, await sheetWithRecorded(session), 'Training session created');
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError) {
      const meta = err.meta ? ` ${JSON.stringify(err.meta)}` : '';
      return next(new BadRequestError(`Create training failed [${err.code}]${meta}`));
    }
    // Catch every remaining error class (PrismaClientValidationError,
    // PrismaClientInitializationError, PrismaClientRustPanicError, plain
    // TypeError, etc.) and forward as a 400 with the literal error message
    // so POST /api/v1/training/sessions can never return a generic 500.
    // eslint-disable-next-line no-console
    console.error('[createNewSession] unexpected', err && (err as Error).stack);
    const msg: string = (err && (err as Error).message) ? (err as Error).message : 'Unknown error';
    return next(new BadRequestError(`Create training failed: ${msg.split('\n').slice(-1)[0]}`));
  }
}

export async function getSessions(req: Request, res: Response, next: NextFunction) {
  try {
    const { page, limit } = req.query;
    const { teamId, scope } = await trainingScope(req);
    const result = await trainingService.getTrainingSessions(req.user!.clubId, {
      page:  page  ? parseInt(page  as string) : undefined,
      limit: limit ? parseInt(limit as string) : undefined,
      teamId,
      scope,
    });
    return sendPaginated(res, result.sessions.map((s) => presentTrainingSession(req.user, s)), result.total, result.page, result.limit);
  } catch (err) { return next(err); }
}

export async function getSession(req: Request, res: Response, next: NextFunction) {
  try {
    const session = await trainingService.getTrainingById(req.params.id, req.user!.clubId);
    return sendSuccess(res, presentTrainingSession(req.user, await sheetWithRecorded(session)));
  } catch (err) { return next(err); }
}

export async function createSession(req: Request, res: Response, next: NextFunction) {
  try {
    const parsed = createSchema.safeParse({ body: req.body });
    if (!parsed.success) throw zerr(parsed.error);
    const teamId = parsed.data.body.teamId ?? await teamAccess.soleManagedTeamId(teamActorOf(req));
    const session = await trainingService.createTrainingSession(req.user!.clubId, { ...parsed.data.body, teamId });
    return sendCreated(res, await sheetWithRecorded(session), 'Training session created');
  } catch (err) {
    // Endpoint-scoped surfacing: any Prisma known-request error (P2002 unique,
    // P2003 FK, P2011 null, P2025 not-found, …) becomes a 400 with code + meta
    // so the modal banner shows the real cause instead of the global error
    // handler's generic 500 "Server error. Please retry shortly."
    if (err instanceof Prisma.PrismaClientKnownRequestError) {
      const meta = err.meta ? ` ${JSON.stringify(err.meta)}` : '';
      return next(new BadRequestError(`Create training failed [${err.code}]${meta}`));
    }
    return next(err);
  }
}

export async function updateSession(req: Request, res: Response, next: NextFunction) {
  try {
    const parsed = updateSchema.safeParse({ body: req.body });
    if (!parsed.success) throw zerr(parsed.error);
    const session = await trainingService.updateTrainingSession(req.params.id, req.user!.clubId, parsed.data.body);
    return sendSuccess(res, await sheetWithRecorded(session), 'Training session updated');
  } catch (err) {
    // Endpoint-scoped surfacing — mirrors createSession. Any Prisma known
    // request error (P2002 unique, P2003 FK, P2011 null, P2025 not-found, …)
    // becomes a 400 with code + meta so the modal banner shows the real
    // cause instead of the global error handler's generic 500
    // "Server error. Please retry shortly."
    if (err instanceof Prisma.PrismaClientKnownRequestError) {
      const meta = err.meta ? ` ${JSON.stringify(err.meta)}` : '';
      return next(new BadRequestError(`Update training failed [${err.code}]${meta}`));
    }
    return next(err);
  }
}

export async function deleteSession(req: Request, res: Response, next: NextFunction) {
  try {
    await trainingService.deleteTrainingSession(req.params.id, req.user!.clubId);
    return sendNoContent(res);
  } catch (err) { return next(err); }
}

export async function getForm(req: Request, res: Response, next: NextFunction) {
  try {
    const { teamId, scope } = await trainingScope(req);
    const form = await trainingService.getTrainingForm(req.user!.clubId, { teamId, scope });
    return sendSuccess(res, form);
  } catch (err) { return next(err); }
}

export async function getAttendance(req: Request, res: Response, next: NextFunction) {
  try {
    const result = await trainingService.getTrainingAttendance(req.params.id, req.user!.clubId);
    return sendSuccess(res, presentAttendance(req.user, result));
  } catch (err) { return next(err); }
}

export async function saveAttendance(req: Request, res: Response, next: NextFunction) {
  try {
    const parsed = attendanceSchema.safeParse({ body: req.body });
    if (!parsed.success) throw zerr(parsed.error);
    const result = await trainingService.setTrainingAttendance(
      req.params.id,
      req.user!.clubId,
      req.user!.id,
      parsed.data.body.marks,
    );
    return sendSuccess(res, result, 'Attendance saved');
  } catch (err) { return next(err); }
}
