// Events Center — what a club reads.
//
// Every query starts from `visibleWhere`, the same rule `rules.visibleToClub`
// states for one event, written as a database filter so a page of 12 events
// out of thousands is one indexed query plus one count. The database's own
// policy on FamEvent (20261214100000_events_center) refuses drafts, scheduled
// publications and other clubs' internal events underneath it.
//
// Entries, results and certificates are the club's own rows (RLS by club). The
// one cross-club read is a leaderboard, taken on a named path and projected:
// another club's team and club names are public shells; another club's player
// is shown as "First L." and never by full name.

import type { FamEventCategory, Prisma } from '@prisma/client';
import { prisma } from '../config/database';
import { ForbiddenError, NotFoundError } from '../utils/errors';
import { runAsSystem } from '../security/db-context';
import { type ClubLens, isExternal, resolveStyle, visibleToClub } from './rules';
import { currentDesign } from './design.service';
import { authorityOf, canManage, type EventActor, lensOf, requireClub } from './support';
import { entrantName, ORGANISER_SELECT, presentEvent } from './present';
import type { ListQuery } from './schemas';

/** Published events this club may see, as a Prisma filter. */
export function visibleWhere(lens: ClubLens, now: Date): Prisma.FamEventWhereInput {
  const targeted: Prisma.FamEventWhereInput[] = [
    { visibility: 'PUBLIC' },
    { visibility: 'TARGETED', targetClubIds: { has: lens.clubId } },
  ];
  if (lens.country) targeted.push({ visibility: 'TARGETED', targetCountries: { has: lens.country } });
  if (lens.teamIds.length) targeted.push({ visibility: 'TARGETED', targetTeamIds: { hasSome: lens.teamIds } });
  return {
    status: { not: 'DRAFT' },
    publishedAt: { not: null, lte: now },
    OR: [
      { ownerClubId: lens.clubId },
      { scope: 'PLATFORM', OR: targeted },
      { scope: 'CLUB', publication: 'APPROVED', visibility: { not: 'CLUB_INTERNAL' }, OR: targeted },
    ],
  };
}

type Tab = ListQuery['tab'];

export function tabWhere(tab: Tab, clubId: string, now: Date): Prisma.FamEventWhereInput {
  switch (tab) {
    case 'live': return { status: { notIn: ['CANCELLED', 'ARCHIVED', 'COMPLETED'] }, startsAt: { lte: now }, endsAt: { gt: now } };
    case 'upcoming': return { status: { notIn: ['CANCELLED', 'ARCHIVED', 'COMPLETED'] }, startsAt: { gt: now } };
    case 'completed': return { status: { notIn: ['CANCELLED', 'ARCHIVED'] }, OR: [{ status: 'COMPLETED' }, { endsAt: { lte: now } }] };
    // Familista's own events, for every club they reach: the "Global events" filter.
    case 'global': return { scope: 'PLATFORM', status: { notIn: ['ARCHIVED', 'COMPLETED'] }, endsAt: { gt: now } };
    case 'club': return { ownerClubId: clubId, status: { not: 'ARCHIVED' } };
    case 'archive': return { status: 'ARCHIVED' };
    // Everything that is current or still to come, cancelled ones included so the change is seen.
    default: return { status: { notIn: ['ARCHIVED', 'COMPLETED'] }, endsAt: { gt: now } };
  }
}

function orderFor(tab: Tab): Prisma.FamEventOrderByWithRelationInput[] {
  return tab === 'completed' || tab === 'archive' ? [{ endsAt: 'desc' }, { id: 'asc' }] : [{ startsAt: 'asc' }, { id: 'asc' }];
}

function searchWhere(q: string | undefined): Prisma.FamEventWhereInput {
  if (!q) return {};
  return { OR: [{ title: { contains: q, mode: 'insensitive' } }, { subtitle: { contains: q, mode: 'insensitive' } }, { location: { contains: q, mode: 'insensitive' } }] };
}

async function managerFlags(actor: EventActor, rows: Array<{ scope: 'PLATFORM' | 'CLUB'; ownerClubId: string | null }>): Promise<boolean[]> {
  return Promise.all(rows.map((r) => canManage(actor, r)));
}

