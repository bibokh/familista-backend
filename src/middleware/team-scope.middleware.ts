// Team scope, at the door
// ─────────────────────────────────────────────────────────────────────────────
// `identity/team-access.service.ts` decides who may do what with a team. This
// file is how a ROUTE asks it, so that a module which is private to one team is
// refused before its controller runs rather than after its query has already
// read the row.
//
// Nothing here decides anything. Every function below resolves a team id — from
// the URL, from the query string, from the body, or from the row a `:id` names
// — and hands it to team-access. A team id that arrives from the browser is
// never trusted: it is the QUESTION, and the membership is the answer.
//
// The gates, in the order they get stricter:
//
//   requireTeamPrivate    the team's own operational content: squad, lineup,
//                         formation, tactics, preparation, analysis, medical.
//   requireTeamManage     changing any of it.
//   requireAnyTeamPrivate a module private to the club's teams that the schema
//                         keeps against the CLUB rather than against one team —
//                         the training calendar is the case today. It refuses
//                         the ordinary club member, and does not pretend to a
//                         per-team separation the data cannot express.

import type { Request, RequestHandler, Response, NextFunction, Router } from 'express';
import type { MembershipRole } from '@prisma/client';
import { prisma } from '../config/database';
import * as teamAccess from '../identity/team-access.service';
import { tenantGuard } from './tenant-guard.middleware';
import { meetsMembershipRank } from './tenant.middleware';
import { ForbiddenError, NotFoundError } from '../utils/errors';
import { resolvePlatformAuthority } from '../platform/access-levels';
import { FINANCE_ROLES, holdsClubRole } from '../security/club-roles';
import { roleReaches, teamReached, teamsOfActingRole, teamsOfRoles, WHOLE_CLUB } from '../security/role-reach';
import { AI_RECORD, namesPlayers, readsClubAccounts, teamOfNewJob, teamsOfRecord, type AIRecordName } from '../security/ai-record-teams';
import { traceAuthz } from '../observability/trace.middleware';

/** Whether the request carries a session at all. A route that authenticates
 *  itself — the live SSE stream takes its token in the query string — must not
 *  be pre-empted here; it is refused by its own auth, not by a team rule. */
export function isAuthenticated(req: Request): boolean {
  const u = (req as Request & { user?: { id?: string; userId?: string } }).user;
  return !!(u && (u.id || u.userId));
}

export function actorOfRequest(req: Request): teamAccess.TeamActor {
  const u = (req as Request & {
    user?: {
      id?: string; userId?: string; role?: string;
      currentClubId?: string; clubId?: string; isPlatformOwner?: boolean;
    };
  }).user;
  return {
    userId: u?.id ?? u?.userId ?? '',
    clubId: u?.currentClubId ?? u?.clubId ?? '',
    role: u?.role,
    // Carried, not re-derived: `authenticate` resolved it from the
    // PlatformAdmin table when the request arrived.
    isPlatformOwner: u?.isPlatformOwner,
  };
}

/** Where a team id may legitimately arrive from, in the order it is looked for. */
/** Every id the request names under these keys, wherever it names it: the path, the query and the body. */
function idsNamedIn(req: Request, keys: string[]): string[] {
  const body = (req.body ?? {}) as Record<string, unknown>;
  // What a job is given to work on is part of what the request names.
  const input = (body.input && typeof body.input === 'object' ? body.input : {}) as Record<string, unknown>;
  // A key may carry a list (a playlist's clips, a repeated query parameter): each of them is named.
  const named = keys.flatMap((key) => [req.params?.[key], req.query?.[key], body[key], input[key]]).flat();
  return [...new Set(named.filter((v): v is string => typeof v === 'string' && v !== ''))];
}

/**
 * The team ids a request may name. `teamId` covers the common case; the academy
 * screens send the same thing under their own names, and a route that accepts a
 * team id under any of them must check it under all of them.
 */
export const TEAM_ID_KEYS = ['teamId', 'academyTeamId', 'ageGroupTeamId'];

type Mode = 'view' | 'private' | 'manage';

