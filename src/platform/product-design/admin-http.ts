/**
 * Familista Design Studio — the HTTP handlers of the studio's central administration (Design System Control →
 * Product Design Studio) and of a club's own catalogue, analytics and design assistance.
 *
 *   Owner (src/routes/product-design.routes.ts, behind authenticate and assertPlatformOwner):
 *     GET  /analytics                                  every workspace's design analytics
 *     GET  /catalogue/materials | /catalogue/products  the catalogue
 *     PUT  /catalogue/materials/:key                   create or replace a material
 *     PUT  /catalogue/products/:templateKey            a product's platform settings
 *     GET  /workspaces?kind=club|creator&q=&offset=    the workspaces, a page at a time
 *     GET  /workspaces/:kind/:id                       one workspace: its records, its overrides, its catalogue
 *     PUT  /workspaces/:kind/:id/overrides/:templateKey  set or clear one override
 *   Club (src/routes/club-design.routes.ts, behind the club's design roles and its studio):
 *     GET  /catalogue, GET /analytics, POST /assist, GET /assist, GET /assist/:jobId
 *
 * Every write is validated here with zod, then audited by its service.
 */
import type { Request, RequestHandler, Response } from 'express';
import { z } from 'zod';
import { prisma } from '../../config/database';
import { NotFoundError } from '../../utils/errors';
import type { DesignActor } from './service';
import { MATERIAL_CATEGORIES, PRINT_METHODS, FORMS, effectiveCatalogue, listMaterials, listOverrides, listProducts, saveMaterial, saveOverride, saveProduct, type Workspace } from './catalogue.service';
import { designAnalytics } from './analytics.service';
import { listJobs, readJob, requestAssist } from './assist.service';
import { clubStudioEnabled } from './entitlements';

function actorOf(req: Request): DesignActor {
  const ua = req.headers['user-agent'];
  return { userId: req.user?.id ?? '', ipAddress: req.ip ?? null, userAgent: typeof ua === 'string' ? ua.slice(0, 400) : null, correlationId: req.requestId ?? null };
}
function handler(work: (req: Request, res: Response) => Promise<void>): RequestHandler {
  return async (req, res, next) => { try { await work(req, res); } catch (err) { next(err); } };
}
const ok = (res: Response, data: unknown) => { res.json({ success: true, data }); };

const Key = z.string().regex(/^[a-z0-9][a-z0-9-]{1,47}$/);
const TemplateKey = z.string().regex(/^[a-z0-9][a-z0-9.-]{1,79}$/);
const Id = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);
const Text = (max: number) => z.string().trim().min(1).max(max);
const Minor = z.number().int().min(0).max(100_000_000);
const Currency = z.string().regex(/^[A-Z]{3}$/);
const Size = z.string().min(1).max(8);
const Uuid = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);

const MaterialBody = z.object({
  name: Text(80), category: z.enum(MATERIAL_CATEGORIES), composition: z.string().trim().max(160).nullable().optional(),
  weightGsm: z.number().int().min(1).max(2000).nullable().optional(), forms: z.array(z.enum(FORMS)).min(1).max(3),
  printMethods: z.array(z.enum(PRINT_METHODS)).max(4), properties: z.array(Text(40)).max(12),
  unitCostMinor: Minor.nullable().optional(), currency: Currency.nullable().optional(), active: z.boolean().optional(), synthetic: z.boolean().optional(),
}).strict().refine((b) => b.unitCostMinor == null || !!b.currency, { message: 'A cost needs its currency' });
const ProductBody = z.object({
  enabled: z.boolean().optional(), sizes: z.array(Size).min(1).max(20).optional(), materialKeys: z.array(Key).max(20).optional(),
  basePriceMinor: Minor.nullable().optional(), currency: Currency.nullable().optional(), minQuantity: z.number().int().min(1).max(100_000).nullable().optional(),
}).strict().refine((b) => Object.keys(b).length > 0, { message: 'Name at least one setting' })
  .refine((b) => b.basePriceMinor == null || !!b.currency, { message: 'A price needs its currency' });
const OverrideBody = z.object({ enabled: z.boolean().nullable().optional(), materialKeys: z.array(Key).max(20).optional(), basePriceMinor: Minor.nullable().optional() }).strict();
const WorkspaceKind = z.enum(['club', 'creator']);
const ListQuery = z.object({ kind: WorkspaceKind.default('club'), q: z.string().trim().max(80).optional(), offset: z.coerce.number().int().min(0).max(1_000_000).default(0),
  limit: z.coerce.number().int().min(1).max(100).default(50) });
const AssistBody = z.object({ agent: z.string().regex(/^DESIGN_[A-Z]+$/), projectId: Uuid.optional(), collectionId: Uuid.optional() }).strict();

function workspaceOf(kind: string, id: string): Workspace {
  return WorkspaceKind.parse(kind) === 'club' ? { kind: 'CLUB', clubId: Id.parse(id) } : { kind: 'PERSONAL', creatorId: Id.parse(id) };
}

// ── Owner ───────────────────────────────────────────────────────────────────
export const ownerAnalytics = handler(async (_req, res) => ok(res, await designAnalytics()));
export const ownerMaterials = handler(async (_req, res) => ok(res, { materials: await listMaterials() }));
export const ownerSaveMaterial = handler(async (req, res) => ok(res, { material: await saveMaterial(actorOf(req), { key: Key.parse(req.params.key), ...MaterialBody.parse(req.body ?? {}) }) }));
export const ownerProducts = handler(async (_req, res) => ok(res, { products: await listProducts() }));
export const ownerSaveProduct = handler(async (req, res) => ok(res, { product: await saveProduct(actorOf(req), TemplateKey.parse(req.params.templateKey), ProductBody.parse(req.body ?? {})) }));