/** One page of the catalogue, and the size of every tab for the chips (page one only). */
export async function listEvents(actor: EventActor, q: ListQuery) {
  const { styles } = await currentDesign();
  const clubId = await requireClub(actor);
  const now = new Date();
  const lens = await lensOf(clubId);
  const base = visibleWhere(lens, now);
  // The club's organisers see every event of their own club under "Club events", drafts and scheduled ones
  // included, so an event they have just created is where they look for it. Members see only what is published.
  // The database policy already lets a club read its own rows; this is the service deciding who is shown them.
  const organiser = (await authorityOf(actor)).clubAdmin;
  const narrowFor = (t: Tab): Prisma.FamEventWhereInput[] => {
    const out: Prisma.FamEventWhereInput[] = [t === 'club' && organiser ? { ownerClubId: clubId } : base, searchWhere(q.q)];
    if (q.category) out.push({ category: q.category as FamEventCategory });
    return out;
  };
  const where: Prisma.FamEventWhereInput = { AND: [...narrowFor(q.tab), tabWhere(q.tab, clubId, now)] };
  const [total, rows] = await Promise.all([
    prisma.famEvent.count({ where }),
    prisma.famEvent.findMany({
      where, orderBy: orderFor(q.tab), skip: (q.page - 1) * q.pageSize, take: q.pageSize,
      include: { ownerClub: { select: ORGANISER_SELECT } },
    }),
  ]);
  let counts: Record<string, number> | null = null;
  if (q.page === 1) {
    const tabs: Tab[] = ['all', 'global', 'live', 'upcoming', 'completed', 'club', 'archive'];
    const n = await Promise.all(tabs.map((t) => prisma.famEvent.count({ where: { AND: [...narrowFor(t), tabWhere(t, clubId, now)] } })));
    counts = Object.fromEntries(tabs.map((t, i) => [t, n[i]]));
  }
  const flags = await managerFlags(actor, rows);
  return {
    rows: rows.map((r, i) => presentEvent(r, { now, styles, manager: flags[i], viewerClubId: clubId })),
    total, page: q.page, pageSize: q.pageSize, counts, serverNow: now.toISOString(),
  };
}

/** The events overlapping a range, for the calendar: only what a day cell needs. */
export async function calendar(actor: EventActor, from: Date, to: Date) {
  const { styles } = await currentDesign();
  const clubId = await requireClub(actor);
  const now = new Date();
  const lens = await lensOf(clubId);
  const rows = await prisma.famEvent.findMany({
    where: { AND: [visibleWhere(lens, now), { status: { not: 'ARCHIVED' } }, { startsAt: { lt: to } }, { endsAt: { gt: from } }] },
    orderBy: [{ startsAt: 'asc' }], take: 500,
    select: { id: true, title: true, category: true, accent: true, startsAt: true, endsAt: true, status: true, publishedAt: true, registrationOpensAt: true, registrationClosesAt: true },
  });
  return {
    from: from.toISOString(), to: to.toISOString(), serverNow: now.toISOString(),
    events: rows.map((r) => ({ id: r.id, title: r.title, category: r.category, accent: resolveStyle(r.category, r.accent, null, styles).accent, startsAt: r.startsAt.toISOString(), endsAt: r.endsAt.toISOString(), status: r.status === 'CANCELLED' ? 'CANCELLED' : null })),
  };
}

/** The next events this club may see, soonest first. */
export async function upcoming(actor: EventActor, limit: number) {
  const { styles } = await currentDesign();
  const clubId = await requireClub(actor);
  const now = new Date();
  const lens = await lensOf(clubId);
  const rows = await prisma.famEvent.findMany({
    where: { AND: [visibleWhere(lens, now), { status: { notIn: ['CANCELLED', 'ARCHIVED', 'COMPLETED'] } }, { startsAt: { gt: now } }] },
    orderBy: [{ startsAt: 'asc' }, { id: 'asc' }], take: Math.max(1, Math.min(10, limit)),
    include: { ownerClub: { select: ORGANISER_SELECT } },
  });
  return { rows: rows.map((r) => presentEvent(r, { now, styles, manager: false, viewerClubId: clubId })), serverNow: now.toISOString() };
}

/** Load one event the caller may see (or organise). A refusal is "no such event". */
export async function loadVisible(actor: EventActor, id: string) {
  const clubId = await requireClub(actor);
  const now = new Date();
  const ev = await prisma.famEvent.findUnique({ where: { id }, include: { ownerClub: { select: ORGANISER_SELECT } } });
  if (!ev) throw new NotFoundError('Event');
  const manager = await canManage(actor, ev);
  if (!manager && !visibleToClub(ev, await lensOf(clubId), now)) throw new NotFoundError('Event');
  return { ev, manager, clubId, now };
}

/** One event, with this club's own entries in it. */
export async function eventDetail(actor: EventActor, id: string) {
  const { styles } = await currentDesign();
  const { ev, manager, clubId, now } = await loadVisible(actor, id);
  const a = await authorityOf(actor);
  const entries = a.staff
    ? await prisma.famEventRegistration.findMany({
      where: { eventId: ev.id, clubId },
      orderBy: { createdAt: 'asc' }, take: 200,
      include: {
        team: { select: { id: true, name: true, kind: true } },
        player: { select: { id: true, firstName: true, lastName: true } },
        result: { select: { rank: true, score: true, scoreUnit: true } },
        awards: { where: { revokedAt: null }, select: { id: true, kind: true, title: true, serial: true } },
      },
    })
    : [];
  return {
    event: presentEvent(ev, { now, styles, manager, viewerClubId: clubId }),
    entries: entries.map((r) => ({
      id: r.id, status: r.status, participantType: r.participantType,
      name: r.participantType === 'CLUB' ? null : entrantName(r),
      teamId: r.teamId, playerId: r.playerId, createdAt: r.createdAt.toISOString(),
      result: r.result, awards: r.awards,
    })),
    viewer: { staff: a.staff, clubAdmin: a.clubAdmin, canEnter: a.clubAdmin || a.clubWideManage || a.managedTeamIds.length > 0 },
  };
}

