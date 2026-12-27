// Familista — Tenant middleware (Phase A)
//
// Verifies that the caller has an active Membership for their currently
// selected club. Optionally enforces a minimum MembershipRole.
//
// Chain after `authenticate`. Example:
//
//   router.get('/teams', authenticate, requireMembership(), ctrl.list);
//   router.post('/teams', authenticate, requireMembership('CLUB_ADMIN'), ctrl.create);
//
// Notes:
// - The legacy User.role (CLUB_ADMIN/HEAD_COACH/...) still works via the
//   existing `authorize(...)` middleware. `requireMembership` is the new,
//   scope-aware gate. They can be combined.
// - Platform authority bypasses every membership check. That is SUPER_ADMIN on
//   the account OR an active PlatformAdmin row, resolved once per request by
//   `authenticate` — not a club role, and never granted by one.

import type { Request, Response, NextFunction } from 'express';
import { MembershipRole } from '@prisma/client';
import { prisma } from '../config/database';
import { UnauthorizedError, ForbiddenError } from '../utils/errors';
import { traceAuthz } from '../observability/trace.middleware';
import { roleReaches } from '../security/role-reach';
import { hasPlatformAuthority } from '../platform/access-levels';

// Hierarchy used when caller passes a *minimum* required role.
// Higher number = more authority. SUPER_ADMIN handled separately.
export const ROLE_RANK: Record<MembershipRole, number> = {
  CLUB_OWNER:      100,
  CLUB_ADMIN:       90,
  HEAD_COACH:       70,
  ASSISTANT_COACH:  60,
  ANALYST:          55,
  MEDICAL_STAFF:    50,
  PHYSIO:           50,
  SCOUT:            45,
  FINANCE_MANAGER:  60,
  PARENT:           20,
  PLAYER:           20,
  DEVICE:           10,
  // The rest of a technical staff. They rank with the assistant tier they work
  // alongside — none of them is a deputy for the head coach's authority.
  GOALKEEPING_COACH: 55,
  FITNESS_COACH:     55,
  TECHNICAL_COACH:   55,
  TACTICAL_COACH:    55,
  YOUTH_COACH:       55,
  PERFORMANCE_COACH: 55,
};

/**
 * Does any of these memberships reach this rank?
 *
 * The same comparison `requireMembership` makes, exported so a capability can
 * mirror a guard instead of restating it. A second ranking table beside this
 * one is how a screen and its route come to disagree about who may do what.
 */
export function meetsMembershipRank(roles: MembershipRole[], minRole: MembershipRole): boolean {
  if (!roles.length) return false;
  const min = ROLE_RANK[minRole] ?? 0;
  return Math.max(...roles.map((r) => ROLE_RANK[r] ?? 0)) >= min;
}

/** The most senior of several memberships, for naming somebody on screen. */
export function strongestMembershipRole(roles: MembershipRole[]): MembershipRole | null {
  if (!roles.length) return null;
  return [...roles].sort((a, b) => (ROLE_RANK[b] ?? 0) - (ROLE_RANK[a] ?? 0)
    || String(a).localeCompare(String(b)))[0];
}

export function requireMembership(minRole?: MembershipRole) {
  return async (req: Request, _res: Response, next: NextFunction): Promise<void> => {
    try {
      if (!req.user) throw new UnauthorizedError('Authentication required');

      // Platform authority bypasses tenancy entirely.
      //
      // Read from the flag `authenticate` resolved rather than from the
      // account role alone: the platform owner's authority is their
      // PlatformAdmin row, and for a while only `SUPER_ADMIN` was recognised
      // here. The owner therefore reached clubs through CLUB_OWNER
      // memberships of them — which is the contamination being removed, so
      // the recognition has to be right before the memberships can go.
      if (hasPlatformAuthority(req.user)) return next();

      const clubId = req.user.clubId;
      if (!clubId) throw new ForbiddenError('No active club context');

      const memberships = await prisma.membership.findMany({
        where:  { userId: req.user.id, clubId, isActive: true },
        select: { role: true, teamId: true },
      });

      if (memberships.length === 0) {
        throw new ForbiddenError('No active membership for the current club');
      }

      if (minRole) {
        const minRank = ROLE_RANK[minRole] ?? 0;
        const max     = Math.max(...memberships.map((m) => ROLE_RANK[m.role] ?? 0));
        if (max < minRank) {
          throw new ForbiddenError(`Insufficient membership role (need ${minRole} or higher)`);
        }
        if (!roleReaches(req, (held) => (ROLE_RANK[held] ?? 0) >= minRank)) {
          throw new ForbiddenError('Your role in this club does not allow this');
        }
      }

      // What was decided, for the owner's trace. It writes the decision down;
      // the decision was made above and is not affected by whether anybody is
      // watching.
      traceAuthz(req, 'requireMembership', true, minRole ? { need: String(minRole) } : undefined);
      return next();
    } catch (err) {
      traceAuthz(req, 'requireMembership', false, minRole ? { need: String(minRole) } : undefined);
      return next(err);
    }
  };
}

// Convenience helper: returns the strongest role the caller holds in their
// active club, or null. Useful inside services for fine-grained branching.
export async function effectiveMembershipRole(
  userId: string,
  clubId: string,
): Promise<MembershipRole | null> {
  const rows = await prisma.membership.findMany({
    where:  { userId, clubId, isActive: true },
    select: { role: true },
  });
  if (rows.length === 0) return null;
  return rows.sort((a, b) => (ROLE_RANK[b.role] ?? 0) - (ROLE_RANK[a.role] ?? 0))[0].role;
}
