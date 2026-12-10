// People & Access — the global user directory, account status, recovery and sessions.
//
// Account status here is the platform's: a suspended account cannot sign in or
// use any session anywhere. It is a different thing from a club suspending a
// membership, which only closes that club, and it leaves every membership as
// it was so reactivation restores exactly what the person had.
//
// No password hash, token, reset material or medical field is selected by any
// query in this file, and none may be added.

import type { Prisma } from '@prisma/client';
import { prisma } from '../../config/database';
import { BadRequestError, NotFoundError } from '../../utils/errors';
import { requestPasswordReset } from '../../services/password-reset.service';
import { config } from '../../config';
import {
  PeopleActor, audit, ownerRead, ownerWrite, refuse, isProtectedOwner, endEverySession,
  paging, text, reasonOf, deviceLabel,
} from './shared';

export type UserSort = 'created' | 'lastLogin' | 'name' | 'email';

export interface UserQuery {
  search?: unknown; status?: unknown; accountRole?: unknown; clubId?: unknown; kind?: unknown;
  sort?: unknown; dir?: unknown; page?: unknown; pageSize?: unknown;
}

const ACCOUNT_ROLES = ['SUPER_ADMIN', 'CLUB_ADMIN', 'HEAD_COACH', 'ASSISTANT_COACH', 'ANALYST', 'MEDICAL_STAFF', 'SCOUT', 'MANAGER', 'COACH', 'PARENT', 'PLAYER'];

function userWhere(q: UserQuery): Prisma.UserWhereInput {
  const search = text(q.search);
  const and: Prisma.UserWhereInput[] = [];
  if (search) {
    and.push({ OR: [
      { email: { contains: search, mode: 'insensitive' } },
      { firstName: { contains: search, mode: 'insensitive' } },
      { lastName: { contains: search, mode: 'insensitive' } },
    ] });
  }
  if (q.status === 'active') and.push({ isActive: true });
  if (q.status === 'suspended') and.push({ isActive: false });
  const role = text(q.accountRole, 32);
  if (role && ACCOUNT_ROLES.includes(role)) and.push({ role: role as Prisma.UserWhereInput['role'] });
  const clubId = text(q.clubId, 64);
  if (clubId) and.push({ memberships: { some: { clubId } } });
  if (q.kind === 'presidents') and.push({ memberships: { some: { role: 'CLUB_OWNER', isActive: true } } });
  if (q.kind === 'platform') and.push({ platformAdmin: { isNot: null } });
  if (q.kind === 'no-club') and.push({ memberships: { none: { isActive: true } } });
  return and.length ? { AND: and } : {};
}

function userOrder(sort: unknown, dir: unknown): Prisma.UserOrderByWithRelationInput[] {
  const d: Prisma.SortOrder = dir === 'asc' ? 'asc' : 'desc';
  switch (sort as UserSort) {
    case 'lastLogin': return [{ lastLoginAt: { sort: d, nulls: 'last' } }, { id: 'asc' }];
    case 'name': return [{ lastName: d }, { firstName: d }, { id: 'asc' }];
    case 'email': return [{ email: d }];
    default: return [{ createdAt: d }, { id: 'asc' }];
  }
}

/** One page of the directory, with the total the filters match. */
export async function listUsers(actor: PeopleActor, q: UserQuery) {
  await ownerRead(actor);
  const where = userWhere(q);
  const p = paging(q);
  const now = new Date();
  const [total, rows] = await Promise.all([
    prisma.user.count({ where }),
    prisma.user.findMany({
      where,
      orderBy: userOrder(q.sort, q.dir),
      skip: p.skip,
      take: p.pageSize,
      select: {
        id: true, email: true, firstName: true, lastName: true, role: true, isActive: true,
        lastLoginAt: true, createdAt: true,
        platformAdmin: { select: { role: true, isActive: true } },
        memberships: {
          orderBy: [{ isActive: 'desc' }, { createdAt: 'asc' }],
          take: 6,
          select: { clubId: true, role: true, isActive: true, status: true, club: { select: { name: true } } },
        },
        _count: { select: { memberships: true, refreshTokens: { where: { expiresAt: { gt: now } } } } },
      },
    }),
  ]);
  return {
    total, page: p.page, pageSize: p.pageSize,
    rows: rows.map((u) => ({
      id: u.id,
      name: `${u.firstName} ${u.lastName}`.trim(),
      email: u.email,
      accountRole: String(u.role),
      status: u.isActive ? 'ACTIVE' : 'SUSPENDED',
      lastLoginAt: u.lastLoginAt,
      createdAt: u.createdAt,
      platformRole: u.platformAdmin ? String(u.platformAdmin.role) : null,
      platformRoleActive: u.platformAdmin?.isActive ?? null,
      isOwner: String(u.role) === 'SUPER_ADMIN' || (u.platformAdmin?.isActive === true && String(u.platformAdmin.role) === 'PLATFORM_OWNER'),
      clubs: u.memberships.map((m) => ({ clubId: m.clubId, clubName: m.club?.name ?? null, role: String(m.role), active: m.isActive, status: String(m.status) })),
      clubCount: u._count.memberships,
      activeSessions: u._count.refreshTokens,
    })),
  };
}

