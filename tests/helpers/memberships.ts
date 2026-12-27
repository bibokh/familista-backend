/**
 * The active membership behind an account in a test fixture.
 *
 * Authority in a club is an active membership of it, so a made-up user who should be somebody in a club needs one.
 * The account-level names map to the club role that answers to them. MANAGER has no club role of its own: a club appoints
 * a manager as CLUB_ADMIN, and the account's title keeps the administrator's own decisions from them.
 */
import { MembershipRole } from '@prisma/client';

export interface FixtureMembership { clubId: string; teamId: string | null; role: MembershipRole }

const BY_ACCOUNT: Record<string, MembershipRole | undefined> = {
  COACH: MembershipRole.YOUTH_COACH,
  MANAGER: MembershipRole.CLUB_ADMIN,
};

export function membershipFor(accountRole: string, clubId: string, teamId: string | null = null): FixtureMembership[] {
  if (accountRole === 'SUPER_ADMIN') return [];
  const role = BY_ACCOUNT[accountRole] ?? (MembershipRole as Record<string, MembershipRole>)[accountRole];
  if (!role) throw new Error(`No club role answers to ${accountRole}`);
  return [{ clubId, teamId, role }];
}

/** A fixture user with the active membership its account role names, unless it brings its own. */
export function withMembership<T extends { role: string; clubId: string; memberships?: FixtureMembership[] }>(user: T): T & { memberships: FixtureMembership[] } {
  return { ...user, memberships: user.memberships ?? membershipFor(user.role, user.clubId) };
}
