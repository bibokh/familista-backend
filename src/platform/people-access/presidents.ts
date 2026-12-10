// People & Access — club presidents across the platform.
//
// The presidency is the Platform Owner's to give and to change (#199). This
// file adds no second way of doing either: every change goes through the
// membership and invitation services, which hold the rules — Owner only, the
// last-president rule, the audit row — so the Owner acts here exactly as the
// club screens would let them, only across every club.
//
// A club's lifecycle (deactivate, archive, delete) stays in Owner › Clubs and is
// not reachable from here.

import { MembershipRole, type Prisma } from '@prisma/client';
import { prisma } from '../../config/database';
import { BadRequestError, NotFoundError } from '../../utils/errors';
import { runInClubContext } from '../../security/db-context';
import * as members from '../../services/membership.service';
import * as invites from '../../identity/invitation.service';
import { PeopleActor, audit, ownerRead, ownerWrite, refuse, paging, text, reasonOf } from './shared';
import { roleChange } from './users';

const OWNER = MembershipRole.CLUB_OWNER;

function inClub<T>(actor: PeopleActor, clubId: string, fn: (a: members.MembershipActor) => Promise<T>): Promise<T> {
  const a: members.MembershipActor = { userId: actor.userId, clubId, role: actor.role, ipAddress: actor.ipAddress, userAgent: actor.userAgent };
  return runInClubContext(clubId, actor.userId, () => fn(a));
}

/** Clubs and who leads them, one page at a time. */
export async function listPresidents(actor: PeopleActor, q: { search?: unknown; state?: unknown; page?: unknown; pageSize?: unknown }) {
  await ownerRead(actor);
  const p = paging(q, 50, 20);
  const search = text(q.search);
  const seated = { role: OWNER, isActive: true, status: 'ACTIVE' as const };
  const where: Prisma.ClubWhereInput = {
    ...(search ? { name: { contains: search, mode: 'insensitive' } } : {}),
    ...(q.state === 'vacant' ? { memberships: { none: seated } } : {}),
    ...(q.state === 'seated' ? { memberships: { some: seated } } : {}),
    ...(q.state === 'pending' ? { invitations: { some: { role: OWNER, status: 'PENDING' } } } : {}),
  };
  const [total, vacant, pending, clubs] = await Promise.all([
    prisma.club.count({ where }),
    prisma.club.count({ where: { memberships: { none: seated } } }),
    prisma.club.count({ where: { invitations: { some: { role: OWNER, status: 'PENDING' } } } }),
    prisma.club.findMany({
      where, orderBy: [{ name: 'asc' }, { id: 'asc' }], skip: p.skip, take: p.pageSize,
      select: { id: true, name: true, lifecycle: true },
    }),
  ]);
  const ids = clubs.map((c) => c.id);
  const [seats, invitations] = await Promise.all([
    prisma.membership.findMany({
      where: { clubId: { in: ids }, role: OWNER, isActive: true },
      orderBy: { createdAt: 'asc' },
      select: { id: true, clubId: true, status: true, createdAt: true, user: { select: { id: true, firstName: true, lastName: true, email: true, isActive: true } } },
    }),
    prisma.clubInvitation.findMany({
      where: { clubId: { in: ids }, role: OWNER, status: 'PENDING' },
      orderBy: { createdAt: 'desc' },
      select: { id: true, clubId: true, email: true, createdAt: true, expiresAt: true },
    }),
  ]);
  const now = Date.now();
  return {
    total, page: p.page, pageSize: p.pageSize,
    counts: { vacant, pending },
    rows: clubs.map((c) => {
      const presidents = seats.filter((s) => s.clubId === c.id).map((s) => ({
        membershipId: s.id, userId: s.user.id, name: `${s.user.firstName} ${s.user.lastName}`.trim(), email: s.user.email,
        status: String(s.status), accountActive: s.user.isActive, since: s.createdAt,
      }));
      const pendingInvites = invitations.filter((i) => i.clubId === c.id).map((i) => ({
        id: i.id, email: i.email, sentAt: i.createdAt, expiresAt: i.expiresAt, expired: i.expiresAt.getTime() < now,
      }));
      const active = presidents.filter((x) => x.status === 'ACTIVE' && x.accountActive).length;
      return {
        clubId: c.id, clubName: c.name, lifecycle: String(c.lifecycle),
        state: active > 0 ? 'SEATED' : pendingInvites.length ? 'PENDING' : 'VACANT',
        presidents, invitations: pendingInvites,
      };
    }),
  };
}

