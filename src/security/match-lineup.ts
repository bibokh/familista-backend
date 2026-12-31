// Who sees a side's lineup, and from when
// ─────────────────────────────────────────────────────────────────────────────
// A lineup — its positions, the formation taken from it, the staff's notes — is
// the private work of the staff who prepare that side. They read it at any time.
// Everybody else who may open the match reads both sides' positions and
// formation once the match has begun, and the staff's notes never.
//
// Begun is what the match records about itself: under way or over. The clock
// does not begin a match, and one that is postponed or called off has not begun.
//
// What the staff of the match's team note about their opponent on the match itself
// is theirs alone, before kick-off and after it.
//
// Whose work it is: the team's that the match was of when it was written
// (match-teams.ts), whatever the match has been changed to since. So a team that
// is given a match finds nothing there that the team before it prepared. A lineup
// the application did not save itself, and that names recorded players of the
// team its fixture has on that side, is that team's own. Where neither tells,
// it is the staff's of the match.
//
// This is the one place that decides it. Whoever answers with a match, or
// with anything worked out from a lineup, asks here:
//   sight  — `lineupSight` for one match, `presentMatches` for a list of rows
//   answer — the `present…` functions below, which leave out in the shape the
//            route already has for "none"

import { MatchAuditAction, MatchSide, MatchStatus, Prisma } from '@prisma/client';
import { prisma } from '../config/database';
import { CLUB_STAFF, holdsClubRoleAt, type ClubReader, type ClubTeam } from './club-roles';
import { isFixtureOf, matchTeams, NOTED, teamAt, teamsUntil, writerOf, type MatchTeams, type Noted } from './match-teams';

const BEGUN: ReadonlySet<MatchStatus> = new Set([MatchStatus.LIVE, MatchStatus.HALFTIME, MatchStatus.FT, MatchStatus.ABANDONED]);
const SIDE_OF: Partial<Record<Noted, MatchSide>> = { formationHome: MatchSide.HOME, formationAway: MatchSide.AWAY };

/** Whether a match has begun, and whose work is on it: each side's lineup, what is noted on the match, and the last snapshot. */
export interface LineupRule extends Record<MatchSide | Noted, ClubTeam> { begun: boolean; picture: ClubTeam }

/** What one reader is shown of one preparation: the board is its positions and its formation. */
export interface Sight { board: boolean; notes: boolean }
/** The same for all that is on a match. */
export type LineupSight = Record<MatchSide | Noted | 'picture', Sight>;
/** And for what one reader is shown of its past: each snapshot, picture and entry of the log is of a time of its own. */
export interface MatchSight extends LineupSight {
  /** What was written at this time. */
  at: (time: Date) => Sight;
  /** What may be left of any time until this one. */
  until: (time: Date) => Sight;
  /** What an entry of the log says was noted, before it and after it. */
  logged: (noted: Noted, value: unknown, at: Date, after: boolean) => Sight;
}

const NOTHING: Sight = { board: false, notes: false };
const LINES = [MatchSide.HOME, MatchSide.AWAY, ...NOTED, 'picture'] as const;

const sightFor = (reader: ClubReader, begun: boolean) => (...teams: ClubTeam[]): Sight => {
  const staff = teams.every((team) => holdsClubRoleAt(reader, CLUB_STAFF, team));
  return { board: staff || begun, notes: staff };
};

/** What `reader` is shown under `rule`. Without a rule, nothing. */
export function sightOf(reader: ClubReader, rule: LineupRule | null | undefined): LineupSight {
  const of = rule && sightFor(reader, rule.begun);
  return Object.fromEntries(LINES.map((line) => [line, of ? of(rule[line]) : NOTHING])) as LineupSight;
}

// ── Whose it is ─────────────────────────────────────────────────────────────

export interface Pairing { homeTeamId: string; awayTeamId: string }

/** The side the match's team plays on: its fixture says it, and for a match without one the match does. */
export function ownSideOf(match: { teamId: string | null; isHome: boolean }, fixture: Pairing | null): MatchSide {
  if (match.teamId && fixture?.homeTeamId === match.teamId) return MatchSide.HOME;
  if (match.teamId && fixture?.awayTeamId === match.teamId) return MatchSide.AWAY;
  return match.isHome ? MatchSide.HOME : MatchSide.AWAY;
}

