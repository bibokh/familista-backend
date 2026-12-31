// Who a club appoints for what
// ─────────────────────────────────────────────────────────────────────────────
// The membership roles a club-scoped route may name, grouped by the work they
// do. `authorizeClub(...)` in auth.middleware asks for one of them in the club
// the request acts in.
//
// The groups follow the field policy in `sensitive-fields.ts` — medical fields
// for medical staff and administrators, financial fields for administrators —
// and extend it only to the membership roles that did not exist when the policy
// was written: a physiotherapist is medical staff, a finance manager keeps the
// club's money.
//
// This says WHAT KIND of work a role covers. Which of the club's teams it covers
// is `identity/team-access.service.ts`, and a route usually asks both.

import { MembershipRole as R } from '@prisma/client';
import { ORDINARY_MEMBER_ROLES, TEAM_MANAGING_ROLES } from '../identity/team-access.service';

const unique = (...groups: ReadonlyArray<readonly R[]>): readonly R[] => [...new Set(groups.flat())];

/** The people who run the club. */
export const CLUB_ADMINISTRATORS: readonly R[] = [R.CLUB_OWNER, R.CLUB_ADMIN];

/** Everybody a club appoints, and nobody it carries: no parent, player or device. */
export const CLUB_STAFF: readonly R[] = Object.values(R).filter((r) => !ORDINARY_MEMBER_ROLES.has(r));

/**
 * Whether a player can play: his condition, his medical status and whether he is injured.
 *
 * This is the one place that says who is told. The staff plan with it. A parent, a player and a device are not
 * told about anybody, not even yes or no, until the club's owner decides that they are and names them here.
 */
export const AVAILABILITY_ROLES: readonly R[] = CLUB_STAFF;

/** Injury records, medical profiles and medical history. */
export const MEDICAL_ROLES: readonly R[] = unique(CLUB_ADMINISTRATORS, [R.MEDICAL_STAFF, R.PHYSIO]);

/** Contracts, wages, payments and invoices. */
export const FINANCE_ROLES: readonly R[] = unique(CLUB_ADMINISTRATORS, [R.FINANCE_MANAGER]);

/** Marking who trained: the technical staff and the physiotherapist. Whoever keeps the accounts reads the register. */
export const TRAINING_REGISTER_ROLES: readonly R[] = unique([...TEAM_MANAGING_ROLES], [R.PHYSIO]);

/** Marking who came to a match: the same people, and the analyst. */
export const MATCH_REGISTER_ROLES: readonly R[] = unique(TRAINING_REGISTER_ROLES, [R.ANALYST]);

/** Match events, statistics, competitions and video work. */
export const TECHNICAL_ROLES: readonly R[] = unique([...TEAM_MANAGING_ROLES], [R.ANALYST]);

/** Making a recording available outside the club. */
export const VIDEO_PUBLISHING_ROLES: readonly R[] = unique(CLUB_ADMINISTRATORS, [R.HEAD_COACH, R.ANALYST]);

/** Training load, sensor data and the risk read from them: the technical staff and the medical staff. */
export const PERFORMANCE_ROLES: readonly R[] = unique(TECHNICAL_ROLES, MEDICAL_ROLES);

/** Scouting reports, transfer targets and the recruitment pipeline. */
export const RECRUITMENT_ROLES: readonly R[] = unique(
  CLUB_ADMINISTRATORS, [R.HEAD_COACH, R.ASSISTANT_COACH, R.ANALYST, R.SCOUT],
);

/** The recruitment desk's figures, which finance reads as well. */
export const VALUATION_ROLES: readonly R[] = unique(RECRUITMENT_ROLES, FINANCE_ROLES);

/** Registering a device, and reporting for one: whoever keeps the club's devices, and the devices themselves. */
export const DEVICE_KEEPING_ROLES: readonly R[] = unique(CLUB_ADMINISTRATORS, [R.HEAD_COACH, R.DEVICE]);

/** Reading the club's devices, cameras and edge nodes: the staff, and the devices themselves. */
export const DEVICE_READING_ROLES: readonly R[] = unique(CLUB_STAFF, [R.DEVICE]);

/** One membership of the acting club: the role, and the team it was given for (null: the whole club). */
export interface HeldRole { role: R; teamId: string | null }

/** Who a caller is, as far as these groups are concerned. */
export interface ClubRoleHolder {
  clubRoles?: readonly R[] | null;
  clubAssignments?: readonly HeldRole[] | null;
  isPlatformOwner?: boolean;
  role?: string | null;
}

/**
 * Whether somebody holds one of these roles in their acting club. Platform
 * authority always does.
 *
 * With a team named, whether they hold it THERE: a club gives a role for one
 * team or for all of them, and the physiotherapist of one team is not the
 * physiotherapist of the next because they scout for the whole club.
 */
export function holdsClubRole(who: ClubRoleHolder | null | undefined, roles: readonly R[], teamId?: string | null): boolean {
  if (!who) return false;
  if (who.isPlatformOwner === true || who.role === 'SUPER_ADMIN') return true;
  if (teamId && who.clubAssignments) {
    return who.clubAssignments.some((a) => roles.includes(a.role) && (!a.teamId || a.teamId === teamId));
  }
  return rolesOf(who).some((r) => roles.includes(r));
}

/** A reader of a club's screens: who they are, and the club they act in. */
export type ClubReader = (ClubRoleHolder & { clubId?: string | null }) | null | undefined;
/** A team and the club it belongs to; without a team, the club's own. */
export interface ClubTeam { clubId: string | null; teamId: string | null }

/**
 * The same question about a team that may be another club's. An appointment to "every team" covers every team of the
 * club that made it, so the club is asked as well as the team. Platform authority holds every role, the empty list included.
 */
export function holdsClubRoleAt(reader: ClubReader, roles: readonly R[], team: ClubTeam | null): boolean {
  if (holdsClubRole(reader, [])) return true;
  return !!team?.clubId && reader?.clubId === team.clubId && holdsClubRole(reader, roles, team.teamId);
}

/** The roles somebody holds in the club, for whichever team. A live connection carries the appointments alone. */
const rolesOf = (who: ClubRoleHolder): readonly R[] => who.clubRoles ?? (who.clubAssignments ?? []).map((a) => a.role);

/** An account a club gave to its equipment: a device, and nobody of the staff. */
export function isDeviceAccount(who: ClubRoleHolder | null | undefined): boolean {
  return !!who && who.isPlatformOwner !== true && rolesOf(who).includes(R.DEVICE) && !rolesOf(who).some((r) => CLUB_STAFF.includes(r));
}

/** The teams somebody holds one of these roles for: null for the whole club, empty for none. */
export function teamsHeldFor(who: ClubRoleHolder | null | undefined, roles: readonly R[]): string[] | null {
  if (!holdsClubRole(who, roles)) return [];
  if (who?.isPlatformOwner === true || who?.role === 'SUPER_ADMIN' || !who?.clubAssignments) return null;
  const teams = who.clubAssignments.filter((a) => roles.includes(a.role)).map((a) => a.teamId);
  return teams.includes(null) ? null : [...new Set(teams as string[])];
}
