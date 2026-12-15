// Events Center — who is asking, what they may do, and the record it leaves.
//
// Authority is decided from live rows on every call, never from the client:
//
//   the Platform Owner   organises platform events, manages any event, decides
//                        which club events are published outside their club.
//   a club administrator CLUB_OWNER or CLUB_ADMIN in the club now open (the
//                        rank requireMembership('CLUB_ADMIN') asks for):
//                        organises the club's own events, enters the club.
//   a team's coach       a membership that manages the team (team-access):
//                        enters that team, or a player of it.
//   club staff           reads the club's entries, results and certificates.
//   any member           reads the catalogue.
//
// Every refused write is recorded (REJECTED) in the platform audit, beside the
// successful ones; club writes are also chained in the club's audit.

import { MembershipRole, Prisma, type FamEvent, type UserNotificationKind } from '@prisma/client';
import { prisma } from '../config/database';
import { ForbiddenError } from '../utils/errors';
import { logger } from '../utils/logger';
import { resolvePlatformAuthority } from '../platform/access-levels';
import { meetsMembershipRank } from '../middleware/tenant.middleware';
import { isClubStaffRole, TEAM_MANAGING_ROLES } from '../identity/team-access.service';
import { writePlatformAudit } from '../middleware/admin-rbac.middleware';
import { appendAuditEventAsync } from '../security/audit-chain.service';
import { runAsSystem } from '../security/db-context';
import { publish } from '../platform/events/bus';
import type { PlatformEventName } from '../platform/events/contracts';
import { type ClubLens, countryKey, isExternal } from './rules';

export interface EventActor {
  userId: string;
  clubId: string | null;
  role?: string | null;
  isPlatformOwner?: boolean;
  ipAddress?: string | null;
  userAgent?: string | null;
}

export interface Authority {
  owner: boolean;
  roles: MembershipRole[];
  /** CLUB_OWNER / CLUB_ADMIN here, or the Owner acting in the club. */
  clubAdmin: boolean;
  /** Any staff role here (not a player, parent or device), or the Owner. */
  staff: boolean;
  /** A club-wide membership that manages teams: every team of the club is theirs to enter. */
  clubWideManage: boolean;
  /** Teams this person manages by assignment. */
  managedTeamIds: string[];
}

const authorityMemo = new WeakMap<EventActor, Promise<Authority>>();

/** The caller's authority in the club now open. Memoised per actor object, i.e. per request. */
export function authorityOf(actor: EventActor): Promise<Authority> {
  let hit = authorityMemo.get(actor);
  if (!hit) {
    hit = (async () => {
      const owner = await resolvePlatformAuthority({ userId: actor.userId, role: actor.role ?? null, isPlatformOwner: actor.isPlatformOwner });
      const rows = actor.clubId
        ? await prisma.membership.findMany({ where: { userId: actor.userId, clubId: actor.clubId, isActive: true }, select: { role: true, teamId: true } })
        : [];
      const roles = rows.map((r) => r.role);
      return {
        owner,
        roles,
        clubAdmin: owner || meetsMembershipRank(roles, MembershipRole.CLUB_ADMIN),
        staff: owner || roles.some((r) => isClubStaffRole(r)),
        clubWideManage: owner || rows.some((r) => !r.teamId && TEAM_MANAGING_ROLES.has(r.role)),
        managedTeamIds: rows.filter((r) => r.teamId && TEAM_MANAGING_ROLES.has(r.role)).map((r) => r.teamId as string),
      };
    })();
    authorityMemo.set(actor, hit);
  }
  return hit;
}

/** May this caller organise (edit, publish, run) this event? */
export async function canManage(actor: EventActor, ev: Pick<FamEvent, 'scope' | 'ownerClubId'>): Promise<boolean> {
  const a = await authorityOf(actor);
  if (a.owner) return true;
  return ev.scope === 'CLUB' && !!actor.clubId && ev.ownerClubId === actor.clubId && a.clubAdmin;
}

export async function requireClub(actor: EventActor): Promise<string> {
  if (!actor.clubId) throw new ForbiddenError('Open a club to use its Events Center');
  return actor.clubId;
}

/** What the club is, for targeting: its country and every one of its teams. */
export async function lensOf(clubId: string): Promise<ClubLens> {
  const [club, teams] = await Promise.all([
    prisma.club.findUnique({ where: { id: clubId }, select: { country: true } }),
    prisma.team.findMany({ where: { clubId }, select: { id: true } }),
  ]);
  return { clubId, country: club?.country ? countryKey(club.country) : null, teamIds: teams.map((t) => t.id) };
}

/**
 * Run an organiser's read or write that reaches entries of other clubs.
 * Only after `canManage` has said yes; a club-internal event never leaves its
 * club, so it stays in the club's own database context.
 */
export function asOrganiser<T>(ev: Pick<FamEvent, 'scope' | 'visibility' | 'publication'>, fn: () => Promise<T>): Promise<T> {
  // Awaited inside the system context: a Prisma query is lazy and would otherwise run after the context has closed.
  return isExternal(ev) ? runAsSystem('events-organizer', async () => await fn()) : fn();
}

