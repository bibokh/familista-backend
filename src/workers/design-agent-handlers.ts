// Familista — the Design Studio's agents, as deterministic handlers
// ─────────────────────────────────────────────────────────────────────────
// Six agents (DESIGN_* in the AIAgent enum, manifests in platform/agents/catalog.ts), run by the platform's one agent
// worker (workers/ai-agent.worker.ts) after the Agent Registry has authorised the job, in the job's club's database
// context. Each reads the club's own records and the platform catalogue, computes, and returns a report: the same
// design check, lettering contrast and colourways the editor runs (pd-core.js, through platform/product-design/core.ts),
// the same supplier fit the Owner's console uses (manufacturing/fit.ts), the same order sheet (roster-core.ts).
//
// None of them writes anything but its report, orders, pays, messages or contacts a supplier. A handler that cannot
// answer (no such design in this club, an input it does not accept) returns a refusal as its report rather than null,
// so a design job never falls through to the language-model path.
import type { AIAgent, Prisma } from '@prisma/client';
import { prisma } from '../config/database';
import { designAnalysis, type DesignFinding } from '../platform/product-design/core';
import { effectiveCatalogue } from '../platform/product-design/catalogue.service';
import { rosterSummary, type RosterEntry } from '../platform/product-design/roster-core';
import { supplierFit, type Form } from '../platform/manufacturing/fit';
import { publishDesignEvent, DESIGN_EVENT_TYPES } from '../fabric/producers/design.producer';
import type { AgentHandlerResult, AgentJobContext } from './agent-handlers';

export const DESIGN_AGENTS: readonly AIAgent[] = Object.freeze(['DESIGN_INTELLIGENCE', 'DESIGN_BRAND', 'DESIGN_QUALITY', 'DESIGN_MATERIALS', 'DESIGN_PRICING', 'DESIGN_ANALYTICS'] as AIAgent[]);
/** What each agent works on. */
export const DESIGN_AGENT_INPUT: Readonly<Record<string, 'project' | 'collection' | 'club'>> = Object.freeze({
  DESIGN_INTELLIGENCE: 'project', DESIGN_BRAND: 'project', DESIGN_QUALITY: 'project',
  DESIGN_MATERIALS: 'collection', DESIGN_PRICING: 'collection', DESIGN_ANALYTICS: 'club',
});
export const DESIGN_MODEL = 'familista-design-deterministic-v1';

type Payload = Record<string, unknown> & { findings: number };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function done(text: string, payload: Payload): AgentHandlerResult {
  return { text, payload: payload as unknown as Prisma.InputJsonValue, model: DESIGN_MODEL, tokensIn: 0, tokensOut: 0, costCents: 0 };
}
function refused(reason: string): AgentHandlerResult { return done(`Not analysed: ${reason}.`, { refused: reason, findings: 0 }); }
function idOf(input: Prisma.JsonValue, key: string): string | null {
  const v = input && typeof input === 'object' && !Array.isArray(input) ? (input as Record<string, unknown>)[key] : null;
  return typeof v === 'string' && UUID.test(v) ? v : null;
}
const pct = (n: number) => `${Math.round(n * 100)}%`;

interface Doc { name: string; template: { key: string; version: number }; palette: Array<{ id: string; srgb: string; label: string }>;
  surfaces: Array<{ id: string; base: string; layers: Array<{ id: string; type: string; visible: boolean; color?: string; outline?: string | null }> }> }

/** The head version of one of the club's designs, or null. Row-level security holds it to the club as well. */
async function headOf(clubId: string, projectId: string) {
  const p = await prisma.designProject.findFirst({ where: { id: projectId, clubId, archivedAt: null }, select: { id: true, templateKey: true, templateVersion: true, headRevision: true } });
  if (!p) return null;
  const r = await prisma.designRevision.findFirst({ where: { projectId: p.id, number: p.headRevision }, select: { document: true, number: true } });
  if (!r) return null;
  const a = designAnalysis(p.templateKey, p.templateVersion);
  return a ? { project: p, revision: r.number, doc: r.document as unknown as Doc, ...a } : null;
}

