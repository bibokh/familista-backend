// A player's record, as this reader may have it
// ─────────────────────────────────────────────────────────────────────────────
// Being allowed to open a player is one question — his club and his team, asked
// by `requirePlayerTeamAccess`. What is inside the record is another: his wage
// belongs to whoever keeps the club's money, the detail of an injury to the
// medical staff, and a family's contact details to the club's staff.
//
// The rule is `sensitive-fields.ts` and the groups in `club-roles.ts`. A
// withheld value is `null` and is NAMED in `restricted`, so a screen can say
// "restricted" instead of showing a gap that reads as "never recorded".

import type { Prisma } from '@prisma/client';
import { WHOLE_CLUB } from './role-reach';
import { CLUB_STAFF, FINANCE_ROLES, MEDICAL_ROLES, PERFORMANCE_ROLES, holdsClubRole, type ClubRoleHolder } from './club-roles';

/** `terms`: when his contract ends, what he is worth, what is paid. `contact`: how to reach him and his family, and the staff's notes. `load`: what his sensors read. */
export type RestrictedPart = 'wage' | 'injuries' | 'load' | 'terms' | 'contact';

type Row = Record<string, unknown>;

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
  if (restricted.length) out.restricted = restricted;
  return out as T & { restricted?: RestrictedPart[] };
}

/** An injury as the analytics read it from the medical file. */
interface AnalysedInjury { bodyLocation: string | null; mechanism: string | null }

/**
 * One player's analytics, by the same rule as his record: the staff see how
 * often, how long and how badly he was out, the medical staff see with what,
 * and everybody else sees neither. His sensor readings are for those who train and treat him.
 */
export function presentPlayerAnalytics<
  I extends AnalysedInjury,
  T extends { injuryImpact: { activeInjury: I | null; byBodyLocation: Record<string, number>; history: I[] }; gpsTrend: unknown[] },
>(reader: ClubRoleHolder | null | undefined, teamId: string | null, data: T): Omit<T, 'injuryImpact'> & { injuryImpact: T['injuryImpact'] | null; restricted?: RestrictedPart[] } {
  if (holdsClubRole(reader, MEDICAL_ROLES, teamId)) return data;
  const readsLoad = holdsClubRole(reader, PERFORMANCE_ROLES, teamId);
  const gpsTrend = readsLoad ? data.gpsTrend : [];
  const restricted: RestrictedPart[] = readsLoad ? ['injuries'] : ['injuries', 'load'];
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

/** A training session, by that rule. */
export function presentTrainingSession<T extends { teamId: string | null; playerStats: Array<{ notes?: string | null }> }>(reader: ClubRoleHolder | null | undefined, session: T): T {
  return { ...session, playerStats: withoutStaffNotes(reader, session.teamId, session.playerStats) };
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
 * lists are read by everybody who works with the team.
 */
export const PLAYER_ON_A_TEAM_SHEET = {
  id: true, clubId: true, teamId: true, legacyId: true,
  firstName: true, lastName: true, number: true, position: true, roles: true, trainedPositions: true,
  nationality: true, flag: true, dateOfBirth: true, height: true, weight: true, preferredFoot: true,
  overallRating: true, potential: true, condition: true, form: true, morale: true,
  isInjured: true, medicalStatus: true, isActive: true, isCaptain: true, isViceCaptain: true,
  avatar: true, joinedAt: true,
} satisfies Prisma.PlayerSelect;