// ── Audit ────────────────────────────────────────────────────────────────────

export interface AuditTarget { id: string | null; ownerClubId?: string | null }

/** A successful write: the platform audit always, the club's chain when the event is a club's. */
export async function auditWrite(actor: EventActor, action: string, target: AuditTarget, metadata?: Record<string, unknown>): Promise<void> {
  const clubId = target.ownerClubId ?? null;
  await writePlatformAudit({
    userId: actor.userId || null, clubId, action: `events.${action}`, category: 'OTHER',
    resourceType: 'FamEvent', resourceId: target.id, metadata: metadata ?? null,
    ipAddress: actor.ipAddress ?? null, userAgent: actor.userAgent ? String(actor.userAgent).slice(0, 300) : null,
    result: 'SUCCESS',
  });
  const chainClub = clubId ?? actor.clubId;
  if (chainClub) {
    appendAuditEventAsync({
      actor: { userId: actor.userId, clubId: chainClub, ipAddress: actor.ipAddress ?? null, userAgent: actor.userAgent ?? null },
      action: `EVENT_${action.toUpperCase().replace(/[^A-Z0-9]+/g, '_')}`, entityType: 'FamEvent', entityId: target.id ?? undefined,
      payload: metadata ?? {},
    });
  }
}

/** A refused write, recorded, then raised unchanged. */
export async function refuse(actor: EventActor, action: string, target: AuditTarget, err: Error): Promise<never> {
  await writePlatformAudit({
    userId: actor.userId || null, clubId: null, action: `events.${action}`, category: 'OTHER',
    resourceType: 'FamEvent', resourceId: target.id,
    metadata: { actingClubId: actor.clubId, ownerClubId: target.ownerClubId ?? null },
    ipAddress: actor.ipAddress ?? null, userAgent: actor.userAgent ? String(actor.userAgent).slice(0, 300) : null,
    result: 'REJECTED', message: err.message.slice(0, 300),
  });
  throw err;
}

/** The domain event, on the platform bus (agents, analytics, the data pulse subscribe to it). Never fails the caller. */
export function emit(name: PlatformEventName, actor: EventActor | null, clubId: string | null, payload: Record<string, unknown>): void {
  try {
    publish({
      name,
      actor: actor ? { type: actor.isPlatformOwner ? 'PLATFORM_OWNER' : 'USER', id: actor.userId } : { type: 'SYSTEM' },
      scope: { clubId },
      payload,
    });
  } catch (err) {
    logger.warn('[events] bus publish failed', { name, err: (err as Error).message });
  }
}

// ── Notifications (the in-app inbox) ────────────────────────────────────────

export interface Recipient { clubId: string; userId: string }

/** Write inbox rows in chunks. Never throws: a notice that failed is logged, the action stands. */
export async function notify(recipients: Recipient[], kind: UserNotificationKind, title: string, body: string | null, payload: Record<string, unknown>): Promise<number> {
  const seen = new Set<string>();
  const rows = recipients.filter((r) => {
    const k = `${r.clubId}:${r.userId}`;
    if (!r.userId || !r.clubId || seen.has(k)) return false;
    seen.add(k); return true;
  });
  let sent = 0;
  for (let i = 0; i < rows.length; i += 1000) {
    const chunk = rows.slice(i, i + 1000);
    try {
      await prisma.userNotification.createMany({
        data: chunk.map((r) => ({ clubId: r.clubId, userId: r.userId, kind, title: title.slice(0, 200), body, payload: payload as Prisma.InputJsonValue })),
      });
      sent += chunk.length;
    } catch (err) {
      logger.warn('[events] notification batch failed', { kind, err: (err as Error).message });
    }
  }
  return sent;
}

/** The people who run clubs: administrators and the coaches who manage teams. Read across clubs on a named path. */
export async function clubLeadsOf(clubIds: string[], cap = 20_000): Promise<Recipient[]> {
  if (!clubIds.length) return [];
  const roles = [MembershipRole.CLUB_OWNER, MembershipRole.CLUB_ADMIN, ...Array.from(TEAM_MANAGING_ROLES)];
  return runAsSystem('events-announce', async () => {
    const out: Recipient[] = [];
    for (let i = 0; i < clubIds.length && out.length < cap; i += 500) {
      const rows = await prisma.membership.findMany({
        where: { clubId: { in: clubIds.slice(i, i + 500) }, isActive: true, role: { in: Array.from(new Set(roles)) } },
        select: { clubId: true, userId: true }, take: cap - out.length,
      });
      out.push(...rows);
    }
    return out;
  });
}

/** Who entered: the person who made each active entry, for notices about the event. */
export async function entrantsOf(eventId: string, statuses: Array<'REGISTERED' | 'WAITLISTED'> = ['REGISTERED', 'WAITLISTED']): Promise<Recipient[]> {
  return runAsSystem('events-announce', async () => {
    const rows = await prisma.famEventRegistration.findMany({
      where: { eventId, status: { in: statuses }, registeredById: { not: null } },
      select: { clubId: true, registeredById: true }, take: 20_000,
    });
    return rows.map((r) => ({ clubId: r.clubId, userId: r.registeredById as string }));
  });
}
