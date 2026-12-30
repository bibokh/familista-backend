// A player's record, as this reader may have it
// ─────────────────────────────────────────────────────────────────────────────
// Being allowed to open a player is one question — his club and his team, asked
// by `requirePlayerTeamAccess`. What is inside the record is another: his wage
// belongs to whoever keeps the club's money, the detail of an injury to the
// medical staff, and whether he is fit, like his family's contact details, to
// the club's staff.
//
// The rule is `sensitive-fields.ts` and the groups in `club-roles.ts`. A
// withheld value is `null` and is NAMED in `restricted`, so a screen can say
// "restricted" instead of showing a gap that reads as "never recorded".

import type { Prisma } from '@prisma/client';
import { WHOLE_CLUB } from './role-reach';
import { AVAILABILITY_ROLES, CLUB_STAFF, FINANCE_ROLES, MEDICAL_ROLES, PERFORMANCE_ROLES, holdsClubRole, teamsHeldFor, type ClubRoleHolder } from './club-roles';

/** `terms`: when his contract ends, what he is worth, what is paid. `contact`: how to reach him and his family, and the staff's notes. `load`: what his sensors read. `fitness`: his condition, his medical status and whether he is injured. */
export type RestrictedPart = 'wage' | 'injuries' | 'load' | 'terms' | 'contact' | 'fitness';

type Row = Record<string, unknown>;
type Reader = ClubRoleHolder | null | undefined;

const FITNESS_FIELDS = ['condition', 'medicalStatus', 'isInjured'] as const;
/** A record with the parts this reader may not have left out, and named. */
type Presented<T> = T & { restricted?: RestrictedPart[] };

/** The same player for a reader who is not told whether he is fit. A row that names none of the fields comes back as it is. */
function withoutFitness<P extends object>(player: P): Presented<P> {
  const held = FITNESS_FIELDS.filter((f) => f in player);
  if (!held.length) return player;
  return { ...player, ...Object.fromEntries(held.map((f) => [f, null])), restricted: ['fitness'] };
}

const teamOf = (row: Row): string | null => (typeof row.teamId === 'string' ? row.teamId : null);

/** What the technical staff plan with: that he is out, since when, how badly and until when. */
function availabilityOf(injury: Row): Row {
  return { ...injury, bodyPart: null, injuryType: null, notes: null };
}

export function presentPlayer<T extends object>(reader: ClubRoleHolder | null | undefined, player: T): T & { restricted?: RestrictedPart[] } {
  const out = { ...player } as Row;
  const restricted: RestrictedPart[] = [];
  const blank = (field: string, value: unknown = null): void => { if (field in out) out[field] = value; };

  // What this reader is for HIS team: a coach of one team may be a parent in another.
  const team = teamOf(out);
  const staff = holdsClubRole(reader, CLUB_STAFF, team);
  if (!holdsClubRole(reader, FINANCE_ROLES, team)) {
    blank('weeklyWage');
    restricted.push('wage');
  }
  if (!holdsClubRole(reader, MEDICAL_ROLES, team)) {
    if (Array.isArray(out.injuries)) out.injuries = staff ? (out.injuries as Row[]).map(availabilityOf) : [];
    restricted.push('injuries');
  }
  if (!holdsClubRole(reader, PERFORMANCE_ROLES, team)) {
    blank('gpsData', []);
    restricted.push('load');
  }
  if (!staff) {
    for (const f of ['marketValue', 'contractUntil', 'paymentStatus', 'email', 'parentName', 'parentEmail', 'parentPhone', 'notes', 'device']) blank(f);
    restricted.push('terms', 'contact');
  }
  if (!holdsClubRole(reader, AVAILABILITY_ROLES, team)) {
    for (const f of FITNESS_FIELDS) blank(f);
    restricted.push('fitness');
  }
  if (restricted.length) out.restricted = restricted;
  return out as T & { restricted?: RestrictedPart[] };
}

/** An injury as the analytics read it from the medical file. */
interface AnalysedInjury { bodyLocation: string | null; mechanism: string | null }

/**
 * One player's analytics, by the same rule as his record: the staff see how
 * often, how long and how badly he was out, the medical staff see with what,
 * and everybody else sees neither, nor whether he is fit. His sensor readings are for those who train and treat him.
 */
export function presentPlayerAnalytics<
  I extends AnalysedInjury,
  T extends { player?: object; injuryImpact: { activeInjury: I | null; byBodyLocation: Record<string, number>; history: I[] }; gpsTrend: unknown[] },
