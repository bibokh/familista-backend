// Familista — Membership service (Phase A)
//
// Every Membership write goes through a transaction that ALSO inserts a
// MembershipAuditLog row, so audit + state stay consistent under failure.
// Tenancy: every read/write is scoped by clubId of the calling actor.

import {
  Membership, MembershipRole, MembershipAuditAction, MembershipStatus, Prisma,
} from '@prisma/client';
import {
  publishAccessRoleChanged, publishMembershipGranted, publishMembershipRevoked,
  publishMembershipChanged, publishMembershipSuspended, publishMembershipReactivated,
} from '../fabric/producers/users.producer';
import { prisma } from '../config/database';
import { NotFoundError, ConflictError, ForbiddenError, BadRequestError } from '../utils/errors';
import { resolvePlatformAuthority } from '../platform/access-levels';
import { forgetIdentity } from '../middleware/auth.middleware';
import { ROLE_RANK } from '../middleware/tenant.middleware';
import { CLUB_ADMINISTRATORS } from '../security/club-roles';

export interface MembershipActor {
  userId:     string;
  clubId:     string;
  role?:      string;
  ipAddress?: string | null;
  userAgent?: string | null;
}

export interface ListMembershipFilters {
  userId?:   string;
  teamId?:   string | 'NULL';   // 'NULL' = club-wide memberships
  role?:     MembershipRole;
  isActive?: boolean;
  page?:     number;
  limit?:    number;
}

export interface GrantMembershipDto {
  userId: string;
  teamId?: string | null;
  role:   MembershipRole;
}

export interface ChangeRoleDto {
  role:   MembershipRole;
  reason?: string;
}

// ─────────────────────────────────────────────────────────────────────────
// READ
// ─────────────────────────────────────────────────────────────────────────

export async function listMemberships(clubId: string, filters: ListMembershipFilters = {}) {
  const { userId, teamId, role, isActive, page = 1, limit = 50 } = filters;
  const where: Prisma.MembershipWhereInput = {
    clubId,
    ...(userId && { userId }),
    ...(role   && { role }),
    ...(isActive !== undefined && { isActive }),
    ...(teamId === 'NULL' ? { teamId: null } : teamId ? { teamId } : {}),
  };

  const [items, total] = await Promise.all([
    prisma.membership.findMany({
      where,
      orderBy: [{ isActive: 'desc' }, { joinedAt: 'desc' }],
      skip:    (page - 1) * limit,
      take:    limit,
      include: {
        // Narrow on purpose. A People & Access screen needs a name, an address
        // and when somebody was last here; it does not need — and must never
        // be handed — a password hash, a token version or a reset column.
        user: {
          select: {
            id: true, email: true, firstName: true, lastName: true,
            role: true, isActive: true, lastLoginAt: true, avatar: true,
          },
        },
        team: { select: { id: true, name: true, kind: true } },
      },
    }),
    prisma.membership.count({ where }),
  ]);

  return { items, total, page, limit };
}

export async function getMembershipById(id: string, clubId: string): Promise<Membership> {
  const m = await prisma.membership.findUnique({ where: { id } });
  if (!m)             throw new NotFoundError('Membership');
  if (m.clubId !== clubId) throw new ForbiddenError();
  return m;
}

// ─────────────────────────────────────────────────────────────────────────
// WRITE — every mutation writes one MembershipAuditLog inside the same tx
// ─────────────────────────────────────────────────────────────────────────

function snapshot(m: Membership): Record<string, unknown> {
  return {
    id: m.id, userId: m.userId, clubId: m.clubId, teamId: m.teamId,
    role: m.role, isActive: m.isActive, joinedAt: m.joinedAt, leftAt: m.leftAt,
  };
}