// ── Design Intelligence ─────────────────────────────────────────────────────
async function intelligence(ctx: AgentJobContext): Promise<AgentHandlerResult> {
  const id = idOf(ctx.input, 'projectId');
  const h = id ? await headOf(ctx.clubId, id) : null;
  if (!h) return refused('no such design in this club');
  const { doc, core, template } = h;
  const srgb = (sw: string) => doc.palette.find((p) => p.id === sw)?.srgb ?? '#000000';
  const layers = doc.surfaces.flatMap((s) => s.layers);
  const byType: Record<string, number> = {};
  for (const n of layers) byType[n.type] = (byType[n.type] ?? 0) + 1;
  const unused = doc.palette.filter((sw) => !core.swatchInUse(doc, sw.id)).map((sw) => sw.label);
  const lettering = core.letteringContrast(doc, srgb);
  const check = core.checkDesign(doc, template);
  const recs: string[] = [];
  if (check.some((f) => f.severity === 'blocker')) recs.push('Move every element marked outside the print area back inside it before ordering.');
  if (lettering !== null && lettering < core.LETTERING_MIN) recs.push(`Raise the lettering contrast: the worst is ${lettering.toFixed(2)}:1, under the ${core.LETTERING_MIN}:1 a kit needs to read from the stands.`);
  if (unused.length) recs.push(`Remove ${unused.length} palette colour(s) no layer uses: fewer colours print cleaner and cost less.`);
  if (doc.palette.length > 6) recs.push(`The palette has ${doc.palette.length} colours; most kit printing is cheaper at six or fewer.`);
  if (!byType.text && !byType.roster) recs.push('The design carries no lettering: a club name, number or player name makes it a kit.');
  const text = [`Design intelligence for revision ${h.revision} (${doc.template.key}).`,
    `${doc.surfaces.length} surfaces, ${layers.length} layers (${Object.entries(byType).map(([k, v]) => `${v} ${k}`).join(', ') || 'none'}), ${doc.palette.length} palette colours.`,
    `Lettering contrast: ${lettering === null ? 'no lettering' : `${lettering.toFixed(2)}:1`}. Template check: ${check.length} finding(s).`,
    ...recs.map((r) => `- ${r}`)].join('\n');
  return done(text, { projectId: h.project.id, revision: h.revision, surfaces: doc.surfaces.length, layers: layers.length, byType, palette: doc.palette.length,
    unusedColours: unused.length, lettering, checkFindings: check.length, recommendations: recs, findings: recs.length });
}

