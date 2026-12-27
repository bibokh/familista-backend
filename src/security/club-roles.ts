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

/** Injury records, medical profiles and medical history. */
export const MEDICAL_ROLES: readonly R[] = unique(CLUB_ADMINISTRATORS, [R.MEDICAL_STAFF, R.PHYSIO]);

/** Contracts, wages, payments and invoices. */
export const FINANCE_ROLES: readonly R[] = unique(CLUB_ADMINISTRATORS, [R.FINANCE_MANAGER]);

/** Match events, statistics, competitions and video work. */
export const TECHNICAL_ROLES: readonly R[] = unique([...TEAM_MANAGING_ROLES], [R.ANALYST]);

/** Making a recording available outside the club. */
export const VIDEO_PUBLISHING_ROLES: readonly R[] = unique(CLUB_ADMINISTRATORS, [R.HEAD_COACH, R.ANALYST]);

/** Training load and sensor data: the technical staff and the medical staff. */
export const PERFORMANCE_ROLES: readonly R[] = unique(TECHNICAL_ROLES, MEDICAL_ROLES);

/** Scouting reports, transfer targets and the recruitment pipeline. */
export const RECRUITMENT_ROLES: readonly R[] = unique(
  CLUB_ADMINISTRATORS, [R.HEAD_COACH, R.ASSISTANT_COACH, R.ANALYST, R.SCOUT],
);

/** The recruitment desk's figures, which finance reads as well. */
export const VALUATION_ROLES: readonly R[] = unique(RECRUITMENT_ROLES, FINANCE_ROLES);

/** Who a caller is, as far as these groups are concerned. */
export interface ClubRoleHolder {
  clubRoles?: readonly R[] | null;
  isPlatformOwner?: boolean;
  role?: string | null;
}

/** Whether somebody holds one of these roles in their acting club. Platform authority always does. */
export function holdsClubRole(who: ClubRoleHolder | null | undefined, roles: readonly R[]): boolean {
  if (!who) return false;
  if (who.isPlatformOwner === true || who.role === 'SUPER_ADMIN') return true;
  return (who.clubRoles ?? []).some((r) => roles.includes(r));
}
