/**
 * Familista Design Studio — the catalogue: materials and fabrics, each released template's product settings, and one
 * workspace's overrides of them. Administered by the Platform Owner in Design System Control → Product Design Studio.
 *
 *   platform default   DesignMaterial, DesignProductSetting (no tenant, Owner-written)
 *   workspace override DesignWorkspaceSetting (one club's or one creator's, under row-level security): a null field
 *                      follows the platform; a set one replaces it for that workspace alone
 *   effective          what a workspace is offered: the templates, each with its sizes, materials and price, and where
 *                      each value came from ('platform' | 'workspace' | 'default')
 *
 * Every Owner change is one audited transaction ('design.catalogue.*') and one fabric event. Nothing here is a supplier,
 * a certification or a binding price: a price is a configured estimate, and an unpriced product says so.
 */
import { Prisma } from '@prisma/client';
import { prisma } from '../../config/database';
import { BadRequestError, NotFoundError } from '../../utils/errors';
import { ownerAudit } from '../manufacturing/supplier.service';
import { publishDesignEvent } from '../../fabric/producers/design.producer';
import { templateCatalogue } from './core';
import { rosterSizes } from './roster-core';
import type { DesignActor } from './service';

export const MATERIAL_CATEGORIES = Object.freeze(['FABRIC', 'TRIM', 'PRINT'] as const);
/** The decoration methods, in the suppliers' own vocabulary (ManufacturingSupplier.methods). */
export const PRINT_METHODS = Object.freeze(['SUBLIMATION', 'SCREEN_PRINT', 'HEAT_TRANSFER', 'EMBROIDERY'] as const);
export const FORMS = Object.freeze(['top', 'shorts', 'socks'] as const);
export type Form = (typeof FORMS)[number];

export interface MaterialInput {
  key: string; name: string; category: (typeof MATERIAL_CATEGORIES)[number]; composition?: string | null; weightGsm?: number | null;
  forms: Form[]; printMethods: string[]; properties: string[]; unitCostMinor?: number | null; currency?: string | null;
  active?: boolean; synthetic?: boolean;
}
export interface ProductPatch { enabled?: boolean; sizes?: string[]; materialKeys?: string[]; basePriceMinor?: number | null; currency?: string | null; minQuantity?: number | null }
export interface OverridePatch { enabled?: boolean | null; materialKeys?: string[]; basePriceMinor?: number | null }
export type Workspace = { kind: 'CLUB'; clubId: string } | { kind: 'PERSONAL'; creatorId: string };

const MATERIAL_SELECT = {
  key: true, name: true, category: true, composition: true, weightGsm: true, forms: true, printMethods: true, properties: true,
  unitCostMinor: true, currency: true, active: true, synthetic: true, updatedAt: true,
} as const;

export function listMaterials(opts: { activeOnly?: boolean } = {}) {
  return prisma.designMaterial.findMany({ where: opts.activeOnly ? { active: true } : {}, orderBy: [{ category: 'asc' }, { name: 'asc' }], select: MATERIAL_SELECT });
}

/** Creates or replaces one material, by its key. */
export async function saveMaterial(actor: DesignActor, input: MaterialInput) {
  const data = {
    name: input.name, category: input.category, composition: input.composition ?? null, weightGsm: input.weightGsm ?? null,
    forms: [...new Set(input.forms)], printMethods: [...new Set(input.printMethods)], properties: [...new Set(input.properties)],
    unitCostMinor: input.unitCostMinor ?? null, currency: input.unitCostMinor == null ? null : (input.currency ?? null),
    active: input.active ?? true, synthetic: input.synthetic ?? false, updatedById: actor.userId,
  };
  const row = await prisma.$transaction(async (tx) => {
    const before = await tx.designMaterial.findUnique({ where: { key: input.key }, select: { id: true } });
    const saved = await tx.designMaterial.upsert({ where: { key: input.key }, create: { key: input.key, ...data }, update: data, select: { id: true, ...MATERIAL_SELECT } });
    await ownerAudit(tx, actor, { action: before ? 'design.catalogue.material.updated' : 'design.catalogue.material.created', resourceType: 'DesignMaterial',
      resourceId: saved.id, metadata: { key: input.key, active: data.active, synthetic: data.synthetic }, message: 'A catalogue material was saved' });
    return saved;
  });
  publishDesignEvent('design.catalogue.changed', { kind: 'PLATFORM' }, { part: 'material' }, actor.userId);
  const { id: _id, ...rest } = row;
  return rest;
}

