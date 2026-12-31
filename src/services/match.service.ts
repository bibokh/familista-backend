// Familista — Match service (Phase B)
// ─────────────────────────────────────────────────────────────────────────
// Club + team-scoped. Every privileged write writes one MatchAuditLog row
// in the same transaction as the mutation. Live-state transitions go
// through dedicated helpers so the rules stay in one place.

import {
  CompetitionType, MatchResult, MatchStatus, MatchAuditAction, Match, Prisma,
} from '@prisma/client';
import { prisma } from '../config/database';
import { NotFoundError, ForbiddenError, BadRequestError } from '../utils/errors';
import { publish } from '../realtime/match-channel';
import { syncMatchToLeague } from '../competition/familista-league.admin.service';
import { logger } from '../utils/logger';
import { matchContext, type MatchLike } from '../fabric/producers/match-context';
import {
  publishMatchCreated, publishMatchUpdated, publishMatchDeleted,
  publishMatchStatusChanged, publishMatchStarted, publishMatchCompleted,
  publishMatchCancelled, publishMatchTimeChanged, publishMatchVenueChanged,
  publishMatchResultUpdated,
} from '../fabric/producers/matches.producer';
import { PLAYER_ON_A_TEAM_SHEET } from '../security/player-record';

// ─────────────────────────────────────────────────────────────────────────
// The Data Fabric, from the one funnel every match change goes through
// ─────────────────────────────────────────────────────────────────────────
//
// `startLive`, `setHalftime`, `resumeSecondHalf` and `finalize` all call
// `updateMatch`. So does the Match Centre's edit form. Publishing from each of
// them would mean a single `finalize` producing two `match.updated` events —
// one from the helper and one from the funnel it delegates to — which is the
// duplication this architecture exists to avoid. Everything routed through
// `updateMatch` is therefore published ONCE, here, and derived from what
// actually changed rather than from which helper asked.
//
// `abandonMatch` is the exception and writes directly; it publishes its own.

/** Statuses after which the fixture will not produce a result. */
const TERMINAL_WITHOUT_RESULT = new Set<MatchStatus>([MatchStatus.CANCELLED, MatchStatus.ABANDONED]);

/**
 * Announce a committed match change.
 *
 * Detached, and resolving its own context: a match's squad kind and its league
 * competition are two joins the caller usually has no reason to have made, and
 * making a live status transition wait on them would put reads on the path of
 * every tick of a running match.
 */
function emitMatchChange(
  before: MatchLike | null,
  after: MatchLike,
  actorUserId: string | null,
  changedFields: readonly string[],
): void {
  void (async () => {
    const ctx = await matchContext(after, actorUserId);

    // THE UMBRELLA. One per successful update, whatever changed.
    publishMatchUpdated(ctx, changedFields);

    // ── and the specific facts, each only when that thing actually MOVED ────
    const movedTime = before != null
      && new Date(after.scheduledAt).getTime() !== new Date(before.scheduledAt).getTime();
    if (movedTime) publishMatchTimeChanged(ctx, 'EDIT');

    if (before != null && (after.venue ?? null) !== (before.venue ?? null)) {
      publishMatchVenueChanged(ctx, 'EDIT');
    }

    if (before != null && after.status !== before.status) {
      publishMatchStatusChanged(ctx, before.status, after.status);
      // The milestones sit ALONGSIDE the transition rather than replacing it —
      // intentional coexistence, so a consumer that only cares whether matches
      // are kicking off need not parse a from/to pair to find out.
      if (after.status === MatchStatus.LIVE && before.status !== MatchStatus.HALFTIME) {
        publishMatchStarted(ctx);
      }
      if (after.status === MatchStatus.FT) {
        publishMatchCompleted(ctx, after.homeScore ?? null, after.awayScore ?? null, after.result ?? null);
      }
      if (TERMINAL_WITHOUT_RESULT.has(after.status as MatchStatus)) {
        publishMatchCancelled(ctx, after.status);
      }
    }

    const movedScore = before != null
      && ((after.homeScore ?? null) !== (before.homeScore ?? null)
        || (after.awayScore ?? null) !== (before.awayScore ?? null)
        || (after.result ?? null) !== (before.result ?? null));
    if (movedScore) {
      publishMatchResultUpdated(ctx, after.homeScore ?? null, after.awayScore ?? null, after.result ?? null);
    }
  })().catch((err) => {
    // A match operation that already succeeded must not be reported as failed
    // because the fabric was unwell.
    logger.warn('[fabric] a match event could not be recorded; the write stands', {
      matchId: after.id, err: (err as Error)?.message,
    });
  });
}