/** Every presidential appointment, invitation and change, newest first. */
export async function presidentHistory(actor: PeopleActor, q: { clubId?: unknown; page?: unknown; pageSize?: unknown }) {
  await ownerRead(actor);
  const p = paging(q, 100, 25);
  const clubId = text(q.clubId, 64);
  const where: Prisma.MembershipAuditLogWhereInput = {
    ...(clubId ? { clubId } : {}),
    OR: [{ before: { path: ['role'], equals: OWNER } }, { after: { path: ['role'], equals: OWNER } }],
  };
  const [total, rows] = await Promise.all([
    prisma.membershipAuditLog.count({ where }),
    prisma.membershipAuditLog.findMany({
      where, orderBy: [{ createdAt: 'desc' }, { id: 'asc' }], skip: p.skip, take: p.pageSize,
      select: {
        id: true, action: true, clubId: true, reason: true, before: true, after: true, createdAt: true,
        club: { select: { name: true } },
        actor: { select: { id: true, firstName: true, lastName: true } },
        membership: { select: { user: { select: { id: true, firstName: true, lastName: true } } } },
      },
    }),
  ]);
  return {
    total, page: p.page, pageSize: p.pageSize,
    rows: rows.map((r) => ({
      id: r.id, action: String(r.action), clubId: r.clubId, clubName: r.club?.name ?? null, at: r.createdAt,
      actor: r.actor ? { id: r.actor.id, name: `${r.actor.firstName} ${r.actor.lastName}`.trim() } : null,
      subject: r.membership?.user ? { id: r.membership.user.id, name: `${r.membership.user.firstName} ${r.membership.user.lastName}`.trim() } : null,
      invitedEmail: emailFrom(r.after),
      change: roleChange(r.before, r.after), reason: r.reason,
    })),
  };
}

function emailFrom(after: unknown): string | null {
  const e = after && typeof after === 'object' ? (after as Record<string, unknown>).email : null;
  return typeof e === 'string' ? e : null;
}

async function clubOf(clubId: string) {
  const c = await prisma.club.findUnique({ where: { id: clubId }, select: { id: true, name: true } });
  if (!c) throw new NotFoundError('Club');
  return c;
}

/** Make an existing account a president of the club, beside any president it already has. */
export async function appointPresident(actor: PeopleActor, clubId: string, body: { userId?: unknown; reason?: unknown }) {
  const t = { type: 'Club', id: clubId, clubId };
  await ownerWrite(actor, 'president.appoint', 'CLUB_MANAGEMENT', t);
  await clubOf(clubId);
  const userId = text(body.userId, 64);
  if (!userId) throw new BadRequestError('Choose the account to appoint');
  const reason = reasonOf(body.reason);
  const m = await inClub(actor, clubId, (a) => members.grantMembership(a, { userId, role: OWNER }));
  await audit(actor, 'president.appoint', 'CLUB_MANAGEMENT', t, 'SUCCESS', { reason, userId, membershipId: m.id });
  return { membershipId: m.id };
}

/**
 * Replace a sitting president without the club ever having none: the
 * successor is appointed first, and only then does the predecessor step down
 * (to club administrator, or out of the club). If the second step fails, the
 * club has two presidents — a safe state — and the answer says so.
 */