>(reader: ClubRoleHolder | null | undefined, teamId: string | null, data: T): Omit<T, 'injuryImpact'> & { injuryImpact: T['injuryImpact'] | null; restricted?: RestrictedPart[] } {
  if (holdsClubRole(reader, MEDICAL_ROLES, teamId)) return data;
  const readsLoad = holdsClubRole(reader, PERFORMANCE_ROLES, teamId);
  const gpsTrend = readsLoad ? data.gpsTrend : [];
  const restricted: RestrictedPart[] = readsLoad ? ['injuries'] : ['injuries', 'load'];
  if (!holdsClubRole(reader, AVAILABILITY_ROLES, teamId)) {
    if (data.player) data = { ...data, player: withoutFitness(data.player) };
    restricted.push('fitness');
  }
  if (!holdsClubRole(reader, CLUB_STAFF, teamId)) return { ...data, injuryImpact: null, gpsTrend, restricted };
  const plain = (i: I): I => ({ ...i, bodyLocation: null, mechanism: null });
  const { activeInjury, history } = data.injuryImpact;
  return {
    ...data,
    gpsTrend,
    injuryImpact: { ...data.injuryImpact, activeInjury: activeInjury && plain(activeInjury), byBodyLocation: {}, history: history.map(plain) },
    restricted,
  };
}

/** The analytics of these teams (null: the club): how many are out and for how long, without the medical file behind it. */
export function presentTeamAnalytics<
  T extends { injurySummary: { byBodyLocation: Record<string, number>; byMechanism: Record<string, number>; recentInjuries: unknown[] } },
>(reader: ClubRoleHolder | null | undefined, teams: string[] | null, data: T): T & { restricted?: RestrictedPart[] } {
  if ((teams ?? [WHOLE_CLUB]).every((team) => holdsClubRole(reader, MEDICAL_ROLES, team))) return data;
  return { ...data, injurySummary: { ...data.injurySummary, byBodyLocation: {}, byMechanism: {}, recentInjuries: [] }, restricted: ['injuries'] };
}

/** A season in figures: what he did in the matches is the team's to see, what his sensors read the technical and the medical staff's. */
export function presentSeasonStats<T extends { gpsAverages: unknown }>(reader: ClubRoleHolder | null | undefined, teamId: string | null, stats: T): T | (Omit<T, 'gpsAverages'> & { gpsAverages: null; restricted: RestrictedPart[] }) {
  return holdsClubRole(reader, PERFORMANCE_ROLES, teamId) ? stats : { ...stats, gpsAverages: null, restricted: ['load'] };
}

/** What the staff wrote down about a player in a session is for the staff: who came, and how it went, stays. */
export function withoutStaffNotes<N extends { notes?: string | null }>(reader: ClubRoleHolder | null | undefined, teamId: string | null | undefined, rows: N[]): N[] {
  return holdsClubRole(reader, CLUB_STAFF, teamId) ? rows : rows.map((r) => ({ ...r, notes: null }));
}

/**
 * The players on a match sheet or a training register. Who played and how is for everybody the sheet is for; who is
 * fit is for the staff of the player's own team and of the team the sheet belongs to, who may have called him up.
 */
export function presentTeamSheet<S extends { teamId: string | null; playerStats: Array<{ player: object }> }>(reader: Reader, sheet: S): S {
  if (sheet.teamId && holdsClubRole(reader, AVAILABILITY_ROLES, sheet.teamId)) return sheet;
  const playerStats = sheet.playerStats.map((line) => (
    holdsClubRole(reader, AVAILABILITY_ROLES, teamOf(line.player as Row)) ? line : { ...line, player: withoutFitness(line.player) }));
  return { ...sheet, playerStats };
}

/** A training session, by both rules: the staff's notes, and who is fit. */
export function presentTrainingSession<S extends { teamId: string | null; playerStats: Array<{ notes?: string | null; player: object }> }>(reader: Reader, session: S): S {
  return presentTeamSheet(reader, { ...session, playerStats: withoutStaffNotes(reader, session.teamId, session.playerStats) });
}

/** The marks that say why somebody was out, as a reader who is not told has their counts. */
const UNTOLD_MARKS = { excused: null, injured: null };

/**
 * The register of a session. `INJURED` against a name says that he is, so a reader who is not told gets neither it nor
 * the count. `EXCUSED` goes with it: were it still shown, every withheld mark would mean injured. Both marks are left
 * out of the attendance rate, so nothing a reader is still shown is changed by it.
 */
export function presentAttendance<T extends { teamId: string | null; items: Array<{ mark: string | null; notes?: string | null }>; summary: object }>(reader: Reader, register: T): Presented<T> {
  const items = withoutStaffNotes(reader, register.teamId, register.items);
  if (holdsClubRole(reader, AVAILABILITY_ROLES, register.teamId)) return { ...register, items };
  const told = (row: T['items'][number]): Presented<T['items'][number]> => (
    row.mark === 'INJURED' || row.mark === 'EXCUSED' ? { ...row, mark: null, restricted: ['fitness'] } : row);
  return { ...register, items: items.map(told), summary: { ...register.summary, ...UNTOLD_MARKS }, restricted: ['fitness'] };
}