/** A template's platform default, as stored or as the template implies when nothing is stored. */
function productDefault(t: { key: string; form: Form }) {
  return { enabled: true, sizes: [...(rosterSizes()[t.form] ?? [])], materialKeys: [] as string[], basePriceMinor: null as number | null, currency: null as string | null, minQuantity: null as number | null, configured: false };
}

/** Every released template with its platform settings (stored, or its defaults). */
export async function listProducts() {
  const rows = await prisma.designProductSetting.findMany({ select: { templateKey: true, enabled: true, sizes: true, materialKeys: true, basePriceMinor: true, currency: true, minQuantity: true, updatedAt: true } });
  const byKey = new Map(rows.map((r) => [r.templateKey, r]));
  return templateCatalogue().map((t) => {
    const r = byKey.get(t.key);
    const d = productDefault(t);
    return {
      key: t.key, version: t.version, name: t.name, form: t.form, surfaces: t.surfaces,
      ...(r ? { enabled: r.enabled, sizes: r.sizes.length ? r.sizes : d.sizes, materialKeys: r.materialKeys, basePriceMinor: r.basePriceMinor, currency: r.currency, minQuantity: r.minQuantity, configured: true } : d),
    };
  });
}

function templateOf(key: string) {
  const t = templateCatalogue().find((x) => x.key === key);
  if (!t) throw new NotFoundError('Template');
  return t;
}

/** Validates sizes against the form's sizes and materials against the catalogue; throws a 400-shaped error otherwise. */
async function checkSizesAndMaterials(form: Form, sizes: string[] | undefined, materialKeys: string[] | undefined): Promise<void> {
  if (sizes) {
    const allowed = new Set(rosterSizes()[form]);
    const bad = sizes.filter((s) => !allowed.has(s));
    if (bad.length) throw new BadRequestError(`Sizes not offered for ${form}: ${bad.join(', ')}`);
  }
  if (materialKeys && materialKeys.length) {
    const found = await prisma.designMaterial.findMany({ where: { key: { in: materialKeys } }, select: { key: true, forms: true } });
    const known = new Map(found.map((m) => [m.key, m.forms]));
    const bad = materialKeys.filter((k) => !known.has(k) || !(known.get(k) ?? []).includes(form));
    if (bad.length) throw new BadRequestError(`Materials unknown or not for ${form}: ${bad.join(', ')}`);
  }
}

export async function saveProduct(actor: DesignActor, templateKey: string, patch: ProductPatch) {
  const t = templateOf(templateKey);
  await checkSizesAndMaterials(t.form, patch.sizes, patch.materialKeys);
  const d = productDefault(t);
  await prisma.$transaction(async (tx) => {
    const saved = await tx.designProductSetting.upsert({
      where: { templateKey },
      create: { templateKey, enabled: patch.enabled ?? true, sizes: patch.sizes ?? d.sizes, materialKeys: patch.materialKeys ?? [], basePriceMinor: patch.basePriceMinor ?? null,
        currency: patch.basePriceMinor == null ? null : (patch.currency ?? null), minQuantity: patch.minQuantity ?? null, updatedById: actor.userId },
      update: { ...('enabled' in patch ? { enabled: patch.enabled } : {}), ...(patch.sizes ? { sizes: patch.sizes } : {}), ...(patch.materialKeys ? { materialKeys: patch.materialKeys } : {}),
        ...('basePriceMinor' in patch ? { basePriceMinor: patch.basePriceMinor ?? null } : {}), ...('currency' in patch ? { currency: patch.currency ?? null } : {}),
        ...('minQuantity' in patch ? { minQuantity: patch.minQuantity ?? null } : {}), updatedById: actor.userId },
      select: { id: true },
    });
    await ownerAudit(tx, actor, { action: 'design.catalogue.product.updated', resourceType: 'DesignProductSetting', resourceId: saved.id,
      metadata: { templateKey, changed: Object.keys(patch).sort() }, message: 'A product’s catalogue settings were changed' });
  });
  publishDesignEvent('design.catalogue.changed', { kind: 'PLATFORM' }, { part: 'product' }, actor.userId);
  return (await listProducts()).find((p) => p.key === templateKey);
}

const ownerWhere = (w: Workspace) => (w.kind === 'CLUB' ? { clubId: w.clubId } : { creatorId: w.creatorId });

async function workspaceExists(w: Workspace): Promise<void> {
  const ok = w.kind === 'CLUB'
    ? await prisma.club.findUnique({ where: { id: w.clubId }, select: { id: true } })
    : await prisma.creatorAccount.findUnique({ where: { id: w.creatorId }, select: { id: true } });
  if (!ok) throw new NotFoundError(w.kind === 'CLUB' ? 'Club' : 'Creator');
}

