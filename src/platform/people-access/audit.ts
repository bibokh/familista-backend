// People & Access — the security audit, and the overview's figures.
//
// Three trails the platform already writes, read side by side:
//   · PLATFORM   PlatformAuditLog — Owner and platform-admin actions, including
//                every refusal this center records as REJECTED;
//   · MEMBERSHIP MembershipAuditLog — grants, role changes, suspensions,
//                invitations, inside each club;
//   · SECURITY   SecurityEvent — sign-ins, lockouts, tenant mismatches.
//
// What leaves this file is a fixed shape. A row's stored payload is never
// passed through: from a membership snapshot only the role, the active flag
// and the invited address are read; from platform metadata only a reason and
// a role change; from a security event nothing but its kind. Passwords,
// tokens, links, medical fields and anything else a payload might hold cannot
// reach a response because nothing here copies a payload.

import type { Prisma } from '@prisma/client';
import { prisma } from '../../config/database';
import { PeopleActor, ownerRead, paging, text } from './shared';
import { roleChange, reasonFrom } from './users';
import { CONFIGURABLE_POLICIES } from './policies';

export type AuditSource = 'PLATFORM' | 'MEMBERSHIP' | 'SECURITY';

export interface AuditRow {
  source: AuditSource;
  id: string;
  at: Date;
  action: string;
  category: string | null;
  outcome: 'SUCCESS' | 'FAILURE' | 'REJECTED' | 'RECORDED';
  severity: string | null;
  actorId: string | null;
  targetType: string | null;
  targetId: string | null;
  clubId: string | null;
  change: { from: string | null; to: string | null } | null;
  reason: string | null;
  message: string | null;
}

/** Deeper than this, narrow the filters instead: a merged page reads every source up to its offset. */
const MAX_WINDOW = 2_000;

export interface AuditQuery {
  source?: unknown; search?: unknown; outcome?: unknown; clubId?: unknown; actorId?: unknown; targetId?: unknown;
  from?: unknown; to?: unknown; page?: unknown; pageSize?: unknown;
}

function dateOf(v: unknown): Date | null {
  if (typeof v !== 'string' || !v) return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d;
}