async function enforce(req: Request, teamId: string, mode: Mode): Promise<void> {
  const actor = actorOfRequest(req);
  // The team's shell: every member of the club may see it, in whatever role.
  if (mode === 'view') { await teamAccess.assertCanViewTeam(actor, teamId); return; }
  if (mode === 'manage') await teamAccess.assertCanManageTeam(actor, teamId);
  else await teamAccess.assertCanViewTeamPrivate(actor, teamId);
  assertRoleHeldFor(req, teamId);
}

/** For a handler that finds the team itself: the same question its route would have asked. */
export const assertTeamPrivateFor = (req: Request, teamId: string): Promise<void> => enforce(req, teamId, 'private');

/**
 * The teams a list is narrowed to for this request; undefined for the whole club.
 * Those the caller has private sight of and, of those, the ones they hold the
 * route's role for.
 */
export async function teamsReadIn(req: Request): Promise<string[] | undefined> {
  const scope = await teamAccess.privateTeamScope(actorOfRequest(req));
  const byRole = teamsOfRoles(req);
  if (scope.unrestricted) return byRole ?? undefined;
  return byRole ? scope.teamIds.filter((id) => byRole.includes(id)) : scope.teamIds;
}

/** `teamsReadIn` for a list whose rows are shown by role: of those teams, the ones that role is held for. */
export async function teamsReadAsActing(req: Request): Promise<string[] | undefined> {
  const teams = await teamsReadIn(req);
  const acting = teamsOfActingRole(req);
  if (!acting) return teams;
  return teams ? teams.filter((id) => acting.includes(id)) : acting;
}

/**
 * The team of an AI job this request starts. A medical scan and a scouting
 * shortlist go through the players of a whole team: started by somebody who works with one team, it is that team's; by
 * somebody who works with several, it says which.
 */
export async function teamOfJobStarted(req: Request, agent: string, named: { teamId?: string | null; matchId?: string | null }, input: unknown): Promise<string | null> {
  if (readsClubAccounts(agent)) {
    if (!holdsClubRole(req.user, FINANCE_ROLES, WHOLE_CLUB)) throw new ForbiddenError('Your role in this club does not allow this');
    return null;
  }
  const team = await teamOfNewJob(named, input);
  if (team || !namesPlayers(agent)) return team;
  const mine = await teamsReadAsActing(req);
  if (!mine) return null;
  if (mine.length !== 1) throw new ForbiddenError('A team must be named for this request');
  return mine[0];
}

/** The role the route asked for is held for this team, not only for another one (security/role-reach.ts). */
function assertRoleHeldFor(req: Request, team: string): void {
  if (!teamReached(req, team)) throw new ForbiddenError('Your role in this club does not allow this');
}

/** `accounts`: a row of the club's accounts. Of no team, it is for who keeps them for the whole club. */
interface OwnedRow { clubId: string | null; teamId: string | null; accounts?: boolean }
const OWNER = { clubId: true, teamId: true } as const;

/** The rule for a row: its team's where it has one, its club's where it has none. */
async function enforceRow(req: Request, row: OwnedRow, mode: Mode): Promise<void> {
  if (row.teamId) { await enforce(req, row.teamId, mode); return; }
  const actor = actorOfRequest(req);
  if (row.clubId === actor.clubId || await resolvePlatformAuthority(actor)) {
    if (row.accounts) assertRoleHeldFor(req, WHOLE_CLUB);
    return;
  }
  throw new ForbiddenError('That belongs to another club');
}

/**
 * Refuse unless the caller may read this team's private content.
 *
 * `required: false` — the default — means a request that names no team is left
 * alone: those routes have their own club scope, and this middleware exists to
 * check a named team rather than to invent one.
 */
export function requireTeamPrivate(opts: { keys?: string[]; required?: boolean } = {}) {
  const keys = opts.keys ?? TEAM_ID_KEYS;
  return async function (req: Request, _res: Response, next: NextFunction): Promise<void> {
    try {
      const teamIds = idsNamedIn(req, keys);
      if (!teamIds.length && opts.required) throw new ForbiddenError('A team must be named for this request');
      // Every team the request names, not the first: a handler may read any of them.
      for (const teamId of teamIds) await enforce(req, teamId, 'private');
      next();
    } catch (err) { next(err); }
  };
}