/** Everything the Owner needs to decide about one account, and nothing secret. */
export async function userDetail(actor: PeopleActor, userId: string) {
  await ownerRead(actor);
  const now = new Date();
  const u = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      id: true, email: true, firstName: true, lastName: true, role: true, isActive: true, locale: true,
      lastLoginAt: true, createdAt: true, updatedAt: true,
      platformAdmin: { select: { id: true, role: true, isActive: true, createdAt: true, acceptedAt: true, lastSeenAt: true } },
      memberships: {
        orderBy: [{ isActive: 'desc' }, { createdAt: 'asc' }],
        select: {
          id: true, clubId: true, role: true, isActive: true, status: true, createdAt: true, updatedAt: true,
          club: { select: { name: true } }, team: { select: { name: true } },
        },
      },
      refreshTokens: {
        where: { expiresAt: { gt: now } },
        orderBy: { createdAt: 'desc' },
        take: 50,
        select: { id: true, createdAt: true, expiresAt: true, ipAddress: true, userAgent: true },
      },
    },
  });
  if (!u) throw new NotFoundError('User');
  const [membershipHistory, platformHistory] = await Promise.all([
    prisma.membershipAuditLog.findMany({
      where: { membership: { userId } },
      orderBy: { createdAt: 'desc' },
      take: 40,
      select: { id: true, action: true, clubId: true, actorUserId: true, reason: true, before: true, after: true, createdAt: true, club: { select: { name: true } } },
    }),
    prisma.platformAuditLog.findMany({
      where: { OR: [{ resourceId: userId }, { resourceId: u.platformAdmin?.id ?? '__none__' }] },
      orderBy: { createdAt: 'desc' },
      take: 40,
      select: { id: true, action: true, category: true, result: true, userId: true, message: true, metadata: true, createdAt: true },
    }),
  ]);
  const owner = String(u.role) === 'SUPER_ADMIN' || (u.platformAdmin?.isActive === true && String(u.platformAdmin.role) === 'PLATFORM_OWNER');
  const self = u.id === actor.userId;
  return {
    user: {
      id: u.id, name: `${u.firstName} ${u.lastName}`.trim(), email: u.email, accountRole: String(u.role),
      status: u.isActive ? 'ACTIVE' : 'SUSPENDED', locale: u.locale, lastLoginAt: u.lastLoginAt,
      createdAt: u.createdAt, updatedAt: u.updatedAt, isOwner: owner, isSelf: self,
    },
    platformAdmin: u.platformAdmin ? { ...u.platformAdmin, role: String(u.platformAdmin.role) } : null,
    memberships: u.memberships.map((m) => ({
      id: m.id, clubId: m.clubId, clubName: m.club?.name ?? null, teamName: m.team?.name ?? null,
      role: String(m.role), active: m.isActive, status: String(m.status), since: m.createdAt, updatedAt: m.updatedAt,
    })),
    sessions: u.refreshTokens.map(sessionView),
    history: {
      memberships: membershipHistory.map((h) => ({
        id: h.id, action: String(h.action), clubId: h.clubId, clubName: h.club?.name ?? null,
        actorUserId: h.actorUserId, reason: h.reason, change: roleChange(h.before, h.after), at: h.createdAt,
      })),
      platform: platformHistory.map((h) => ({
        id: h.id, action: h.action, category: String(h.category), result: String(h.result),
        actorUserId: h.userId, message: h.message, reason: reasonFrom(h.metadata), at: h.createdAt,
      })),
    },
    allowed: {
      suspend: u.isActive && !self && !owner,
      reactivate: !u.isActive && !self,
      recovery: u.isActive,
      endSessions: !self && !owner,
    },
    accessTokenMinutes: accessTokenMinutes(),
  };
}