/** A training report of these teams (null or none named: the club), by the same rule as the registers it was counted from. */
export function presentTrainingReport<T extends { attendance: object }>(reader: Reader, teams: string[] | null, report: T): Presented<T> {
  if ((teams?.length ? teams : [WHOLE_CLUB]).every((team) => holdsClubRole(reader, AVAILABILITY_ROLES, team))) return report;
  return { ...report, attendance: { ...report.attendance, ...UNTOLD_MARKS }, restricted: ['fitness'] };
}

/** The club in figures: how many are injured and how fit the squad is are the staff's; a named player's condition, the staff of his team's. */
export function presentClubOverview<T extends { overview: object; topPerformers: Array<{ teamId: string | null }> }>(reader: Reader, data: T): Presented<T> {
  const topPerformers = data.topPerformers.map((p) => (holdsClubRole(reader, AVAILABILITY_ROLES, p.teamId) ? p : withoutFitness(p)));
  if (holdsClubRole(reader, AVAILABILITY_ROLES)) return { ...data, topPerformers };
  return { ...data, overview: { ...data.overview, injuredCount: null, teamCondition: null }, topPerformers, restricted: ['fitness'] };
}

/** One side of a league match: its club and its team. */
interface Side { clubId: string; teamId: string }
type ClubReader = (ClubRoleHolder & { clubId?: string | null }) | null | undefined;

/**
 * Whether this reader is told who is fit in a team that may be another club's. An appointment to "every team" covers
 * every team of the club that made it, so the club is asked as well as the team. Platform authority holds every role,
 * the empty list included.
 */
function readsSideFitness(reader: ClubReader, side: Side | null): boolean {
  if (holdsClubRole(reader, [])) return true;
  return !!side && !!reader && reader.clubId === side.clubId && holdsClubRole(reader, AVAILABILITY_ROLES, side.teamId);
}

/** A league match is read by both clubs and by everybody in them. Who is fit in a squad is read by the staff of that squad's own club. */
export function presentMatchSquads<T extends { home: Side | null; away: Side | null; squads: { home: object[]; away: object[] } }>(reader: ClubReader, detail: T): T {
  const squad = (side: 'home' | 'away'): object[] => (
    readsSideFitness(reader, detail[side]) ? detail.squads[side] : detail.squads[side].map(withoutFitness));
  return { ...detail, squads: { home: squad('home'), away: squad('away') } };
}

/** A team's record in the league: everybody sees where it stands, its own club's staff how many of the squad are out. */
export function presentTeamRecord<T extends { identity: Side | null; availability: object }>(reader: ClubReader, record: T): Presented<T> {
  if (readsSideFitness(reader, record.identity)) return record;
  return { ...record, availability: { ...record.availability, available: null, injured: null, suspended: null, recovering: null }, restricted: ['fitness'] };
}

/**
 * The teams a player list may be filtered in: null, all the reader sees; empty, none.
 *
 * A list cannot be filtered by a value it withholds: the names that come back for `?isInjured=true` are the answer,
 * whatever the rows leave out.
 */
export function teamsFilterableBy(reader: Reader, filters: { isInjured?: unknown; medicalStatus?: unknown; paymentStatus?: unknown }): string[] | null {
  const asked = [
    ...(filters.isInjured !== undefined || filters.medicalStatus !== undefined ? [teamsHeldFor(reader, AVAILABILITY_ROLES)] : []),
    ...(filters.paymentStatus !== undefined ? [teamsHeldFor(reader, CLUB_STAFF)] : []),
  ].filter((teams): teams is string[] => teams !== null);
  return asked.length ? asked.reduce((a, b) => a.filter((team) => b.includes(team))) : null;
}

/** The same rule for the record of who changed what: a withheld field is withheld from its history too. */
export function presentPlayerAudit<T extends { before?: unknown; after?: unknown }>(reader: ClubRoleHolder | null | undefined, teamId: string | null, entry: T): T {
  if (holdsClubRole(reader, FINANCE_ROLES, teamId)) return entry;
  const strip = (v: unknown): unknown => {
    if (!v || typeof v !== 'object' || Array.isArray(v) || !('weeklyWage' in v)) return v;
    const { weeklyWage: _withheld, ...rest } = v as Row;
    return rest;
  };
  return { ...entry, before: strip(entry.before), after: strip(entry.after) };
}

/**
 * The player as a match sheet or a training register names him: who he is and
 * whether he is available. Never the wage, the family or the notes — those
 * lists are read by everybody who belongs to the team, and `presentTeamSheet`
 * leaves his availability out for whoever is not told.
 */
export const PLAYER_ON_A_TEAM_SHEET = {
  id: true, clubId: true, teamId: true, legacyId: true,
  firstName: true, lastName: true, number: true, position: true, roles: true, trainedPositions: true,
  nationality: true, flag: true, dateOfBirth: true, height: true, weight: true, preferredFoot: true,
  overallRating: true, potential: true, condition: true, form: true, morale: true,
  isInjured: true, medicalStatus: true, isActive: true, isCaptain: true, isViceCaptain: true,
  avatar: true, joinedAt: true,
} satisfies Prisma.PlayerSelect;
