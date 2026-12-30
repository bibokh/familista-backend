// A role, and the team it was given for
// ─────────────────────────────────────────────────────────────────────────────
// A route usually asks two questions: does this person hold the role (a role
// gate: `authorize`, `authorizeClub`, `requireMembership`), and is the team the
// request names one of theirs (a team guard: team-scope.middleware). Somebody
// with one membership answers both with the same one. Somebody with two — a
// head coach of the first team whose child plays in the under-12s — could answer
// the first with one and the second with the other, and hold in the under-12s a
// role nobody gave them there.
//
// So the two questions are asked together: whichever runs second is answered
// only by a membership that answers both. The gates and the guards run in any
// order (a parameter guard runs before the route's own gates), so each writes
// down what it asked and checks what was asked before it.
//
// It adds no rule about who may do what. That stays in `club-roles.ts` and
// `identity/team-access.service.ts`.

import type { Request } from 'express';
import type { MembershipRole, UserRole } from '@prisma/client';
import { roleForTeams } from '../identity/club-standing';
import { holdsClubRole, type HeldRole } from './club-roles';

/** Which membership roles a gate accepts. */
export type RoleTest = (role: MembershipRole) => boolean;

/** Named instead of a team by a guard that asks for the club as a whole: only a club-wide membership covers it. */
export const WHOLE_CLUB = '*';

interface Asked { gates: RoleTest[]; teams: Set<string>; acting?: UserRole }
const askedOf = new WeakMap<Request, Asked>();

function asked(req: Request): Asked {
  let a = askedOf.get(req);
  if (!a) { a = { gates: [], teams: new Set() }; askedOf.set(req, a); }
  return a;
}

/**
 * The memberships to answer from, or null when the question does not arise:
 * platform authority, or a caller `authenticate` did not build.
 */
function assignmentsOf(req: Request): readonly HeldRole[] | null {
  const u = req.user;
  if (!u || u.isPlatformOwner === true || u.role === 'SUPER_ADMIN') return null;
  return u.clubAssignments ?? null;
}

const covers = (held: readonly HeldRole[], accepts: RoleTest, team: string): boolean =>
  held.some((a) => accepts(a.role) && (!a.teamId || a.teamId === team));

/** Called by a role gate that has passed: whether the role is held for every team named so far. */
export function roleReaches(req: Request, accepts: RoleTest): boolean {
  const a = asked(req);
  a.gates.push(accepts);
  const held = assignmentsOf(req);
  return !held || [...a.teams].every((team) => covers(held, accepts, team));
}

/** For a handler: whether the caller holds one of these roles for every team the request has named. */
export function holdsForTeamsNamed(req: Request, roles: readonly MembershipRole[]): boolean {
  return holdsClubRole(req.user, roles) && roleReaches(req, (held) => roles.includes(held));
}

/**
 * Called by a team guard that has passed: whether every role asked for so far is held for this team.
 *
 * From here on the request acts in the role held for the teams it names, so what a handler shows by role
 * (sensor readings, AI records) is what this person may see of THIS team.
 */
export function teamReached(req: Request, team: string): boolean {
  const a = asked(req);
  a.teams.add(team);
  const held = assignmentsOf(req);
  if (!held) return true;
  if (!a.gates.every((accepts) => covers(held, accepts, team))) return false;
  if (team !== WHOLE_CLUB && req.user) {
    a.acting ??= req.user.role;
    req.user.role = roleForTeams(a.acting, held, [...a.teams].filter((t) => t !== WHOLE_CLUB));
  }
  return true;
}

/** The role this person acts in across the club, whatever team the request has named since. */
export function actingRoleOf(req: Request): UserRole | undefined {
  return askedOf.get(req)?.acting ?? req.user?.role;
}

/**
 * The teams a list may cover, as far as the roles asked for go: null when each
 * of them is held for the whole club.
 */
export function teamsOfRoles(req: Request): string[] | null {
  const held = assignmentsOf(req);
  if (!held) return null;
  let teams: string[] | null = null;
  for (const accepts of asked(req).gates) {
    const by = held.filter((a) => accepts(a.role));
    if (by.some((a) => !a.teamId)) continue;
    const ids = [...new Set(by.flatMap((a) => (a.teamId ? [a.teamId] : [])))];
    teams = teams ? teams.filter((t) => ids.includes(t)) : ids;
  }
  return teams;
}

/**
 * The teams for which the caller holds the role the request acts in: null when
 * that is the whole club. A list whose rows are shown by role covers these, so
 * the medical staff of one team who scout for the club read one team's records
 * as medical staff, not everybody's.
 */
export function teamsOfActingRole(req: Request): string[] | null {
  const held = assignmentsOf(req);
  const acting = req.user?.role;
  if (!held?.length || !acting) return null;
  const actsFor = (team: string): boolean => roleForTeams(acting, held, [team]) === acting;
  if (actsFor(WHOLE_CLUB)) return null;
  return [...new Set(held.flatMap((a) => (a.teamId ? [a.teamId] : [])))].filter(actsFor);
}
