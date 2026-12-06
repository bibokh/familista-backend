/**
 * Familista Architecture View — the projection.
 *
 * The Architecture View is the platform's architecture at the level of systems, drawn as six stacked bands. It does
 * not compose a second graph. The Neural Digital Twin's composer (src/platform/neural-twin/compose.ts) already reads
 * every authority the repository keeps, records the evidence behind each node and edge, refuses a graph that breaks
 * an invariant or the exposure rules, and is the one architecture graph the platform has (docs/ARCHITECTURE_VIEW_
 * PROPOSAL.md §3.1: one authoritative evidence pipeline). This file is a pure function of that graph:
 *
 *   - it keeps the architectural kinds (systems, components, API routers, data-model sections, agents, SYSTEM
 *     modules, trust boundaries, planned items) and rolls the code level (modules and files) up into the system
 *     that holds it, as counts;
 *   - it lifts each relationship to the nearest kept node on both ends, summing how many relationships of the graph
 *     it stands for; a relationship whose ends lift to the same node is internal to it and is not drawn;
 *   - it places each system on one of six bands, from the category the infrastructure manifest gives its district
 *     (a reviewed mapping, below), and every other node on its system's band;
 *   - it reads each node's evidence state from the authorities its evidence cites.
 *
 * It adds no node, no relationship and no status. Runtime health is not in it: the graph is built from the source,
 * and a build cannot know whether anything is running (§3.3 B); the room says where health is measured.
 */
import type { EdgeKind, Evidence, Maturity, NodeKind, TwinDiscrepancy, TwinGraph, TwinNode, TwinProvenance } from '../neural-twin/model';

export const ARCHITECTURE_SCHEMA_VERSION = 1 as const;

/** The six bands, top to bottom (§3.4). */
export const BANDS = ['experience', 'governance', 'application', 'intelligence', 'data', 'platform'] as const;
export type Band = typeof BANDS[number];
export const BAND_LABELS: Readonly<Record<Band, string>> = Object.freeze({
  experience: 'Experience', governance: 'Governance & Control', application: 'Application',
  intelligence: 'Intelligence', data: 'Data', platform: 'Platform & Delivery',
});

/**
 * A district's category (infrastructure manifest, `districts[].category`) → its band. Reviewed: a category that is not
 * here is not guessed onto a band; the projection refuses the graph and the tests name the category.
 */
export const CATEGORY_BAND: Readonly<Record<string, Band>> = Object.freeze({
  PRESENTATION: 'experience',
  SECURITY: 'governance',
  CORE: 'application', APPLICATION: 'application', EXTERNAL: 'application',
  INTELLIGENCE: 'intelligence', EDGE: 'intelligence',
  DATA: 'data',
  OPERATIONS: 'platform', FOUNDATION: 'platform',
});
/**
 * The composer's "No district evidence" system holds the src/ modules no infrastructure component points into. It has
 * no category, so its band is not a fact: it sits with the application code it is made of, and says so.
 */
export const UNPLACED_SYSTEM = 'system:unplaced';
export const UNPLACED_BAND: Band = 'application';

/** The kinds the view keeps. Modules and files are the twin's level of detail; they roll up into their system. */
export const KEPT_KINDS = Object.freeze(['system', 'component', 'api', 'model', 'agent', 'sysmodule', 'boundary', 'planned'] as const);
export type KeptKind = typeof KEPT_KINDS[number];
export const EVIDENCE_STATES = ['VERIFIED', 'REFERENCE', 'MISSING'] as const;
const ROLLED_KINDS: readonly NodeKind[] = ['module', 'file'];

/**
 * Evidence (§3.3 C). VERIFIED: at least one fact came from an authority the repository keeps and CI checks (a
 * generator's manifest, a code registry, the compiler's import pass, the schema). REFERENCE: only the composer's own
 * rule places it. MISSING: nothing — the twin refuses such a node, so it is here for the contract's completeness.
 */
export type EvidenceState = typeof EVIDENCE_STATES[number];
export function evidenceState(evidence: readonly Evidence[] | undefined): EvidenceState {
  if (!evidence || !evidence.length) return 'MISSING';
  return evidence.some((e) => e.a !== 'composer-rule') ? 'VERIFIED' : 'REFERENCE';
}

