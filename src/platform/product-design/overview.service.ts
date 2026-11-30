/**
 * The Product Design Studio, seen whole by the Platform Owner: what Design System Control's Product Design Studio
 * section reads. Every figure is a count of real rows, a configuration, or a registry entry; nothing is estimated, and a
 * capability that does not exist yet is said not to exist (`notImplemented`) rather than drawn empty.
 *
 * Owner-only (the router's assertPlatformOwner): the Owner's requests run on the named system path, so every club's and
 * creator's rows are counted, never shown — no design, name or address leaves here, only counts, keys and states.
 */
import { prisma } from '../../config/database';
import { templateCatalogue } from './core';
import { CLUB_DESIGN_ROLES } from './service';
import { ownerReadiness } from '../commercial/readiness.service';
import { PLATFORM_AGENT_MANIFESTS } from '../agents/catalog';
import { RLS_PILOT_MODELS } from '../../security/db-context';

/** The design ecosystem's tables under row-level security: the canonical list's own rows, never a second copy of it. */
export const DESIGN_TENANT_TABLES = Object.freeze([...RLS_PILOT_MODELS].filter((t) => /^(Design|Manufacturing|Commercial|PaymentEvent)/.test(t)));
/** The guards only SQL holds, by trigger name: the project guard, immutable revisions and approvals, the roster's club. */
const DESIGN_GUARDS = Object.freeze(['DesignProject_guard', 'DesignRevision_immutable', 'DesignRevision_no_truncate', 'DesignApproval_immutable', 'DesignApproval_no_truncate', 'DesignCollection_roster_club']);
/** The audit actions that are the design ecosystem's own. */
const ACTIVITY_PREFIXES = Object.freeze(['design.', 'manufacturing.', 'commercial.', 'creator.']);

const countBy = <K extends string>(rows: Array<{ _count: { _all: number } } & Record<K, unknown>>, key: K) =>
  Object.fromEntries(rows.map((r) => [String(r[key]), r._count._all]));

export async function designOverview() {
  const [projects, revisions, brandKits, rosters, collections, comments, approvals, shares,
    requests, quotes, perClub, clubs, auditRows, rls, guards, readiness] = await Promise.all([
    prisma.designProject.groupBy({ by: ['ownerKind'], where: { archivedAt: null }, _count: { _all: true } }),
    prisma.designRevision.count(),
    prisma.designBrandKit.count(),
    prisma.designRoster.count({ where: { archivedAt: null } }),
    prisma.designCollection.count({ where: { archivedAt: null } }),
    prisma.designReviewComment.count(),
    prisma.designApproval.count(),
    prisma.designShare.count({ where: { revokedAt: null } }),
    prisma.manufacturingRequest.groupBy({ by: ['status'], _count: { _all: true } }),
    prisma.manufacturingQuote.count(),
    prisma.designProject.groupBy({ by: ['clubId'], where: { archivedAt: null, clubId: { not: null } }, _count: { _all: true } }),
    prisma.club.count(),
    prisma.platformAuditLog.findMany({
      where: { OR: ACTIVITY_PREFIXES.map((p) => ({ action: { startsWith: p } })) },
      orderBy: { createdAt: 'desc' }, take: 25,
      select: { action: true, createdAt: true, clubId: true, creatorId: true },
    }),
    prisma.$queryRaw<Array<{ table: string; enabled: boolean; forced: boolean; policies: number }>>`
      SELECT c.relname AS "table", c.relrowsecurity AS enabled, c.relforcerowsecurity AS forced,
             (SELECT count(*)::int FROM pg_policy p WHERE p.polrelid = c.oid) AS policies
        FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relname = ANY(${[...DESIGN_TENANT_TABLES]})`,
    prisma.$queryRaw<Array<{ name: string }>>`
      SELECT t.tgname AS name FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public' AND NOT t.tgisinternal AND t.tgname = ANY(${[...DESIGN_GUARDS]})`,
    ownerReadiness(),
  ]);
  const byKind = countBy(projects as never, 'ownerKind');
  const templates = templateCatalogue();
  const designAgents = PLATFORM_AGENT_MANIFESTS.filter((a) => /design|kit|apparel|garment/i.test(`${a.id} ${a.title} ${a.domain}`));
  const rlsByTable = new Map(rls.map((r) => [r.table, r]));
  const present = new Set(guards.map((g) => g.name));
  return {
    workspaces: {
      clubs, clubsWithStudio: readiness.clubsReleased, clubsWithDesigns: perClub.length,
      designsByClub: Object.fromEntries(perClub.map((r) => [String(r.clubId), r._count._all])),
      designRoles: [...CLUB_DESIGN_ROLES], decisionRole: 'CLUB_ADMIN',
    },
    designs: {
      club: byKind.CLUB ?? 0, creator: byKind.PERSONAL ?? 0, platform: byKind.PLATFORM ?? 0,
      revisions, brandKits, rosters, collections, reviewComments: comments, approvals, liveShares: shares,
    },
    catalogue: {
      templates, garments: [...new Set(templates.map((t) => t.form))].sort(),
    },
    manufacturing: {
      suppliers: readiness.suppliers, requests: countBy(requests as never, 'status'), quotes,
      quotationsPossible: readiness.suppliers.verified > 0,
    },
    commercial: { plans: readiness.plans, payments: readiness.payments, email: readiness.email, creators: readiness.creators },
    agents: {
      registered: PLATFORM_AGENT_MANIFESTS.length, design: designAgents.map((a) => ({ id: a.id, title: a.title, domain: a.domain })),
      assistance: 'deterministic',
    },
    activity: auditRows.map((r) => ({ action: r.action, at: r.createdAt, scope: r.clubId ? 'club' : r.creatorId ? 'creator' : 'platform' })),
    governance: {
      tenantTables: DESIGN_TENANT_TABLES.map((t) => {
        const r = rlsByTable.get(t);
        return { table: t, protected: !!(r && r.enabled && r.forced && r.policies > 0), policies: r ? r.policies : 0 };
      }),
      guards: DESIGN_GUARDS.map((g) => ({ name: g, present: present.has(g) })),
    },
    notImplemented: ['materials', 'design-agents', 'design-analytics'],
  };
}