export async function grantMembership(
  actor: MembershipActor,
  dto: GrantMembershipDto,
): Promise<Membership> {
  // Appointing a president is the Platform Owner's alone, whoever is named.
  if (dto.role === MembershipRole.CLUB_OWNER) await assertMayAppointPresident(actor);
  await assertMayManageRoles(actor, [dto.role], [dto.teamId ?? null]);

  // Sanity: the target user must exist
  const user = await prisma.user.findUnique({ where: { id: dto.userId }, select: { id: true, isActive: true } });
  if (!user) throw new NotFoundError('User');
  if (!user.isActive) throw new BadRequestError('Cannot grant membership to a deactivated user');

  // If teamId provided, verify it belongs to the same club
  if (dto.teamId) {
    const team = await prisma.team.findUnique({ where: { id: dto.teamId }, select: { clubId: true } });
    if (!team)                        throw new NotFoundError('Team');
    if (team.clubId !== actor.clubId) throw new ForbiddenError();
  }

  // Reuse an existing row if present (re-grant after revoke)
  const existing = await prisma.membership.findFirst({
    where: { userId: dto.userId, clubId: actor.clubId, teamId: dto.teamId ?? null, role: dto.role },
  });

  const granted = await prisma.$transaction(async (tx) => {
    let membership: Membership;
    let action: MembershipAuditAction;
    let before: Record<string, unknown> | undefined;

    if (existing) {
      if (existing.isActive) throw new ConflictError('Membership already active');
      before = snapshot(existing);
      membership = await tx.membership.update({
        where: { id: existing.id },
        data:  { isActive: true, leftAt: null },
      });
      action = MembershipAuditAction.REACTIVATE;
    } else {
      membership = await tx.membership.create({
        data: {
          userId:   dto.userId,
          clubId:   actor.clubId,
          teamId:   dto.teamId ?? null,
          role:     dto.role,
          isActive: true,
        },
      });
      action = MembershipAuditAction.GRANT;
    }

    await tx.membershipAuditLog.create({
      data: {
        membershipId: membership.id,
        clubId:       actor.clubId,
        actorUserId:  actor.userId,
        action,
        before:       before as Prisma.InputJsonValue | undefined,
        after:        snapshot(membership) as Prisma.InputJsonValue,
        ipAddress:    actor.ipAddress ?? undefined,
        userAgent:    actor.userAgent ?? undefined,
      },
    });

    return { membership, reactivated: action === MembershipAuditAction.REACTIVATE };
  });
  // The identity carries the memberships, so a granted one is in force now.
  forgetIdentity(dto.userId);

  // Outside the transaction, after it has committed. Inside it, a later failure
  // would roll the membership back and leave an event claiming somebody has
  // access they do not have — which on an access-control event is the worst
  // kind of thing to be wrong about.
  publishMembershipGranted(
    {
      membershipId: granted.membership.id,
      clubId: actor.clubId,
      teamId: granted.membership.teamId ?? null,
      actorUserId: actor.userId,
    },
    granted.membership.role,
    granted.membership.teamId ? 'TEAM' : 'CLUB',
    granted.reactivated,
  );

  return granted.membership;
}

/**
 * A club must never be left without an owner.
 *
 * Revoking, suspending or demoting the last active CLUB_OWNER would leave a
 * club nobody can administer — nobody to invite staff, nobody to restore the
 * owner. The check is here rather than in a screen because a screen is not what
 * a curl request goes through.
 */
/**
 * Who may make somebody a president, or change one.
 *
 * The presidency is the Platform Owner's to give and to take. CLUB_OWNER
 * outranks every role a club can hand out, so a club account that could grant,
 * demote, suspend, remove, reactivate or move one would be holding authority
 * above its own — an administrator could crown themselves, and a president
 * could crown a friend. Neither is a club decision. Familista appoints and
 * replaces presidents from Owner Clubs; everybody else is refused here, on
 * every door, because a screen is not what a curl request goes through.
 */
export async function assertMayAppointPresident(actor: MembershipActor): Promise<void> {
  if (await resolvePlatformAuthority({ userId: actor.userId, role: actor.role })) return;
  throw new ForbiddenError("Only the Platform Owner may appoint or change a club's president");
}

/**
 * The guard every mutation of an existing membership passes first: a
 * president's membership is protected, whoever in the club asks. A move is
 * asked about at both ends, the team left and the team joined.
 */
export async function assertMayAlterMembership(
  actor: MembershipActor,
  target: Pick<Membership, 'role' | 'teamId'>,
  movedTo: string | null = target.teamId,
): Promise<void> {
  if (target.role === MembershipRole.CLUB_OWNER) await assertMayAppointPresident(actor);
  await assertMayManageRoles(actor, [target.role], [target.teamId, movedTo]);
}

