// Events Center — organising an event.
//
// The same service serves the Platform Owner (platform events, and any event)
// and a club administrator (their club's own events). `canManage` decides, from
// live rows, on every call; a refused write is recorded before it is raised.
//
// A club event stays inside its club until the Owner approves its publication:
// asking for TARGETED or PUBLIC visibility sets the request (PENDING) and the
// Owner decides in the Global Events Control Center (control.service.ts).
// Changing an approved event's audience asks again.
//
// Edits are optimistic: every update names the version it was made against,
// and a stale version is refused (409) rather than silently overwriting a
// colleague's change.

import { randomBytes } from 'crypto';
import { Prisma, type FamEvent } from '@prisma/client';
import { prisma } from '../config/database';
import { runAsSystem } from '../security/db-context';
import { BadRequestError, ConflictError, ForbiddenError, NotFoundError } from '../utils/errors';
import { allowedActions, effectiveStatus, isExternal } from './rules';
import { currentDesign } from './design.service';
import {
  asOrganiser, auditWrite, authorityOf, canManage, clubLeadsOf, emit, entrantsOf, type EventActor, notify, refuse,
} from './support';
import { minimisedName, ORGANISER_SELECT, presentEvent } from './present';
import { windowProblems, type CreateEventInput, type UpdateEventInput } from './schemas';
import { followEventInCalendars, rejectEntry } from './entries.service';

async function loadManaged(actor: EventActor, id: string, action: string): Promise<FamEvent> {
  const ev = await prisma.famEvent.findUnique({ where: { id } });
  if (!ev) throw new NotFoundError('Event');
  if (!(await canManage(actor, ev))) {
    // Another club's internal event is "no such event" to a reader who cannot see it either.
    await refuse(actor, action, { id, ownerClubId: ev.ownerClubId }, new ForbiddenError('Only the event\'s organiser may do that'));
  }
  return ev;
}

async function present(actor: EventActor, id: string) {
  const { styles } = await currentDesign();
  const ev = await prisma.famEvent.findUniqueOrThrow({ where: { id }, include: { ownerClub: { select: ORGANISER_SELECT } } });
  return presentEvent(ev, { now: new Date(), styles, manager: true, viewerClubId: actor.clubId });
}

/** Targets must name things that exist; a typo is refused, not stored. */
async function checkTargets(t: { targetClubIds?: string[]; targetTeamIds?: string[] }): Promise<void> {
  const clubs = Array.from(new Set(t.targetClubIds ?? []));
  const teams = Array.from(new Set(t.targetTeamIds ?? []));
  if (clubs.length && (await prisma.club.count({ where: { id: { in: clubs } } })) !== clubs.length) throw new BadRequestError('A target club does not exist');
  if (teams.length && (await prisma.team.count({ where: { id: { in: teams } } })) !== teams.length) throw new BadRequestError('A target team does not exist');
}

function hasTargets(t: { targetClubIds?: string[]; targetCountries?: string[]; targetTeamIds?: string[] }): boolean {
  return !!((t.targetClubIds?.length ?? 0) + (t.targetCountries?.length ?? 0) + (t.targetTeamIds?.length ?? 0));
}

function rewardsJson(r: CreateEventInput['rewards']): Prisma.InputJsonValue | typeof Prisma.DbNull {
  return r && r.length ? (r as unknown as Prisma.InputJsonValue) : Prisma.DbNull;
}

// ── Lists ────────────────────────────────────────────────────────────────────

/** The club's own events, every state, for its administrators. */
export async function listOwn(actor: EventActor, q: { status?: string; category?: string; q?: string; page: number; pageSize: number }) {
  const { styles } = await currentDesign();
  const a = await authorityOf(actor);
  if (!actor.clubId || !a.clubAdmin) throw new ForbiddenError('Organising the club\'s events is for its administrators');
  const where: Prisma.FamEventWhereInput = { ownerClubId: actor.clubId };
  if (q.status) where.status = q.status as FamEvent['status'];
  if (q.category) where.category = q.category as FamEvent['category'];
  if (q.q) where.title = { contains: q.q, mode: 'insensitive' };
  const now = new Date();
  const [total, rows] = await Promise.all([
    prisma.famEvent.count({ where }),
    prisma.famEvent.findMany({ where, orderBy: [{ updatedAt: 'desc' }], skip: (q.page - 1) * q.pageSize, take: q.pageSize, include: { ownerClub: { select: ORGANISER_SELECT } } }),
  ]);
  return { total, page: q.page, pageSize: q.pageSize, rows: rows.map((r) => presentEvent(r, { now, styles, manager: true, viewerClubId: actor.clubId })) };
}