/** Whether this is the match's present team's to work with: its own, or the club's from when the match had no team. */
export const isOfItsTeam = (m: MatchTeams, team: ClubTeam): boolean =>
  team.clubId === m.clubId && (team.teamId === null || team.teamId === m.teamId);

const playersIn = (positions: unknown): string[] =>
  (Array.isArray(positions) ? positions : []).map((p) => (p as { playerId?: unknown } | null)?.playerId).filter((id): id is string => typeof id === 'string');
export const namesPlayers = (positions: unknown): boolean => playersIn(positions).length > 0;

/** A match with whose everything on it is. `own`: a side whose lineup is that of the team its fixture has there, though the application did not save it. */
interface MatchWork { teams: MatchTeams; fixture: Pairing | null; own: Partial<Record<MatchSide, ClubTeam>>; lineups: Saved[]; rule: LineupRule }
interface Saved { id: string; matchId: string; side: MatchSide; formation: string | null; positions: unknown; updatedAt: Date }

/** Whose everything on each of these matches is, from what is recorded now. */
export async function matchWork(matchIds: string[], db: Prisma.TransactionClient = prisma): Promise<Map<string, MatchWork>> {
  if (!matchIds.length) return new Map();
  const teams = await matchTeams(matchIds, db);
  const named = { matchId: { in: [...teams.keys()] } };
  const moved = [...teams].filter(([, m]) => m.left.length).map(([id]) => id);
  const [matches, fixtures, lineups, pictures] = await Promise.all([
    db.match.findMany({ where: { id: named.matchId }, select: { id: true, status: true, formationHome: true, formationAway: true, opponentNotes: true } }),
    // The platform's own fixture decides, or else the first the match was entered in.
    db.fixture.findMany({ where: named, orderBy: { createdAt: 'asc' }, select: { matchId: true, clubId: true, homeTeamId: true, awayTeamId: true } }),
    db.matchLineup.findMany({ where: named, select: { id: true, matchId: true, side: true, formation: true, positions: true, updatedAt: true } }),
    moved.length ? db.matchTacticalSnapshot.findMany({
      where: { matchId: { in: moved } }, orderBy: { createdAt: 'desc' }, distinct: ['matchId'], select: { matchId: true, createdAt: true },
    }) : [],
  ]);

  const fixtureOf = new Map([...teams].map(([id, m]) => {
    const own = fixtures.filter((f) => f.matchId === id && isFixtureOf(m, f));
    return [id, own.find((f) => f.clubId === null) ?? own[0] ?? null] as const;
  }));
  const own = await ownLineups(lineups, fixtureOf, db);

  return new Map(matches.flatMap((match) => {
    const m = teams.get(match.id);
    if (!m) return [];
    const now: ClubTeam = { clubId: m.clubId, teamId: m.teamId };
    const picture = pictures.find((s) => s.matchId === match.id), mine = own.get(match.id) ?? {}, saved = lineups.filter((l) => l.matchId === match.id);
    const lineupOf = (side: MatchSide): ClubTeam => {
      const lineup = saved.find((l) => l.side === side);
      return mine[side] ?? (lineup ? teamAt(m, lineup.updatedAt) : now);
    };
    // A formation on the match is a copy of the lineup's, unless it was changed there.
    const noted = (what: Noted): ClubTeam => {
      const lineup = saved.find((l) => l.side === SIDE_OF[what]);
      return lineup && (mine[lineup.side] || lineup.formation === match[what]) ? lineupOf(lineup.side) : writerOf(m, what, match[what]);
    };
    const rule: LineupRule = {
      begun: BEGUN.has(match.status), HOME: lineupOf(MatchSide.HOME), AWAY: lineupOf(MatchSide.AWAY),
      formationHome: noted('formationHome'), formationAway: noted('formationAway'), opponentNotes: noted('opponentNotes'),
      picture: picture ? teamAt(m, picture.createdAt) : now,
    };
    return [[match.id, { teams: m, fixture: fixtureOf.get(match.id) ?? null, own: mine, lineups: saved, rule }] as const];
  }));
}