/**
 * The club's administrative hierarchy, on every door that writes a membership
 * or an invitation.
 *
 * A club account manages only roles strictly below its own strongest role in
 * that club: a president manages administrators and staff, an administrator
 * manages staff, and nobody manages a peer or themselves. Two administrators
 * cannot suspend or remove each other, and nobody hands out a role equal to
 * their own. The Platform Owner is above the hierarchy and is the only one who
 * changes a presidency (`assertMayAppointPresident`).
 *
 * And only where they administer. A club may appoint an administrator for one
 * team; that person manages the staff of that team, not of the next one and not
 * of the whole club (`null`, and what naming no team means). One appointment
 * answers for both the role and the team: being head coach of the club as well
 * does not make the administrator of one team the administrator of all.
 *
 * The rank is read from live memberships of the club the request acts for, so
 * authority that was revoked a moment ago is gone on the next request.
 */
export async function assertMayManageRoles(
  actor: MembershipActor, roles: MembershipRole[], teams: ReadonlyArray<string | null>,
): Promise<void> {
  if (await resolvePlatformAuthority({ userId: actor.userId, role: actor.role })) return;
  const held = await prisma.membership.findMany({
    where: { userId: actor.userId, clubId: actor.clubId, isActive: true },
    select: { role: true, teamId: true },
  });
  for (const role of roles) {
    const above = held.filter((m) => CLUB_ADMINISTRATORS.includes(m.role) && (ROLE_RANK[m.role] ?? 0) > (ROLE_RANK[role] ?? 0));
    if (!above.length) throw new ForbiddenError('You can manage only roles below your own in this club');
    for (const team of teams.length ? teams : [null]) {
      if (above.some((m) => !m.teamId || m.teamId === team)) continue;
      throw new ForbiddenError(team
        ? 'You are not assigned to manage this team'
        : 'That belongs to the club rather than to a team, and only a club administrator may change it');
    }
  }
}

/** The roles a club account may hand out or manage in its club: those below its own. */
export function manageableRolesBelow(roles: MembershipRole[]): MembershipRole[] {
  const own = roles.reduce((max, r) => Math.max(max, ROLE_RANK[r] ?? 0), 0);
  return (Object.keys(ROLE_RANK) as MembershipRole[]).filter((r) => (ROLE_RANK[r] ?? 0) < own);
}

export async function assertNotLastOwner(clubId: string, membershipId: string): Promise<void> {
  const target = await prisma.membership.findUnique({
    where: { id: membershipId },
    select: { role: true, isActive: true, clubId: true },
  });
  if (!target || target.clubId !== clubId) return;
  if (target.role !== MembershipRole.CLUB_OWNER || !target.isActive) return;

  const others = await prisma.membership.count({
    where: { clubId, role: MembershipRole.CLUB_OWNER, isActive: true, id: { not: membershipId } },
  });
  if (others === 0) {
    throw new ConflictError(
      'That is the club\'s last active owner. Give the club another owner before removing or changing this one.',
    );
  }
}

/**
 * What must stop when somebody's last membership of a club ends.
 *
 * Team access disappears on its own — every private read asks team-access,
 * which reads live rows — but two things do not: an active context still
 * pointing at the club they have left, and refresh tokens that would mint new
 * access tokens. Both are closed here.
 *
 * The account itself is untouched. Leaving a club is not leaving Familista:
 * the person keeps their identity, their password and their public browsing.
 */
export async function endClubSession(userId: string, clubId: string): Promise<void> {
  const stillIn = await prisma.membership.count({ where: { userId, clubId, isActive: true } });
  // Still in the club, with less than before: the next request is asked about
  // what is left, not about what was held a moment ago.
  if (stillIn > 0) { forgetIdentity(userId); return; }

  await prisma.$transaction(async (tx) => {
    const user = await tx.user.findUnique({
      where: { id: userId },
      select: { currentClubId: true, currentTeamId: true },
    });
    if (user?.currentClubId === clubId) {
      await tx.user.update({ where: { id: userId }, data: { currentClubId: null, currentTeamId: null } });
    }
    // Every refresh token this person holds stops working, and the access
    // tokens already issued stop being trusted at their next request. Their
    // password is not touched: this ends an employment, not an identity.
    await tx.refreshToken.deleteMany({ where: { userId } });
    await tx.user.update({ where: { id: userId }, data: { tokenVersion: { increment: 1 } } });
  });
  // After the commit: every process drops the cached identity now, so the
  // next request is refused at once rather than when the cache expires, and
  // any live stream this person holds is re-checked and closed (R1c).
  forgetIdentity(userId);
}