/** The workspaces, a page at a time: what scales to a thousand clubs. Counts are read for the page alone. */
export const ownerWorkspaces = handler(async (req, res) => {
  const q = ListQuery.parse(req.query ?? {});
  if (q.kind === 'club') {
    const where = q.q ? { name: { contains: q.q, mode: 'insensitive' as const } } : {};
    const [total, clubs] = await Promise.all([
      prisma.club.count({ where }),
      prisma.club.findMany({ where, orderBy: [{ name: 'asc' }, { id: 'asc' }], skip: q.offset, take: q.limit, select: { id: true, name: true, plan: true } }),
    ]);
    const ids = clubs.map((c) => c.id);
    const designs = await prisma.designProject.groupBy({ by: ['clubId'], where: { clubId: { in: ids }, archivedAt: null }, _count: { _all: true } });
    const n = new Map(designs.map((d) => [d.clubId, d._count._all]));
    const studio = await Promise.all(ids.map((id) => clubStudioEnabled(id)));
    ok(res, { kind: 'club', total, offset: q.offset, limit: q.limit,
      workspaces: clubs.map((c, i) => ({ id: c.id, name: c.name, plan: c.plan, designs: n.get(c.id) ?? 0, studio: studio[i] })) });
    return;
  }
  const where = q.q ? { displayName: { contains: q.q, mode: 'insensitive' as const } } : {};
  const [total, creators] = await Promise.all([
    prisma.creatorAccount.count({ where }),
    prisma.creatorAccount.findMany({ where, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], skip: q.offset, take: q.limit, select: { id: true, displayName: true, status: true } }),
  ]);
  const ids = creators.map((c) => c.id);
  const designs = await prisma.designProject.groupBy({ by: ['creatorId'], where: { creatorId: { in: ids }, archivedAt: null }, _count: { _all: true } });
  const n = new Map(designs.map((d) => [d.creatorId, d._count._all]));
  ok(res, { kind: 'creator', total, offset: q.offset, limit: q.limit,
    workspaces: creators.map((c) => ({ id: c.id, name: c.displayName, status: c.status, designs: n.get(c.id) ?? 0 })) });
});

/** One workspace for the Owner: its records counted, its designs listed (metadata, never a document), its overrides. */
export const ownerWorkspace = handler(async (req, res) => {
  const w = workspaceOf(String(req.params.kind), String(req.params.id));
  const own = w.kind === 'CLUB' ? { clubId: w.clubId } : { creatorId: w.creatorId };
  const exists = w.kind === 'CLUB' ? await prisma.club.findUnique({ where: { id: w.clubId }, select: { id: true, name: true } })
    : await prisma.creatorAccount.findUnique({ where: { id: w.creatorId }, select: { id: true, displayName: true } });
  if (!exists) throw new NotFoundError(w.kind === 'CLUB' ? 'Club' : 'Creator');
  const [projects, revisions, collections, rosters, brandKits, approvals, requests, overrides, catalogue] = await Promise.all([
    prisma.designProject.findMany({ where: own, orderBy: { updatedAt: 'desc' }, take: 50,
      select: { id: true, name: true, templateKey: true, headRevision: true, updatedAt: true, archivedAt: true } }),
    prisma.designRevision.count({ where: { project: own } }),
    prisma.designCollection.count({ where: { ...own, archivedAt: null } }),
    prisma.designRoster.count({ where: { ...own, archivedAt: null } }),
    prisma.designBrandKit.count({ where: own }),
    prisma.designApproval.count({ where: own }),
    prisma.manufacturingRequest.count({ where: own }),
    listOverrides(w), effectiveCatalogue(w),
  ]);
  ok(res, {
    workspace: { kind: w.kind === 'CLUB' ? 'club' : 'creator', id: exists.id, name: 'name' in exists ? exists.name : exists.displayName },
    counts: { designs: projects.length, revisions, collections, rosters, brandKits, approvals, requests },
    designs: projects.map((p) => ({ ...p, archived: !!p.archivedAt, archivedAt: undefined })),
    overrides, catalogue,
  });
});
export const ownerSaveOverride = handler(async (req, res) => {
  const w = workspaceOf(String(req.params.kind), String(req.params.id));
  ok(res, { catalogue: await saveOverride(actorOf(req), w, TemplateKey.parse(req.params.templateKey), OverrideBody.parse(req.body ?? {})) });
});

// ── Club ────────────────────────────────────────────────────────────────────
const clubOf = (req: Request) => ({ userId: req.user?.id ?? '', clubId: req.user?.clubId ?? '' });
export const clubCatalogue = handler(async (req, res) => ok(res, await effectiveCatalogue({ kind: 'CLUB', clubId: clubOf(req).clubId })));
export const clubAnalytics = handler(async (req, res) => ok(res, await designAnalytics({ clubId: clubOf(req).clubId })));
export const clubAssist = handler(async (req, res) => {
  const b = AssistBody.parse(req.body ?? {});
  res.status(201).json({ success: true, data: { job: await requestAssist(clubOf(req), b.agent, { projectId: b.projectId, collectionId: b.collectionId }) } });
});
export const clubAssistJobs = handler(async (req, res) => ok(res, await listJobs(clubOf(req).clubId)));
export const clubAssistJob = handler(async (req, res) => ok(res, { job: await readJob(clubOf(req).clubId, Uuid.parse(req.params.jobId)) }));
