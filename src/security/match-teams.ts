// The teams a match has been of
// ─────────────────────────────────────────────────────────────────────────────
// A match is of one team at a time, and can be given to another one of its club.
// Whose something on it is — a lineup, a formation, a note — does not change with
// that: it is the work of the team the match was of when it was written. The
// match's own log says which team that was. Nobody edits the log, and what can be
// edited on the match, its team or its side, decides nothing here.
//
// A fixture names a match as well. It is that match's fixture when it is the
// platform's or the match's own club's, and one of its two teams is a team the
// match has been of. Any other fixture that names it says nothing about it, and
// is played as no match (`fixturesPlayed`).

import { Prisma } from '@prisma/client';
import { prisma } from '../config/database';
import type { ClubTeam } from './club-roles';

/** What the staff write on the match itself. */
export const NOTED = ['formationHome', 'formationAway', 'opponentNotes'] as const;
export type Noted = (typeof NOTED)[number];

/** The match left this team, and this is what stood on it when it did. */
interface Move extends Record<Noted, string | null> { matchId: string; at: Date; teamId: string | null }

export interface MatchTeams {
  clubId: string;
  /** The team it is of now. */
  teamId: string | null;
  /** The teams it has left, the earliest first. */
  left: Move[];
}

export async function matchTeams(matchIds: string[], db: Prisma.TransactionClient = prisma): Promise<Map<string, MatchTeams>> {
  const ids = [...new Set(matchIds)];
  if (!ids.length) return new Map();
  const [matches, moves] = await Promise.all([
    db.match.findMany({ where: { id: { in: ids } }, select: { id: true, clubId: true, teamId: true } }),
    db.$queryRaw<Move[]>`
      SELECT "matchId", "createdAt" AS "at", "before"->>'teamId' AS "teamId", "before"->>'formationHome' AS "formationHome",
             "before"->>'formationAway' AS "formationAway", "before"->>'opponentNotes' AS "opponentNotes"
      FROM "MatchAuditLog"
      WHERE "matchId" = ANY(${ids}) AND "action" IN ('UPDATE', 'STATUS_CHANGED')
        AND "before"->>'teamId' IS DISTINCT FROM "after"->>'teamId'
      ORDER BY "createdAt"`,
  ]);
  return new Map(matches.map((m) => [m.id, { clubId: m.clubId, teamId: m.teamId, left: moves.filter((x) => x.matchId === m.id) }]));
}

const teamOf = (m: MatchTeams, turn: number): ClubTeam => ({ clubId: m.clubId, teamId: turn < m.left.length ? m.left[turn].teamId : m.teamId });

/** Whose turn it was: how many teams the match had left by then. */
const turnAt = (m: MatchTeams, at: Date): number => m.left.filter((x) => x.at < at).length;

/** The team the match was of at this time. */
export const teamAt = (m: MatchTeams, at: Date): ClubTeam => teamOf(m, turnAt(m, at));

/** Every team it had been of by then. */
export const teamsUntil = (m: MatchTeams, at: Date): ClubTeam[] => Array.from({ length: turnAt(m, at) + 1 }, (_, turn) => teamOf(m, turn));

/**
 * The team that wrote what stands on the match: the first of those, without a break, that left it saying so. Asked of the
 * log, `at` is the time of an entry, and `after` whether it is what the entry left behind.
 */
export function writerOf(m: MatchTeams, noted: Noted, value: unknown, entry?: { at: Date; after: boolean }): ClubTeam {
  let turn = !entry ? m.left.length : m.left.filter((x) => (entry.after ? x.at <= entry.at : x.at < entry.at)).length;
  while (turn > 0 && m.left[turn - 1][noted] === value) turn--;
  return teamOf(m, turn);
}

/** Since when the match has been with its present team without another one in between; before it had any team counts as with it. */
export const withItsTeamSince = (m: MatchTeams): Date | undefined =>
  [...m.left].reverse().find((x) => x.teamId !== null && x.teamId !== m.teamId)?.at;

// ── Its fixture ─────────────────────────────────────────────────────────────

export interface FixtureOf { clubId: string | null; homeTeamId: string; awayTeamId: string }

/** Whether this is the match's own fixture. */
export function isFixtureOf(m: MatchTeams | undefined, fixture: FixtureOf): boolean {
  if (!m || (fixture.clubId !== null && fixture.clubId !== m.clubId)) return false;
  return [m.teamId, ...m.left.map((x) => x.teamId)].some((team) => team !== null && (team === fixture.homeTeamId || team === fixture.awayTeamId));
}

/** Of these fixtures, those that are played as the match they name. */
export async function fixturesPlayed<F extends FixtureOf & { matchId: string | null }>(fixtures: F[]): Promise<F[]> {
  const teams = await matchTeams(fixtures.flatMap((f) => f.matchId ?? []));
  return fixtures.filter((f) => f.matchId !== null && isFixtureOf(teams.get(f.matchId), f));
}
