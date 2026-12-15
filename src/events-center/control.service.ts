// Events Center — the Platform Owner's Global Events Control Center.
//
// Owner only, on every call (assertPlatformOwner, the SYSTEM rule); a refused
// write is recorded. The Owner's requests already run on the platform-owner
// database path, so these reads see every club's events and entries — which is
// the point of a control center, and the reason nothing here is reachable by a
// club role.
//
// Every figure is a count of rows. A breakdown with nothing in it is an empty
// list, not zeros invented for a chart.

import type { FamEventStatus, Prisma } from '@prisma/client';
import { prisma } from '../config/database';
import { BadRequestError, ConflictError, NotFoundError } from '../utils/errors';
import { assertPlatformOwner } from '../platform/system.service';
import { auditWrite, type EventActor, notify, refuse } from './support';
import { ORGANISER_SELECT, presentEvent } from './present';
import { announce } from './manage.service';
import { currentDesign } from './design.service';
import { effectiveStatusWhere, resolveStyle } from './rules';

export async function ownerRead(actor: EventActor): Promise<void> {
  await assertPlatformOwner({ userId: actor.userId, role: actor.role ?? null, isPlatformOwner: actor.isPlatformOwner });
}

export async function ownerWrite(actor: EventActor, action: string, id: string | null): Promise<void> {
  try { await ownerRead(actor); } catch (err) { await refuse(actor, action, { id }, err as Error); }
}

const STATUSES: readonly FamEventStatus[] = ['DRAFT', 'SCHEDULED', 'REGISTRATION_OPEN', 'ACTIVE', 'COMPLETED', 'CANCELLED', 'ARCHIVED'];

export async function overview(actor: EventActor) {
  await ownerRead(actor);
  const { styles } = await currentDesign();
  const now = new Date();
  const week = new Date(now.getTime() + 7 * 86_400_000);
  // By the state a reader is shown now (effectiveStatus), as the club's Events page counts: never a stored status the
  // lifecycle worker has not yet moved.
  const byStatus = Object.fromEntries(await Promise.all(STATUSES.map(async (st) => [st, await prisma.famEvent.count({ where: effectiveStatusWhere(st, now) })] as const)));
  const [total, byScope, byCategory, regs, pending, nextWeek, clubsTaking, top, awards] = await Promise.all([
    prisma.famEvent.count(),
    prisma.famEvent.groupBy({ by: ['scope'], _count: { _all: true } }),
    prisma.famEvent.groupBy({ by: ['category'], _count: { _all: true }, _sum: { registeredCount: true, waitlistCount: true } }),
    prisma.famEventRegistration.groupBy({ by: ['status'], _count: { _all: true } }),
    prisma.famEvent.count({ where: { publication: 'PENDING' } }),
    prisma.famEvent.count({ where: { status: { notIn: ['DRAFT', 'CANCELLED', 'ARCHIVED'] }, startsAt: { gt: now, lte: week } } }),
    // One row per club, grouped by the database: bounded by the number of clubs, never by the number of entries.
    prisma.famEventRegistration.groupBy({ by: ['clubId'], where: { status: { in: ['REGISTERED', 'WAITLISTED'] } } }),
    prisma.famEvent.findMany({
      where: { status: { notIn: ['DRAFT', 'ARCHIVED'] } }, orderBy: [{ registeredCount: 'desc' }, { startsAt: 'asc' }], take: 5,
      select: { id: true, title: true, category: true, registeredCount: true, waitlistCount: true, capacity: true, startsAt: true, scope: true, accent: true },
    }),
    prisma.famEventAward.groupBy({ by: ['kind'], where: { revokedAt: null }, _count: { _all: true } }),
  ]);
  const count = <K extends string>(rows: Array<Record<K, string> & { _count: { _all: number } }>, key: K) =>
    Object.fromEntries(rows.map((r) => [r[key], r._count._all]));
  return {
    events: { total, byStatus: Object.fromEntries(Object.entries(byStatus).filter(([, n]) => n > 0)), byScope: count(byScope, 'scope') },
    entries: { byStatus: count(regs, 'status'), clubsTakingPart: clubsTaking.length },
    awards: count(awards, 'kind'),
    pendingApprovals: pending,
    startingThisWeek: nextWeek,
    byCategory: byCategory.map((c) => ({ category: c.category, events: c._count._all, registered: c._sum.registeredCount ?? 0, waitlisted: c._sum.waitlistCount ?? 0 }))
      .sort((a, b) => b.events - a.events),
    mostEntered: top.map((t) => ({ ...t, accent: resolveStyle(t.category, t.accent, null, styles).accent, startsAt: t.startsAt.toISOString() })),
    serverNow: now.toISOString(),
  };
}