export interface ArchNode {
  id: string;
  kind: KeptKind;
  label: string;
  parent: string | null;
  band: Band;
  maturity: Maturity;
  evidence: EvidenceState;
  /** Up to four of the twin's evidence records, in its order. */
  refs: Evidence[];
  summary?: string;
  facts?: TwinNode['facts'];
  unknown?: string[];
  room?: string;
  /** For a system: how many of the twin's modules and files it holds (rolled up, not drawn). */
  rolled?: { modules: number; files: number };
  /** For a system placed on its band without a category (UNPLACED_SYSTEM). */
  bandBasis?: 'category' | 'none';
}
export interface ArchEdge {
  from: string;
  to: string;
  kind: EdgeKind;
  sub?: string;
  /** The twin's own weight, summed over every relationship this one stands for. */
  weight: number;
  /** How many of the twin's relationships were lifted into this one. */
  via: number;
  evidence: Evidence[];
}
export interface ArchitectureView {
  schemaVersion: typeof ARCHITECTURE_SCHEMA_VERSION;
  source: { graph: 'neural-twin'; nodes: number; edges: number };
  provenance: TwinProvenance[];
  bands: Array<{ id: Band; label: string; systems: string[] }>;
  counts: { nodes: Record<string, number>; edges: Record<string, number>; maturity: Record<string, number>; evidence: Record<string, number> };
  nodes: ArchNode[];
  edges: ArchEdge[];
  discrepancies: TwinDiscrepancy[];
}

export class ArchitectureProjectionError extends Error {
  constructor(message: string) { super(message); this.name = 'ArchitectureProjectionError'; }
}

const sortBy = <T>(xs: T[], key: (x: T) => string) => xs.sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0));
const tally = (xs: string[]) => {
  const out: Record<string, number> = {};
  for (const x of [...xs].sort()) out[x] = (out[x] || 0) + 1;
  return out;
};

/** The view of one twin graph. Deterministic: the same graph gives the same bytes. */
export function projectArchitecture(g: TwinGraph): ArchitectureView {
  const byId = new Map(g.nodes.map((n) => [n.id, n]));
  const kept = (n: TwinNode | undefined): n is TwinNode & { kind: KeptKind } => !!n && (KEPT_KINDS as readonly string[]).includes(n.kind);

  // The nearest kept node at or above an id; null when the chain never reaches one (a broken graph).
  const liftMemo = new Map<string, string | null>();
  const lift = (id: string): string | null => {
    if (liftMemo.has(id)) return liftMemo.get(id) as string | null;
    let cur: TwinNode | undefined = byId.get(id);
    const seen = new Set<string>();
    while (cur && !kept(cur)) {
      if (seen.has(cur.id) || !cur.parent) { cur = undefined; break; }
      seen.add(cur.id);
      cur = byId.get(cur.parent);
    }
    const out = cur ? cur.id : null;
    liftMemo.set(id, out);
    return out;
  };
  const systemOf = (id: string): TwinNode | undefined => {
    let cur = byId.get(id);
    const seen = new Set<string>();
    while (cur && cur.kind !== 'system') {
      if (seen.has(cur.id) || !cur.parent) return undefined;
      seen.add(cur.id);
      cur = byId.get(cur.parent);
    }
    return cur;
  };
  const bandOfSystem = (s: TwinNode): { band: Band; basis: 'category' | 'none' } => {
    if (s.id === UNPLACED_SYSTEM) return { band: UNPLACED_BAND, basis: 'none' };
    const cat = s.facts && typeof s.facts.category === 'string' ? s.facts.category : '';
    const band = CATEGORY_BAND[cat];
    if (!band) throw new ArchitectureProjectionError('architecture view: no band for the category "' + cat + '" of ' + s.id);
    return { band, basis: 'category' };
  };

  // Systems' rolled-up code.
  const rolled = new Map<string, { modules: number; files: number }>();
  for (const n of g.nodes) {
    if (!ROLLED_KINDS.includes(n.kind)) continue;
    const s = systemOf(n.id);
    if (!s) continue;
    const r = rolled.get(s.id) || { modules: 0, files: 0 };
    if (n.kind === 'module') r.modules++; else r.files++;
    rolled.set(s.id, r);
  }

  const nodes: ArchNode[] = [];
  for (const n of g.nodes) {
    if (!kept(n)) continue;
    const sys = systemOf(n.id);
    if (!sys) throw new ArchitectureProjectionError('architecture view: ' + n.id + ' reaches no system');
    const { band, basis } = bandOfSystem(sys);
    const parent = n.parent ? lift(n.parent) : null;
    if (n.parent && !parent) throw new ArchitectureProjectionError('architecture view: the parent of ' + n.id + ' lifts to nothing');
    const out: ArchNode = {
      id: n.id, kind: n.kind, label: n.label, parent, band, maturity: n.maturity,
      evidence: evidenceState(n.evidence), refs: (n.evidence || []).slice(0, 4),
    };
    if (n.summary) out.summary = n.summary;
    if (n.facts) out.facts = n.facts;
    if (n.unknown && n.unknown.length) out.unknown = n.unknown;
    if (n.room) out.room = n.room;
    if (n.kind === 'system') { out.rolled = rolled.get(n.id) || { modules: 0, files: 0 }; out.bandBasis = basis; }
    nodes.push(out);
  }
  sortBy(nodes, (n) => n.id);

  const merged = new Map<string, ArchEdge>();
  for (const e of g.edges) {
    const from = lift(e.from), to = lift(e.to);
    if (!from || !to || from === to) continue;
    const key = from + '\u0000' + to + '\u0000' + e.kind + '\u0000' + (e.sub || '');
    const m = merged.get(key);
    if (m) {
      m.weight += e.weight; m.via += 1;
      for (const ev of e.evidence) if (m.evidence.length < 3) m.evidence.push(ev);
    } else {
      const out: ArchEdge = { from, to, kind: e.kind, weight: e.weight, via: 1, evidence: e.evidence.slice(0, 3) };
      if (e.sub) out.sub = e.sub;
      merged.set(key, out);
    }
  }
  const edges = sortBy([...merged.values()], (e) => e.from + '\u0000' + e.to + '\u0000' + e.kind + '\u0000' + (e.sub || ''));

  const bands = BANDS.map((id) => ({
    id, label: BAND_LABELS[id],
    systems: nodes.filter((n) => n.kind === 'system' && n.band === id).map((n) => n.id),
  }));

  return {
    schemaVersion: ARCHITECTURE_SCHEMA_VERSION,
    source: { graph: 'neural-twin', nodes: g.nodes.length, edges: g.edges.length },
    provenance: g.provenance,
    bands,
    counts: {
      nodes: tally(nodes.map((n) => n.kind)),
      edges: tally(edges.map((e) => e.kind)),
      maturity: tally(nodes.map((n) => n.maturity)),
      evidence: tally(nodes.map((n) => n.evidence)),
    },
    nodes,
    edges,
    discrepancies: g.discrepancies,
  };
}