/**
 * Of these lineups, those that are the own ones of the team their fixture has on that side, though the application did not
 * save them: the log of the match has none of it, and they name recorded players of that team's club.
 */
async function ownLineups(
  lineups: Saved[], fixtureOf: Map<string, Pairing | null>, db: Prisma.TransactionClient,
): Promise<Map<string, MatchWork['own']>> {
  const named = lineups.flatMap((l) => {
    const fixture = fixtureOf.get(l.matchId);
    return fixture && namesPlayers(l.positions) ? [{ ...l, teamId: l.side === MatchSide.HOME ? fixture.homeTeamId : fixture.awayTeamId }] : [];
  });
  if (!named.length) return new Map();
  const saves = await db.matchAuditLog.findMany({ where: { matchId: { in: named.map((l) => l.matchId) }, action: MatchAuditAction.LINEUP_SET }, select: { after: true } });
  const saved = new Set(saves.map((e) => (e.after as { lineupId?: string } | null)?.lineupId));
  const stored = named.filter((l) => !saved.has(l.id));
  if (!stored.length) return new Map();
  const teams = await db.team.findMany({ where: { id: { in: stored.map((l) => l.teamId) } }, select: { id: true, clubId: true } });
  const players = new Map((await db.player.findMany({ where: { id: { in: stored.flatMap((l) => playersIn(l.positions)) } }, select: { id: true, clubId: true } })).map((p) => [p.id, p.clubId]));
  const own = new Map<string, MatchWork['own']>();
  for (const l of stored) {
    const team = teams.find((t) => t.id === l.teamId);
    if (team && playersIn(l.positions).some((id) => players.get(id) === team.clubId)) own.set(l.matchId, { ...own.get(l.matchId), [l.side]: { clubId: team.clubId, teamId: team.id } });
  }
  return own;
}

/** The rule of each of these matches. */
export const lineupRules = async (matchIds: string[]): Promise<Map<string, LineupRule>> =>
  new Map([...await matchWork(matchIds)].map(([id, work]) => [id, work.rule]));

/** What `reader` is shown of this match, and of its past. */
export async function lineupSight(reader: ClubReader, matchId: string): Promise<MatchSight> {
  const work = (await matchWork([matchId])).get(matchId);
  const sight = sightOf(reader, work?.rule);
  if (!work) return { ...sight, at: () => NOTHING, until: () => NOTHING, logged: () => NOTHING };
  return { ...sight, ...pastSight(reader, work) };
}

function pastSight(reader: ClubReader, { teams, own, lineups, rule }: MatchWork): Pick<MatchSight, 'at' | 'until' | 'logged'> {
  const of = sightFor(reader, rule.begun);
  return {
    at: (time) => of(teamAt(teams, time)),
    until: (time) => of(...teamsUntil(teams, time)),
    logged: (noted, value, at, after) => {
      const lineup = lineups.find((l) => l.side === SIDE_OF[noted]), writer = writerOf(teams, noted, value, { at, after });
      const copied = lineup && (own[lineup.side] || (lineup.formation === value && lineup.updatedAt <= at));
      return copied ? of(writer, rule[lineup.side]) : of(writer);
    },
  };
}

// ── What is answered ────────────────────────────────────────────────────────

const withoutNotes = <T extends object>(row: T): T => ('notes' in row ? { ...row, notes: null } : row);

/** Lineups, one per side. */
export function presentLineups<L extends { side: string }>(sight: LineupSight, lineups: L[]): L[] {
  const of = (l: L): Sight => sight[l.side as MatchSide] ?? NOTHING;
  return lineups.filter((l) => of(l).board).map((l) => (of(l).notes ? l : withoutNotes(l)));
}

