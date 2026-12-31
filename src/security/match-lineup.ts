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
// Whose work a side is: a team's own lineup names that team's players and is
// that team's. What the staff write down about their opponent carries names
// alone and is their own work, like the snapshots they take. So the staff of
// the match's team read everything prepared on their match except the lineup
// the other team made for itself.
//
// This is the one place that decides it. Whoever answers with a match, or
// with anything worked out from a lineup, asks here:
//   sight  — `lineupSight` for one match, `presentMatches` for a list of rows
//   answer — the `present…` functions below, which leave out in the shape the
//            route already has for "none"

import { MatchSide, MatchStatus, Prisma } from '@prisma/client';
import { prisma } from '../config/database';
import { CLUB_STAFF, holdsClubRoleAt, type ClubReader, type ClubTeam } from './club-roles';

const BEGUN: ReadonlySet<MatchStatus> = new Set([MatchStatus.LIVE, MatchStatus.HALFTIME, MatchStatus.FT, MatchStatus.ABANDONED]);

/** Whether a match has begun, and whose work is prepared for it: by the match's own team, and on each side. */
export interface LineupRule { begun: boolean; own: ClubTeam; HOME: ClubTeam; AWAY: ClubTeam }

/** What one reader is shown of one preparation: the board is its positions and its formation. */
export interface Sight { board: boolean; notes: boolean }
/** The same for each side's lineup, and for the snapshots of the match's team. */
export interface LineupSight { HOME: Sight; AWAY: Sight; preparation: Sight }

const NOTHING: Sight = { board: false, notes: false };

/** What `reader` is shown under `rule`. Without a rule, nothing. */
export function sightOf(reader: ClubReader, rule: LineupRule | null | undefined): LineupSight {
  if (!rule) return { HOME: NOTHING, AWAY: NOTHING, preparation: NOTHING };
  const of = (team: ClubTeam): Sight => {
    const staff = holdsClubRoleAt(reader, CLUB_STAFF, team);
    return { board: staff || rule.begun, notes: staff };
  };
  return { HOME: of(rule.HOME), AWAY: of(rule.AWAY), preparation: of(rule.own) };
}

// ── Whose side ──────────────────────────────────────────────────────────────

interface Pairing { homeTeamId: string; awayTeamId: string }

/** The two teams of the match's fixture, for the questions below; null for a match without one. */
export const pairingOf = (matchId: string): Promise<Pairing | null> =>
  prisma.fixture.findFirst({ where: { matchId }, select: { homeTeamId: true, awayTeamId: true } });

/** The side the match's own team plays on: the fixture says it, and for a match without one the match does. */
export function ownSideOf(match: { teamId: string | null; isHome: boolean }, fixture: Pairing | null | undefined): MatchSide {
  if (match.teamId && fixture?.homeTeamId === match.teamId) return MatchSide.HOME;
  if (match.teamId && fixture?.awayTeamId === match.teamId) return MatchSide.AWAY;
  return match.isHome ? MatchSide.HOME : MatchSide.AWAY;
}

/** When the match came to its team from another one, as its log has it: a snapshot from before then is that other team's work. */
export async function withItsTeamSince(match: { id: string; teamId: string | null }): Promise<Date | undefined> {
  if (!match.teamId) return undefined;
  const team = (not: string | typeof Prisma.JsonNull): Prisma.MatchAuditLogWhereInput => ({ before: { path: ['teamId'], not } });
  return (await prisma.matchAuditLog.findFirst({
    where: { matchId: match.id, AND: [team(match.teamId), team(Prisma.JsonNull)] }, orderBy: { createdAt: 'desc' }, select: { createdAt: true },
  }))?.createdAt;
}

const namesPlayers = (positions: unknown): boolean =>
  Array.isArray(positions) && positions.some((p) => typeof (p as { playerId?: unknown } | null)?.playerId === 'string');

/** The other team of the fixture when this lineup is that team's own, else null. */
export function otherTeamOf(
  match: { teamId: string | null; isHome: boolean }, fixture: Pairing | null | undefined, lineup: { side: MatchSide; positions: unknown },
): string | null {
  const own = ownSideOf(match, fixture);
  if (!fixture || lineup.side === own || !namesPlayers(lineup.positions)) return null;
  return own === MatchSide.HOME ? fixture.awayTeamId : fixture.homeTeamId;
}