/** Refuse unless the caller is assigned to manage the team the request names. */
export function requireTeamManage(opts: { keys?: string[]; required?: boolean } = {}) {
  const keys = opts.keys ?? TEAM_ID_KEYS;
  return async function (req: Request, _res: Response, next: NextFunction): Promise<void> {
    try {
      const teamIds = idsNamedIn(req, keys);
      if (!teamIds.length && opts.required) throw new ForbiddenError('A team must be named for this request');
      // Every team the request names, not the first: a handler may read any of them.
      for (const teamId of teamIds) await enforce(req, teamId, 'manage');
      next();
    } catch (err) { next(err); }
  };
}

/**
 * Refuse the club member who works on none of the club's teams.
 *
 * For a module that is private to the club's teams but whose rows carry a club
 * and not a team. It is the honest gate for that shape: the ordinary member is
 * refused, and nobody is told the data is separated per team when it is not.
 */
export function requireAnyTeamPrivate() {
  return async function (req: Request, _res: Response, next: NextFunction): Promise<void> {
    try {
      await teamAccess.assertAnyTeamPrivateAccess(actorOfRequest(req));
      next();
    } catch (err) { next(err); }
  };
}

/**
 * The gate for what belongs to the CLUB rather than to one of its teams.
 *
 * An Express adapter over `assertClubWideManageAuthority`, which is where the
 * question is actually answered — this adds no rule of its own, exactly as
 * `requireAnyTeamPrivate` above adds none to `assertAnyTeamPrivateAccess`.
 *
 * It exists because the club-wide modules were guarded on `User.role`, the
 * account-level field, and that field says HEAD_COACH for anybody invited as
 * one — including a coach hired to run a single team. Account role cannot tell
 * a club's head coach from one team's head coach; the membership can, because
 * a club-wide membership carries no teamId and a team-scoped one does.
 *
 * Pair it with `requireMembership(minRole)` where a floor is also wanted: this
 * asks WHETHER the authority is club-wide, that asks HOW SENIOR it is, and
 * most club-administration routes want both.
 */
export function requireClubWideManage() {
  return async function (req: Request, _res: Response, next: NextFunction): Promise<void> {
    try {
      await teamAccess.assertClubWideManageAuthority(actorOfRequest(req));
      assertRoleHeldFor(req, WHOLE_CLUB);
      traceAuthz(req, 'requireClubWideManage', true);
      next();
    } catch (err) {
      traceAuthz(req, 'requireClubWideManage', false);
      next(err);
    }
  };
}

/**
 * The floor, asked of the club the request will actually act on.
 *
 * `requireMembership` in `tenant.middleware` asks the same question of
 * `User.clubId`, the primary-club column. For almost every module that is the
 * same club — but the two market controllers read `currentClubId ?? clubId`,
 * the club the session is currently standing in, and for somebody who belongs
 * to two clubs those can name different ones. On a route that pairs
 * `requireMembership` with `requireClubWideManage` the mismatch cannot bite,
 * because the second half pins the acting club itself. On a route that wants a
 * rank floor and nothing above it, this is the one to use.
 *
 * It adds no rule of its own. `ROLE_RANK` is the same table
 * `requireMembership` reads, an active membership is still the only thing that
 * answers, and a club-wide membership and a team-scoped one of the same rank
 * answer alike — which is the point: this asks HOW SENIOR, and deliberately
 * not whether the authority is club-wide. Where club-wide is what matters,
 * `requireClubWideManage` is still the gate.
 */
