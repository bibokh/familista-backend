// What somebody is in the club they are acting in
// ─────────────────────────────────────────────────────────────────────────────
// Authority in a club comes from an active Membership of THAT club. The role on
// the account (`User.role`) is written once, when the account is created, and
// says nothing about the club that is open now: the same person can run one
// club and be a parent in another.
//
// `authenticate` resolves this once per request, from the memberships it holds
// with the identity, and hands the result on as `req.user.role`. Every
// `authorize(...)` and every service that reads `actor.role` is therefore asked
// about the club the request acts in, without a second rule beside the first.
//
// This file is the rule and nothing else: it asks no database and sees no request.

import { MembershipRole, UserRole } from '@prisma/client';
import { isClubStaffRole } from './team-access.service';

/** An active membership, as the identity carries it. */
export interface HeldMembership { clubId: string; teamId: string | null; role: MembershipRole }

/**
 * The account-level role a membership role answers to, where a route asks for
 * account-level roles (`authorize`).
 *
 * A president administers the club. A role with no counterpart of its own is a
 * member of the technical staff. A device is nobody's member of staff.
 * SUPER_ADMIN is never here: platform authority is not a club role.
 */
export function accountRoleFor(role: MembershipRole): UserRole {
  if (role === MembershipRole.CLUB_OWNER) return UserRole.CLUB_ADMIN;
  if (role === MembershipRole.DEVICE) return UserRole.PLAYER;
  const names = Object.values(UserRole) as string[];
  if (names.includes(String(role)) && String(role) !== 'SUPER_ADMIN') return String(role) as UserRole;
  return UserRole.COACH;
}

/** Seniority of an account-level role, for one person holding several memberships of one club. */
const SENIORITY: readonly UserRole[] = [
  UserRole.CLUB_ADMIN, UserRole.MANAGER, UserRole.HEAD_COACH, UserRole.ASSISTANT_COACH,
  UserRole.COACH, UserRole.ANALYST, UserRole.MEDICAL_STAFF, UserRole.SCOUT, UserRole.PARENT, UserRole.PLAYER,
];

export interface ClubStanding {
  /** The club the request acts in. */
  clubId: string;
  /** The strongest role held there, as an account-level role; null without an active membership. */
  role: UserRole | null;
  /** Every membership role held there, exactly as the club granted them. */
  clubRoles: MembershipRole[];
}

/**
 * The club this person is acting in and what they are there.
 *
 * In order: the club they have open; failing that, the only club they belong
 * to; failing that, their account's own club when they belong to it. The same
 * order `getContext` answers with, so a request is never scoped to a club the
 * interface does not show. Only an active membership makes a club a candidate.
 *
 * With no candidate the club is reported unchanged and the role is null: the
 * caller belongs to no club this request could act in.
 *
 * A manager is the one title without a membership role of its own: the club
 * appoints them as CLUB_ADMIN, and the title on the account of that same club
 * keeps from them what is an administrator's alone. It narrows an appointment
 * and never makes one; in any other club the title says nothing.
 */
export function standingOf(
  person: { clubId: string; currentClubId: string | null; role?: UserRole },
  memberships: readonly HeldMembership[],
): ClubStanding {
  const clubs = [...new Set(memberships.map((m) => m.clubId))];
  const open = person.currentClubId;
  const clubId = (open && clubs.includes(open)) ? open
    : clubs.length === 1 ? clubs[0]
      : clubs.includes(person.clubId) ? person.clubId
        : null;
  if (!clubId) return { clubId: open ?? person.clubId, role: null, clubRoles: [] };

  const clubRoles = [...new Set(memberships.filter((m) => m.clubId === clubId).map((m) => m.role))];
  return { clubId, role: strongestOf(clubRoles, person.role === UserRole.MANAGER && clubId === person.clubId), clubRoles };
}

/** The strongest of these roles, as an account-level role. `manager`: the club's administrator carries the manager's title. */
function strongestOf(clubRoles: readonly MembershipRole[], manager: boolean): UserRole {
  const asAccount = clubRoles.map(accountRoleFor);
  const role = SENIORITY.find((r) => asAccount.includes(r)) ?? UserRole.PLAYER;
  return manager && role === UserRole.CLUB_ADMIN && !clubRoles.includes(MembershipRole.CLUB_OWNER) ? UserRole.MANAGER : role;
}

/**
 * What somebody acting as `acting` is for these teams: the strongest role they
 * hold for each, and of those the least. Medical staff of one team whose child
 * plays in another reads the other as a parent does.
 */
export function roleForTeams(acting: UserRole, held: ReadonlyArray<Pick<HeldMembership, 'teamId' | 'role'>>, teamIds: Iterable<string>): UserRole {
  if (acting === UserRole.SUPER_ADMIN || !held.length) return acting;
  let role: UserRole | null = null;
  for (const id of teamIds) {
    const here = strongestOf(held.filter((m) => !m.teamId || m.teamId === id).map((m) => m.role), acting === UserRole.MANAGER);
    if (!role || SENIORITY.indexOf(here) > SENIORITY.indexOf(role)) role = here;
  }
  return role ?? acting;
}

/**
 * The teams these memberships of one club are pinned to, or null when one of
 * them covers the whole club.
 *
 * Somebody who works with one team and is also a parent in the club is pinned
 * to that team still: a place among the club's members is not an appointment
 * to its teams (`isClubStaffRole`), so it lifts nobody's boundary.
 */
export function teamsReached(memberships: ReadonlyArray<Pick<HeldMembership, 'teamId' | 'role'>>): Set<string> | null {
  const staff = memberships.filter((m) => isClubStaffRole(m.role));
  if ((staff.length ? staff : memberships).some((m) => !m.teamId)) return null;
  return new Set(memberships.flatMap((m) => (m.teamId ? [m.teamId] : [])));
}

/** Whether any of these memberships, of any club, is one that administers it. */
export function administersAClub(memberships: ReadonlyArray<Pick<HeldMembership, 'role'>>): boolean {
  return memberships.some((m) => m.role === MembershipRole.CLUB_OWNER || m.role === MembershipRole.CLUB_ADMIN);
}
