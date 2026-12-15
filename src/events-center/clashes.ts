// Events Center — clashes with a team's own diary
// ─────────────────────────────────────────────────────────────────────────────
// What a team already has while an event runs: its Match Center fixtures and its Training Center sessions, read
// from those modules' own tables for the teams a caller could enter. The entry list shows them beside the team, so a
// coach sees "a league match that afternoon" before pressing Enter, not after. Read only: nothing is created, moved
// or copied here, and entering anyway stays the coach's decision.
//
// A fixture records its kick-off and no length, so it is taken to hold both its teams for MATCH_BLOCK_MINUTES from
// kick-off (ninety minutes, half-time and stoppage, rounded up). A training session holds its team for its own
// duration, in minutes. A cancelled or postponed fixture is not a clash. The reads run in the caller's own row-level
// security context, the one Match Center and Training read in.
import type { FamEvent } from '@prisma/client';
import { prisma } from '../config/database';

export const MATCH_BLOCK_MINUTES = 120;
/** At most this many clashes are named per team; the entry list is a warning, not a diary. */
export const CLASHES_PER_TEAM = 5;
/** The longest a training session is taken to run when looking back from the event's start. */
const SESSION_LOOKBACK_MINUTES = 24 * 60;
const MIN = 60_000;

export interface Clash {
  kind: 'MATCH' | 'TRAINING';
  id: string;
  /** The competition's name for a match, the session's own title for training: data, never translated. */
  title: string;
  startsAt: string;
  endsAt: string;
}

const overlaps = (s: number, e: number, from: number, to: number) => s < to && e > from;

/** For each of the given teams, what it already has between the event's start and end, earliest first. */
export async function teamClashes(teamIds: readonly (string | null | undefined)[], ev: Pick<FamEvent, 'startsAt' | 'endsAt'>): Promise<Map<string, Clash[]>> {
  const ids = [...new Set(teamIds.filter((t): t is string => !!t))];
  const all = new Map<string, Clash[]>(ids.map((id) => [id, []]));
  if (!ids.length) return all;
  const from = ev.startsAt.getTime(), to = ev.endsAt.getTime();
  const [fixtures, sessions] = await Promise.all([
    prisma.fixture.findMany({
      where: {
        OR: [{ homeTeamId: { in: ids } }, { awayTeamId: { in: ids } }],
        status: { notIn: ['CANCELLED', 'POSTPONED'] },
        scheduledAt: { gt: new Date(from - MATCH_BLOCK_MINUTES * MIN), lt: ev.endsAt },
      },
      orderBy: { scheduledAt: 'asc' }, take: 500,
      select: { id: true, scheduledAt: true, homeTeamId: true, awayTeamId: true, competition: { select: { name: true } } },
    }),
    prisma.trainingSession.findMany({
      where: { teamId: { in: ids }, scheduledAt: { gt: new Date(from - SESSION_LOOKBACK_MINUTES * MIN), lt: ev.endsAt } },
      orderBy: { scheduledAt: 'asc' }, take: 500,
      select: { id: true, teamId: true, title: true, scheduledAt: true, duration: true },
    }),
  ]);
  for (const f of fixtures) {
    const s = f.scheduledAt.getTime(), e = s + MATCH_BLOCK_MINUTES * MIN;
    if (!overlaps(s, e, from, to)) continue;
    const clash: Clash = { kind: 'MATCH', id: f.id, title: f.competition.name, startsAt: new Date(s).toISOString(), endsAt: new Date(e).toISOString() };
    for (const t of new Set([f.homeTeamId, f.awayTeamId])) all.get(t)?.push(clash);
  }
  for (const t of sessions) {
    if (!t.teamId) continue;
    const s = t.scheduledAt.getTime(), e = s + Math.max(0, t.duration) * MIN;
    if (!overlaps(s, e, from, to)) continue;
    all.get(t.teamId)?.push({ kind: 'TRAINING', id: t.id, title: t.title, startsAt: new Date(s).toISOString(), endsAt: new Date(e).toISOString() });
  }
  for (const [id, list] of all) all.set(id, list.sort((a, b) => a.startsAt.localeCompare(b.startsAt) || a.kind.localeCompare(b.kind) || a.id.localeCompare(b.id)).slice(0, CLASHES_PER_TEAM));
  return all;
}
