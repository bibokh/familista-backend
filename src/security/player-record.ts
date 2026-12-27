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
import { CLUB_STAFF, FINANCE_ROLES, MEDICAL_ROLES, holdsClubRole, type ClubRoleHolder } from './club-roles';

export type RestrictedPart = 'wage' | 'injuries' | 'contact';

type Row = Record<string, unknown>;

/** What the technical staff plan with: that he is out, since when, how badly and until when. */
function availabilityOf(injury: Row): Row {
  return { ...injury, bodyPart: null, injuryType: null, notes: null };
}

export function presentPlayer<T extends object>(reader: ClubRoleHolder | null | undefined, player: T): T & { restricted?: RestrictedPart[] } {
  const out = { ...player } as Row;
  const restricted: RestrictedPart[] = [];
  const blank = (field: string, value: unknown = null): void => { if (field in out) out[field] = value; };

  const staff = holdsClubRole(reader, CLUB_STAFF);
  if (!holdsClubRole(reader, FINANCE_ROLES)) {
    blank('weeklyWage');
    restricted.push('wage');
  }
  if (!holdsClubRole(reader, MEDICAL_ROLES)) {
    if (Array.isArray(out.injuries)) out.injuries = staff ? (out.injuries as Row[]).map(availabilityOf) : [];
    restricted.push('injuries');
  }
  if (!staff) {
    for (const f of ['marketValue', 'contractUntil', 'paymentStatus', 'email', 'parentName', 'parentEmail', 'parentPhone', 'notes', 'device']) blank(f);
    blank('gpsData', []);
    restricted.push('contact');
  }
  if (restricted.length) out.restricted = restricted;
  return out as T & { restricted?: RestrictedPart[] };
}

/** The same rule for the record of who changed what: a withheld field is withheld from its history too. */
export function presentPlayerAudit<T extends { before?: unknown; after?: unknown }>(reader: ClubRoleHolder | null | undefined, entry: T): T {
  if (holdsClubRole(reader, FINANCE_ROLES)) return entry;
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
