// Events Center — entering an event, and leaving it.
//
// Who may enter, decided in the club's own context before anything is written:
//
//   a club      a club administrator of the club now open;
//   a team      somebody who manages that team (team-access), the team being
//               the club's own and active;
//   a player    somebody who manages the player's team, or the whole club;
//               the player being the club's own and active.
//
// Then eligibility: the event is visible to the club, its registration window
// is open, the participant type is the event's, the age band fits, the target
// teams (if any) include the team, and the club is under its per-club limit.
//
// The write itself runs under the event's own transaction-scoped advisory lock
// on the named path `events-registration`: the capacity is counted across
// every club, which no club may read, so the count and the insert happen in one
// serialised transaction. N clubs racing for K places get exactly K places and
// a waitlist in arrival order — tests/events-center.integration.test.ts races
// them on real PostgreSQL. Leaving promotes the first of the waitlist into the
// freed place, under the same lock.

import { Prisma, type FamEvent, type FamEventParticipation, type FamEventRegistration, type TeamKind } from '@prisma/client';
import { prisma } from '../config/database';
import { BadRequestError, ConflictError, ForbiddenError, NotFoundError } from '../utils/errors';
import { runAsSystem } from '../security/db-context';
import {
  bandEligible, participantKey, playerBand, registrationOpenAt, teamBand,
} from './rules';
import { authorityOf, auditWrite, emit, type EventActor, notify, refuse } from './support';
import { loadVisible } from './catalogue.service';
import { type Clash, teamClashes } from './clashes';

type Tx = Prisma.TransactionClient;

export interface EntryInput {
  participantType: FamEventParticipation;
  teamId?: string | null;
  playerId?: string | null;
  note?: string | null;
}

export interface Candidate {
  type: FamEventParticipation;
  id: string;
  name: string;
  detail: string | null;
  eligible: boolean;
  reason: string | null;
  entered: boolean;
  /** What the candidate's team already has while the event runs: Match Center fixtures and training sessions. */
  clashes: Clash[];
}