// ─────────────────────────────────────────────────────────────────────────
// Types
// ─────────────────────────────────────────────────────────────────────────

/** A formation by its lines, three to five of them: 4-3-3, 4-2-3-1, 4-1-2-1-2. The first team's board offers no other shape. */
export const FORMATION = /^\d-\d(-\d){1,3}$/;

export interface MatchActor {
  userId:     string;
  clubId:     string;
  role?:      string;
  ipAddress?: string | null;
  userAgent?: string | null;
}

export interface CreateMatchDto {
  homeTeam:        string;
  awayTeam:        string;
  isHome:          boolean;
  competition:     CompetitionType;
  competitionName?: string;
  venue?:          string;
  scheduledAt:     string;
  // Phase B
  teamId?:         string | null;
  formationHome?:  string;
  formationAway?:  string;
  opponentNotes?:  string;
}

export interface UpdateMatchDto {
  // Fixture details — editable post-creation
  homeTeam?:        string;
  awayTeam?:        string;
  isHome?:          boolean;
  competition?:     CompetitionType;
  competitionName?: string | null;
  venue?:           string | null;
  scheduledAt?:     string;
  // Live / post-match stats
  homeScore?:      number;
  awayScore?:      number;
  result?:         MatchResult;
  playedAt?:       string;
  possession?:     number;
  shots?:          number;
  shotsOnTarget?:  number;
  corners?:        number;
  fouls?:          number;
  yellowCards?:    number;
  redCards?:       number;
  // Phase B
  teamId?:         string | null;
  status?:         MatchStatus;
  periodNow?:      number;
  liveMinute?:     number;
  formationHome?:  string;
  formationAway?:  string;
  opponentNotes?:  string;
  aiInsights?:     Prisma.JsonValue;
}

export interface MatchFilters {
  competition?: CompetitionType;
  status?:      MatchStatus;
  teamId?:      string | 'NULL';
  /**
   * The teams whose matches this caller may read, when they may not read all
   * of them. Resolved from the caller's memberships by the controller — never
   * from the request. Undefined is unrestricted, which is what a platform
   * administrator, a club-wide staff membership and a legacy account with no
   * memberships get.
   */
  teamScope?:   string[];
  from?:        Date | null;
  to?:          Date | null;
  search?:      string;
  page?:        number;
  limit?:       number;
}

// ─────────────────────────────────────────────────────────────────────────
// Helpers
// ─────────────────────────────────────────────────────────────────────────

function snapshot(m: Match): Record<string, unknown> {
  return {
    id: m.id, clubId: m.clubId, teamId: m.teamId,
    homeTeam: m.homeTeam, awayTeam: m.awayTeam, isHome: m.isHome,
    competition: m.competition, competitionName: m.competitionName,
    status: m.status, periodNow: m.periodNow, liveMinute: m.liveMinute,
    homeScore: m.homeScore, awayScore: m.awayScore, result: m.result,
    venue: m.venue, scheduledAt: m.scheduledAt, playedAt: m.playedAt,
    possession: m.possession, shots: m.shots, shotsOnTarget: m.shotsOnTarget,
    corners: m.corners, fouls: m.fouls, yellowCards: m.yellowCards, redCards: m.redCards,
    formationHome: m.formationHome, formationAway: m.formationAway,
    opponentNotes: m.opponentNotes, deviceSessionId: m.deviceSessionId,
  };
}

// Validates teamId belongs to actor's club. Reused by create + update.
async function assertTeamInClub(clubId: string, teamId: string | null | undefined): Promise<void> {
  if (!teamId) return;
  const t = await prisma.team.findUnique({ where: { id: teamId }, select: { clubId: true } });
  if (!t)                        throw new NotFoundError('Team');
  if (t.clubId !== clubId)       throw new ForbiddenError();
}