export async function revokeMembership(
  actor: MembershipActor,
  id: string,
  reason?: string,
): Promise<void> {
  const existing = await getMembershipById(id, actor.clubId);
  await assertMayAlterMembership(actor, existing);
  if (!existing.isActive) return;
  await assertNotLastOwner(actor.clubId, id);
  // Same reason as `changeRole`: what is being revoked is read before the row
  // is touched, not after.
  const revokedRole = existing.role;
  const revokedScope: 'CLUB' | 'TEAM' = existing.teamId ? 'TEAM' : 'CLUB';
  const revokedTeamId = existing.teamId ?? null;

  await prisma.$transaction(async (tx) => {
    const updated = await tx.membership.update({
      where: { id },
      data:  { isActive: false, status: MembershipStatus.REMOVED, leftAt: new Date() },
    });
    await tx.membershipAuditLog.create({
      data: {
        membershipId: id,
        clubId:       actor.clubId,
        actorUserId:  actor.userId,
        action:       MembershipAuditAction.REVOKE,
        before:       snapshot(existing) as Prisma.InputJsonValue,
        after:        snapshot(updated)  as Prisma.InputJsonValue,
        reason,
        ipAddress:    actor.ipAddress ?? undefined,
        userAgent:    actor.userAgent ?? undefined,
      },
    });
  });

  // Outside the transaction on purpose: the membership is already gone, and a
  // failure to clear a session must not roll the revocation back.
  await endClubSession(existing.userId, actor.clubId);

  // The role and the scope, and not the reason. A reason is free text somebody
  // typed about a person, it is already written to the membership audit log
  // where it is read under access control, and an observability surface is not
  // where it belongs.
  publishMembershipRevoked(
    {
      membershipId: id,
      clubId: actor.clubId,
      teamId: revokedTeamId,
      actorUserId: actor.userId,
    },
    revokedRole,
    revokedScope,
  );
}

/**
 * Suspend without removing.
 *
 * A season out, an investigation, a lapsed licence: the person stays on the
 * club's books and their access stops. Reactivating is one call, and their
 * history — every audit row — is continuous across it.
 */
export async function suspendMembership(
  actor: MembershipActor,
  id: string,
  reason?: string,
): Promise<Membership> {
  const existing = await getMembershipById(id, actor.clubId);
  await assertMayAlterMembership(actor, existing);
  if (!existing.isActive) throw new BadRequestError('That membership is not active');
  await assertNotLastOwner(actor.clubId, id);
  const before = snapshot(existing);

  const updated = await prisma.$transaction(async (tx) => {
    const row = await tx.membership.update({
      where: { id },
      data: { isActive: false, status: MembershipStatus.SUSPENDED, leftAt: new Date() },
    });
    await tx.membershipAuditLog.create({
      data: {
        membershipId: id, clubId: actor.clubId, actorUserId: actor.userId,
        action: MembershipAuditAction.SUSPEND,
        before: before as Prisma.InputJsonValue,
        after: snapshot(row) as Prisma.InputJsonValue,
        reason, ipAddress: actor.ipAddress ?? undefined, userAgent: actor.userAgent ?? undefined,
      },
    });
    return row;
  });

  await endClubSession(existing.userId, actor.clubId);

  // After the commit. A suspension is NOT a revocation: the row survives, the
  // role and the scope survive, and `reactivateMembership` puts it back — so it
  // gets its own name rather than borrowing `membership.revoked`, which would
  // tell every consumer that somebody left the club. The reason somebody typed
  // never travels.
  publishMembershipSuspended(
    { membershipId: id, clubId: actor.clubId, actorUserId: actor.userId },
    updated.role,
    updated.teamId ? 'TEAM' : 'CLUB',
  );

  return updated;
}