export async function searchAudit(actor: PeopleActor, q: AuditQuery) {
  await ownerRead(actor);
  const p = paging(q, 100, 25);
  const window = Math.min(p.skip + p.pageSize, MAX_WINDOW);
  const sources: AuditSource[] = q.source === 'PLATFORM' || q.source === 'MEMBERSHIP' || q.source === 'SECURITY'
    ? [q.source] : ['PLATFORM', 'MEMBERSHIP', 'SECURITY'];
  const search = text(q.search, 80);
  const clubId = text(q.clubId, 64) || null;
  const actorId = text(q.actorId, 64) || null;
  const targetId = text(q.targetId, 64) || null;
  const outcome = q.outcome === 'REJECTED' || q.outcome === 'SUCCESS' || q.outcome === 'FAILURE' ? q.outcome : null;
  const from = dateOf(q.from), to = dateOf(q.to);
  const at = from || to ? { ...(from ? { gte: from } : {}), ...(to ? { lte: to } : {}) } : undefined;

  const platformWhere: Prisma.PlatformAuditLogWhereInput = {
    ...(at ? { createdAt: at } : {}), ...(clubId ? { clubId } : {}), ...(actorId ? { userId: actorId } : {}),
    ...(targetId ? { resourceId: targetId } : {}), ...(outcome ? { result: outcome } : {}),
    ...(search ? { OR: [{ action: { contains: search, mode: 'insensitive' } }, { message: { contains: search, mode: 'insensitive' } }] } : {}),
  };
  // A membership row has no outcome column: every row records something that happened.
  const membershipWanted = !outcome || outcome === 'SUCCESS';
  const membershipWhere: Prisma.MembershipAuditLogWhereInput = {
    ...(at ? { createdAt: at } : {}), ...(clubId ? { clubId } : {}), ...(actorId ? { actorUserId: actorId } : {}),
    AND: [
      ...(targetId ? [{ OR: [{ membershipId: targetId }, { membership: { userId: targetId } }] }] : []),
      ...(search ? [{ reason: { contains: search, mode: 'insensitive' as const } }] : []),
    ],
  };
  // A security event is a recorded signal, not an outcome, and carries no text to search.
  const securityWanted = !outcome || outcome === 'REJECTED';
  const securityWhere: Prisma.SecurityEventWhereInput = {
    ...(at ? { createdAt: at } : {}), ...(clubId ? { clubId } : {}),
    AND: [...(actorId ? [{ actorId }] : []), ...(targetId ? [{ actorId: targetId }] : [])],
  };

  const want = (s: AuditSource) => sources.includes(s);
  const [pRows, pCount, mRows, mCount, sRows, sCount] = await Promise.all([
    want('PLATFORM') ? prisma.platformAuditLog.findMany({
      where: platformWhere, orderBy: { createdAt: 'desc' }, take: window,
      select: { id: true, createdAt: true, action: true, category: true, result: true, userId: true, resourceType: true, resourceId: true, clubId: true, metadata: true, message: true },
    }) : [],
    want('PLATFORM') ? prisma.platformAuditLog.count({ where: platformWhere }) : 0,
    want('MEMBERSHIP') && membershipWanted ? prisma.membershipAuditLog.findMany({
      where: membershipWhere, orderBy: { createdAt: 'desc' }, take: window,
      select: { id: true, createdAt: true, action: true, actorUserId: true, membershipId: true, clubId: true, before: true, after: true, reason: true },
    }) : [],
    want('MEMBERSHIP') && membershipWanted ? prisma.membershipAuditLog.count({ where: membershipWhere }) : 0,
    want('SECURITY') && securityWanted && !search ? prisma.securityEvent.findMany({
      where: securityWhere, orderBy: { createdAt: 'desc' }, take: window,
      select: { id: true, createdAt: true, kind: true, severity: true, actorId: true, clubId: true },
    }) : [],
    want('SECURITY') && securityWanted && !search ? prisma.securityEvent.count({ where: securityWhere }) : 0,
  ]);

  const rows: AuditRow[] = [
    ...pRows.map((r): AuditRow => {
      const meta = (r.metadata && typeof r.metadata === 'object' ? r.metadata : {}) as Record<string, unknown>;
      const from = typeof meta.from === 'string' ? meta.from : null;
      const to = typeof meta.to === 'string' ? meta.to : null;
      return {
        source: 'PLATFORM', id: r.id, at: r.createdAt, action: r.action, category: String(r.category),
        outcome: String(r.result) as AuditRow['outcome'], severity: null, actorId: r.userId,
        targetType: r.resourceType, targetId: r.resourceId, clubId: r.clubId,
        change: from || to ? { from, to } : null, reason: reasonFrom(r.metadata), message: r.message,
      };
    }),
    ...mRows.map((r): AuditRow => {
      const c = roleChange(r.before, r.after);
      return {
        source: 'MEMBERSHIP', id: r.id, at: r.createdAt, action: String(r.action), category: 'MEMBERSHIP',
        outcome: 'SUCCESS', severity: null, actorId: r.actorUserId, targetType: 'Membership', targetId: r.membershipId,
        clubId: r.clubId, change: c.from || c.to ? { from: c.from, to: c.to } : null, reason: r.reason, message: null,
      };
    }),
    ...sRows.map((r): AuditRow => ({
      source: 'SECURITY', id: r.id, at: r.createdAt, action: String(r.kind), category: 'SECURITY',
      outcome: 'RECORDED', severity: String(r.severity), actorId: r.actorId, targetType: null, targetId: null,
      clubId: r.clubId, change: null, reason: null, message: null,
    })),
  ].sort((a, b) => b.at.getTime() - a.at.getTime() || a.id.localeCompare(b.id));

  const pageRows = rows.slice(p.skip, p.skip + p.pageSize);
  const ids = [...new Set(pageRows.map((r) => r.actorId).filter((x): x is string => !!x))];
  const clubIds = [...new Set(pageRows.map((r) => r.clubId).filter((x): x is string => !!x))];
  const [people, clubs] = await Promise.all([
    ids.length ? prisma.user.findMany({ where: { id: { in: ids } }, select: { id: true, firstName: true, lastName: true, email: true } }) : [],
    clubIds.length ? prisma.club.findMany({ where: { id: { in: clubIds } }, select: { id: true, name: true } }) : [],
  ]);
  const who = new Map(people.map((u) => [u.id, { name: `${u.firstName} ${u.lastName}`.trim(), email: u.email }]));
  const club = new Map(clubs.map((c) => [c.id, c.name]));
  return {
    total: Number(pCount) + Number(mCount) + Number(sCount),
    counts: { PLATFORM: Number(pCount), MEMBERSHIP: Number(mCount), SECURITY: Number(sCount) },
    page: p.page, pageSize: p.pageSize, maxWindow: MAX_WINDOW, truncated: p.skip + p.pageSize > MAX_WINDOW,
    rows: pageRows.map((r) => ({ ...r, actor: r.actorId ? who.get(r.actorId) ?? null : null, clubName: r.clubId ? club.get(r.clubId) ?? null : null })),
  };
}