export async function replacePresident(
  actor: PeopleActor, clubId: string,
  body: { fromMembershipId?: unknown; toUserId?: unknown; outgoing?: unknown; reason?: unknown },
) {
  const t = { type: 'Club', id: clubId, clubId };
  await ownerWrite(actor, 'president.replace', 'CLUB_MANAGEMENT', t);
  await clubOf(clubId);
  const fromId = text(body.fromMembershipId, 64);
  const toUserId = text(body.toUserId, 64);
  const outgoing = body.outgoing === 'REMOVE' ? 'REMOVE' : 'CLUB_ADMIN';
  const reason = reasonOf(body.reason);
  const from = await prisma.membership.findUnique({ where: { id: fromId }, select: { id: true, clubId: true, role: true, isActive: true, userId: true } });
  if (!from || from.clubId !== clubId || from.role !== OWNER || !from.isActive) throw new NotFoundError('Sitting president');
  if (!toUserId) throw new BadRequestError('Choose the successor');
  if (from.userId === toUserId) await refuse(actor, 'president.replace', 'CLUB_MANAGEMENT', t, 'The successor must be a different account');

  const appointed = await inClub(actor, clubId, (a) => members.grantMembership(a, { userId: toUserId, role: OWNER }));
  let stepDown: 'DONE' | 'FAILED' = 'DONE';
  let stepDownError: string | null = null;
  try {
    await inClub(actor, clubId, async (a) => {
      if (outgoing === 'REMOVE') await members.revokeMembership(a, from.id, reason);
      else await members.changeRole(a, from.id, { role: MembershipRole.CLUB_ADMIN });
    });
  } catch (err) {
    stepDown = 'FAILED';
    stepDownError = err instanceof Error ? err.message : 'The predecessor could not step down';
  }
  await audit(actor, 'president.replace', 'CLUB_MANAGEMENT', t, 'SUCCESS', {
    reason, fromMembershipId: from.id, successorMembershipId: appointed.id, outgoing, stepDown,
  });
  return { successorMembershipId: appointed.id, stepDown, stepDownError };
}

/**
 * Invite a successor by email to a club that has a president. (A club with no
 * president is invited from Owner › Clubs, whose controls this does not copy.)
 * The link is returned only when the email did not carry it.
 */
export async function inviteSuccessor(actor: PeopleActor, clubId: string, body: { email?: unknown; reason?: unknown }) {
  const t = { type: 'Club', id: clubId, clubId };
  await ownerWrite(actor, 'president.invite', 'CLUB_MANAGEMENT', t);
  await clubOf(clubId);
  const email = text(body.email, 254).toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new BadRequestError('Enter a valid email address');
  const reason = reasonOf(body.reason);
  const seated = await prisma.membership.count({ where: { clubId, role: OWNER, isActive: true, status: 'ACTIVE' } });
  if (seated === 0) throw new BadRequestError('This club has no president: invite one from Owner › Clubs');
  const out = await inClub(actor, clubId, (a) => invites.createInvitation(a, { email, role: OWNER }));
  await audit(actor, 'president.invite', 'CLUB_MANAGEMENT', t, 'SUCCESS', { reason, invitationId: out.invitation.id, delivered: out.delivery.state });
  return { invitationId: out.invitation.id, delivery: out.delivery.state, link: out.delivery.state === 'SENT' ? null : out.token };
}

async function presidentialInvitation(id: string) {
  const row = await prisma.clubInvitation.findUnique({ where: { id }, select: { id: true, clubId: true, role: true, status: true } });
  if (!row || row.role !== OWNER) throw new NotFoundError('Presidential invitation');
  return row;
}

export async function resendPresidentialInvitation(actor: PeopleActor, invitationId: string) {
  const t = { type: 'ClubInvitation', id: invitationId };
  await ownerWrite(actor, 'president.invite-resend', 'CLUB_MANAGEMENT', t);
  const inv = await presidentialInvitation(invitationId);
  const out = await inClub(actor, inv.clubId, (a) => invites.resendInvitation(a, inv.id));
  const delivery = out.delivery.state;
  const token = out.token;
  await audit(actor, 'president.invite-resend', 'CLUB_MANAGEMENT', { ...t, clubId: inv.clubId }, 'SUCCESS', { delivered: delivery });
  return { delivery, link: delivery === 'SENT' ? null : token };
}

export async function revokePresidentialInvitation(actor: PeopleActor, invitationId: string, reasonIn: unknown) {
  const t = { type: 'ClubInvitation', id: invitationId };
  await ownerWrite(actor, 'president.invite-revoke', 'CLUB_MANAGEMENT', t);
  const inv = await presidentialInvitation(invitationId);
  const reason = reasonOf(reasonIn);
  await inClub(actor, inv.clubId, (a) => invites.revokeInvitation(a, inv.id, reason));
  await audit(actor, 'president.invite-revoke', 'CLUB_MANAGEMENT', { ...t, clubId: inv.clubId }, 'SUCCESS', { reason });
  return { revoked: true };
}