export function requireActingClubMembership(minRole: MembershipRole) {
  return async function (req: Request, _res: Response, next: NextFunction): Promise<void> {
    try {
      const actor = actorOfRequest(req);
      if (!actor.userId) throw new ForbiddenError('Authentication required');
      // Platform authority bypasses tenancy, exactly as it does in
      // requireMembership — and by the same shared predicate, so the two
      // cannot drift into disagreeing about who the platform owner is.
      if (await resolvePlatformAuthority(actor)) return next();
      if (!actor.clubId) throw new ForbiddenError('No active club context');

      const memberships = await prisma.membership.findMany({
        where: { userId: actor.userId, clubId: actor.clubId, isActive: true },
        select: { role: true },
      });
      if (!memberships.length) {
        throw new ForbiddenError('No active membership for the current club');
      }
      if (!meetsMembershipRank(memberships.map((m) => m.role), minRole)) {
        throw new ForbiddenError(`Insufficient membership role (need ${minRole} or higher)`);
      }
      if (!roleReaches(req, (held) => meetsMembershipRank([held], minRole))) {
        throw new ForbiddenError('Your role in this club does not allow this');
      }
      traceAuthz(req, 'requireActingClubMembership', true, { need: String(minRole) });
      next();
    } catch (err) {
      traceAuthz(req, 'requireActingClubMembership', false, { need: String(minRole) });
      next(err);
    }
  };
}

/**
 * The gate for a route addressed by PLAYER: `/players/:id`, and everything
 * under it.
 *
 * A player belongs to a team, and a player's record — his profile, his
 * attributes, his statistics, his attendance, his medical availability — is
 * that team's private content. Reading takes private sight of his team;
 * changing him takes an assignment to manage it. A player on no team at all
 * belongs to no team workspace, so there is no team rule to apply — but he
 * still belongs to a club, and that boundary is applied here like any other.
 */
export function requirePlayerTeamAccess(param = 'id') {
  return async function (req: Request, _res: Response, next: NextFunction): Promise<void> {
    try {
      const playerId = req.params?.[param];
      if (!playerId) return next();
      const player = await prisma.player.findUnique({
        where: { id: playerId },
        select: { clubId: true, teamId: true },
      });
      // No such player: the service answers that with a 404, and this gate does
      // not pre-empt it.
      if (!player) return next();
      const write = req.method !== 'GET' && req.method !== 'HEAD';
      await enforceRow(req, player, write ? 'manage' : 'private');
      traceAuthz(req, 'requirePlayerTeamAccess', true, { mode: write ? 'manage' : 'private' });
      next();
    } catch (err) {
      traceAuthz(req, 'requirePlayerTeamAccess', false);
      next(err);
    }
  };
}

/**
 * The gate for a route addressed by TEAM: `/teams/:id`, and everything under it.
 *
 * Reading a team's own row is the club's shell — its name, its age group, its
 * crest — and every member of the club may. Changing it is team control.
 */
export function requireTeamRowAccess(param = 'id') {
  return async function (req: Request, _res: Response, next: NextFunction): Promise<void> {
    try {
      const teamId = req.params?.[param];
      if (!teamId) return next();
      const write = req.method !== 'GET' && req.method !== 'HEAD';
      await enforce(req, teamId, write ? 'manage' : 'view');
      next();
    } catch (err) { next(err); }
  };
}


/**
 * The gate for a route addressed by TRAINING SESSION: `/training/:id`, and
 * everything under it — attendance, performance, completion.
 *
 * A session belongs to a team, and a team's training week is private to the
 * people assigned to it. Reading one takes private sight of its team; changing
 * one takes an assignment to manage it.
 *
 * A session with no team is a legacy club session — the migration could not
 * attribute it without guessing, and did not. It stays readable by anybody who
 * works on one of the club's teams, because it is nobody else's team's week,
 * and changeable only by somebody who administers the club's teams as a whole.
 * Adopting one by naming a team is an ordinary update, and the team named is
 * checked by `requireTeamManage` on the same route.
 */
export function requireTrainingSessionAccess(param = 'id') {
  return async function (req: Request, _res: Response, next: NextFunction): Promise<void> {
    try {
      const sessionId = req.params?.[param];
      if (!sessionId) return next();
      const row = await prisma.trainingSession.findUnique({
        where: { id: sessionId },
        select: { clubId: true, teamId: true },
      });
      // No such session: the service answers that with a 404, and this gate
      // does not pre-empt it or confirm the id's existence to a stranger.
      if (!row) return next();
      const actor = actorOfRequest(req);
      const write = req.method !== 'GET' && req.method !== 'HEAD';
      if (!row.teamId) {
        if (write) await teamAccess.assertClubWideManageAuthority(actor);
        else await teamAccess.assertAnyTeamPrivateAccess(actor);
        return next();
      }
      await enforce(req, row.teamId, write ? 'manage' : 'private');
      next();
    } catch (err) { next(err); }
  };
}