/** Every problem with a view, empty when it is sound: the twin's rules, restated for what the view adds. */
export function architectureViewProblems(v: ArchitectureView): string[] {
  const out: string[] = [];
  const ids = new Map(v.nodes.map((n) => [n.id, n]));
  if (ids.size !== v.nodes.length) out.push('duplicate node id');
  for (const n of v.nodes) {
    if (!(KEPT_KINDS as readonly string[]).includes(n.kind)) out.push(n.id + ': the view keeps no ' + n.kind);
    if (!(BANDS as readonly string[]).includes(n.band)) out.push(n.id + ': unknown band ' + n.band);
    if (n.parent && !ids.has(n.parent)) out.push(n.id + ': parent ' + n.parent + ' is not in the view');
    if (n.parent && ids.get(n.parent)!.band !== n.band) out.push(n.id + ': on another band than its parent');
    if (n.kind === 'system' && n.parent) out.push(n.id + ': a system nests under nothing');
    if (n.evidence === 'MISSING' && n.maturity !== 'UNVERIFIED') out.push(n.id + ': missing evidence must be UNVERIFIED');
    if (n.maturity === 'IMPLEMENTED' && n.evidence !== 'VERIFIED') out.push(n.id + ': IMPLEMENTED without a verified source');
  }
  for (const e of v.edges) {
    if (!ids.has(e.from) || !ids.has(e.to)) out.push('edge ' + e.from + ' -> ' + e.to + ' has a missing end');
    if (e.from === e.to) out.push('edge from a node to itself ' + e.from);
    if (!e.evidence.length) out.push('edge ' + e.from + ' -> ' + e.to + ' has no evidence');
    if (!(e.via >= 1 && e.weight >= 1)) out.push('edge ' + e.from + ' -> ' + e.to + ' stands for nothing');
  }
  const placed = new Set(v.bands.flatMap((b) => b.systems));
  for (const n of v.nodes) if (n.kind === 'system' && !placed.has(n.id)) out.push(n.id + ': a system on no band');
  return out;
}

/** One node with what touches it, for the inspector; null when the id is not in the view. */
export function architectureNode(v: ArchitectureView, id: string) {
  const node = v.nodes.find((n) => n.id === id);
  if (!node) return null;
  return {
    node,
    children: v.nodes.filter((n) => n.parent === id).map((n) => n.id),
    outgoing: v.edges.filter((e) => e.from === id),
    incoming: v.edges.filter((e) => e.to === id),
  };
}

let cache: { graph: TwinGraph; view: ArchitectureView } | null = null;
/** The view of the graph the store serves, computed once per graph object. */
export function architectureViewOf(g: TwinGraph): ArchitectureView {
  if (cache && cache.graph === g) return cache.view;
  const view = projectArchitecture(g);
  const problems = architectureViewProblems(view);
  if (problems.length) throw new ArchitectureProjectionError('architecture view: ' + problems.slice(0, 5).join('; '));
  cache = { graph: g, view };
  return view;
}