/** The overview: counts the platform keeps, each from one query. */
export async function overviewFigures(actor: PeopleActor) {
  await ownerRead(actor);
  const now = new Date();
  const day = new Date(now.getTime() - 24 * 3600 * 1000);
  const week = new Date(now.getTime() - 7 * 24 * 3600 * 1000);
  const seated = { role: 'CLUB_OWNER' as const, isActive: true, status: 'ACTIVE' as const };
  const [
    users, suspended, signedInWeek, noClub, clubs, vacant, pendingPresidential, admins, adminsActive,
    sessions, sessionAccounts, audit24h, rejectedWeek, membershipWeek, policyChanges,
  ] = await Promise.all([
    prisma.user.count(),
    prisma.user.count({ where: { isActive: false } }),
    prisma.user.count({ where: { lastLoginAt: { gte: week } } }),
    prisma.user.count({ where: { memberships: { none: { isActive: true } } } }),
    prisma.club.count(),
    prisma.club.count({ where: { memberships: { none: seated } } }),
    prisma.clubInvitation.count({ where: { role: 'CLUB_OWNER', status: 'PENDING' } }),
    prisma.platformAdmin.groupBy({ by: ['role'], _count: { _all: true } }),
    prisma.platformAdmin.count({ where: { isActive: true } }),
    prisma.refreshToken.count({ where: { expiresAt: { gt: now } } }),
    prisma.refreshToken.groupBy({ by: ['userId'], where: { expiresAt: { gt: now } } }).then((g) => g.length),
    prisma.platformAuditLog.count({ where: { createdAt: { gte: day } } }),
    prisma.platformAuditLog.count({ where: { createdAt: { gte: week }, result: 'REJECTED' } }),
    prisma.membershipAuditLog.count({ where: { createdAt: { gte: week } } }),
    prisma.accessPolicyVersion.count({ where: { key: { in: CONFIGURABLE_POLICIES.map((d) => d.key) } } }),
  ]);
  const recentRejected = await prisma.platformAuditLog.findMany({
    where: { result: 'REJECTED' }, orderBy: { createdAt: 'desc' }, take: 6,
    select: { id: true, action: true, message: true, userId: true, createdAt: true },
  });
  return {
    users: { total: users, active: users - suspended, suspended, signedInThisWeek: signedInWeek, withoutClub: noClub },
    presidents: { clubs, seated: clubs - vacant, vacant, pendingInvitations: pendingPresidential },
    platformAdmins: { total: admins.reduce((n, r) => n + r._count._all, 0), active: adminsActive, byRole: admins.map((r) => ({ role: String(r.role), count: r._count._all })) },
    sessions: { active: sessions, accounts: sessionAccounts },
    audit: { last24h: audit24h, rejectedThisWeek: rejectedWeek, membershipChangesThisWeek: membershipWeek },
    policies: { configurable: CONFIGURABLE_POLICIES.length, changes: policyChanges },
    recentRejected: recentRejected.map((r) => ({ id: r.id, action: r.action, message: r.message, actorId: r.userId, at: r.createdAt })),
  };
}