/**
 * The gate for CREATING something that belongs to a team.
 *
 * The team is named in the body. Naming one takes an assignment to manage it;
 * naming none creates a club-level row, which takes the authority to
 * administer the club's teams as a whole rather than one of them.
 */
export function requireTeamManageForCreate(opts: { keys?: string[] } = {}) {
  const keys = opts.keys ?? TEAM_ID_KEYS;
  return async function (req: Request, _res: Response, next: NextFunction): Promise<void> {
    try {
      const teamIds = idsNamedIn(req, keys);
      const actor = actorOfRequest(req);
      for (const teamId of teamIds) await enforce(req, teamId, 'manage');
      if (teamIds.length) return next();
      // No team named. Somebody who manages exactly one team is naming it by
      // implication, and the controller resolves it the same way — from their
      // memberships, never from the request. Anybody else is creating a row
      // that belongs to the club rather than to a team, which takes the
      // authority to administer the club's teams as a whole.
      if (await teamAccess.soleManagedTeamId(actor)) return next();
      await teamAccess.assertClubWideManageAuthority(actor);
      next();
    } catch (err) { next(err); }
  };
}


/**
 * The gate for a route addressed by MATCH: `/matches/:id`, and everything
 * under it.
 *
 * A match belongs to a team — the Under-15s' fixtures are not the First Team's
 * — and its preparation, its lineup, its events and its analysis are that
 * team's private work. Reading takes private sight of its team; changing it
 * takes an assignment to manage that team. A match filed against no team is
 * the club's own and keeps the club scope the service already enforces.
 */
export function requireMatchTeamAccess(param = 'id') {
  return async function (req: Request, _res: Response, next: NextFunction): Promise<void> {
    try {
      if (!isAuthenticated(req)) return next();
      const matchId = req.params?.[param];
      if (!matchId) return next();
      const row = await prisma.match.findUnique({
        where: { id: matchId },
        select: { clubId: true, teamId: true },
      });
      if (!row) return next();
      const write = req.method !== 'GET' && req.method !== 'HEAD';
      await enforceRow(req, row, write ? 'manage' : 'private');
      next();
    } catch (err) { next(err); }
  };
}

/** What a request names: a row, by the parameter, query or body key that carries its id. */
export type NamedRow = 'player' | 'match' | 'trainingSession' | 'injury' | 'matchEvent' | 'videoAsset' | 'videoClip' | 'videoAnnotation' | 'videoPlaylist' | 'deviceSession' | 'payment' | 'playerContract';

/**
 * A clip belongs to its own team where it names one, else to its recording's.
 * The recording is asked for by itself: its table answers only a query that says
 * who is asking, and a relation read from another table's query does not.
 */
async function ownerOfClip(id: string): Promise<OwnedRow | null> {
  const clip = await prisma.videoClip.findUnique({ where: { id }, select: { ...OWNER, assetId: true } });
  if (!clip || clip.teamId) return clip;
  const asset = await prisma.videoAsset.findUnique({ where: { id: clip.assetId }, select: { teamId: true } });
  return { clubId: clip.clubId, teamId: asset?.teamId ?? null };
}

/** A sensor session belongs to its own team where it names one, else to that of the match or the training it recorded. */
async function ownerOfDeviceSession(id: string): Promise<OwnedRow | null> {
  const session = await prisma.deviceSession.findUnique({ where: { id }, select: { ...OWNER, matchId: true, trainingSessionId: true } });
  if (!session || session.teamId) return session;
  const recorded = session.matchId ? await prisma.match.findUnique({ where: { id: session.matchId }, select: { teamId: true } })
    : session.trainingSessionId ? await prisma.trainingSession.findUnique({ where: { id: session.trainingSessionId }, select: { teamId: true } }) : null;
  return { clubId: session.clubId, teamId: recorded?.teamId ?? null };
}