// Allowed status transitions. Anything else throws BadRequestError.
const ALLOWED: Record<MatchStatus, MatchStatus[]> = {
  SCHEDULED: ['LIVE', 'POSTPONED', 'CANCELLED'],
  LIVE:      ['HALFTIME', 'FT', 'ABANDONED'],
  HALFTIME:  ['LIVE', 'FT', 'ABANDONED'],
  FT:        [],
  POSTPONED: ['SCHEDULED', 'CANCELLED'],
  ABANDONED: [],
  CANCELLED: [],
};

function assertStatusTransition(from: MatchStatus, to: MatchStatus): void {
  if (from === to) return;
  if (!ALLOWED[from].includes(to)) {
    throw new BadRequestError(`Illegal status transition: ${from} → ${to}`);
  }
}

// ─────────────────────────────────────────────────────────────────────────
// READ
// ─────────────────────────────────────────────────────────────────────────

export async function getMatches(clubId: string, filters: MatchFilters = {}) {
  const { competition, status, teamId, from, to, search, page = 1, limit = 20 } = filters;
  const skip = (page - 1) * limit;

  const where: Prisma.MatchWhereInput = {
    clubId,
    // The teams this caller works on, when they do not work on all of them.
    // Written as AND because the search below is an OR, and two of them in one
    // object would silently replace each other. A match filed against no team
    // is the club's own and stays visible to the club's staff.
    ...(filters.teamScope
      ? { AND: [{ OR: [{ teamId: { in: filters.teamScope } }, { teamId: null }] }] }
      : {}),
    ...(competition && { competition }),
    ...(status      && { status }),
    ...(teamId === 'NULL' ? { teamId: null } : teamId ? { teamId } : {}),
    ...((from || to) && {
      scheduledAt: {
        ...(from && { gte: from }),
        ...(to   && { lte: to }),
      },
    }),
    ...(search && {
      OR: [
        { homeTeam:        { contains: search, mode: 'insensitive' } },
        { awayTeam:        { contains: search, mode: 'insensitive' } },
        { competitionName: { contains: search, mode: 'insensitive' } },
        { venue:           { contains: search, mode: 'insensitive' } },
      ],
    }),
  };

  const [matches, total] = await Promise.all([
    prisma.match.findMany({
      where,
      include: {
        playerStats: {
          include: { player: { select: { id: true, firstName: true, lastName: true, number: true, position: true } } },
        },
        team: { select: { id: true, name: true, kind: true } },
        _count: { select: { timeline: true, lineups: true, tacticalSnapshots: true } },
      },
      orderBy: { scheduledAt: 'desc' },
      skip,
      take: limit,
    }),
    prisma.match.count({ where }),
  ]);

  return { matches, total, page, limit };
}

export async function getMatchById(id: string, clubId: string) {
  const match = await prisma.match.findUnique({
    where: { id },
    include: {
      playerStats: { include: { player: { select: PLAYER_ON_A_TEAM_SHEET } } },
      team:        { select: { id: true, name: true, kind: true } },
      deviceSession: { select: { id: true, deviceModel: true, deviceSerial: true, startedAt: true, endedAt: true } },
      lineups:     true,
      timeline:    {
        where:   { isDeleted: false },
        orderBy: [{ occurredAtMin: 'asc' }, { occurredAtSec: 'asc' }, { createdAt: 'asc' }],
      },
      tacticalSnapshots: {
        orderBy: { takenAtMin: 'asc' },
      },
    },
  });

  if (!match)                  throw new NotFoundError('Match');
  if (match.clubId !== clubId) throw new ForbiddenError();
  return match;
}

export async function getMatchResults(clubId: string) {
  const matches = await prisma.match.findMany({
    where: { clubId, result: { not: null } },
    orderBy: { scheduledAt: 'desc' },
    take: 10,
    select: {
      id: true, homeTeam: true, awayTeam: true, isHome: true,
      homeScore: true, awayScore: true, result: true, status: true,
      competition: true, scheduledAt: true, playedAt: true, teamId: true,
    },
  });

  const summary = await prisma.match.groupBy({
    by: ['result'],
    where: { clubId, result: { not: null } },
    _count: { id: true },
  });

  return { recentMatches: matches, summary };
}