function sessionView(s: { id: string; createdAt: Date; expiresAt: Date; ipAddress: string | null; userAgent: string | null }) {
  return { id: s.id, openedAt: s.createdAt, expiresAt: s.expiresAt, ipAddress: s.ipAddress, device: deviceLabel(s.userAgent), userAgent: s.userAgent };
}

/** The access token's lifetime, so a screen can say how long a revoked device keeps working. */
export function accessTokenMinutes(): number | null {
  const raw = String(config.jwt?.expiresIn ?? '');
  const m = /^(\d+)\s*([smhd]?)$/.exec(raw);
  if (!m) return null;
  const n = Number(m[1]);
  return m[2] === 's' ? Math.ceil(n / 60) : m[2] === 'h' ? n * 60 : m[2] === 'd' ? n * 1440 : m[2] === 'm' ? n : Math.ceil(n / 60);
}

/** Only the role and status of a membership snapshot: never the rest of the row. */
export function roleChange(before: unknown, after: unknown): { from: string | null; to: string | null; active: [boolean | null, boolean | null] } {
  const pick = (v: unknown, k: string) => (v && typeof v === 'object' && k in (v as object) ? (v as Record<string, unknown>)[k] : null);
  const s = (v: unknown) => (typeof v === 'string' ? v : null);
  const b = (v: unknown) => (typeof v === 'boolean' ? v : null);
  return { from: s(pick(before, 'role')), to: s(pick(after, 'role')), active: [b(pick(before, 'isActive')), b(pick(after, 'isActive'))] };
}

export function reasonFrom(metadata: unknown): string | null {
  const r = metadata && typeof metadata === 'object' ? (metadata as Record<string, unknown>).reason : null;
  return typeof r === 'string' ? r.slice(0, 500) : null;
}

async function target(userId: string) {
  const u = await prisma.user.findUnique({ where: { id: userId }, select: { id: true, email: true, isActive: true } });
  if (!u) throw new NotFoundError('User');
  return u;
}

/** Suspend an account on the whole platform. Its memberships are kept as they are. */
export async function suspendUser(actor: PeopleActor, userId: string, reasonIn: unknown) {
  const t = { type: 'User', id: userId };
  await ownerWrite(actor, 'user.suspend', 'ACCESS', t);
  const u = await target(userId);
  if (userId === actor.userId) await refuse(actor, 'user.suspend', 'ACCESS', t, 'You cannot suspend your own account');
  if (await isProtectedOwner(userId)) await refuse(actor, 'user.suspend', 'ACCESS', t, 'A Platform Owner account cannot be suspended from here');
  if (!u.isActive) throw new BadRequestError('This account is already suspended');
  const reason = reasonOf(reasonIn);
  const sessionsEnded = await endEverySession(userId, { isActive: false });
  await prisma.passwordResetToken.deleteMany({ where: { userId, usedAt: null } });
  await audit(actor, 'user.suspend', 'ACCESS', t, 'SUCCESS', { reason, before: { isActive: true }, after: { isActive: false }, sessionsEnded });
  return { status: 'SUSPENDED' as const, sessionsEnded };
}

export async function reactivateUser(actor: PeopleActor, userId: string, reasonIn: unknown) {
  const t = { type: 'User', id: userId };
  await ownerWrite(actor, 'user.reactivate', 'ACCESS', t);
  const u = await target(userId);
  if (userId === actor.userId) await refuse(actor, 'user.reactivate', 'ACCESS', t, 'You cannot change your own account status');
  if (u.isActive) throw new BadRequestError('This account is already active');
  const reason = reasonOf(reasonIn);
  await endEverySession(userId, { isActive: true });
  await audit(actor, 'user.reactivate', 'ACCESS', t, 'SUCCESS', { reason, before: { isActive: false }, after: { isActive: true } });
  return { status: 'ACTIVE' as const };
}

/**
 * Send the account the platform's own password reset email. The link goes to
 * the address on the account and only there: it is never returned to the
 * Owner, and nothing about it is audited but the fact it was sent.
 */