/** A bill and a contract are kept by who keeps the accounts of the player's team. */
async function accountsOf(row: { clubId: string } | null, playerId: string | null | undefined): Promise<OwnedRow | null> {
  const player = row && playerId ? await prisma.player.findUnique({ where: { id: playerId }, select: { teamId: true } }) : null;
  return row && { clubId: row.clubId, teamId: player?.teamId ?? null, accounts: true };
}

const ROW_OWNER: Record<NamedRow, (id: string) => Promise<OwnedRow | null>> = {
  player: (id) => prisma.player.findUnique({ where: { id }, select: OWNER }),
  match: (id) => prisma.match.findUnique({ where: { id }, select: OWNER }),
  trainingSession: (id) => prisma.trainingSession.findUnique({ where: { id }, select: OWNER }),
  injury: async (id) => {
    const row = await prisma.injuryRecord.findUnique({ where: { id }, select: { clubId: true, player: { select: { teamId: true } } } });
    return row && { clubId: row.clubId, teamId: row.player?.teamId ?? null };
  },
  matchEvent: async (id) => {
    const row = await prisma.matchEvent.findUnique({ where: { id }, select: { clubId: true, match: { select: { teamId: true } } } });
    return row && { clubId: row.clubId, teamId: row.match?.teamId ?? null };
  },
  videoAsset: (id) => prisma.videoAsset.findUnique({ where: { id }, select: OWNER }),
  videoClip: ownerOfClip,
  videoAnnotation: async (id) => {
    const row = await prisma.videoAnnotation.findUnique({ where: { id }, select: { clipId: true } });
    return row && ownerOfClip(row.clipId);
  },
  videoPlaylist: (id) => prisma.videoPlaylist.findUnique({ where: { id }, select: OWNER }),
  deviceSession: ownerOfDeviceSession,
  payment: async (id) => {
    const row = await prisma.operationsPayment.findUnique({ where: { id }, select: { clubId: true, payerPlayerId: true } });
    return accountsOf(row, row?.payerPlayerId);
  },
  playerContract: async (id) => {
    const row = await prisma.playerContractRecord.findUnique({ where: { id }, select: { clubId: true, playerId: true } });
    return accountsOf(row, row?.playerId);
  },
};

/**
 * The same rule for a row the request names some other way: in the body, or by
 * the id of something that hangs off a player, a match or a recording.
 *
 * It asks for private sight of the row's team, whatever the method. WHAT the
 * caller may do with it is the role's question, asked by `authorizeClub` on the
 * same route: a physiotherapist amends an injury without managing the team, and
 * an analyst records a match event the same way.
 */
export const requireRowTeamPrivate = (row: NamedRow, key: string) => requireRowTeam(row, key, 'private');

/** The same, for a row the request changes or ties something to: it asks for an assignment to manage its team. */
export const requireRowTeamManage = (row: NamedRow, key: string) => requireRowTeam(row, key, 'manage');

function requireRowTeam(row: NamedRow, key: string, mode: Mode) {
  return async function (req: Request, _res: Response, next: NextFunction): Promise<void> {
    try {
      for (const id of idsNamedIn(req, [key])) {
        const owned = await ROW_OWNER[row](id);
        // No such row: the handler answers that with a 404.
        if (owned) await enforceRow(req, owned, mode);
      }
      next();
    } catch (err) { next(err); }
  };
}

/**
 * The same rule for an AI record named by its id, answered as its policy does
 * (security/ai-read-policy.ts): a record the caller may not see is not found.
 */
export function requireAIRecordTeam(record: AIRecordName, param = 'id') {
  return async function (req: Request, _res: Response, next: NextFunction): Promise<void> {
    try {
      const row = await AI_RECORD[record].find(req.params[param]);
      // No such record, or another club's: the handler answers that.
      if (!row || row.clubId !== actorOfRequest(req).clubId) return next();
      if (row.wholeClub && await teamsReadAsActing(req)) throw new NotFoundError(AI_RECORD[record].label);
      const teams = await teamsOfRecord(row);
      if (teams.includes(null)) return next();
      // Two teams' people may read it: the one the caller acts for comes first.
      const inOne = (of: string[] | undefined) => teams.find((id): id is string => id !== null && (!of || of.includes(id)));
      const team = inOne(await teamsReadAsActing(req)) ?? inOne(await teamsReadIn(req));
      if (!team) throw new NotFoundError(AI_RECORD[record].label);
      await enforce(req, team, 'private');
      next();
    } catch (err) { next(err); }
  };
}