async function lockEvent(tx: Tx, eventId: string): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${'fam-event:' + eventId}, 0))`;
}

/** The teams this caller may enter for their club. */
async function enterableTeams(actor: EventActor, clubId: string) {
  const a = await authorityOf(actor);
  const where: Prisma.TeamWhereInput = { clubId, isActive: true };
  if (!(a.clubAdmin || a.clubWideManage)) where.id = { in: a.managedTeamIds };
  return prisma.team.findMany({ where, select: { id: true, name: true, kind: true }, orderBy: { name: 'asc' }, take: 200 });
}

function bandReason(band: number, ev: Pick<FamEvent, 'ageMin' | 'ageMax'>): string | null {
  return bandEligible(band, ev.ageMin, ev.ageMax) ? null : 'Outside the event\'s age groups';
}

function teamTargetReason(teamId: string | null, ev: Pick<FamEvent, 'targetTeamIds'>): string | null {
  if (!ev.targetTeamIds.length) return null;
  return teamId && ev.targetTeamIds.includes(teamId) ? null : 'Not one of the teams this event is for';
}

/** Who this caller could enter, each with whether they may and why not. */
export async function options(actor: EventActor, eventId: string, q?: string): Promise<{ participation: FamEventParticipation; open: boolean; candidates: Candidate[] }> {
  const { ev, clubId, now } = await loadVisible(actor, eventId);
  const a = await authorityOf(actor);
  const open = registrationOpenAt(ev, now);
  const entered = new Map((await prisma.famEventRegistration.findMany({
    where: { eventId: ev.id, clubId, status: { in: ['REGISTERED', 'WAITLISTED', 'REJECTED'] } },
    select: { participantKey: true, status: true },
  })).map((r) => [r.participantKey, r.status]));
  const closed = open ? null : 'Registration is not open';
  const out: Candidate[] = [];
  const teamOf: (string | null)[] = [];

  if (ev.participation === 'CLUB') {
    const club = await prisma.club.findUnique({ where: { id: clubId }, select: { id: true, name: true } });
    if (club) {
      const key = participantKey('CLUB', club.id);
      out.push({
        type: 'CLUB', id: club.id, name: club.name, detail: null, entered: entered.has(key),
        eligible: !!open && a.clubAdmin && !entered.has(key),
        reason: closed ?? (a.clubAdmin ? (entered.has(key) ? 'Already entered' : null) : 'Only a club administrator may enter the club'),
        clashes: [],
      });
      teamOf.push(null);
    }
  } else if (ev.participation === 'TEAM') {
    for (const t of await enterableTeams(actor, clubId)) {
      const key = participantKey('TEAM', t.id);
      const why = closed ?? (entered.has(key) ? 'Already entered' : null) ?? bandReason(teamBand(t.kind), ev) ?? teamTargetReason(t.id, ev);
      out.push({ type: 'TEAM', id: t.id, name: t.name, detail: t.kind, entered: entered.has(key), eligible: !why, reason: why, clashes: [] });
      teamOf.push(t.id);
    }
  } else {
    const teams = await enterableTeams(actor, clubId);
    const wholeClub = a.clubAdmin || a.clubWideManage;
    const where: Prisma.PlayerWhereInput = { clubId, isActive: true };
    if (!wholeClub) where.teamId = { in: teams.map((t) => t.id) };
    if (q) where.OR = [{ firstName: { contains: q, mode: 'insensitive' } }, { lastName: { contains: q, mode: 'insensitive' } }];
    const players = await prisma.player.findMany({
      where, orderBy: [{ lastName: 'asc' }, { firstName: 'asc' }], take: 50,
      select: { id: true, firstName: true, lastName: true, dateOfBirth: true, teamId: true, team: { select: { name: true } } },
    });
    for (const p of players) {
      const key = participantKey('INDIVIDUAL', p.id);
      const band = playerBand(p.dateOfBirth, ev.startsAt);
      const why = closed ?? (entered.has(key) ? 'Already entered' : null) ?? bandReason(band, ev) ?? teamTargetReason(p.teamId, ev);
      out.push({
        type: 'INDIVIDUAL', id: p.id, name: `${p.firstName} ${p.lastName}`,
        detail: [p.team?.name, band >= 99 ? null : `U${band}`].filter(Boolean).join(' · ') || null,
        entered: entered.has(key), eligible: !why, reason: why, clashes: [],
      });
      teamOf.push(p.teamId);
    }
  }
  const clashes = await teamClashes(teamOf, ev);
  out.forEach((c, i) => { const t = teamOf[i]; if (t) c.clashes = clashes.get(t) ?? []; });
  return { participation: ev.participation, open, candidates: out };
}

interface Checked { ev: FamEvent; clubId: string; key: string; teamId: string | null; playerId: string | null; label: string }

/** Everything that must be true before an entry is written, in the club's own context. */
async function checkEntry(actor: EventActor, eventId: string, input: EntryInput): Promise<Checked> {
  const { ev, clubId, now } = await loadVisible(actor, eventId);
  const a = await authorityOf(actor);
  if (input.participantType !== ev.participation) throw new BadRequestError(`This event is entered by ${ev.participation.toLowerCase()}`);
  if (!registrationOpenAt(ev, now)) throw new ConflictError('Registration is not open for this event');

  if (ev.participation === 'CLUB') {
    if (!a.clubAdmin) throw new ForbiddenError('Only a club administrator may enter the club');
    const club = await prisma.club.findUnique({ where: { id: clubId }, select: { name: true } });
    return { ev, clubId, key: participantKey('CLUB', clubId), teamId: null, playerId: null, label: club?.name ?? 'Club' };
  }

  if (ev.participation === 'TEAM') {
    if (!input.teamId) throw new BadRequestError('Name the team to enter');
    const team = await prisma.team.findFirst({ where: { id: input.teamId, clubId, isActive: true }, select: { id: true, name: true, kind: true } });
    if (!team) throw new NotFoundError('Team');
    if (!(a.clubAdmin || a.clubWideManage || a.managedTeamIds.includes(team.id))) throw new ForbiddenError('You do not manage this team');
    const why = bandReason(teamBand(team.kind as TeamKind), ev) ?? teamTargetReason(team.id, ev);
    if (why) throw new ConflictError(why);
    return { ev, clubId, key: participantKey('TEAM', team.id), teamId: team.id, playerId: null, label: team.name };
  }

  if (!input.playerId) throw new BadRequestError('Name the player to enter');
  const player = await prisma.player.findFirst({
    where: { id: input.playerId, clubId, isActive: true },
    select: { id: true, firstName: true, lastName: true, dateOfBirth: true, teamId: true },
  });
  if (!player) throw new NotFoundError('Player');
  if (!(a.clubAdmin || a.clubWideManage || (player.teamId && a.managedTeamIds.includes(player.teamId)))) {
    throw new ForbiddenError('You do not manage this player\'s team');
  }
  const why = bandReason(playerBand(player.dateOfBirth, ev.startsAt), ev) ?? teamTargetReason(player.teamId, ev);
  if (why) throw new ConflictError(why);
  return { ev, clubId, key: participantKey('INDIVIDUAL', player.id), teamId: player.teamId, playerId: player.id, label: `${player.firstName} ${player.lastName}` };
}

/** Put a registered team's event in the club's operations calendar, or take it out. */
async function syncCalendar(tx: Tx, reg: Pick<FamEventRegistration, 'id' | 'clubId' | 'teamId' | 'participantType'>, ev: Pick<FamEvent, 'id' | 'title' | 'startsAt' | 'endsAt' | 'location'>, present: boolean): Promise<void> {
  const ref = `fam-event:${ev.id}:${reg.id}`;
  await tx.clubCalendarEntry.deleteMany({ where: { clubId: reg.clubId, externalRef: ref } });
  if (!present) return;
  await tx.clubCalendarEntry.create({
    data: {
      clubId: reg.clubId, teamId: reg.participantType === 'TEAM' ? reg.teamId : null, kind: 'OTHER',
      title: ev.title.slice(0, 140), startsAt: ev.startsAt, endsAt: ev.endsAt, location: ev.location,
      externalRef: ref, payload: { source: 'events-center', eventId: ev.id, registrationId: reg.id },
    },
  });
}

/**
 * The organiser moved, renamed or cancelled the event: every entered club's calendar follows. A cancelled event
 * leaves the calendars as a withdrawal does; any other change rewrites the entries in place. The entries are in
 * the entering clubs' calendars, not the organiser's, so this runs as the system, after the organiser's own
 * authority has been checked by the caller.
 */
export async function followEventInCalendars(ev: Pick<FamEvent, 'id' | 'title' | 'startsAt' | 'endsAt' | 'location' | 'status'>): Promise<number> {
  return runAsSystem('events-calendar', async () => {
    const regs = await prisma.famEventRegistration.findMany({ where: { eventId: ev.id, status: 'REGISTERED' }, select: { id: true, clubId: true } });
    if (!regs.length) return 0;
    const where = { clubId: { in: [...new Set(regs.map((r) => r.clubId))] }, externalRef: { in: regs.map((r) => `fam-event:${ev.id}:${r.id}`) } };
    if (ev.status === 'CANCELLED') return (await prisma.clubCalendarEntry.deleteMany({ where })).count;
    const data = { title: ev.title.slice(0, 140), startsAt: ev.startsAt, endsAt: ev.endsAt, location: ev.location };
    return (await prisma.clubCalendarEntry.updateMany({ where, data })).count;
  });
}

/**
 * Promote waitlisted entries into free places, oldest first. Under the event's lock.
 * Returns the promoted rows so their clubs can be told.
 */
async function promote(tx: Tx, eventId: string): Promise<FamEventRegistration[]> {
  const ev = await tx.famEvent.findUniqueOrThrow({ where: { id: eventId } });
  const free = ev.capacity == null ? Number.MAX_SAFE_INTEGER : ev.capacity - ev.registeredCount;
  if (free <= 0 || ev.waitlistCount <= 0) return [];
  const next = await tx.famEventRegistration.findMany({
    where: { eventId, status: 'WAITLISTED' }, orderBy: [{ waitlistedAt: 'asc' }, { createdAt: 'asc' }], take: Math.min(free, 500),
  });
  for (const r of next) {
    await tx.famEventRegistration.update({ where: { id: r.id }, data: { status: 'REGISTERED', waitlistedAt: null } });
    await syncCalendar(tx, r, ev, true);
  }
  if (next.length) {
    await tx.famEvent.update({ where: { id: eventId }, data: { registeredCount: { increment: next.length }, waitlistCount: { decrement: next.length } } });
  }
  return next;
}

export async function register(actor: EventActor, eventId: string, input: EntryInput) {
  let checked: Checked;
  try {
    checked = await checkEntry(actor, eventId, input);
  } catch (err) {
    if (err instanceof ForbiddenError) await refuse(actor, 'register', { id: eventId }, err);
    throw err;
  }
  const { clubId, key, teamId, playerId, label } = checked;

  const row = await runAsSystem('events-registration', () => prisma.$transaction(async (tx) => {
    await lockEvent(tx, eventId);
    const ev = await tx.famEvent.findUniqueOrThrow({ where: { id: eventId } });
    if (!registrationOpenAt(ev, new Date())) throw new ConflictError('Registration is not open for this event');
    const existing = await tx.famEventRegistration.findUnique({ where: { eventId_participantKey: { eventId, participantKey: key } } });
    if (existing && (existing.status === 'REGISTERED' || existing.status === 'WAITLISTED')) throw new ConflictError('Already entered');
    if (existing && existing.status === 'REJECTED') throw new ConflictError('The organiser declined this entry');
    if (ev.maxPerClub != null) {
      const mine = await tx.famEventRegistration.count({ where: { eventId, clubId, status: { in: ['REGISTERED', 'WAITLISTED'] } } });
      if (mine >= ev.maxPerClub) throw new ConflictError(`Your club has reached this event's limit of ${ev.maxPerClub}`);
    }
    const hasPlace = ev.capacity == null || ev.registeredCount < ev.capacity;
    if (!hasPlace && !ev.waitlist) throw new ConflictError('This event is full');
    const status = hasPlace ? 'REGISTERED' as const : 'WAITLISTED' as const;
    const data = {
      clubId, participantType: input.participantType, teamId, playerId, status,
      waitlistedAt: status === 'WAITLISTED' ? new Date() : null, note: input.note ?? null,
      registeredById: actor.userId, withdrawnAt: null, withdrawnById: null, withdrawReason: null,
    };
    const reg = existing
      ? await tx.famEventRegistration.update({ where: { id: existing.id }, data })
      : await tx.famEventRegistration.create({ data: { eventId, participantKey: key, ...data } });
    await tx.famEvent.update({
      where: { id: eventId },
      data: status === 'REGISTERED' ? { registeredCount: { increment: 1 } } : { waitlistCount: { increment: 1 } },
    });
    if (status === 'REGISTERED') await syncCalendar(tx, reg, ev, true);
    return reg;
  }));

  await auditWrite(actor, 'register', { id: eventId, ownerClubId: checked.ev.ownerClubId }, { registrationId: row.id, status: row.status, participantType: row.participantType, enteringClubId: clubId });
  emit('EventRegistrationChanged', actor, clubId, { eventId, registrationId: row.id, status: row.status });
  await notify([{ clubId, userId: actor.userId }], 'EVENT_REGISTRATION',
    row.status === 'REGISTERED' ? `Entered: ${checked.ev.title}` : `Waitlisted: ${checked.ev.title}`,
    `${label} — ${row.status === 'REGISTERED' ? 'a place is confirmed' : 'on the waitlist; you will be told if a place frees up'}.`,
    { eventId, registrationId: row.id, link: 'events' });
  return { id: row.id, status: row.status, participantType: row.participantType };
}