export async function getManaged(actor: EventActor, id: string) {
  await loadManaged(actor, id, 'read');
  return present(actor, id);
}

// ── Create and edit ─────────────────────────────────────────────────────────

export async function createEvent(actor: EventActor, input: CreateEventInput) {
  const a = await authorityOf(actor);
  if (input.scope === 'PLATFORM' && !a.owner) {
    await refuse(actor, 'create', { id: null }, new ForbiddenError('Platform events are the Platform Owner\'s'));
  }
  if (input.scope === 'CLUB' && (!actor.clubId || !a.clubAdmin)) {
    await refuse(actor, 'create', { id: null, ownerClubId: actor.clubId }, new ForbiddenError('Organising the club\'s events is for its administrators'));
  }
  const visibility = input.visibility ?? (input.scope === 'PLATFORM' ? 'PUBLIC' : 'CLUB_INTERNAL');
  if (input.scope === 'PLATFORM' && visibility === 'CLUB_INTERNAL') throw new BadRequestError('A platform event is seen by clubs: choose targeted or public');
  if (visibility === 'TARGETED' && !hasTargets(input)) throw new BadRequestError('Name at least one club, country or team to target');
  await checkTargets(input);
  if (input.competitionId && !(await prisma.competition.count({ where: { id: input.competitionId } }))) throw new BadRequestError('That competition does not exist');
  const ev = await prisma.famEvent.create({
    data: {
      scope: input.scope,
      ownerClubId: input.scope === 'CLUB' ? actor.clubId : null,
      category: input.category as FamEvent['category'],
      participation: input.participation as FamEvent['participation'],
      visibility,
      title: input.title, subtitle: input.subtitle, description: input.description, location: input.location,
      online: input.online ?? false, timezone: input.timezone ?? null,
      startsAt: input.startsAt, endsAt: input.endsAt,
      registrationOpensAt: input.registrationOpensAt ?? null, registrationClosesAt: input.registrationClosesAt ?? null,
      capacity: input.capacity ?? null, maxPerClub: input.maxPerClub ?? null, waitlist: input.waitlist ?? true,
      ageMin: input.ageMin ?? null, ageMax: input.ageMax ?? null,
      targetClubIds: input.targetClubIds ?? [], targetCountries: input.targetCountries ?? [], targetTeamIds: input.targetTeamIds ?? [],
      rewards: rewardsJson(input.rewards),
      // Null follows the platform's event design for the category (design.service), so the Owner restyles it later.
      accent: input.accent ?? null, artwork: input.artwork ?? null,
      reminderHours: input.reminderHours === undefined ? 24 : input.reminderHours,
      notifyOnPublish: input.notifyOnPublish ?? true,
      competitionId: input.competitionId ?? null,
      createdById: actor.userId, updatedById: actor.userId,
    },
  });
  await auditWrite(actor, 'create', { id: ev.id, ownerClubId: ev.ownerClubId }, { scope: ev.scope, category: ev.category, title: ev.title });
  return present(actor, ev.id);
}

const AUDIENCE_KEYS = ['visibility', 'targetClubIds', 'targetCountries', 'targetTeamIds'] as const;