export async function listAll(actor: EventActor, q: { status?: string; scope?: string; category?: string; publication?: string; q?: string; page: number; pageSize: number }) {
  await ownerRead(actor);
  const { styles } = await currentDesign();
  const now = new Date();
  const where: Prisma.FamEventWhereInput = {};
  const and: Prisma.FamEventWhereInput[] = [];
  if (q.status) and.push(effectiveStatusWhere(q.status as FamEventStatus, now));
  if (q.scope) where.scope = q.scope as Prisma.FamEventWhereInput['scope'];
  if (q.category) where.category = q.category as Prisma.FamEventWhereInput['category'];
  if (q.publication) where.publication = q.publication as Prisma.FamEventWhereInput['publication'];
  if (q.q) and.push({ OR: [{ title: { contains: q.q, mode: 'insensitive' } }, { ownerClub: { name: { contains: q.q, mode: 'insensitive' } } }] });
  if (and.length) where.AND = and;
  const [total, rows] = await Promise.all([
    prisma.famEvent.count({ where }),
    prisma.famEvent.findMany({ where, orderBy: [{ updatedAt: 'desc' }, { id: 'asc' }], skip: (q.page - 1) * q.pageSize, take: q.pageSize, include: { ownerClub: { select: ORGANISER_SELECT } } }),
  ]);
  return { total, page: q.page, pageSize: q.pageSize, rows: rows.map((r) => presentEvent(r, { now, styles, manager: true, viewerClubId: null })) };
}

export async function approvals(actor: EventActor) {
  await ownerRead(actor);
  const { styles } = await currentDesign();
  const now = new Date();
  const rows = await prisma.famEvent.findMany({
    where: { publication: 'PENDING' }, orderBy: [{ updatedAt: 'asc' }], take: 100,
    include: { ownerClub: { select: ORGANISER_SELECT } },
  });
  return { rows: rows.map((r) => presentEvent(r, { now, styles, manager: true, viewerClubId: null })) };
}

/** Approve or refuse a club event's publication outside its club. */
export async function decidePublication(actor: EventActor, id: string, decision: 'APPROVED' | 'REJECTED', note: string | null) {
  const { styles } = await currentDesign();
  await ownerWrite(actor, 'publication-decision', id);
  const ev = await prisma.famEvent.findUnique({ where: { id } });
  if (!ev) throw new NotFoundError('Event');
  if (ev.scope !== 'CLUB') throw new BadRequestError('A platform event needs no approval');
  if (ev.publication !== 'PENDING') throw new ConflictError('There is no request waiting on this event');
  await prisma.famEvent.update({
    where: { id },
    data: {
      publication: decision, publicationNote: note,
      // An approval reaches new clubs: they are told once, like a fresh publication.
      ...(decision === 'APPROVED' ? { announcedAt: null } : {}),
      version: { increment: 1 }, updatedById: actor.userId,
    },
  });
  await auditWrite(actor, 'publication-decision', { id, ownerClubId: ev.ownerClubId }, { decision, note });
  if (ev.createdById && ev.ownerClubId) {
    await notify([{ clubId: ev.ownerClubId, userId: ev.createdById }], 'EVENT_UPDATED',
      decision === 'APPROVED' ? `Approved for publication: ${ev.title}` : `Not approved for publication: ${ev.title}`,
      note, { eventId: id, link: 'events' });
  }
  if (decision === 'APPROVED' && ev.publishedAt && ev.publishedAt.getTime() <= Date.now()) {
    setImmediate(() => { announce(id).catch(() => undefined); });
  }
  const fresh = await prisma.famEvent.findUniqueOrThrow({ where: { id }, include: { ownerClub: { select: ORGANISER_SELECT } } });
  return presentEvent(fresh, { now: new Date(), styles, manager: true, viewerClubId: null });
}

/** What the Owner may target: clubs by name, the countries clubs are in, and one club's teams. */
export async function targets(actor: EventActor, q: string | undefined) {
  await ownerRead(actor);
  const [clubs, countries] = await Promise.all([
    prisma.club.findMany({
      where: q ? { name: { contains: q, mode: 'insensitive' } } : {}, orderBy: { name: 'asc' }, take: 50,
      select: { id: true, name: true, country: true, crestUrl: true, emblem: true },
    }),
    prisma.club.groupBy({ by: ['country'], _count: { _all: true }, orderBy: { country: 'asc' } }),
  ]);
  return {
    clubs: clubs.map((c) => ({ id: c.id, name: c.name, country: c.country, crestUrl: c.crestUrl ?? c.emblem ?? null })),
    countries: countries.map((c) => ({ country: c.country, clubs: c._count._all })),
  };
}

export async function teamsOf(actor: EventActor, clubIds: string[]) {
  await ownerRead(actor);
  if (!clubIds.length) return { teams: [] };
  const teams = await prisma.team.findMany({
    where: { clubId: { in: clubIds.slice(0, 50) }, isActive: true }, orderBy: [{ clubId: 'asc' }, { name: 'asc' }], take: 500,
    select: { id: true, name: true, kind: true, clubId: true, club: { select: { name: true } } },
  });
  return { teams: teams.map((t) => ({ id: t.id, name: t.name, kind: t.kind, clubId: t.clubId, clubName: t.club.name })) };
}