export async function reactivateMembership(
  actor: MembershipActor,
  id: string,
  reason?: string,
): Promise<Membership> {
  const existing = await getMembershipById(id, actor.clubId);
  await assertMayAlterMembership(actor, existing);
  if (existing.isActive) return existing;

  // Read before the write, not after it. Whether this was a suspension or a
  // removal decides which action the audit records, and asking the row again
  // once it has been updated would answer about the new state.
  const wasSuspended = existing.status === MembershipStatus.SUSPENDED;
  const before = snapshot(existing);

  const restored = await prisma.$transaction(async (tx) => {
    const row = await tx.membership.update({
      where: { id },
      data: { isActive: true, status: MembershipStatus.ACTIVE, leftAt: null },
    });
    await tx.membershipAuditLog.create({
      data: {
        membershipId: id, clubId: actor.clubId, actorUserId: actor.userId,
        action: wasSuspended ? MembershipAuditAction.UNSUSPEND : MembershipAuditAction.REACTIVATE,
        before: before as Prisma.InputJsonValue,
        after: snapshot(row) as Prisma.InputJsonValue,
        reason, ipAddress: actor.ipAddress ?? undefined, userAgent: actor.userAgent ?? undefined,
      },
    });
    return row;
  });

  forgetIdentity(existing.userId);

  // After the commit, and never reached for a membership that was already
  // active — the early return above sees to that. NOT `membership.granted`:
  // nobody was given access here, access somebody already had was restored,
  // and `from` carries which state it came out of. Granting is `grantMembership`
  // and neither function calls the other.
  publishMembershipReactivated(
    { membershipId: id, clubId: actor.clubId, actorUserId: actor.userId },
    restored.role,
    restored.teamId ? 'TEAM' : 'CLUB',
    String(existing.status ?? (wasSuspended ? MembershipStatus.SUSPENDED : 'INACTIVE')),
  );

  return restored;
}

/**
 * Move a membership between teams, or between a team and the club as a whole.
 *
 * The destination is checked against the actor's own club, so a membership
 * cannot be pushed into another club's team by naming its id.
 */
export async function changeTeam(
  actor: MembershipActor,
  id: string,
  teamId: string | null,
  reason?: string,
): Promise<Membership> {
  const existing = await getMembershipById(id, actor.clubId);
  await assertMayAlterMembership(actor, existing, teamId ?? null);
  if (teamId) {
    const team = await prisma.team.findUnique({ where: { id: teamId }, select: { clubId: true } });
    if (!team) throw new NotFoundError('Team');
    if (team.clubId !== actor.clubId) throw new ForbiddenError();
  }
  if ((existing.teamId ?? null) === (teamId ?? null)) return existing;
  const before = snapshot(existing);

  const moved = await prisma.$transaction(async (tx) => {
    const row = await tx.membership.update({ where: { id }, data: { teamId: teamId ?? null } });
    await tx.membershipAuditLog.create({
      data: {
        membershipId: id, clubId: actor.clubId, actorUserId: actor.userId,
        action: MembershipAuditAction.TEAM_CHANGED,
        before: before as Prisma.InputJsonValue,
        after: snapshot(row) as Prisma.InputJsonValue,
        reason, ipAddress: actor.ipAddress ?? undefined, userAgent: actor.userAgent ?? undefined,
      },
    });
    return row;
  });

  forgetIdentity(existing.userId);

  // After the commit, and only where one happened: the equality check above
  // returns early when the requested team is the one it already has, so this
  // line is never reached for a no-op. The NAME of the field that moved and
  // the scope it moved to — never the team, and never the person.
  publishMembershipChanged(
    { membershipId: id, clubId: actor.clubId, actorUserId: actor.userId },
    ['teamId'],
    moved.teamId ? 'TEAM' : 'CLUB',
  );

  return moved;
}