// Dashboard helper: next scheduled match in the future
export async function getNextMatch(clubId: string, teamId?: string | null) {
  return prisma.match.findFirst({
    where: {
      clubId,
      status: { in: ['SCHEDULED', 'POSTPONED'] },
      scheduledAt: { gte: new Date() },
      ...(teamId ? { teamId } : {}),
    },
    orderBy: { scheduledAt: 'asc' },
    include: { team: { select: { id: true, name: true } } },
  });
}

// ─────────────────────────────────────────────────────────────────────────
// WRITE (each mutation writes one MatchAuditLog in the same tx)
// ─────────────────────────────────────────────────────────────────────────

export async function createMatch(actor: MatchActor, dto: CreateMatchDto) {
  await assertTeamInClub(actor.clubId, dto.teamId ?? null);
  const created = await prisma.$transaction(async (tx) => {
    const match = await tx.match.create({
      data: {
        clubId:          actor.clubId,
        teamId:          dto.teamId ?? null,
        homeTeam:        dto.homeTeam,
        awayTeam:        dto.awayTeam,
        isHome:          dto.isHome,
        competition:     dto.competition,
        competitionName: dto.competitionName,
        venue:           dto.venue,
        scheduledAt:     new Date(dto.scheduledAt),
        status:          MatchStatus.SCHEDULED,
        formationHome:   dto.formationHome,
        formationAway:   dto.formationAway,
        opponentNotes:   dto.opponentNotes,
      },
    });
    await tx.matchAuditLog.create({
      data: {
        matchId: match.id, clubId: actor.clubId, userId: actor.userId,
        action: MatchAuditAction.CREATE,
        after: snapshot(match) as Prisma.InputJsonValue,
        ipAddress: actor.ipAddress ?? undefined, userAgent: actor.userAgent ?? undefined,
      },
    });
    return match;
  });

  // After the commit. ONE event: a fixture appearing in the calendar is a
  // fixture appearing, and the opponent notes it may have been created with
  // stay where they were written.
  void (async () => {
    publishMatchCreated(await matchContext(created, actor.userId ?? null));
  })().catch((err) => logger.warn('[fabric] a match creation could not be recorded', {
    matchId: created.id, err: (err as Error)?.message,
  }));
  return created;
}