/** The snapshots the staff took of their match, each of its own time. */
export function presentSnapshots<S extends { createdAt: Date }>(sight: Pick<MatchSight, 'at'>, snapshots: S[]): S[] {
  return snapshots.flatMap((s) => {
    const { board, notes } = sight.at(s.createdAt);
    return board ? [notes ? s : withoutNotes(s)] : [];
  });
}

/** The columns of a match that are somebody's preparation: each formation is a copy of its side's lineup, the notes on the opponent are the staff's. */
export function presentMatchRow<M extends { formationHome?: string | null; formationAway?: string | null; opponentNotes?: string | null }>(sight: Pick<LineupSight, Noted>, match: M): M {
  return {
    ...match,
    ...('formationHome' in match && !sight.formationHome.board && { formationHome: null }),
    ...('formationAway' in match && !sight.formationAway.board && { formationAway: null }),
    ...('opponentNotes' in match && !sight.opponentNotes.notes && { opponentNotes: null }),
  };
}

interface MatchLike {
  id: string; formationHome?: string | null; formationAway?: string | null; opponentNotes?: string | null;
  lineups?: Array<{ side: string }>; tacticalSnapshots?: Array<{ createdAt: Date }>;
}

/** Rows of the match table, with the lineups and snapshots they were read with. */
export async function presentMatches<M extends MatchLike>(reader: ClubReader, matches: M[]): Promise<M[]> {
  const works = await matchWork(matches.map((m) => m.id));
  return matches.map((m) => {
    const work = works.get(m.id), sight = sightOf(reader, work?.rule);
    return {
      ...presentMatchRow(sight, m),
      ...(m.lineups && { lineups: presentLineups(sight, m.lineups) }),
      ...(m.tacticalSnapshots && { tacticalSnapshots: work ? presentSnapshots(pastSight(reader, work), m.tacticalSnapshots) : [] }),
    };
  });
}

export const presentMatch = async <M extends MatchLike>(reader: ClubReader, match: M): Promise<M> => (await presentMatches(reader, [match]))[0];

/** A match as its competition tells of it, to both clubs and everybody in them. */
export async function presentMatchDetail<D extends { match: MatchLike | null; lineups: Array<{ side: string }> }>(reader: ClubReader, detail: D): Promise<D> {
  if (!detail.match) return detail;
  const sight = await lineupSight(reader, detail.match.id);
  return { ...detail, match: presentMatchRow(sight, detail.match), lineups: presentLineups(sight, detail.lineups) };
}

/** An entry of the record of who changed what: what is withheld from a match is withheld from its history too. */
export function presentMatchAudit<E extends { createdAt: Date; before?: unknown; after?: unknown }>(sight: Pick<MatchSight, 'at' | 'logged'>, entry: E): E {
  const shown = (value: unknown, after: boolean): unknown => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
    const said = value as Partial<Record<Noted | 'formation', unknown>>;
    const of = (noted: Noted): Sight => sight.logged(noted, said[noted] ?? null, entry.createdAt, after);
    return {
      ...presentMatchRow({ formationHome: of('formationHome'), formationAway: of('formationAway'), opponentNotes: of('opponentNotes') }, value),
      // The lineup that was saved here is of the team the match was of.
      ...('formation' in value && !sight.at(entry.createdAt).board && { formation: null }),
    };
  };
  return { ...entry, before: shown(entry.before, false), after: shown(entry.after, true) };
}

interface TacticalPicture { players?: object[]; teamShape?: object; phase?: object }

/** The tactical picture of a match: where the players stand and the formation come from the staff's last snapshot. */
export function presentPicture<P extends TacticalPicture>({ picture: { board, notes } }: Pick<LineupSight, 'picture'>, picture: P): P {
  if (notes) return picture;
  const phase = picture.phase && { ...withoutNotes(picture.phase), ...(!board && { formation: null }) };
  if (board) return { ...picture, ...(phase && { phase }) };
  return {
    ...picture,
    ...(phase && { phase }),
    ...(picture.players && { players: picture.players.map((p) => ({ ...p, x: null, y: null })) }),
    ...(picture.teamShape && { teamShape: Object.fromEntries(Object.keys(picture.teamShape).map((k) => [k, null])) }),
  };
}