export async function updateEvent(actor: EventActor, id: string, input: UpdateEventInput) {
  const ev = await loadManaged(actor, id, 'update');
  const now = new Date();
  if (!allowedActions(ev, now).edit) throw new ConflictError('A completed, cancelled or archived event is not edited');
  const { version, ...patch } = input;
  const merged = { ...ev, ...patch } as FamEvent & typeof patch;
  const problems = windowProblems(merged);
  if (problems.length) throw new BadRequestError(problems[0]);
  const entries = ev.registeredCount + ev.waitlistCount;
  if (entries > 0 && patch.participation && patch.participation !== ev.participation) throw new ConflictError('Entries exist: the way the event is entered cannot change');
  if (patch.capacity != null && patch.capacity < ev.registeredCount) throw new ConflictError(`${ev.registeredCount} places are taken: the capacity cannot go below that`);
  const nextVisibility = patch.visibility ?? ev.visibility;
  if (ev.scope === 'PLATFORM' && nextVisibility === 'CLUB_INTERNAL') throw new BadRequestError('A platform event is seen by clubs: choose targeted or public');
  if (nextVisibility === 'TARGETED' && !hasTargets({
    targetClubIds: patch.targetClubIds ?? ev.targetClubIds, targetCountries: patch.targetCountries ?? ev.targetCountries, targetTeamIds: patch.targetTeamIds ?? ev.targetTeamIds,
  })) throw new BadRequestError('Name at least one club, country or team to target');
  await checkTargets(patch);
  if (patch.competitionId && !(await prisma.competition.count({ where: { id: patch.competitionId } }))) throw new BadRequestError('That competition does not exist');

  const data: Prisma.FamEventUpdateManyMutationInput = { version: { increment: 1 }, updatedById: actor.userId };
  for (const [k, v] of Object.entries(patch)) {
    if (v === undefined) continue;
    (data as Record<string, unknown>)[k] = k === 'rewards' ? rewardsJson(v as CreateEventInput['rewards']) : v;
  }
  // A club event's audience changed: the Owner decides again (or nobody need, if it went back inside the club).
  const audienceChanged = AUDIENCE_KEYS.some((k) => patch[k] !== undefined && JSON.stringify(patch[k]) !== JSON.stringify(ev[k]));
  if (ev.scope === 'CLUB' && audienceChanged) {
    data.publication = nextVisibility === 'CLUB_INTERNAL' ? 'NONE' : ev.publishedAt ? 'PENDING' : 'NONE';
  }
  const done = await prisma.famEvent.updateMany({ where: { id, version }, data });
  if (done.count === 0) throw new ConflictError('Somebody else changed this event; reload it and try again');
  // The stored lifecycle follows a change of dates at once, rather than at the worker's next beat.
  const fresh = await prisma.famEvent.findUniqueOrThrow({ where: { id } });
  const eff = effectiveStatus(fresh, new Date());
  if (fresh.publishedAt && eff !== fresh.status && fresh.status !== 'DRAFT') await prisma.famEvent.update({ where: { id }, data: { status: eff } });

  await auditWrite(actor, 'update', { id, ownerClubId: ev.ownerClubId }, { fields: Object.keys(patch).filter((k) => (patch as Record<string, unknown>)[k] !== undefined) });
  const changed = (k: string) => (patch as Record<string, unknown>)[k] !== undefined
    && String((patch as Record<string, unknown>)[k]) !== String((ev as unknown as Record<string, unknown>)[k]);
  const moved = ['startsAt', 'endsAt', 'location'].some(changed);
  // The entered clubs' calendars show the event as it now is.
  if (moved || changed('title')) await followEventInCalendars(fresh);
  if (moved && entries > 0) {
    await notify(await entrantsOf(id), 'EVENT_UPDATED', `Updated: ${fresh.title}`, 'The date, time or place of an event you entered has changed.', { eventId: id, link: 'events' });
  }
  return present(actor, id);
}

// ── Lifecycle ────────────────────────────────────────────────────────────────

/** Publish now, or schedule the publication. A club event asking for an outside audience goes to the Owner. */
export async function publishEvent(actor: EventActor, id: string, publishAt: Date | null | undefined) {
  const ev = await loadManaged(actor, id, 'publish');
  const now = new Date();
  if (!allowedActions(ev, now).publish) throw new ConflictError('This event is already published');
  const at = publishAt ?? now;
  if (at.getTime() < now.getTime() - 60_000) throw new BadRequestError('A publication time cannot be in the past');
  if (ev.endsAt.getTime() <= at.getTime()) throw new BadRequestError('An event that has ended cannot be published');
  if (ev.visibility === 'TARGETED' && !hasTargets(ev)) throw new BadRequestError('Name at least one club, country or team to target');
  const draft = { ...ev, publishedAt: at, status: 'SCHEDULED' as const };
  const status = at.getTime() > now.getTime() ? 'SCHEDULED' : effectiveStatus(draft, now);
  const publication = ev.scope === 'CLUB' && ev.visibility !== 'CLUB_INTERNAL' && ev.publication !== 'APPROVED' ? 'PENDING' : ev.publication;
  await prisma.famEvent.update({ where: { id }, data: { status, publishedAt: at, announcedAt: null, publication, version: { increment: 1 }, updatedById: actor.userId } });
  await auditWrite(actor, at.getTime() > now.getTime() ? 'schedule' : 'publish', { id, ownerClubId: ev.ownerClubId }, { publishAt: at.toISOString(), publication });
  if (at.getTime() <= now.getTime()) {
    emit('EventPublished', actor, ev.ownerClubId, { eventId: id, scope: ev.scope, category: ev.category });
    // The notices fan out in the background; the lifecycle worker sends any that a restart interrupted.
    setImmediate(() => { announce(id).catch(() => undefined); });
  }
  return present(actor, id);
}