/** Leave an event (the club) or decline an entry (the organiser). Frees a place and promotes the waitlist. */
async function release(eventId: string, regId: string, next: 'WITHDRAWN' | 'REJECTED', byUserId: string, reason: string | null) {
  return runAsSystem('events-registration', () => prisma.$transaction(async (tx) => {
    await lockEvent(tx, eventId);
    const reg = await tx.famEventRegistration.findFirst({ where: { id: regId, eventId } });
    if (!reg) throw new NotFoundError('Entry');
    if (reg.status !== 'REGISTERED' && reg.status !== 'WAITLISTED') throw new ConflictError('This entry is not active');
    const ev = await tx.famEvent.findUniqueOrThrow({ where: { id: eventId } });
    const updated = await tx.famEventRegistration.update({
      where: { id: reg.id },
      data: { status: next, withdrawnAt: new Date(), withdrawnById: byUserId, withdrawReason: reason, waitlistedAt: null },
    });
    await tx.famEvent.update({
      where: { id: eventId },
      data: reg.status === 'REGISTERED' ? { registeredCount: { decrement: 1 } } : { waitlistCount: { decrement: 1 } },
    });
    await syncCalendar(tx, reg, ev, false);
    const promoted = reg.status === 'REGISTERED' ? await promote(tx, eventId) : [];
    return { updated, promoted, ev };
  }));
}