/** The keys that mean one thing wherever a request carries them, and the row each names. */
const ROW_KEYS: ReadonlyArray<readonly [NamedRow, string]> = [
  ['player', 'playerId'], ['match', 'matchId'], ['trainingSession', 'trainingSessionId'],
];

/**
 * The same rule for every player, match and training session a request names in
 * its query or its body, whichever of the router's routes it is for. The path is
 * the parameter guards' (`guardTeamScopedRouter`).
 *
 * Not for the routers that work across clubs by design (the transfer market, the
 * league), where another club's player is what the request is about, nor for a
 * record somebody keeps as a player's guardian: that is asked where it is kept.
 */
export function requireNamedRows(): RequestHandler[] {
  return [requireTeamPrivate({ keys: ['teamId'] }), ...ROW_KEYS.map(([row, key]) => requireRowTeamPrivate(row, key))];
}

// ─────────────────────────────────────────────────────────────────────────────
// Installing the boundary on a whole router
// ─────────────────────────────────────────────────────────────────────────────
//
// `tenantGuard` reads `req.params`, and Express only fills those in once a
// route has matched — so `router.use(tenantGuard)` sees an empty object and
// checks nothing. `router.param` is the hook that runs WITH the parameter, and
// this is where the existing guard is finally given the values it was written
// to check. Nothing about tenantGuard changes; it is called, not reimplemented.
//
// Three parameter names are unambiguous wherever they appear in this codebase —
// `teamId` is a Team, `playerId` is a Player, `matchId` is a Match — so a
// router that carries any of them gets the same rule the Squad and the Match
// Center already apply:
//
//   the club boundary   tenantGuard: the row must belong to the caller's club,
//                       and a team-pinned membership must match the row's team.
//   the team boundary   private sight to read, an assignment to write.
//
// `queryAndBody` adds the check for a team, a player, a match or a training
// session that arrives in the query string or in a JSON body. That one needs no
// route parameter, so it is a plain `use`.

export interface GuardOptions {
  /** Also check what arrives in the query string or the body. Default true; 'team' leaves the rows to the router. */
  queryAndBody?: boolean | 'team';
  /** Parameter names to guard. Defaults to teamId, playerId and matchId. */
  params?: Array<'teamId' | 'playerId' | 'matchId'>;
}

export function guardTeamScopedRouter(router: Router, opts: GuardOptions = {}): Router {
  const params = opts.params ?? ['teamId', 'playerId', 'matchId'];

  const withTenant = (next: (req: Request, res: Response, done: NextFunction) => void) =>
    (req: Request, res: Response, done: NextFunction): void => {
      // The club boundary first — a row from another club is refused before the
      // team question is even asked, and the refusal is logged where every
      // other tenant mismatch is logged.
      tenantGuard(req, res, ((err?: unknown) => {
        if (err) return done(err as Error);
        if (res.headersSent) return;          // tenantGuard already refused
        next(req, res, done);
      }) as NextFunction).catch(done);
    };

  if (params.includes('teamId')) {
    router.param('teamId', withTenant((req, res, done) => {
      const write = req.method !== 'GET' && req.method !== 'HEAD';
      (write ? requireTeamManage({ keys: ['teamId'], required: true })
             : requireTeamPrivate({ keys: ['teamId'], required: true }))(req, res, done);
    }));
  }
  if (params.includes('playerId')) {
    router.param('playerId', withTenant((req, res, done) => requirePlayerTeamAccess('playerId')(req, res, done)));
  }
  if (params.includes('matchId')) {
    router.param('matchId', withTenant((req, res, done) => requireMatchTeamAccess('matchId')(req, res, done)));
  }

  if (opts.queryAndBody !== false) {
    // Only acts on what is actually named: a club-wide read that names no team
    // and no row is left exactly as it was.
    router.use(...(opts.queryAndBody === 'team' ? [requireTeamPrivate({ keys: ['teamId'] })] : requireNamedRows()));
  }

  return router;
}
