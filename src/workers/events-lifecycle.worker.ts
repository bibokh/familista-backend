// Events Center lifecycle worker
// ─────────────────────────────────────────────────────────────────────────────
// Readers never wait for this: every screen computes an event's state from the
// clock (rules.effectiveStatus). The worker makes the STORED state catch up, so
// queries, analytics and the Owner's counts that filter on it are right; sends
// the publication notices of an event whose publication time has come (or that
// a restart interrupted); and sends the reminder an event asked for, once.
//
// Batches are bounded (500 events per beat per kind of work), every update is
// conditional on the state it read, and every claim (announcedAt,
// reminderSentAt) is taken before the notices go, so a second process — or the
// same one after a crash — never sends one twice. It runs once across the
// deployment (src/infra/background-workers.ts) on the named database path
// `events-lifecycle`.

import { prisma } from '../config/database';
import { logger } from '../utils/logger';
import { runAsSystem } from '../security/db-context';
import { effectiveStatus } from '../events-center/rules';
import { announce } from '../events-center/manage.service';
import { entrantsOf, notify } from '../events-center/support';

const BEAT_MS = 60_000;
const BATCH = 500;
let timer: NodeJS.Timeout | null = null;
let running = false;

/** One beat. Exported for the tests, which run it against a real database at a chosen moment. */
export async function eventsLifecycleTick(now: Date = new Date()): Promise<{ moved: number; announced: number; reminded: number }> {
  return runAsSystem('events-lifecycle', async () => {
    let moved = 0, announced = 0, reminded = 0;

    const live = await prisma.famEvent.findMany({
      where: { status: { in: ['SCHEDULED', 'REGISTRATION_OPEN', 'ACTIVE'] }, publishedAt: { not: null } },
      orderBy: { updatedAt: 'asc' }, take: BATCH,
      select: { id: true, status: true, publishedAt: true, startsAt: true, endsAt: true, registrationOpensAt: true, registrationClosesAt: true },
    });
    for (const e of live) {
      const next = effectiveStatus(e, now);
      if (next === e.status) continue;
      const done = await prisma.famEvent.updateMany({
        where: { id: e.id, status: e.status },
        data: { status: next, ...(next === 'COMPLETED' ? { completedAt: now } : {}) },
      });
      moved += done.count;
    }

    const due = await prisma.famEvent.findMany({
      where: { announcedAt: null, publishedAt: { lte: now }, status: { notIn: ['DRAFT', 'CANCELLED', 'ARCHIVED', 'COMPLETED'] } },
      select: { id: true }, take: BATCH,
    });
    for (const e of due) { if (await announce(e.id)) announced++; }

    const reminders = await prisma.famEvent.findMany({
      where: {
        reminderHours: { not: null }, reminderSentAt: null, startsAt: { gt: now },
        publishedAt: { lte: now }, status: { notIn: ['DRAFT', 'CANCELLED', 'ARCHIVED', 'COMPLETED'] },
      },
      select: { id: true, title: true, startsAt: true, reminderHours: true }, orderBy: { startsAt: 'asc' }, take: BATCH,
    });
    for (const e of reminders) {
      if (e.startsAt.getTime() - (e.reminderHours as number) * 3_600_000 > now.getTime()) continue;
      const claimed = await prisma.famEvent.updateMany({ where: { id: e.id, reminderSentAt: null }, data: { reminderSentAt: now } });
      if (!claimed.count) continue;
      await notify(await entrantsOf(e.id, ['REGISTERED']), 'EVENT_REMINDER', `Starting soon: ${e.title}`,
        `Starts ${e.startsAt.toISOString()}.`, { eventId: e.id, startsAt: e.startsAt.toISOString(), link: 'events' });
      reminded++;
    }
    return { moved, announced, reminded };
  });
}

export function startEventsLifecycleWorker(): void {
  if (timer) return;
  timer = setInterval(() => {
    if (running) return;
    running = true;
    eventsLifecycleTick()
      .then((r) => { if (r.moved || r.announced || r.reminded) logger.info('[events-lifecycle] beat', r); })
      .catch((err) => logger.warn('[events-lifecycle] beat failed', { err: (err as Error).message }))
      .finally(() => { running = false; });
  }, BEAT_MS);
  if (typeof timer.unref === 'function') timer.unref();
}

export function stopEventsLifecycleWorker(): void {
  if (timer) { clearInterval(timer); timer = null; }
}