export async function updateMatch(actor: MatchActor, id: string, dto: UpdateMatchDto) {
  const existing = await getMatchById(id, actor.clubId);

  if (dto.teamId !== undefined) await assertTeamInClub(actor.clubId, dto.teamId);
  if (dto.status !== undefined && dto.status !== existing.status) {
    assertStatusTransition(existing.status, dto.status);
  }

  return prisma.$transaction(async (tx) => {
    const data: Prisma.MatchUpdateInput = {
      // Fixture details
      ...(dto.homeTeam        !== undefined && { homeTeam:        dto.homeTeam }),
      ...(dto.awayTeam        !== undefined && { awayTeam:        dto.awayTeam }),
      ...(dto.isHome          !== undefined && { isHome:          dto.isHome }),
      ...(dto.competition     !== undefined && { competition:     dto.competition }),
      ...(dto.competitionName !== undefined && { competitionName: dto.competitionName ?? null }),
      ...(dto.venue           !== undefined && { venue:           dto.venue ?? null }),
      ...(dto.scheduledAt     !== undefined && { scheduledAt:     new Date(dto.scheduledAt) }),
      // Live / post-match stats
      ...(dto.homeScore     !== undefined && { homeScore:     dto.homeScore }),
      ...(dto.awayScore     !== undefined && { awayScore:     dto.awayScore }),
      ...(dto.result        !== undefined && { result:        dto.result }),
      ...(dto.playedAt      !== undefined && { playedAt:      dto.playedAt ? new Date(dto.playedAt) : null }),
      ...(dto.possession    !== undefined && { possession:    dto.possession }),
      ...(dto.shots         !== undefined && { shots:         dto.shots }),
      ...(dto.shotsOnTarget !== undefined && { shotsOnTarget: dto.shotsOnTarget }),
      ...(dto.corners       !== undefined && { corners:       dto.corners }),
      ...(dto.fouls         !== undefined && { fouls:         dto.fouls }),
      ...(dto.yellowCards   !== undefined && { yellowCards:   dto.yellowCards }),
      ...(dto.redCards      !== undefined && { redCards:      dto.redCards }),
      ...(dto.teamId        !== undefined && { teamId:        dto.teamId ?? null }),
      ...(dto.status        !== undefined && { status:        dto.status }),
      ...(dto.periodNow     !== undefined && { periodNow:     dto.periodNow }),
      ...(dto.liveMinute    !== undefined && { liveMinute:    dto.liveMinute }),
      ...(dto.formationHome !== undefined && { formationHome: dto.formationHome }),
      ...(dto.formationAway !== undefined && { formationAway: dto.formationAway }),
      ...(dto.opponentNotes !== undefined && { opponentNotes: dto.opponentNotes }),
      ...(dto.aiInsights    !== undefined && { aiInsights:    dto.aiInsights as Prisma.InputJsonValue }),
    };

    const updated = await tx.match.update({ where: { id }, data });

    let action: MatchAuditAction = MatchAuditAction.UPDATE;
    if (dto.status !== undefined && dto.status !== existing.status) action = MatchAuditAction.STATUS_CHANGED;

    await tx.matchAuditLog.create({
      data: {
        matchId: id, clubId: actor.clubId, userId: actor.userId,
        action,
        before: snapshot(existing as Match) as Prisma.InputJsonValue,
        after:  snapshot(updated)            as Prisma.InputJsonValue,
        ipAddress: actor.ipAddress ?? undefined, userAgent: actor.userAgent ?? undefined,
      },
    });
    return updated;
  }).then((updated) => {
    // Broadcast status / score changes so live subscribers refresh.
    if (dto.status !== undefined && dto.status !== existing.status) {
      publish({ kind: 'STATUS_CHANGED', matchId: id, clubId: actor.clubId,
        payload: { from: existing.status, to: updated.status, liveMinute: updated.liveMinute, periodNow: updated.periodNow } });
    }
    if ((dto.homeScore !== undefined && dto.homeScore !== existing.homeScore) ||
        (dto.awayScore !== undefined && dto.awayScore !== existing.awayScore)) {
      publish({ kind: 'SCORE_CHANGED', matchId: id, clubId: actor.clubId,
        payload: { homeScore: updated.homeScore, awayScore: updated.awayScore } });
    }
    return updated;
  }).then(async (updated) => {
    // A Familista League match reaching full time updates the league table, and
    // does it here because this is the one funnel every score and status change
    // goes through — finalize, the live transitions and a plain edit all end up
    // in this function. The league is asked once and answers "not mine" for
    // every match that is not one of its fixtures.
    //
    // A failure here must not fail the match update: the match is the record of
    // what happened, the table is derived from it, and a derived view that is
    // briefly stale is a far smaller fault than a result that would not save.
    // Any competition can be rebuilt from its fixtures at any time.
    if (dto.status !== undefined || dto.homeScore !== undefined || dto.awayScore !== undefined
        || dto.scheduledAt !== undefined) {
      try { await syncMatchToLeague(id); } catch (_) { /* derived, and rebuildable */ }
    }

    // THE ONE PUBLISH POINT. Every helper above delegates here, so a finalize
    // produces one `match.updated` rather than one per layer it passed through.
    // Derived from the before/after rows rather than from the DTO, because the
    // same DTO field resent unchanged is not a change.
    const changedFields = Object.keys(dto).filter((k) => (dto as Record<string, unknown>)[k] !== undefined);
    emitMatchChange(existing as MatchLike, updated as MatchLike, actor.userId ?? null, changedFields);

    return updated;
  });
}

export async function deleteMatch(actor: MatchActor, id: string, reason?: string): Promise<void> {
  const existing = await getMatchById(id, actor.clubId);
  await prisma.$transaction(async (tx) => {
    await tx.matchAuditLog.create({
      data: {
        matchId: id, clubId: actor.clubId, userId: actor.userId,
        action: MatchAuditAction.DELETE,
        before: snapshot(existing as Match) as Prisma.InputJsonValue,
        reason,
        ipAddress: actor.ipAddress ?? undefined, userAgent: actor.userAgent ?? undefined,
      },
    });
    await tx.match.delete({ where: { id } });
  });

  // After the delete, on the row as it was. The REASON is not carried: it is
  // free text somebody typed, it is already in the match audit log where it is
  // read under authorisation, and an observability surface is not where it
  // belongs.
  void (async () => {
    publishMatchDeleted(await matchContext(existing as MatchLike, actor.userId ?? null));
  })().catch((err) => logger.warn('[fabric] a match deletion could not be recorded', {
    matchId: id, err: (err as Error)?.message,
  }));
}

