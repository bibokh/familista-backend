// People & Access — platform administrators.
//
// Three things are kept apart, because they were once confused:
//   · the Platform Owner — the SUPER_ADMIN account role, or an active
//     PLATFORM_OWNER assignment. Only this reaches SYSTEM (access-levels.ts).
//   · a scoped platform administrator — a PlatformAdmin row with a role from
//     SCOPED_ROLES. It carries the capabilities admin-rbac declares for that
//     role and nothing more; it is never Owner authority.
//   · a club role — which reaches nothing on the platform at all.
//
// The protections, each refused and audited:
//   · nobody creates, changes, suspends or removes a PLATFORM_OWNER assignment
//     here, so the Owner cannot be demoted or locked out through this API;
//   · nobody acts on their own assignment (no self-escalation, no self-lockout);
//   · a role outside SCOPED_ROLES is refused (no delegation of Owner authority).

import { PlatformRole } from '@prisma/client';
import { prisma } from '../../config/database';
import { BadRequestError, ConflictError, NotFoundError } from '../../utils/errors';
import { capabilityMatrix } from '../../middleware/admin-rbac.middleware';
import { forgetIdentity } from '../../middleware/auth.middleware';
import { PeopleActor, audit, ownerRead, ownerWrite, refuse, text, reasonOf } from './shared';

export const SCOPED_ROLES: ReadonlyArray<PlatformRole> = Object.freeze([
  PlatformRole.PLATFORM_ADMIN, PlatformRole.PLATFORM_SUPPORT, PlatformRole.PLATFORM_BILLING, PlatformRole.PLATFORM_READ_ONLY,
]);

function scopedRole(v: unknown): PlatformRole | null {
  return SCOPED_ROLES.find((r) => r === v) ?? null;
}

export async function listPlatformAdmins(actor: PeopleActor) {
  await ownerRead(actor);
  const rows = await prisma.platformAdmin.findMany({
    orderBy: [{ isActive: 'desc' }, { createdAt: 'asc' }],
    take: 500,
    select: {
      id: true, role: true, isActive: true, mfaEnforced: true, invitedBy: true, acceptedAt: true, lastSeenAt: true, createdAt: true, updatedAt: true,
      user: { select: { id: true, email: true, firstName: true, lastName: true, isActive: true, role: true } },
    },
  });
  const activity = await prisma.platformAuditLog.findMany({
    where: { category: 'PLATFORM_ADMIN' },
    orderBy: { createdAt: 'desc' },
    take: 50,
    select: { id: true, action: true, result: true, userId: true, resourceId: true, message: true, metadata: true, createdAt: true },
  });
  const ownersByAccountRole = await prisma.user.count({ where: { role: 'SUPER_ADMIN', isActive: true } });
  return {
    admins: rows.map((r) => ({
      id: r.id, role: String(r.role), isActive: r.isActive, mfaEnforced: r.mfaEnforced,
      isOwnerAssignment: String(r.role) === 'PLATFORM_OWNER',
      isSelf: r.user.id === actor.userId,
      user: { id: r.user.id, name: `${r.user.firstName} ${r.user.lastName}`.trim(), email: r.user.email, status: r.user.isActive ? 'ACTIVE' : 'SUSPENDED', accountRole: String(r.user.role) },
      invitedBy: r.invitedBy, acceptedAt: r.acceptedAt, lastSeenAt: r.lastSeenAt, createdAt: r.createdAt, updatedAt: r.updatedAt,
    })),
    ownersByAccountRole,
    scopedRoles: [...SCOPED_ROLES],
    matrix: capabilityMatrix(),
    activity: activity.map((a) => ({
      id: a.id, action: a.action, result: String(a.result), actorUserId: a.userId, targetId: a.resourceId, message: a.message,
      role: roleIn(a.metadata), at: a.createdAt,
    })),
  };
}

function roleIn(metadata: unknown): { from: string | null; to: string | null } {
  const m = (metadata && typeof metadata === 'object' ? metadata : {}) as Record<string, unknown>;
  return { from: typeof m.from === 'string' ? m.from : null, to: typeof m.to === 'string' ? m.to : null };
}

async function rowOf(id: string) {
  const r = await prisma.platformAdmin.findUnique({ where: { id }, select: { id: true, userId: true, role: true, isActive: true } });
  if (!r) throw new NotFoundError('Platform administrator');
  return r;
}

/** The protections every change to an existing assignment passes first. */
async function assertChangeable(actor: PeopleActor, action: string, row: { id: string; userId: string; role: PlatformRole }) {
  const t = { type: 'PlatformAdmin', id: row.id };
  if (row.userId === actor.userId) await refuse(actor, action, 'PLATFORM_ADMIN', t, 'You cannot change your own platform role or access');
  if (row.role === PlatformRole.PLATFORM_OWNER) await refuse(actor, action, 'PLATFORM_ADMIN', t, 'A Platform Owner assignment cannot be changed from here');
}