export async function cancelEvent(actor: EventActor, id: string, reason: string) {
  const ev = await loadManaged(actor, id, 'cancel');
  if (!allowedActions(ev, new Date()).cancel) throw new ConflictError('This event cannot be cancelled now');
  const to = await entrantsOf(id);
  await prisma.famEvent.update({ where: { id }, data: { status: 'CANCELLED', cancelledAt: new Date(), cancelReason: reason, version: { increment: 1 }, updatedById: actor.userId } });
  await followEventInCalendars({ ...ev, status: 'CANCELLED' });
  await auditWrite(actor, 'cancel', { id, ownerClubId: ev.ownerClubId }, { reason, entries: to.length });
  emit('EventCancelled', actor, ev.ownerClubId, { eventId: id });
  await notify(to, 'EVENT_UPDATED', `Cancelled: ${ev.title}`, reason, { eventId: id, link: 'events' });
  return present(actor, id);
}

export async function completeEvent(actor: EventActor, id: string) {
  const ev = await loadManaged(actor, id, 'complete');
  if (!allowedActions(ev, new Date()).complete) throw new ConflictError('Only an event that has started can be completed');
  await prisma.famEvent.update({ where: { id }, data: { status: 'COMPLETED', completedAt: new Date(), version: { increment: 1 }, updatedById: actor.userId } });
  await auditWrite(actor, 'complete', { id, ownerClubId: ev.ownerClubId });
  return present(actor, id);
}

export async function archiveEvent(actor: EventActor, id: string) {
  const ev = await loadManaged(actor, id, 'archive');
  if (!allowedActions(ev, new Date()).archive) throw new ConflictError('Only a draft, completed or cancelled event is archived');
  await prisma.famEvent.update({ where: { id }, data: { status: 'ARCHIVED', archivedAt: new Date(), version: { increment: 1 }, updatedById: actor.userId } });
  await auditWrite(actor, 'archive', { id, ownerClubId: ev.ownerClubId });
  return present(actor, id);
}

/** A club asks for its event to be seen outside the club. The Owner decides. */
export async function requestPublication(actor: EventActor, id: string, input: { visibility: 'TARGETED' | 'PUBLIC'; targetClubIds?: string[]; targetCountries?: string[]; targetTeamIds?: string[]; note: string | null }) {
  const ev = await loadManaged(actor, id, 'request-publication');
  if (ev.scope !== 'CLUB') throw new BadRequestError('A platform event is published by the Owner directly');
  if (ev.status === 'CANCELLED' || ev.status === 'ARCHIVED' || ev.status === 'COMPLETED') throw new ConflictError('This event is over');
  if (input.visibility === 'TARGETED' && !hasTargets(input)) throw new BadRequestError('Name at least one club, country or team to target');
  await checkTargets(input);
  await prisma.famEvent.update({
    where: { id },
    data: {
      visibility: input.visibility, publication: 'PENDING', publicationNote: input.note,
      targetClubIds: input.targetClubIds ?? [], targetCountries: input.targetCountries ?? [], targetTeamIds: input.targetTeamIds ?? [],
      version: { increment: 1 }, updatedById: actor.userId,
    },
  });
  await auditWrite(actor, 'request-publication', { id, ownerClubId: ev.ownerClubId }, { visibility: input.visibility });
  return present(actor, id);
}

// ── Running the event ───────────────────────────────────────────────────────