// ── Brand and Creative Assistant ────────────────────────────────────────────
function rgb(hex: string): [number, number, number] { const n = parseInt(hex.slice(1, 7), 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; }
function distance(a: string, b: string): number { const x = rgb(a), y = rgb(b); return Math.sqrt((x[0] - y[0]) ** 2 + (x[1] - y[1]) ** 2 + (x[2] - y[2]) ** 2); }
/** Closer than this (in sRGB units) a design colour counts as the brand's own. */
const BRAND_NEAR = 40;
async function brand(ctx: AgentJobContext): Promise<AgentHandlerResult> {
  const id = idOf(ctx.input, 'projectId');
  const h = id ? await headOf(ctx.clubId, id) : null;
  if (!h) return refused('no such design in this club');
  const kit = await prisma.designBrandKit.findFirst({ where: { clubId: ctx.clubId }, select: { colours: true } });
  const brandColours = (Array.isArray(kit?.colours) ? kit!.colours : []) as Array<{ srgb: string; label: string }>;
  const used = h.doc.palette.filter((sw) => h.core.swatchInUse(h.doc, sw.id));
  const off = brandColours.length ? used.filter((sw) => !brandColours.some((b) => distance(sw.srgb, b.srgb) < BRAND_NEAR)) : [];
  const conformity = brandColours.length && used.length ? (used.length - off.length) / used.length : null;
  const ways = h.core.colourways(h.doc, brandColours, 3).map((w) => ({ palette: w.palette.map((p) => p.srgb), changed: w.changed, lettering: w.lettering }));
  const lines = [`Brand check for revision ${h.revision}.`,
    brandColours.length ? `Brand kit: ${brandColours.length} colour(s). ${used.length - off.length} of the design's ${used.length} colour(s) are the brand's (${conformity === null ? '—' : pct(conformity)}).`
      : 'The club has no brand kit colours yet: add them in Brand to measure conformity.',
    ...off.map((sw) => `- Off-brand: ${sw.srgb}`),
    ways.length ? `${ways.length} colourway(s) keep the lettering legible:` : 'No colourway keeps the lettering legible with these colours.',
    ...ways.map((w, i) => `- Colourway ${i + 1}: ${w.palette.join(' ')} (${w.changed} colour(s) changed, lettering ${w.lettering === null ? '—' : `${w.lettering.toFixed(2)}:1`})`)];
  return done(lines.join('\n'), { projectId: h.project.id, revision: h.revision, brandColours: brandColours.length, conformity, offBrand: off.map((s) => s.srgb), colourways: ways, findings: off.length + ways.length });
}

// ── Design Quality and Print Validation ─────────────────────────────────────
async function quality(ctx: AgentJobContext): Promise<AgentHandlerResult> {
  const id = idOf(ctx.input, 'projectId');
  const h = id ? await headOf(ctx.clubId, id) : null;
  if (!h) return refused('no such design in this club');
  let valid = true;
  try { h.core.validateDocument(h.doc, h.template); } catch { valid = false; }
  const srgb = (sw: string) => h.doc.palette.find((p) => p.id === sw)?.srgb ?? '#000000';
  const check: DesignFinding[] = valid ? h.core.checkDesign(h.doc, h.template) : [];
  const lettering = h.core.letteringContrast(h.doc, srgb);
  const blockers = check.filter((f) => f.severity === 'blocker').length + (valid ? 0 : 1);
  const warnings = check.filter((f) => f.severity === 'warning').length + (lettering !== null && lettering < h.core.LETTERING_MIN ? 1 : 0);
  const verdict = blockers ? 'blocked' : warnings ? 'warnings' : 'ready';
  const counts: Record<string, number> = {};
  for (const f of check) counts[f.code] = (counts[f.code] ?? 0) + 1;
  publishDesignEvent('design.validation.completed', { kind: 'CLUB', clubId: ctx.clubId }, { verdict, blockers, warnings });
  const text = [`Print validation of revision ${h.revision}: ${verdict === 'ready' ? 'ready to print' : verdict === 'blocked' ? 'blocked' : 'printable, with warnings'}.`,
    valid ? '' : '- The stored document no longer validates against its template.',
    ...Object.entries(counts).map(([code, n]) => `- ${n} × ${code}`),
    lettering !== null && lettering < h.core.LETTERING_MIN ? `- Lettering contrast ${lettering.toFixed(2)}:1 is under ${h.core.LETTERING_MIN}:1.` : ''].filter(Boolean).join('\n');
  return done(text, { projectId: h.project.id, revision: h.revision, verdict, valid, blockers, warnings, byCode: counts, lettering, findings: blockers + warnings });
}

/** A collection of the club's, its garments' forms and its order sheet; or null. */
async function collectionOf(clubId: string, collectionId: string) {
  const c = await prisma.designCollection.findFirst({ where: { id: collectionId, clubId, archivedAt: null }, select: { id: true, rosterId: true } });
  if (!c) return null;
  const items = await prisma.designCollectionItem.findMany({ where: { collectionId: c.id, clubId }, select: { project: { select: { templateKey: true, templateVersion: true } } } });
  const roster = c.rosterId ? await prisma.designRoster.findFirst({ where: { id: c.rosterId, clubId }, select: { entries: true } }) : null;
  // Sizes and quantities only: the roster's names never leave this function.
  const sheet = roster ? rosterSummary((Array.isArray(roster.entries) ? roster.entries : []) as unknown as RosterEntry[]) : null;
  return { id: c.id, templates: items.map((i) => i.project.templateKey), sheet };
}

// ── Materials and Manufacturing ─────────────────────────────────────────────
async function materials(ctx: AgentJobContext): Promise<AgentHandlerResult> {
  const id = idOf(ctx.input, 'collectionId');
  const c = id ? await collectionOf(ctx.clubId, id) : null;
  if (!c) return refused('no such collection in this club');
  if (!c.templates.length) return refused('the collection holds no design');
  const cat = await effectiveCatalogue({ kind: 'CLUB', clubId: ctx.clubId });
  const products = c.templates.map((k) => cat.products.find((p) => p.key === k)).filter(Boolean) as typeof cat.products;
  const forms = [...new Set(products.map((p) => p.form))] as Form[];
  const sets = c.sheet ? c.sheet.sets : 0;
  const suppliers = await prisma.manufacturingSupplier.findMany({ where: { status: 'VERIFIED' }, select: { forms: true, methods: true, minOrderSets: true, leadTimeDays: true } });
  const fits = suppliers.map((s) => supplierFit(s, { forms, sets, neededBy: null }, new Date()));
  const lines = products.map((p) => {
    const best = p.materials.filter((m) => m.category === 'FABRIC');
    const methods = [...new Set(best.flatMap((m) => m.printMethods))];
    const makers = suppliers.filter((s) => s.forms.includes(p.form) && (methods.length === 0 || s.methods.some((x) => methods.includes(x)))).length;
    return { template: p.key, form: p.form, enabled: p.enabled, fabrics: best.map((m) => ({ key: m.key, name: m.name, weightGsm: m.weightGsm, printMethods: m.printMethods, synthetic: m.synthetic })),
      printMethods: methods, verifiedMakers: makers };
  });
  const gaps = lines.filter((l) => !l.fabrics.length).length + lines.filter((l) => !l.enabled).length;
  const text = [`Materials for a collection of ${products.length} garment(s), ${sets} set(s) on its order sheet.`,
    ...lines.map((l) => `- ${l.template}: ${l.enabled ? '' : 'not offered to this club; '}${l.fabrics.length ? `${l.fabrics.length} fabric(s) (${l.fabrics.map((f) => f.name).join(', ')}), print by ${l.printMethods.join(', ') || '—'}` : 'no fabric configured in the catalogue'}; ${l.verifiedMakers} verified supplier(s) make it.`),
    `${fits.filter((f) => f.overall === 'fits').length} of ${suppliers.length} verified supplier(s) fit the whole collection. No supplier has been contacted; a quotation is asked for through Requests.`].join('\n');
  return done(text, { collectionId: c.id, garments: lines, sets, verifiedSuppliers: suppliers.length, fitting: fits.filter((f) => f.overall === 'fits').length, findings: gaps });
}

// ── Cost and Pricing Optimisation ───────────────────────────────────────────
async function pricing(ctx: AgentJobContext): Promise<AgentHandlerResult> {
  const id = idOf(ctx.input, 'collectionId');
  const c = id ? await collectionOf(ctx.clubId, id) : null;
  if (!c) return refused('no such collection in this club');
  if (!c.sheet) return refused('the collection has no team roster, so there is nothing to count');
  const cat = await effectiveCatalogue({ kind: 'CLUB', clubId: ctx.clubId });
  const sheet = c.sheet;
  const lines = c.templates.map((k) => {
    const p = cat.products.find((x) => x.key === k);
    if (!p) return { template: k, priced: false as const, reason: 'not in the catalogue' };
    const qty = sheet.sizes[p.form].reduce((a, s) => a + s.sets, 0) + sheet.unsized[p.form];
    const fabrics = p.materials.filter((m) => m.category === 'FABRIC' && m.unitCostMinor !== null);
    if (p.basePriceMinor === null) return { template: k, priced: false as const, reason: 'no price configured', qty };
    const cheapest = fabrics.length ? fabrics.reduce((a, b) => ((a.unitCostMinor ?? 0) <= (b.unitCostMinor ?? 0) ? a : b)) : null;
    const dearest = fabrics.length ? fabrics.reduce((a, b) => ((a.unitCostMinor ?? 0) >= (b.unitCostMinor ?? 0) ? a : b)) : null;
    const unit = p.basePriceMinor + (cheapest?.unitCostMinor ?? 0);
    return { template: k, priced: true as const, qty, currency: p.currency, unitMinor: unit, totalMinor: unit * qty,
      cheapestFabric: cheapest?.key ?? null, saving: dearest && cheapest && dearest !== cheapest ? ((dearest.unitCostMinor ?? 0) - (cheapest.unitCostMinor ?? 0)) * qty : 0,
      belowMinimum: p.minQuantity !== null && qty < p.minQuantity, minQuantity: p.minQuantity, unsized: sheet.unsized[p.form] };
  });
  const priced = lines.filter((l): l is Extract<typeof l, { priced: true }> => l.priced);
  const currencies = [...new Set(priced.map((l) => l.currency ?? '—'))];
  const total = currencies.length === 1 ? priced.reduce((a, l) => a + l.totalMinor, 0) : null;
  const advice: string[] = [];
  for (const l of priced) {
    if (l.saving > 0) advice.push(`${l.template}: the lightest-cost fabric saves ${(l.saving / 100).toFixed(2)} ${l.currency ?? ''} on ${l.qty} set(s) against the dearest allowed.`);
    if (l.belowMinimum) advice.push(`${l.template}: ${l.qty} set(s) is under the minimum of ${l.minQuantity}; combine orders or add sets.`);
    if (l.unsized) advice.push(`${l.template}: ${l.unsized} set(s) have no size; the estimate counts them, a factory cannot make them.`);
  }
  const text = [`Cost estimate (non-binding, from the configured catalogue prices; nothing is ordered).`,
    ...lines.map((l) => (l.priced ? `- ${l.template}: ${l.qty} × ${(l.unitMinor / 100).toFixed(2)} = ${(l.totalMinor / 100).toFixed(2)} ${l.currency ?? ''}` : `- ${l.template}: not priced (${l.reason})`)),
    total === null ? (priced.length ? '- Prices are in more than one currency, so no total is given.' : '') : `Total: ${(total / 100).toFixed(2)} ${currencies[0]}.`,
    ...advice.map((a) => `- ${a}`)].filter(Boolean).join('\n');
  return done(text, { collectionId: c.id, lines, totalMinor: total, currency: currencies.length === 1 ? currencies[0] : null, advice, findings: advice.length + lines.filter((l) => !l.priced).length });
}

// ── Design Analytics ────────────────────────────────────────────────────────
const DAY = 86_400_000;
async function analytics(ctx: AgentJobContext): Promise<AgentHandlerResult> {
  const since = new Date(Date.now() - 30 * DAY);
  const [events, projects, stale, collections, approvals, openComments] = await Promise.all([
    prisma.fabricEventHistory.groupBy({ by: ['eventType'], where: { clubId: ctx.clubId, eventType: { in: [...DESIGN_EVENT_TYPES] }, occurredAt: { gte: since } }, _count: { _all: true } }),
    prisma.designProject.count({ where: { clubId: ctx.clubId, archivedAt: null } }),
    prisma.designProject.count({ where: { clubId: ctx.clubId, archivedAt: null, updatedAt: { lt: since } } }),
    prisma.designCollection.count({ where: { clubId: ctx.clubId, archivedAt: null } }),
    prisma.designApproval.count({ where: { clubId: ctx.clubId } }),
    prisma.designReviewComment.count({ where: { clubId: ctx.clubId, resolvedAt: null } }),
  ]);
  const recorded = Object.fromEntries(events.map((e) => [e.eventType, e._count._all]));
  const advice: string[] = [];
  if (stale) advice.push(`${stale} design(s) have not changed in 30 days: archive what the club no longer needs.`);
  if (openComments) advice.push(`${openComments} review comment(s) are still open.`);
  if (projects && !approvals) advice.push('No design has been approved yet: an approval is needed before a quotation can be asked for.');
  const text = [`The club's design activity, last 30 days (recorded events) and now (records).`,
    `Recorded: ${DESIGN_EVENT_TYPES.map((t) => `${recorded[t] ?? 0} ${t.replace('design.', '')}`).join(', ')}.`,
    `Records: ${projects} active design(s), ${collections} collection(s), ${approvals} approval(s).`, ...advice.map((a) => `- ${a}`)].join('\n');
  return done(text, { windowDays: 30, recorded, projects, stale, collections, approvals, openComments, advice, findings: advice.length });
}

const DESIGN_HANDLERS: Readonly<Record<string, (ctx: AgentJobContext) => Promise<AgentHandlerResult>>> = Object.freeze({
  DESIGN_INTELLIGENCE: intelligence, DESIGN_BRAND: brand, DESIGN_QUALITY: quality,
  DESIGN_MATERIALS: materials, DESIGN_PRICING: pricing, DESIGN_ANALYTICS: analytics,
});

export function isDesignAgent(agent: string): boolean { return Object.prototype.hasOwnProperty.call(DESIGN_HANDLERS, agent); }

/** Runs a design agent's job. Records `design.agent.completed` with its outcome and finding count. */
export async function runDesignHandler(ctx: AgentJobContext): Promise<AgentHandlerResult> {
  const fn = DESIGN_HANDLERS[ctx.agent];
  try {
    const r = await fn(ctx);
    const findings = Number((r.payload as { findings?: number } | undefined)?.findings ?? 0);
    publishDesignEvent('design.agent.completed', { kind: 'CLUB', clubId: ctx.clubId }, { agent: ctx.agent, outcome: 'SUCCESS', findings });
    return r;
  } catch (err) {
    publishDesignEvent('design.agent.completed', { kind: 'CLUB', clubId: ctx.clubId }, { agent: ctx.agent, outcome: 'FAILED', findings: 0 });
    throw err;
  }
}
