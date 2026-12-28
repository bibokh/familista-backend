// The teams an AI record belongs to
// ─────────────────────────────────────────────────────────────────────────────
// `ai-read-policy.ts` says which KINDS of record a role reads. This file says
// whose: an alert, a recommendation, a report, a prediction or a job is about a
// team, a match or a player, and is read by the people of that team.
//
// A record that names its team is that team's. One that does not is its
// player's, and also that of the match it was raised in: a player called up to
// another team is looked after by both. One about neither is the club's own.
//
// The same answer twice: as a condition for a list, and for one row by its id.
// A job names no player and no match of its own; what its caller wrote into its
// input places nothing afterwards, and a list of jobs carries none of it: a job
// gets its team when it is started (`teamOfNewJob`). A medical scan or a scouting
// shortlist without one went through the players of every team, and is read by
// those whose role reaches the whole club.

import type { AIAgent, Prisma } from '@prisma/client';
import { prisma } from '../config/database';
import { BadRequestError } from '../utils/errors';

/** What a record says about where it belongs. A table without one of these columns leaves it out. */
export interface PlacedRecord {
  clubId: string;
  teamId?: string | null;
  matchId?: string | null;
  playerId?: string | null;
  /** About every team of the club at once: for those whose role reaches the whole club. */
  wholeClub?: boolean;
}

/** Which of the columns, beside the team's, the table has. */
export interface PlaceColumns { match: boolean; player: boolean }

/** The club's players who are on a team that is none of these. */
export async function playersOfOtherTeams(clubId: string, teamIds: string[]): Promise<string[]> {
  return (await prisma.player.findMany({ where: { clubId, teamId: { not: null, notIn: teamIds } }, select: { id: true } })).map((p) => p.id);
}

/**
 * The conditions that keep a list to the records of these teams and the club's
 * own; none for a reader whose teams are the whole club (`undefined`).
 */
export async function recordsOfTeams(clubId: string, teamIds: string[] | undefined, has: PlaceColumns): Promise<Array<Record<string, unknown>>> {
  if (!teamIds) return [];
  const [matches, players] = await Promise.all([
    has.match ? prisma.match.findMany({ where: { clubId, teamId: { not: null } }, select: { id: true, teamId: true } }) : [],
    has.player ? playersOfOtherTeams(clubId, teamIds) : [],
  ]);
  const mine = matches.filter((m) => teamIds.includes(m.teamId as string)).map((m) => m.id);
  const others = matches.filter((m) => !teamIds.includes(m.teamId as string)).map((m) => m.id);
  const unnamed = { teamId: null, ...(has.player && { playerId: null }) };
  return [{ OR: [
    { teamId: { in: teamIds } },
    ...(has.player ? [{ teamId: null, playerId: { not: null, notIn: players } }] : []),
    ...(has.match ? [
      { teamId: null, matchId: { in: mine } },
      { ...unnamed, OR: [{ matchId: null }, { matchId: { notIn: others } }] },
    ] : [unnamed]),
  ] }];
}

/** The agents whose answer names players, taken from the whole team or, without one, from the whole club. */
const NAMING_PLAYERS: AIAgent[] = ['MEDICAL', 'SCOUTING'];
export const namesPlayers = (agent: string): boolean => (NAMING_PLAYERS as string[]).includes(agent);

/** The same for a list of jobs. */
export function jobsOfTeams(teamIds: string[] | undefined): Prisma.AIAgentJobWhereInput[] {
  return teamIds ? [{ OR: [{ teamId: { in: teamIds } }, { teamId: null, agent: { notIn: NAMING_PLAYERS } }] }] : [];
}

/**
 * The team of a job somebody starts: the one the request names, else that of
 * the match, else the player's. What the job's input names counts as named,
 * because the job works on it. A job is about one team, or about none.
 */
export async function teamOfNewJob(named: { teamId?: string | null; matchId?: string | null }, input: unknown): Promise<string | null> {
  const within = (input && typeof input === 'object' && !Array.isArray(input) ? input : {}) as Record<string, unknown>;
  const ids = (...values: unknown[]) => values.filter((v): v is string => typeof v === 'string' && v !== '');
  const one = (teams: Array<string | null>): string | null => {
    const found = [...new Set(teams.filter((id) => id !== null))];
    if (found.length > 1) throw new BadRequestError('A job is about one team');
    return found[0] ?? null;
  };
  const matches = await prisma.match.findMany({ where: { id: { in: ids(named.matchId, within.matchId) } }, select: { teamId: true } });
  const team = one([...ids(named.teamId, within.teamId), ...matches.map((m) => m.teamId)]);
  if (team) return team;
  return one((await prisma.player.findMany({ where: { id: { in: ids(within.playerId) } }, select: { teamId: true } })).map((p) => p.teamId));
}

/** The teams whose people read this record; null among them when it is the club's own. */
export async function teamsOfRecord(row: PlacedRecord): Promise<Array<string | null>> {
  if (row.teamId) return [row.teamId];
  const [match, player] = await Promise.all([
    row.matchId ? prisma.match.findUnique({ where: { id: row.matchId }, select: { teamId: true } }) : null,
    row.playerId ? prisma.player.findUnique({ where: { id: row.playerId }, select: { teamId: true } }) : null,
  ]);
  if (!row.playerId) return [match?.teamId ?? null];
  return [player?.teamId ?? null, ...(match?.teamId ? [match.teamId] : [])];
}

const PLACE = { clubId: true, teamId: true, matchId: true } as const;

/** A job's team: its own, else that of the team or the match the server started it for. */
async function placeOfJob(id: string): Promise<PlacedRecord | null> {
  const job = await prisma.aIAgentJob.findUnique({ where: { id }, select: { clubId: true, teamId: true, agent: true, kind: true, input: true } });
  if (job && !job.teamId && namesPlayers(job.agent)) return { clubId: job.clubId, wholeClub: true };
  if (!job || job.teamId || !job.kind.startsWith('INTELLIGENCE.')) return job && { clubId: job.clubId, teamId: job.teamId };
  const about = (job.input as Prisma.JsonObject | null)?.entityId;
  if (typeof about !== 'string') return { clubId: job.clubId };
  const team = await prisma.team.findUnique({ where: { id: about }, select: { id: true } });
  return { clubId: job.clubId, teamId: team?.id ?? null, matchId: about };
}

export type AIRecordName = 'alert' | 'recommendation' | 'report' | 'job';

/** The AI records a route addresses by their own id, and what each is called when there is none. */
export const AI_RECORD: Record<AIRecordName, { label: string; find: (id: string) => Promise<PlacedRecord | null> }> = {
  alert: { label: 'AIAlert', find: (id) => prisma.aIAlert.findUnique({ where: { id }, select: { ...PLACE, playerId: true } }) },
  recommendation: { label: 'AIRecommendation', find: (id) => prisma.aIRecommendation.findUnique({ where: { id }, select: { ...PLACE, playerId: true } }) },
  report: { label: 'AIReport', find: (id) => prisma.aIReport.findUnique({ where: { id }, select: PLACE }) },
  job: { label: 'AIAgentJob', find: placeOfJob },
};