// ─────────────────────────────────────────────────────────────────────────
// Live state transitions — explicit helpers > free-form PATCH
// ─────────────────────────────────────────────────────────────────────────

export async function startLive(actor: MatchActor, id: string) {
  const existing = await getMatchById(id, actor.clubId);
  assertStatusTransition(existing.status, MatchStatus.LIVE);
  return updateMatch(actor, id, {
    status:     MatchStatus.LIVE,
    periodNow:  1,
    liveMinute: 0,
  });
}

export async function setHalftime(actor: MatchActor, id: string) {
  const existing = await getMatchById(id, actor.clubId);
  assertStatusTransition(existing.status, MatchStatus.HALFTIME);
  return updateMatch(actor, id, { status: MatchStatus.HALFTIME });
}

export async function resumeSecondHalf(actor: MatchActor, id: string) {
  const existing = await getMatchById(id, actor.clubId);
  assertStatusTransition(existing.status, MatchStatus.LIVE);
  return updateMatch(actor, id, {
    status: MatchStatus.LIVE,
    periodNow: 2,
    liveMinute: existing.liveMinute ?? 45,
  });
}

export async function finalize(actor: MatchActor, id: string, scoreHome?: number, scoreAway?: number) {
  const existing = await getMatchById(id, actor.clubId);
  assertStatusTransition(existing.status, MatchStatus.FT);
  const home = scoreHome ?? existing.homeScore ?? 0;
  const away = scoreAway ?? existing.awayScore ?? 0;
  const result: MatchResult =
    existing.isHome
      ? (home > away ? MatchResult.WIN : home < away ? MatchResult.LOSS : MatchResult.DRAW)
      : (away > home ? MatchResult.WIN : away < home ? MatchResult.LOSS : MatchResult.DRAW);
  return updateMatch(actor, id, {
    status:   MatchStatus.FT,
    homeScore: home,
    awayScore: away,
    result,
    playedAt: new Date().toISOString(),
  });
}

export async function abandonMatch(actor: MatchActor, id: string, reason?: string) {
  const existing = await getMatchById(id, actor.clubId);
  assertStatusTransition(existing.status, MatchStatus.ABANDONED);
  await prisma.$transaction(async (tx) => {
    const updated = await tx.match.update({ where: { id }, data: { status: MatchStatus.ABANDONED } });
    await tx.matchAuditLog.create({
      data: {
        matchId: id, clubId: actor.clubId, userId: actor.userId,
        action: MatchAuditAction.STATUS_CHANGED,
        before: snapshot(existing as Match) as Prisma.InputJsonValue,
        after:  snapshot(updated) as Prisma.InputJsonValue,
        reason,
        ipAddress: actor.ipAddress ?? undefined, userAgent: actor.userAgent ?? undefined,
      },
    });
  });

  // This is the one transition that does NOT delegate to `updateMatch`, so it
  // publishes its own — and publishes exactly what the funnel would have: the
  // transition, and the fact that no result will follow.
  void (async () => {
    const ctx = await matchContext(
      { ...(existing as MatchLike), status: MatchStatus.ABANDONED }, actor.userId ?? null,
    );
    publishMatchStatusChanged(ctx, existing.status, MatchStatus.ABANDONED);
    publishMatchCancelled(ctx, MatchStatus.ABANDONED);
  })().catch((err) => logger.warn('[fabric] an abandonment could not be recorded', {
    matchId: id, err: (err as Error)?.message,
  }));
}

// ─────────────────────────────────────────────────────────────────────────
// Audit reads
// ─────────────────────────────────────────────────────────────────────────

export async function listAudit(matchId: string, clubId: string, page = 1, limit = 50) {
  // ownership check
  await getMatchById(matchId, clubId);
  const where: Prisma.MatchAuditLogWhereInput = { matchId, clubId };
  const [items, total] = await Promise.all([
    prisma.matchAuditLog.findMany({ where, orderBy: { createdAt: 'desc' }, skip: (page - 1) * limit, take: limit }),
    prisma.matchAuditLog.count({ where }),
  ]);
  return { items, total, page, limit };
}