export async function participants(actor: EventActor, id: string, q: { status?: string; q?: string; page: number; pageSize: number }) {
  const ev = await loadManaged(actor, id, 'participants');
  const a = await authorityOf(actor);
  const where: Prisma.FamEventRegistrationWhereInput = { eventId: id };
  if (q.status) where.status = q.status as Prisma.FamEventRegistrationWhereInput['status'];
  if (q.q) {
    where.OR = [
      { team: { name: { contains: q.q, mode: 'insensitive' } } },
      { club: { name: { contains: q.q, mode: 'insensitive' } } },
      { player: { lastName: { contains: q.q, mode: 'insensitive' } } },
    ];
  }
  const { total, rows, byStatus } = await asOrganiser(ev, async () => {
    const [total, rows, byStatus] = await Promise.all([
      prisma.famEventRegistration.count({ where }),
      prisma.famEventRegistration.findMany({
        where, orderBy: [{ status: 'asc' }, { createdAt: 'asc' }], skip: (q.page - 1) * q.pageSize, take: q.pageSize,
        include: {
          club: { select: { id: true, name: true, country: true, crestUrl: true, emblem: true } },
          team: { select: { id: true, name: true, kind: true } },
          player: { select: { firstName: true, lastName: true, dateOfBirth: true } },
          result: { select: { rank: true, score: true, scoreUnit: true, note: true } },
          awards: { where: { revokedAt: null }, select: { id: true, kind: true, title: true } },
        },
      }),
      prisma.famEventRegistration.groupBy({ by: ['status'], where: { eventId: id }, _count: { _all: true } }),
    ]);
    return { total, rows, byStatus };
  });
  // Minimisation: a player of another club is "First L." to a club organiser; the Owner sees the name.
  const full = (clubId: string) => a.owner || clubId === ev.ownerClubId;
  return {
    total, page: q.page, pageSize: q.pageSize,
    summary: Object.fromEntries(byStatus.map((s) => [s.status, s._count._all])),
    rows: rows.map((r) => ({
      id: r.id, status: r.status, participantType: r.participantType, createdAt: r.createdAt.toISOString(),
      club: { id: r.club.id, name: r.club.name, country: r.club.country, crestUrl: r.club.crestUrl ?? r.club.emblem ?? null },
      team: r.team ? { id: r.team.id, name: r.team.name, kind: r.team.kind } : null,
      player: r.player ? { name: full(r.clubId) ? `${r.player.firstName} ${r.player.lastName}` : minimisedName(r.player.firstName, r.player.lastName) } : null,
      result: r.result, awards: r.awards, withdrawReason: r.withdrawReason,
    })),
  };
}

export async function recordResults(actor: EventActor, id: string, entries: Array<{ registrationId: string; rank?: number | null; score?: number | null; scoreUnit?: string | null; note?: string | null }>) {
  const ev = await loadManaged(actor, id, 'results');
  if (!allowedActions(ev, new Date()).results) throw new ConflictError('Results are recorded once the event has started');
  const ids = Array.from(new Set(entries.map((e) => e.registrationId)));
  const saved = await asOrganiser(ev, () => prisma.$transaction(async (tx) => {
    const regs = await tx.famEventRegistration.findMany({ where: { id: { in: ids }, eventId: id, status: 'REGISTERED' }, select: { id: true, clubId: true } });
    if (regs.length !== ids.length) throw new BadRequestError('Every result must belong to a confirmed entry of this event');
    const clubOf = new Map(regs.map((r) => [r.id, r.clubId]));
    for (const e of entries) {
      const data = { rank: e.rank ?? null, score: e.score ?? null, scoreUnit: e.scoreUnit ?? null, note: e.note ?? null, recordedById: actor.userId };
      await tx.famEventResult.upsert({
        where: { registrationId: e.registrationId },
        create: { eventId: id, registrationId: e.registrationId, clubId: clubOf.get(e.registrationId) as string, ...data },
        update: data,
      });
    }
    return regs;
  }));
  await auditWrite(actor, 'results', { id, ownerClubId: ev.ownerClubId }, { entries: entries.length });
  emit('EventResultsRecorded', actor, ev.ownerClubId, { eventId: id, entries: entries.length });
  const to = await asOrganiser(ev, () => prisma.famEventRegistration.findMany({ where: { id: { in: saved.map((r) => r.id) }, registeredById: { not: null } }, select: { clubId: true, registeredById: true } }));
  await notify(to.map((r) => ({ clubId: r.clubId, userId: r.registeredById as string })), 'EVENT_RESULT', `Results: ${ev.title}`, 'Results have been recorded for your entry.', { eventId: id, link: 'events' });
  return { saved: entries.length };
}