export function listOverrides(w: Workspace) {
  return prisma.designWorkspaceSetting.findMany({ where: ownerWhere(w), orderBy: { templateKey: 'asc' },
    select: { templateKey: true, enabled: true, materialKeys: true, basePriceMinor: true, updatedAt: true } });
}

/** Sets (or, with every field null or empty, removes) one workspace's override of one product. */
export async function saveOverride(actor: DesignActor, w: Workspace, templateKey: string, patch: OverridePatch) {
  const t = templateOf(templateKey);
  await workspaceExists(w);
  await checkSizesAndMaterials(t.form, undefined, patch.materialKeys);
  const clear = (patch.enabled ?? null) === null && !(patch.materialKeys && patch.materialKeys.length) && (patch.basePriceMinor ?? null) === null;
  await prisma.$transaction(async (tx) => {
    const existing = await tx.designWorkspaceSetting.findFirst({ where: { ...ownerWhere(w), templateKey }, select: { id: true } });
    let id = existing?.id ?? '';
    if (clear) { if (existing) await tx.designWorkspaceSetting.delete({ where: { id: existing.id } }); }
    else if (existing) {
      await tx.designWorkspaceSetting.update({ where: { id: existing.id }, data: { enabled: patch.enabled ?? null, materialKeys: patch.materialKeys ?? [], basePriceMinor: patch.basePriceMinor ?? null, updatedById: actor.userId } });
    } else {
      id = (await tx.designWorkspaceSetting.create({ data: { ...ownerWhere(w), templateKey, enabled: patch.enabled ?? null, materialKeys: patch.materialKeys ?? [],
        basePriceMinor: patch.basePriceMinor ?? null, updatedById: actor.userId }, select: { id: true } })).id;
    }
    if (existing || !clear) {
      await ownerAudit(tx, actor, { action: clear ? 'design.catalogue.override.cleared' : 'design.catalogue.override.set', resourceType: 'DesignWorkspaceSetting',
        resourceId: id || templateKey, clubId: w.kind === 'CLUB' ? w.clubId : null,
        metadata: { templateKey, workspace: w.kind, ...(w.kind === 'PERSONAL' ? { creatorId: w.creatorId } : {}) }, message: 'A workspace’s catalogue override was changed' });
    }
  });
  publishDesignEvent('design.catalogue.changed', { kind: 'PLATFORM' }, { part: 'override' }, actor.userId);
  return effectiveCatalogue(w);
}

/**
 * What one workspace is offered. Read in the workspace's own database context by its routes (row-level security
 * gives it its own overrides alone), or on the Owner's system path.
 */
export async function effectiveCatalogue(w: Workspace) {
  const [products, materials, overrides] = await Promise.all([listProducts(), listMaterials({ activeOnly: true }), listOverrides(w)]);
  const byKey = new Map(materials.map((m) => [m.key, m]));
  const ov = new Map(overrides.map((o) => [o.templateKey, o]));
  return {
    products: products.map((p) => {
      const o = ov.get(p.key);
      const keys = o && o.materialKeys.length ? o.materialKeys : p.materialKeys;
      const usable = (keys.length ? keys.map((k) => byKey.get(k)).filter(Boolean) : materials.filter((m) => m.forms.includes(p.form))) as typeof materials;
      return {
        key: p.key, version: p.version, name: p.name, form: p.form, sizes: p.sizes, minQuantity: p.minQuantity,
        enabled: o && o.enabled !== null ? o.enabled : p.enabled,
        basePriceMinor: o && o.basePriceMinor !== null ? o.basePriceMinor : p.basePriceMinor,
        currency: p.currency,
        materials: usable.map((m) => ({ key: m.key, name: m.name, category: m.category, composition: m.composition, weightGsm: m.weightGsm,
          printMethods: m.printMethods, properties: m.properties, unitCostMinor: m.unitCostMinor, currency: m.currency, synthetic: m.synthetic })),
        source: {
          enabled: o && o.enabled !== null ? 'workspace' : p.configured ? 'platform' : 'default',
          materials: o && o.materialKeys.length ? 'workspace' : p.materialKeys.length ? 'platform' : 'default',
          price: o && o.basePriceMinor !== null ? 'workspace' : p.basePriceMinor !== null ? 'platform' : 'none',
        },
      };
    }),
    materials: materials.length,
  };
}

export type EffectiveCatalogue = Prisma.PromiseReturnType<typeof effectiveCatalogue>;