export async function withdraw(actor: EventActor, eventId: string, regId: string, reason: string | null) {
  const { ev, clubId, now } = await loadVisible(actor, eventId);
  const a = await authorityOf(actor);
  // The club's own entry only: RLS reads no other club's row, and the id must be this event's.
  const reg = await prisma.famEventRegistration.findFirst({ where: { id: regId, eventId, clubId } });
  if (!reg) throw new NotFoundError('Entry');
  const may = a.clubAdmin || a.clubWideManage
    || (reg.participantType !== 'CLUB' && !!reg.teamId && a.managedTeamIds.includes(reg.teamId));
  if (!may) await refuse(actor, 'withdraw', { id: eventId, ownerClubId: ev.ownerClubId }, new ForbiddenError('You do not manage this entry'));
  if (now.getTime() >= ev.endsAt.getTime() || ev.status === 'CANCELLED' || ev.status === 'ARCHIVED') throw new ConflictError('This event can no longer be left');

  const { promoted } = await release(eventId, regId, 'WITHDRAWN', actor.userId, reason);
  await auditWrite(actor, 'withdraw', { id: eventId, ownerClubId: ev.ownerClubId }, { registrationId: regId, promoted: promoted.map((p) => p.id) });
  emit('EventRegistrationChanged', actor, clubId, { eventId, registrationId: regId, status: 'WITHDRAWN' });
  await notifyPromoted(ev.title, eventId, promoted);
  return { id: regId, status: 'WITHDRAWN' as const, promoted: promoted.length };
}