export async function changeRole(
  actor: MembershipActor,
  id: string,
  dto: ChangeRoleDto,
): Promise<Membership> {
  const existing = await getMembershipById(id, actor.clubId);
  if (existing.role === dto.role) return existing;
  // Captured before the write, by value. Reading `existing.role` after the
  // transaction would be correct with Prisma, which hands back detached rows —
  // and silently wrong against any layer that returns the same object it
  // updated. The previous role is a fact about the past; copy it like one.
  const previousRole = existing.role;

  // Promoting somebody to president, or moving a president to another role,
  // changes the presidency — the Platform Owner's alone. Without this, an
  // administrator could hand themselves the role that outranks them by editing
  // a membership, or strip it from the person above them.
  if (existing.role === MembershipRole.CLUB_OWNER || dto.role === MembershipRole.CLUB_OWNER) {
    await assertMayAppointPresident(actor);
  }
  // Both ends of the change sit inside the hierarchy: the role somebody has
  // and the role they are given must each be below the actor's own.
  await assertMayManageRoles(actor, [existing.role, dto.role], [existing.teamId]);

  // Demoting the last owner leaves the club ownerless just as surely as
  // removing them does.
  if (existing.role === MembershipRole.CLUB_OWNER && dto.role !== MembershipRole.CLUB_OWNER) {
    await assertNotLastOwner(actor.clubId, id);
  }

  const updated = await prisma.$transaction(async (tx) => {
    const row = await tx.membership.update({ where: { id }, data: { role: dto.role } });
    await tx.membershipAuditLog.create({
      data: {
        membershipId: id,
        clubId:       actor.clubId,
        actorUserId:  actor.userId,
        action:       MembershipAuditAction.ROLE_CHANGED,
        before:       snapshot(existing) as Prisma.InputJsonValue,
        after:        snapshot(row)      as Prisma.InputJsonValue,
        reason:       dto.reason,
        ipAddress:    actor.ipAddress ?? undefined,
        userAgent:    actor.userAgent ?? undefined,
      },
    });
    return row;
  });

  forgetIdentity(existing.userId);

  // The early return above — when the role is already what it is being set to —
  // never reaches here, so a no-op change produces no event. An access event
  // that fires when nothing changed is noise in the one log that must not have
  // any.
  publishAccessRoleChanged(
    {
      membershipId: id,
      clubId: actor.clubId,
      teamId: updated.teamId ?? null,
      actorUserId: actor.userId,
    },
    previousRole,
    updated.role,
  );

  return updated;
}

// ─────────────────────────────────────────────────────────────────────────
// Audit reads
// ─────────────────────────────────────────────────────────────────────────

export async function listAudit(clubId: string, opts: { membershipId?: string; page?: number; limit?: number } = {}) {
  const { membershipId, page = 1, limit = 50 } = opts;
  const where: Prisma.MembershipAuditLogWhereInput = { clubId, ...(membershipId && { membershipId }) };
  const [items, total] = await Promise.all([
    prisma.membershipAuditLog.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      skip:    (page - 1) * limit,
      take:    limit,
      // Who did it, by name. An audit trail that reads "actor 4f9c-…" is one
      // nobody reads. The address is not selected: the name is what identifies
      // a colleague on a screen their colleagues can see.
      include: {
        actor: { select: { id: true, firstName: true, lastName: true } },
      },
    }),
    prisma.membershipAuditLog.count({ where }),
  ]);
  return { items, total, page, limit };
}

// ─────────────────────────────────────────────────────────────────────────
// Helpers used by context.service
// ─────────────────────────────────────────────────────────────────────────

export async function getActiveMembershipsForUser(userId: string) {
  return prisma.membership.findMany({
    where:  { userId, isActive: true },
    include: {
      // `lifecycle` travels with the club because every reader of this list
      // has to know whether the club may be operated — the context builds the
      // picker from it, and a suspended club must be shown as suspended rather
      // than as an ordinary one that then refuses every request.
      club: {
        select: {
          id: true, name: true, shortName: true, emblem: true, crestUrl: true, plan: true,
          lifecycle: true,
        },
      },
      team: { select: { id: true, name: true, kind: true } },
    },
    orderBy: [{ joinedAt: 'desc' }],
  });
}

export async function hasActiveMembership(
  userId: string,
  clubId: string,
  teamId?: string | null,
): Promise<boolean> {
  const count = await prisma.membership.count({
    where: {
      userId, clubId, isActive: true,
      ...(teamId === undefined ? {} : { teamId: teamId ?? null }),
    },
  });
  return count > 0;
}