export async function sendRecovery(actor: PeopleActor, userId: string) {
  const t = { type: 'User', id: userId };
  await ownerWrite(actor, 'user.recovery', 'ACCESS', t);
  const u = await target(userId);
  if (!u.isActive) await refuse(actor, 'user.recovery', 'ACCESS', t, 'Reactivate the account before sending a recovery email');
  await requestPasswordReset(u.email);
  await audit(actor, 'user.recovery', 'ACCESS', t, 'SUCCESS', { sentTo: 'the account address' });
  return { sent: true };
}

/** End every session of an account now; the account stays active and can sign in again. */
export async function endSessions(actor: PeopleActor, userId: string, reasonIn: unknown) {
  const t = { type: 'User', id: userId };
  await ownerWrite(actor, 'session.end-all', 'ACCESS', t);
  await target(userId);
  if (userId === actor.userId) await refuse(actor, 'session.end-all', 'ACCESS', t, 'Sign out of your own sessions from your account menu');
  if (await isProtectedOwner(userId)) await refuse(actor, 'session.end-all', 'ACCESS', t, 'A Platform Owner account’s sessions are its own to end');
  const reason = reasonOf(reasonIn);
  const sessionsEnded = await endEverySession(userId);
  await audit(actor, 'session.end-all', 'ACCESS', t, 'SUCCESS', { reason, sessionsEnded });
  return { sessionsEnded };
}

/**
 * End one session. Its refresh row goes, so it cannot renew; the access token
 * it already holds works until it expires (accessTokenMinutes). To stop an
 * account at once, end every session.
 */
export async function endSession(actor: PeopleActor, sessionId: string) {
  const t = { type: 'Session', id: sessionId };
  await ownerWrite(actor, 'session.end', 'ACCESS', t);
  const s = await prisma.refreshToken.findUnique({ where: { id: sessionId }, select: { id: true, userId: true } });
  if (!s) throw new NotFoundError('Session');
  if (s.userId !== actor.userId && (await isProtectedOwner(s.userId))) {
    await refuse(actor, 'session.end', 'ACCESS', t, 'A Platform Owner account’s sessions are its own to end');
  }
  await prisma.refreshToken.deleteMany({ where: { id: s.id } });
  await audit(actor, 'session.end', 'ACCESS', { type: 'Session', id: s.id }, 'SUCCESS', { userId: s.userId });
  return { ended: true, accessTokenMinutes: accessTokenMinutes() };
}

/** Signed-in sessions across the platform, newest first. */
export async function listSessions(actor: PeopleActor, q: { search?: unknown; userId?: unknown; page?: unknown; pageSize?: unknown }) {
  await ownerRead(actor);
  const p = paging(q);
  const search = text(q.search);
  const userId = text(q.userId, 64);
  const where: Prisma.RefreshTokenWhereInput = {
    expiresAt: { gt: new Date() },
    ...(userId ? { userId } : {}),
    ...(search ? { user: { OR: [
      { email: { contains: search, mode: 'insensitive' } },
      { firstName: { contains: search, mode: 'insensitive' } },
      { lastName: { contains: search, mode: 'insensitive' } },
    ] } } : {}),
  };
  const [total, rows, accounts] = await Promise.all([
    prisma.refreshToken.count({ where }),
    prisma.refreshToken.findMany({
      where, orderBy: [{ createdAt: 'desc' }, { id: 'asc' }], skip: p.skip, take: p.pageSize,
      select: {
        id: true, createdAt: true, expiresAt: true, ipAddress: true, userAgent: true,
        user: { select: { id: true, email: true, firstName: true, lastName: true, isActive: true } },
      },
    }),
    prisma.refreshToken.groupBy({ by: ['userId'], where }).then((g) => g.length),
  ]);
  return {
    total, accounts, page: p.page, pageSize: p.pageSize, accessTokenMinutes: accessTokenMinutes(),
    rows: rows.map((r) => ({
      ...sessionView(r),
      user: { id: r.user.id, name: `${r.user.firstName} ${r.user.lastName}`.trim(), email: r.user.email, status: r.user.isActive ? 'ACTIVE' : 'SUSPENDED' },
      isSelf: r.user.id === actor.userId,
    })),
  };
}