/** The organiser declines an entry (e.g. not eligible after all). Authority is checked by the caller. */
export async function rejectEntry(actor: EventActor, ev: FamEvent, regId: string, reason: string) {
  const { promoted, updated } = await release(ev.id, regId, 'REJECTED', actor.userId, reason);
  await auditWrite(actor, 'reject-entry', { id: ev.id, ownerClubId: ev.ownerClubId }, { registrationId: regId, enteringClubId: updated.clubId, promoted: promoted.map((p) => p.id) });
  emit('EventRegistrationChanged', actor, updated.clubId, { eventId: ev.id, registrationId: regId, status: 'REJECTED' });
  if (updated.registeredById) {
    await notify([{ clubId: updated.clubId, userId: updated.registeredById }], 'EVENT_REGISTRATION', `Entry declined: ${ev.title}`, reason, { eventId: ev.id, registrationId: regId, link: 'events' });
  }
  await notifyPromoted(ev.title, ev.id, promoted);
  return { id: regId, status: 'REJECTED' as const, promoted: promoted.length };
}

async function notifyPromoted(title: string, eventId: string, promoted: FamEventRegistration[]) {
  const to = promoted.filter((p) => p.registeredById).map((p) => ({ clubId: p.clubId, userId: p.registeredById as string }));
  if (to.length) await notify(to, 'EVENT_REGISTRATION', `A place is confirmed: ${title}`, 'An entry on the waitlist has moved into a free place.', { eventId, link: 'events' });
}