/** The rule of each of these matches, from what is recorded now. */
export async function lineupRules(matchIds: string[]): Promise<Map<string, LineupRule>> {
  if (!matchIds.length) return new Map();
  const named = { matchId: { in: matchIds } };
  const [matches, fixtures, lineups] = await Promise.all([
    prisma.match.findMany({ where: { id: { in: matchIds } }, select: { id: true, clubId: true, teamId: true, isHome: true, status: true } }),
    prisma.fixture.findMany({ where: named, select: { matchId: true, homeTeamId: true, awayTeamId: true } }),
    prisma.matchLineup.findMany({ where: named, select: { matchId: true, side: true, positions: true } }),
  ]);
  const others = new Map<string, Partial<Record<MatchSide, string>>>();
  for (const lineup of lineups) {
    const match = matches.find((m) => m.id === lineup.matchId);
    const team = match && otherTeamOf(match, fixtures.find((f) => f.matchId === match.id), lineup);
    if (team) others.set(lineup.matchId, { [lineup.side]: team });
  }
  const theirs = [...others.values()].flatMap((o) => Object.values(o));
  const clubs = new Map(theirs.length
    ? (await prisma.team.findMany({ where: { id: { in: theirs } }, select: { id: true, clubId: true } })).map((t) => [t.id, t.clubId]) : []);
  return new Map(matches.map((m) => {
    const own: ClubTeam = { clubId: m.clubId, teamId: m.teamId };
    const side = (s: MatchSide): ClubTeam => {
      const teamId = others.get(m.id)?.[s];
      return teamId ? { clubId: clubs.get(teamId) ?? null, teamId } : own;
    };
    return [m.id, { begun: BEGUN.has(m.status), own, HOME: side(MatchSide.HOME), AWAY: side(MatchSide.AWAY) }];
  }));
}

/** What `reader` is shown of this match's lineups. */
export async function lineupSight(reader: ClubReader, matchId: string): Promise<LineupSight> {
  return sightOf(reader, (await lineupRules([matchId])).get(matchId));
}

// ── What is answered ────────────────────────────────────────────────────────

const withoutNotes = <T extends object>(row: T): T => ('notes' in row ? { ...row, notes: null } : row);

/** Lineups, one per side. */
export function presentLineups<L extends { side: string }>(sight: LineupSight, lineups: L[]): L[] {
  const of = (l: L): Sight => sight[l.side as MatchSide] ?? NOTHING;
  return lineups.filter((l) => of(l).board).map((l) => (of(l).notes ? l : withoutNotes(l)));
}

/** The snapshots the staff took of their match. */
export function presentSnapshots<S extends object>({ preparation }: LineupSight, snapshots: S[]): S[] {
  if (!preparation.board) return [];
  return preparation.notes ? snapshots : snapshots.map(withoutNotes);
}

/** The columns of a match that are somebody's preparation: each formation is a copy of its side's lineup, the notes on the opponent are the staff's. */
export function presentMatchRow<M extends { formationHome?: string | null; formationAway?: string | null; opponentNotes?: string | null }>(sight: LineupSight, match: M): M {
  return {
    ...match,
    ...('formationHome' in match && !sight.HOME.board && { formationHome: null }),
    ...('formationAway' in match && !sight.AWAY.board && { formationAway: null }),
    ...('opponentNotes' in match && !sight.preparation.notes && { opponentNotes: null }),
  };
}

interface MatchLike {
  id: string; formationHome?: string | null; formationAway?: string | null; opponentNotes?: string | null;
  lineups?: Array<{ side: string }>; tacticalSnapshots?: object[];
}

/** Rows of the match table, with the lineups and snapshots they were read with. */
export async function presentMatches<M extends MatchLike>(reader: ClubReader, matches: M[]): Promise<M[]> {
  const rules = await lineupRules(matches.map((m) => m.id));
  return matches.map((m) => {
    const sight = sightOf(reader, rules.get(m.id));
    return {
      ...presentMatchRow(sight, m),
      ...(m.lineups && { lineups: presentLineups(sight, m.lineups) }),
      ...(m.tacticalSnapshots && { tacticalSnapshots: presentSnapshots(sight, m.tacticalSnapshots) }),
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
export function presentMatchAudit<E extends { before?: unknown; after?: unknown }>(sight: LineupSight, entry: E): E {
  const shown = (value: unknown): unknown => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
    const side = sight[(value as { side?: MatchSide }).side as MatchSide];
    return { ...presentMatchRow(sight, value), ...('formation' in value && side && !side.board && { formation: null }) };
  };
  return { ...entry, before: shown(entry.before), after: shown(entry.after) };
}

interface TacticalPicture { players?: object[]; teamShape?: object; phase?: object }

/** The tactical picture of a match: where the players stand and the formation come from the staff's last snapshot. */
export function presentPicture<P extends TacticalPicture>({ preparation }: LineupSight, picture: P): P {
  if (preparation.notes) return picture;
  const phase = picture.phase && { ...withoutNotes(picture.phase), ...(!preparation.board && { formation: null }) };
  if (preparation.board) return { ...picture, ...(phase && { phase }) };
  return {
    ...picture,
    ...(phase && { phase }),
    ...(picture.players && { players: picture.players.map((p) => ({ ...p, x: null, y: null })) }),
    ...(picture.teamShape && { teamShape: Object.fromEntries(Object.keys(picture.teamShape).map((k) => [k, null])) }),
  };
}