function serial(): string {
  return `FAM-${randomBytes(6).toString('hex').toUpperCase()}`;
}

export async function issueAwards(actor: EventActor, id: string, input: { registrationIds: string[]; kind: 'CERTIFICATE' | 'REWARD'; title: string; detail: string | null }) {
  const ev = await loadManaged(actor, id, 'awards');
  if (!allowedActions(ev, new Date()).results) throw new ConflictError('Awards are issued once the event has started');
  const ids = Array.from(new Set(input.registrationIds));
  const result = await asOrganiser(ev, () => prisma.$transaction(async (tx) => {
    const regs = await tx.famEventRegistration.findMany({ where: { id: { in: ids }, eventId: id, status: 'REGISTERED' }, select: { id: true, clubId: true, registeredById: true } });
    if (regs.length !== ids.length) throw new BadRequestError('Awards go to confirmed entries of this event');
    const made = await tx.famEventAward.createMany({
      data: regs.map((r) => ({ eventId: id, registrationId: r.id, clubId: r.clubId, kind: input.kind, title: input.title, detail: input.detail, serial: serial(), issuedById: actor.userId })),
      skipDuplicates: true,
    });
    return { issued: made.count, regs };
  }));
  await auditWrite(actor, 'awards', { id, ownerClubId: ev.ownerClubId }, { kind: input.kind, title: input.title, issued: result.issued });
  await notify(result.regs.filter((r) => r.registeredById).map((r) => ({ clubId: r.clubId, userId: r.registeredById as string })), 'EVENT_RESULT',
    `${input.kind === 'CERTIFICATE' ? 'Certificate' : 'Reward'}: ${ev.title}`, input.title, { eventId: id, link: 'events' });
  return { issued: result.issued };
}

export async function declineEntry(actor: EventActor, id: string, regId: string, reason: string) {
  const ev = await loadManaged(actor, id, 'reject-entry');
  if (ev.status === 'CANCELLED' || ev.status === 'ARCHIVED') throw new ConflictError('This event is over');
  return rejectEntry(actor, ev, regId, reason);
}

// ── Announcing ──────────────────────────────────────────────────────────────

/**
 * Tell the clubs an event reaches that it is there. Claimed once (announcedAt)
 * so two processes never send it twice. The organising club's leads always;
 * other clubs only when the event is external (a platform event, or a club
 * event the Owner approved).
 */
export async function announce(id: string): Promise<number> {
  return runAsSystem('events-announce', async () => {
    const now = new Date();
    const claimed = await prisma.famEvent.updateMany({
      where: { id, announcedAt: null, publishedAt: { lte: now }, status: { notIn: ['DRAFT', 'CANCELLED', 'ARCHIVED'] } },
      data: { announcedAt: now },
    });
    if (claimed.count === 0) return 0;
    const ev = await prisma.famEvent.findUniqueOrThrow({ where: { id } });
    if (!ev.notifyOnPublish) return 0;
    let clubIds: string[] = ev.ownerClubId ? [ev.ownerClubId] : [];
    if (isExternal(ev)) {
      if (ev.visibility === 'PUBLIC') {
        clubIds = (await prisma.club.findMany({ where: { lifecycle: { in: ['ACTIVE', 'PRESIDENT_INVITED', 'PENDING_SETUP'] } }, select: { id: true }, take: 20_000 })).map((c) => c.id);
      } else {
        const byCountry = ev.targetCountries.length
          ? (await prisma.club.findMany({ where: { country: { in: ev.targetCountries, mode: 'insensitive' } }, select: { id: true }, take: 20_000 })).map((c) => c.id)
          : [];
        const byTeam = ev.targetTeamIds.length
          ? (await prisma.team.findMany({ where: { id: { in: ev.targetTeamIds } }, select: { clubId: true } })).map((t) => t.clubId)
          : [];
        clubIds = Array.from(new Set([...clubIds, ...ev.targetClubIds, ...byCountry, ...byTeam]));
      }
    }
    const to = await clubLeadsOf(Array.from(new Set(clubIds)));
    return notify(to, 'EVENT_PUBLISHED', `New event: ${ev.title}`, ev.subtitle, { eventId: id, category: ev.category, link: 'events' });
  });
}