export async function appointPlatformAdmin(actor: PeopleActor, body: { userId?: unknown; role?: unknown; reason?: unknown }) {
  const userId = text(body.userId, 64);
  const t = { type: 'User', id: userId || null };
  await ownerWrite(actor, 'platform-admin.appoint', 'PLATFORM_ADMIN', t);
  const role = scopedRole(body.role);
  if (body.role === PlatformRole.PLATFORM_OWNER) await refuse(actor, 'platform-admin.appoint', 'PLATFORM_ADMIN', t, 'Owner authority cannot be delegated');
  if (!role) throw new BadRequestError('Choose a platform role');
  if (!userId) throw new BadRequestError('Choose the account to appoint');
  if (userId === actor.userId) await refuse(actor, 'platform-admin.appoint', 'PLATFORM_ADMIN', t, 'You cannot change your own platform role or access');
  const reason = reasonOf(body.reason);
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { id: true, isActive: true, role: true, platformAdmin: { select: { id: true } } } });
  if (!user) throw new NotFoundError('User');
  if (!user.isActive) throw new BadRequestError('A suspended account cannot be appointed');
  if (String(user.role) === 'SUPER_ADMIN') throw new BadRequestError('This account already holds Owner authority');
  if (user.platformAdmin) throw new ConflictError('This account already has a platform assignment: change it instead');
  const row = await prisma.platformAdmin.create({
    data: { userId, role, isActive: true, invitedBy: actor.userId, acceptedAt: new Date(), notes: reason },
    select: { id: true },
  });
  forgetIdentity(userId);
  await audit(actor, 'platform-admin.appoint', 'PLATFORM_ADMIN', { type: 'PlatformAdmin', id: row.id }, 'SUCCESS', { reason, userId, from: null, to: role });
  return { id: row.id, role };
}

export async function changePlatformAdminRole(actor: PeopleActor, id: string, body: { role?: unknown; reason?: unknown }) {
  const t = { type: 'PlatformAdmin', id };
  await ownerWrite(actor, 'platform-admin.role', 'PLATFORM_ADMIN', t);
  const row = await rowOf(id);
  await assertChangeable(actor, 'platform-admin.role', row);
  if (body.role === PlatformRole.PLATFORM_OWNER) await refuse(actor, 'platform-admin.role', 'PLATFORM_ADMIN', t, 'Owner authority cannot be delegated');
  const role = scopedRole(body.role);
  if (!role) throw new BadRequestError('Choose a platform role');
  if (role === row.role) throw new BadRequestError('The administrator already has this role');
  const reason = reasonOf(body.reason);
  await prisma.platformAdmin.update({ where: { id }, data: { role } });
  forgetIdentity(row.userId);
  await audit(actor, 'platform-admin.role', 'PLATFORM_ADMIN', t, 'SUCCESS', { reason, userId: row.userId, from: row.role, to: role });
  return { id, role };
}

export async function setPlatformAdminActive(actor: PeopleActor, id: string, active: boolean, reasonIn: unknown) {
  const action = active ? 'platform-admin.reactivate' : 'platform-admin.suspend';
  const t = { type: 'PlatformAdmin', id };
  await ownerWrite(actor, action, 'PLATFORM_ADMIN', t);
  const row = await rowOf(id);
  await assertChangeable(actor, action, row);
  if (row.isActive === active) throw new BadRequestError(active ? 'This assignment is already active' : 'This assignment is already suspended');
  const reason = reasonOf(reasonIn);
  await prisma.platformAdmin.update({ where: { id }, data: { isActive: active } });
  forgetIdentity(row.userId);
  await audit(actor, action, 'PLATFORM_ADMIN', t, 'SUCCESS', { reason, userId: row.userId, from: row.role, to: row.role, active });
  return { id, isActive: active };
}

/** Remove an assignment. Its audit rows stay (the relation sets them to null, never deletes them). */
export async function revokePlatformAdmin(actor: PeopleActor, id: string, reasonIn: unknown) {
  const t = { type: 'PlatformAdmin', id };
  await ownerWrite(actor, 'platform-admin.revoke', 'PLATFORM_ADMIN', t);
  const row = await rowOf(id);
  await assertChangeable(actor, 'platform-admin.revoke', row);
  const reason = reasonOf(reasonIn);
  // Impersonation sessions are deleted with the assignment they belong to; a
  // record of who impersonated whom is not ours to erase, so such an
  // assignment is suspended instead of removed.
  const held = await prisma.impersonationSession.count({ where: { adminId: id } });
  if (held > 0) throw new BadRequestError('This administrator has impersonation records. Suspend the assignment instead, so they are kept.');
  await prisma.platformAdmin.delete({ where: { id } });
  forgetIdentity(row.userId);
  await audit(actor, 'platform-admin.revoke', 'PLATFORM_ADMIN', { type: 'User', id: row.userId }, 'SUCCESS', { reason, userId: row.userId, from: row.role, to: null });
  return { revoked: true };
}
