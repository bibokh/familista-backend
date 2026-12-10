// People & Access — what every Owner operation in this center shares.
//
// Each operation starts with `ownerOnly`, which is the Platform Owner check
// that every SYSTEM service makes, plus one thing: a refused write is recorded
// as a REJECTED row in the platform audit, so "who tried what" is in the same
// trail as "who did what". Reads are refused without a row (a read changes
// nothing and would let any account fill the log).

import type { PlatformAuditCategory } from '@prisma/client';
import { prisma } from '../../config/database';
import { BadRequestError, ForbiddenError } from '../../utils/errors';
import { writePlatformAudit } from '../../middleware/admin-rbac.middleware';
import { forgetIdentity } from '../../middleware/auth.middleware';
import { assertPlatformOwner } from '../system.service';

export interface PeopleActor {
  userId: string;
  clubId: string | null;
  role?: string;
  ipAddress?: string | null;
  userAgent?: string | null;
}

export interface Target { type: string; id: string | null; clubId?: string | null }

async function adminIdOf(userId: string): Promise<string | null> {
  const row = await prisma.platformAdmin.findUnique({ where: { userId }, select: { id: true } }).catch(() => null);
  return row?.id ?? null;
}

export async function audit(
  actor: PeopleActor, action: string, category: PlatformAuditCategory, target: Target,
  result: 'SUCCESS' | 'REJECTED', metadata?: Record<string, unknown>, message?: string,
): Promise<void> {
  // The audit's club column is a foreign key: a refusal aimed at a club that
  // does not exist keeps the id in its metadata instead, so the refusal is
  // still recorded rather than lost to a constraint.
  const clubExists = target.clubId ? (await prisma.club.count({ where: { id: target.clubId } })) > 0 : false;
  await writePlatformAudit({
    adminId: await adminIdOf(actor.userId),
    userId: actor.userId || null,
    clubId: clubExists ? target.clubId ?? null : null,
    action: `people-access.${action}`,
    category,
    resourceType: target.type,
    resourceId: target.id,
    metadata: target.clubId && !clubExists ? { ...(metadata ?? {}), clubId: target.clubId } : metadata ?? null,
    ipAddress: actor.ipAddress ?? null,
    userAgent: actor.userAgent ? String(actor.userAgent).slice(0, 300) : null,
    result,
    message: message ?? null,
  });
}

/** The Owner check for a read. */
export async function ownerRead(actor: PeopleActor): Promise<void> {
  await assertPlatformOwner(actor);
}

/** The Owner check for a write: a refusal is audited, then raised unchanged. */
export async function ownerWrite(actor: PeopleActor, action: string, category: PlatformAuditCategory, target: Target): Promise<void> {
  try {
    await assertPlatformOwner(actor);
  } catch (err) {
    await audit(actor, action, category, target, 'REJECTED', undefined, 'Not the Platform Owner');
    throw err;
  }
}

/** Refuse a write the Owner is allowed to attempt but which a protection forbids — audited. */
export async function refuse(
  actor: PeopleActor, action: string, category: PlatformAuditCategory, target: Target, message: string,
): Promise<never> {
  await audit(actor, action, category, target, 'REJECTED', undefined, message);
  throw new ForbiddenError(message);
}

/** The platform's highest authority: the account role, or an active Owner assignment. */
export async function isProtectedOwner(userId: string): Promise<boolean> {
  const u = await prisma.user.findUnique({
    where: { id: userId },
    select: { role: true, platformAdmin: { select: { role: true, isActive: true } } },
  });
  if (!u) return false;
  return String(u.role) === 'SUPER_ADMIN' || (u.platformAdmin?.isActive === true && String(u.platformAdmin.role) === 'PLATFORM_OWNER');
}

/**
 * End every session of an account now. The access token in flight carries the
 * old token version and is refused on its next request; the refresh rows are
 * gone, so nothing can mint a new one. Their password is untouched.
 */
export async function endEverySession(userId: string, extra: { isActive?: boolean } = {}): Promise<number> {
  const ended = await prisma.$transaction(async (tx) => {
    await tx.user.update({
      where: { id: userId },
      data: { tokenVersion: { increment: 1 }, ...(extra.isActive === undefined ? {} : { isActive: extra.isActive }) },
    });
    const gone = await tx.refreshToken.deleteMany({ where: { userId } });
    return gone.count;
  });
  forgetIdentity(userId);
  return ended;
}

export interface Paging { page: number; pageSize: number; skip: number }

export function paging(q: { page?: unknown; pageSize?: unknown }, max = 100, def = 25): Paging {
  const page = Math.max(1, Math.min(10_000, Math.floor(Number(q.page) || 1)));
  const pageSize = Math.max(1, Math.min(max, Math.floor(Number(q.pageSize) || def)));
  return { page, pageSize, skip: (page - 1) * pageSize };
}

export function text(v: unknown, max = 120): string {
  return typeof v === 'string' ? v.trim().slice(0, max) : '';
}

export function reasonOf(v: unknown): string {
  const r = text(v, 500);
  if (r.length < 3) throw new BadRequestError('Give a reason (at least 3 characters)');
  return r;
}

/**
 * A short device description read from the browser's own User-Agent string.
 * Derived, not guessed: an unrecognised string gives null, which the screen
 * shows as "—".
 */
export function deviceLabel(ua: string | null | undefined): string | null {
  if (!ua) return null;
  const browser = /Edg\//.test(ua) ? 'Edge' : /OPR\//.test(ua) ? 'Opera' : /Firefox\//.test(ua) ? 'Firefox'
    : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : null;
  const os = /iPhone|iPad|iPod/.test(ua) ? 'iOS' : /Android/.test(ua) ? 'Android' : /Windows/.test(ua) ? 'Windows'
    : /Mac OS X|Macintosh/.test(ua) ? 'macOS' : /Linux/.test(ua) ? 'Linux' : null;
  if (!browser && !os) return null;
  return [browser, os].filter(Boolean).join(' · ');
}
