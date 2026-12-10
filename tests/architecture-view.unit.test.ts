/**
 * Familista Architecture View, Phase 1 — the projection and the owner-only API
 * (docs/ARCHITECTURE_VIEW_PROPOSAL.md §3, §5, §7 Phase 1; docs/experience-upgrade/ROADMAP.md W7).
 *
 * The view is a pure projection of the Neural Digital Twin's graph, never a second composition. These tests hold it
 * to that: it keeps exactly the twin's architectural nodes, every relationship it draws stands for at least one of
 * the twin's, it places every system on a band from the manifest's own category and refuses to guess one, it says
 * where its evidence came from, it carries nothing the exposure rules refuse, and only the Platform Owner reads it.
 * Each rule has a negative control that shows the check can fail.
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
import express from 'express';
import request from 'supertest';
import fs from 'fs';
import path from 'path';

type Row = Record<string, any>;
const OWNER = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const db: Row = {
  platformAdmin: { findUnique: async ({ where }: Row) => (where.userId === OWNER ? { isActive: true, role: 'PLATFORM_OWNER' } : null) },
};
jest.mock('../src/config/database', () => ({ prisma: db, basePrisma: db }));
let actingAs: Row | null = null;
jest.mock('../src/middleware/auth.middleware', () => ({
  authenticate: (req: Row, res: Row, next: () => void) => {
    if (!actingAs) { res.status(401).json({ success: false, message: 'unauthenticated' }); return; }
    req.user = actingAs;
    next();
  },
  onIdentityForgotten: () => () => undefined,
  sessionStillValid: async () => true,
}));

import { composeTwin, TWIN_PATHS } from '../src/platform/neural-twin/compose';
import { twinExposureProblems, type TwinGraph } from '../src/platform/neural-twin/model';
import {
  ArchitectureProjectionError, BANDS, CATEGORY_BAND, KEPT_KINDS, UNPLACED_SYSTEM,
  architectureNode, architectureViewProblems, evidenceState, projectArchitecture, type ArchitectureView,
} from '../src/platform/architecture/view';
import { ArchitectureNodeDetailSchema, ArchitectureViewSchema } from '../src/contracts/owner-api.contracts';
import architectureRoutes from '../src/routes/architecture.routes';

const ROOT = path.join(__dirname, '..');
const read = (p: string) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const G: TwinGraph = composeTwin(ROOT);
const V: ArchitectureView = projectArchitecture(G);
const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x));
const twinById = new Map(G.nodes.map((n) => [n.id, n]));
const viewById = new Map(V.nodes.map((n) => [n.id, n]));

describe('1. a projection of the one graph, not a second one', () => {
  it('holds every invariant, and gives the same bytes twice', () => {
    expect(architectureViewProblems(V)).toEqual([]);
    expect(JSON.stringify(projectArchitecture(composeTwin(ROOT)))).toBe(JSON.stringify(V));
    expect(V.source).toEqual({ graph: 'neural-twin', nodes: G.nodes.length, edges: G.edges.length });
    expect(V.provenance).toEqual(G.provenance);
    expect(V.discrepancies).toEqual(G.discrepancies);
  });

  it('keeps exactly the twin\'s architectural nodes, and rolls its code up into the systems as counts', () => {
    const keptIds = G.nodes.filter((n) => (KEPT_KINDS as readonly string[]).includes(n.kind)).map((n) => n.id).sort();
    expect(V.nodes.map((n) => n.id)).toEqual(keptIds);
    expect(V.nodes.some((n) => (n.kind as string) === 'module' || (n.kind as string) === 'file')).toBe(false);
    for (const n of V.nodes) {
      const t = twinById.get(n.id)!;
      expect([n.id, n.label, n.maturity, n.summary, n.room]).toEqual([t.id, t.label, t.maturity, t.summary, t.room]);
    }
    const rolled = V.nodes.filter((n) => n.kind === 'system').reduce((s, n) => s + n.rolled!.modules + n.rolled!.files, 0);
    expect(rolled).toBe(G.nodes.filter((n) => n.kind === 'module' || n.kind === 'file').length);
  });

  it('every relationship it draws stands for the twin\'s own; one whose ends lift to the same node is not drawn', () => {
    const lifted = (id: string): string => {
      let n = twinById.get(id)!;
      while (!viewById.has(n.id)) n = twinById.get(n.parent!)!;
      return n.id;
    };
    let expected = 0;
    for (const e of G.edges) if (lifted(e.from) !== lifted(e.to)) expected++;
    expect(V.edges.reduce((s, e) => s + e.via, 0)).toBe(expected);
    for (const e of V.edges) expect(e.evidence.length).toBeGreaterThan(0);
    // negative control: an import between two files of one system is internal to it, and is not drawn
    const sys = V.nodes.find((n) => n.kind === 'system' && n.rolled!.files >= 2)!;
    const files = G.nodes.filter((n) => n.kind === 'file' && lifted(n.id) === sys.id).slice(0, 2);
    const g = clone(G);
    g.edges = [{ from: files[0].id, to: files[1].id, kind: 'IMPORTS', weight: 1, evidence: [{ a: 'typescript-imports', p: files[0].id.slice(5) }] }];
    expect(projectArchitecture(g).edges).toEqual([]);
  });
});

describe('2. bands come from the manifest, never a guess', () => {
  it('places each system by its district category, and everything else on its system\'s band', () => {
    for (const s of V.nodes.filter((n) => n.kind === 'system')) {
      if (s.id === UNPLACED_SYSTEM) { expect(s.bandBasis).toBe('none'); continue; }
      expect(s.bandBasis).toBe('category');
      expect(s.band).toBe(CATEGORY_BAND[String(twinById.get(s.id)!.facts!.category)]);
    }
    for (const n of V.nodes) if (n.parent) expect([n.id, n.band]).toEqual([n.id, viewById.get(n.parent)!.band]);
    expect(V.bands.map((b) => b.id)).toEqual([...BANDS]);
    expect(V.bands.flatMap((b) => b.systems).sort()).toEqual(V.nodes.filter((n) => n.kind === 'system').map((n) => n.id).sort());
  });

  it('every category the manifest uses is mapped; negative control: an unmapped one is refused, not guessed', () => {
    const cats = JSON.parse(read(TWIN_PATHS.infra)).districts.map((d: Row) => d.category);
    for (const c of cats) expect([c, CATEGORY_BAND[c]]).toEqual([c, expect.any(String)]);
    const g = clone(G);
    g.nodes.find((n) => n.kind === 'system' && n.id !== UNPLACED_SYSTEM)!.facts!.category = 'NEBULA';
    expect(() => projectArchitecture(g)).toThrow(ArchitectureProjectionError);
    expect(() => projectArchitecture(g)).toThrow(/NEBULA/);
  });
});

describe('3. three status dimensions, never merged', () => {
  it('reads evidence from the authorities cited: verified, reference, or missing', () => {
    expect(evidenceState([{ a: 'infrastructure-manifest', p: 'x' }])).toBe('VERIFIED');
    expect(evidenceState([{ a: 'composer-rule', p: 'x' }])).toBe('REFERENCE');
    expect(evidenceState([])).toBe('MISSING');
    expect(V.counts.evidence.MISSING || 0).toBe(0);
  });

  it('carries no runtime health: a build cannot know what is running', () => {
    const allowed = ['id', 'kind', 'label', 'parent', 'band', 'maturity', 'evidence', 'refs', 'summary', 'facts', 'unknown', 'room', 'rolled', 'bandBasis'];
    for (const n of V.nodes) for (const k of Object.keys(n)) expect([n.id, k, allowed.includes(k)]).toEqual([n.id, k, true]);
    expect(JSON.stringify(V)).not.toMatch(/"(HEALTHY|DEGRADED|UNAVAILABLE|CRITICAL)"/);
  });

  it('negative controls: each rule can fail', () => {
    const v1 = clone(V); v1.nodes.find((n) => n.maturity === 'IMPLEMENTED')!.evidence = 'REFERENCE';
    expect(architectureViewProblems(v1).join()).toMatch(/IMPLEMENTED without a verified source/);
    const v2 = clone(V); const p = v2.nodes.find((n) => n.parent)!; p.band = p.band === 'data' ? 'experience' : 'data';
    expect(architectureViewProblems(v2).join()).toMatch(/another band than its parent/);
    const v3 = clone(V); v3.edges.push({ ...v3.edges[0], to: 'component:nowhere' });
    expect(architectureViewProblems(v3).join()).toMatch(/missing end/);
    const v4 = clone(V); v4.nodes.find((n) => n.maturity === 'PLANNED')!.evidence = 'MISSING';
    expect(architectureViewProblems(v4).join()).toMatch(/missing evidence must be UNVERIFIED/);
  });
});

describe('4. exposure: nothing the twin\'s rules refuse', () => {
  const envNames = Object.keys(JSON.parse(read(TWIN_PATHS.coverage)).components.envVars);
  it('carries no address, host, IP, e-mail, secret or environment variable name', () => {
    expect(envNames.length).toBeGreaterThan(10);
    expect(twinExposureProblems(JSON.stringify(V), envNames)).toEqual([]);
  });
  it('negative controls: an injected URL, and an injected environment variable name, are both caught', () => {
    const v1 = clone(V); v1.nodes[0].summary = 'see https://example.org/x';
    expect(twinExposureProblems(JSON.stringify(v1), envNames).join()).toMatch(/a URL/);
    const long = envNames.find((n) => n.length >= 6)!;
    const v2 = clone(V); v2.nodes[0].summary = 'reads ' + long;
    expect(twinExposureProblems(JSON.stringify(v2), envNames).join()).toMatch(/environment variable/);
  });
});

describe('5. the API is the Platform Owner\'s alone', () => {
  const app = () => {
    const a = express();
    a.use('/system/architecture', architectureRoutes);
    a.use((err: Row, _req: Row, res: Row, _next: unknown) => res.status(err?.statusCode || 500).json({ success: false, message: err?.message }));
    return a;
  };
  afterEach(() => { actingAs = null; });

  it('the owner and a SUPER_ADMIN read the view and one node, uncached, in the contract\'s shape', async () => {
    for (const who of [{ id: OWNER, clubId: null, role: 'CLUB_ADMIN' }, { id: 'u-super', clubId: null, role: 'SUPER_ADMIN' }]) {
      actingAs = who;
      const res = await request(app()).get('/system/architecture');
      expect([who.role, res.status]).toEqual([who.role, 200]);
      expect(res.headers['cache-control']).toBe('no-store');
      expect(() => ArchitectureViewSchema.parse(res.body.data)).not.toThrow();
      expect(res.body.data.nodes.length).toBe(V.nodes.length);
      const one = await request(app()).get('/system/architecture/nodes/' + encodeURIComponent('component:postgres'));
      expect(one.status).toBe(200);
      expect(() => ArchitectureNodeDetailSchema.parse(one.body.data)).not.toThrow();
      expect(one.body.data).toEqual(JSON.parse(JSON.stringify(architectureNode(V, 'component:postgres'))));
    }
  });

  it('an unknown node is not found; nothing is written', async () => {
    actingAs = { id: OWNER, clubId: null, role: 'CLUB_ADMIN' };
    expect((await request(app()).get('/system/architecture/nodes/component%3Anowhere')).status).toBe(404);
    for (const m of ['post', 'put', 'patch', 'delete'] as const) expect((await (request(app()) as any)[m]('/system/architecture')).status).toBe(404);
  });

  it.each(['CLUB_ADMIN', 'MANAGER', 'HEAD_COACH', 'ANALYST', 'MEDICAL_STAFF', 'SCOUT', 'PARENT', 'PLAYER'])(
    'negative: a club %s reaches none of it, however senior inside its club', async (role) => {
      actingAs = { id: `u-${role}`, clubId: 'c-1', role };
      for (const url of ['/system/architecture', '/system/architecture/nodes/component%3Apostgres']) {
        const res = await request(app()).get(url);
        expect([url, res.status]).toEqual([url, 403]);
        expect(JSON.stringify(res.body)).not.toMatch(/postgres|band|nodes/);
      }
    });

  it('negative: an unauthenticated request is refused', async () => {
    expect((await request(app()).get('/system/architecture')).status).toBe(401);
    expect((await request(app()).get('/system/architecture/nodes/component%3Apostgres')).status).toBe(401);
  });

  it('is pinned as an owner room, mapped to the owner-room boundaries, and its id is exempt only as a graph id', () => {
    const policy = JSON.parse(read('src/cyber-defense/posture-policy.json'));
    expect(policy.ownerRooms['architecture.routes']).toEqual({ mount: '/system/architecture' });
    expect(policy.tenancyExemptions['architecture.routes :id'].basis).toBe('platform-only');
    expect(JSON.parse(read('src/cyber-defense/coverage-map.json')).components.routers['architecture.routes']).toEqual([4, 5, 6, 7]);
    const m = JSON.parse(read('src/cyber-defense/generated/security-manifest.json'));
    expect(m.apiSurface.authorization.byRouter['architecture.routes']).toEqual({ 'platform-owner': 2 });
    expect(m.apiSurface.authorization.ownerRoomViolations).toEqual([]);
  });
});