/** The standings: every recorded result, ranked, projected for a reader in another club. */
export async function leaderboard(actor: EventActor, id: string) {
  const { ev, manager, clubId } = await loadVisible(actor, id);
  const a = await authorityOf(actor);
  const read = () => prisma.famEventResult.findMany({
    where: { eventId: ev.id, registration: { status: 'REGISTERED' } },
    orderBy: [{ rank: { sort: 'asc', nulls: 'last' } }, { score: { sort: 'desc', nulls: 'last' } }, { createdAt: 'asc' }],
    take: 200,
    include: {
      registration: {
        select: {
          participantType: true, clubId: true,
          club: { select: { id: true, name: true, crestUrl: true, emblem: true } },
          team: { select: { name: true } },
          player: { select: { firstName: true, lastName: true } },
        },
      },
    },
  });
  // Results of other clubs are read on the named path; a club-internal event never leaves its club.
  // Awaited inside the system context: a Prisma query is lazy and would otherwise run after it has closed.
  const rows = isExternal(ev) ? await runAsSystem('events-standings', async () => await read()) : await read();
  const seeNames = (rowClub: string) => (rowClub === clubId && a.staff) || (manager && a.owner);
  return {
    eventId: ev.id,
    rows: rows.map((r, i) => {
      const g = r.registration;
      const name = entrantName(g, seeNames(g.clubId));
      return {
        position: r.rank ?? null, order: i + 1, name, participantType: g.participantType,
        club: { id: g.club.id, name: g.club.name, crestUrl: g.club.crestUrl ?? g.club.emblem ?? null },
        ownClub: g.clubId === clubId,
        score: r.score, scoreUnit: r.scoreUnit,
      };
    }),
  };
}

function requireStaff(a: { staff: boolean }) {
  if (!a.staff) throw new ForbiddenError('Your club\'s entries are for its staff');
}

/** This club's participation history: every entry, its event, its result and its awards. */
export async function history(actor: EventActor, page: number, pageSize: number) {
  const { styles } = await currentDesign();
  const clubId = await requireClub(actor);
  requireStaff(await authorityOf(actor));
  const where = { clubId };
  const [total, rows] = await Promise.all([
    prisma.famEventRegistration.count({ where }),
    prisma.famEventRegistration.findMany({
      where, orderBy: { createdAt: 'desc' }, skip: (page - 1) * pageSize, take: pageSize,
      include: {
        event: { select: { id: true, title: true, category: true, startsAt: true, endsAt: true, status: true, accent: true, publishedAt: true, registrationOpensAt: true, registrationClosesAt: true } },
        team: { select: { name: true } },
        player: { select: { firstName: true, lastName: true } },
        result: { select: { rank: true, score: true, scoreUnit: true } },
        _count: { select: { awards: true } },
      },
    }),
  ]);
  const byStatus = await prisma.famEventRegistration.groupBy({ by: ['status'], where, _count: { _all: true } });
  return {
    total, page, pageSize,
    summary: Object.fromEntries(byStatus.map((s) => [s.status, s._count._all])),
    rows: rows.map((r) => ({
      id: r.id, status: r.status, participantType: r.participantType,
      name: r.participantType === 'CLUB' ? null : entrantName(r),
      event: { id: r.event.id, title: r.event.title, category: r.event.category, startsAt: r.event.startsAt.toISOString(), endsAt: r.event.endsAt.toISOString(), accent: resolveStyle(r.event.category, r.event.accent, null, styles).accent },
      result: r.result, awards: r._count.awards, createdAt: r.createdAt.toISOString(),
    })),
  };
}

/** This club's certificates and rewards. */
export async function awards(actor: EventActor, page: number, pageSize: number) {
  const { styles } = await currentDesign();
  const clubId = await requireClub(actor);
  requireStaff(await authorityOf(actor));
  const where = { clubId, revokedAt: null };
  const [total, rows] = await Promise.all([
    prisma.famEventAward.count({ where }),
    prisma.famEventAward.findMany({
      where, orderBy: { issuedAt: 'desc' }, skip: (page - 1) * pageSize, take: pageSize,
      include: {
        event: { select: { id: true, title: true, category: true, startsAt: true, endsAt: true, accent: true } },
        registration: { select: { participantType: true, team: { select: { name: true } }, player: { select: { firstName: true, lastName: true } }, club: { select: { name: true } } } },
      },
    }),
  ]);
  return {
    total, page, pageSize,
    rows: rows.map((w) => ({
      id: w.id, kind: w.kind, title: w.title, detail: w.detail, serial: w.serial, issuedAt: w.issuedAt.toISOString(),
      recipient: entrantName(w.registration),
      event: { id: w.event.id, title: w.event.title, category: w.event.category, startsAt: w.event.startsAt.toISOString(), endsAt: w.event.endsAt.toISOString(), accent: resolveStyle(w.event.category, w.event.accent, null, styles).accent },
    })),
  };
}
