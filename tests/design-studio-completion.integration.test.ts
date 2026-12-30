/**
 * The Design Studio's completion, on real PostgreSQL: the catalogue and its workspace overrides under row-level
 * security, the six design agents executed by the platform's agent runtime, the events they and the studio record,
 * the analytics read from them, and the Owner's paged workspaces. Every check that could pass whatever the server did
 * has its negative control: another club refused, a coach refused, a stopped assistant refused, nothing written.
 */
import { spawnSync } from 'child_process';
import { randomBytes } from 'crypto';
import fs from 'fs';
import path from 'path';
import { PrismaClient } from '@prisma/client';
import request from 'supertest';
import type { Application } from 'express';
import { membershipFor } from './helpers/memberships';

const ADMIN_URL = process.env.PRODUCT_DESIGN_DB_DATABASE_URL ?? '';
if (!ADMIN_URL && process.env.PRODUCT_DESIGN_DB_REQUIRED === '1') throw new Error('PRODUCT_DESIGN_DB_REQUIRED=1 but PRODUCT_DESIGN_DB_DATABASE_URL is not set');
const suite = ADMIN_URL ? describe : describe.skip;

const tag = randomBytes(4).toString('hex');
const ROLE = `fam_dsc_owner_${tag}`;
const PASSWORD = `pw_${randomBytes(12).toString('hex')}`;
const DB = `fam_dsc_${tag}`;
const ROOT = path.join(__dirname, '..');
type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const urlFor = (database: string, user?: string, password?: string) => {
  const u = new URL(ADMIN_URL || 'postgresql://placeholder@localhost:5432/postgres');
  u.pathname = `/${database}`;
  if (user) { u.username = user; u.password = password ?? ''; }
  return u.toString();
};
// eslint-disable-next-line @typescript-eslint/no-var-requires
const C = require(path.join(ROOT, 'public/product-design/pd-core.js'));
const tpl = (f: string) => C.validateTemplate(JSON.parse(fs.readFileSync(path.join(ROOT, 'public/product-design/templates', f), 'utf8')));

const A = `club-a-${tag}`, B = `club-b-${tag}`;
const USERS = {
  owner: { id: `dsc-owner-${tag}`, role: 'SUPER_ADMIN', clubId: A },
  adminA: { id: `dsc-admin-a-${tag}`, role: 'CLUB_ADMIN', clubId: A },
  coachA: { id: `dsc-coach-a-${tag}`, role: 'COACH', clubId: A },
  adminB: { id: `dsc-admin-b-${tag}`, role: 'CLUB_ADMIN', clubId: B },
} as const;
type Who = keyof typeof USERS;

suite('Design Studio completion, on real PostgreSQL', () => {
  let admin: PrismaClient; let db: PrismaClient; let app: Application;
  let signToken: (kind: 'access', claims: Row, opts: Row) => string;
  const sys = <T = Row[]>(sql: string, ...p: unknown[]): Promise<T> => db.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('familista.rls_mode', 'system', true)`;
    return tx.$queryRawUnsafe<T>(sql, ...p);
  });
  const sysExec = (sql: string, ...p: unknown[]) => db.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('familista.rls_mode', 'system', true)`;
    return tx.$executeRawUnsafe(sql, ...p);
  });
  const inClub = <T = Row[]>(clubId: string, sql: string, ...p: unknown[]): Promise<T> => db.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('familista.rls_mode', 'club', true), set_config('familista.club_id', ${clubId}, true)`;
    return tx.$queryRawUnsafe<T>(sql, ...p);
  });
  const as = (who: Who | null) => {
    const u = who ? USERS[who] : null;
    const auth = u ? `Bearer ${signToken('access', { sub: u.id, role: u.role, tv: 0 }, { expiresIn: '10m' })}` : '';
    const w = (r: request.Test) => (auth ? r.set('Authorization', auth) : r);
    return {
      get: (url: string) => w(request(app).get(url)),
      put: (url: string, body: Row = {}) => w(request(app).put(url)).send(body),
      post: (url: string, body: Row = {}) => w(request(app).post(url)).send(body),
    };
  };
  const OWN = '/api/v1/system/product-design', CLUB = '/api/v1/club-design';
  const waitFor = async (fn: () => Promise<boolean>, ms = 8000) => { const t = Date.now(); while (Date.now() - t < ms) { if (await fn()) return true; await new Promise((r) => setTimeout(r, 100)); } return false; };
  let projectA = '', collectionA = '';

  beforeAll(async () => {
    admin = new PrismaClient({ datasources: { db: { url: ADMIN_URL } } });
    await admin.$executeRawUnsafe(`CREATE ROLE "${ROLE}" LOGIN NOSUPERUSER NOBYPASSRLS CREATEDB PASSWORD '${PASSWORD}'`);
    await admin.$executeRawUnsafe(`CREATE DATABASE "${DB}" OWNER "${ROLE}"`);
    const url = urlFor(DB, ROLE, PASSWORD);
    const m = spawnSync('npx', ['prisma', 'migrate', 'deploy', '--schema=prisma/schema.prisma'], { env: { ...process.env, DATABASE_URL: url, DIRECT_URL: url }, encoding: 'utf8', timeout: 240_000 });
    if (m.status !== 0) throw new Error(`prisma migrate deploy failed: ${m.stderr}`);
    db = new PrismaClient({ datasources: { db: { url } } });
    await db.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('familista.rls_mode', 'system', true)`;
      await tx.club.create({ data: { id: A, name: 'Alpha FC', city: 'X' } });
      await tx.club.create({ data: { id: B, name: 'Beta FC', city: 'Y' } });
      for (const u of Object.values(USERS)) await tx.user.create({ data: { id: u.id, clubId: u.clubId, email: `${u.id}@test.invalid`, passwordHash: 'x', firstName: 'T', lastName: u.id, role: u.role, memberships: { create: membershipFor(u.role, u.clubId) } } });
    });
    process.env.DATABASE_URL = url; process.env.DIRECT_URL = url; process.env.DB_RLS_CONTEXT = 'on';
    /* eslint-disable @typescript-eslint/no-var-requires */
    signToken = require('../src/security/jwt-tokens').signToken;
    app = require('../src/app').createApp();
    /* eslint-enable @typescript-eslint/no-var-requires */
  }, 300_000);

  afterAll(async () => {
    await db?.$disconnect();
    await require('../src/config/database').prisma.$disconnect().catch(() => undefined);
    await admin?.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${DB}" WITH (FORCE)`).catch(() => undefined);
    await admin?.$executeRawUnsafe(`DROP ROLE IF EXISTS "${ROLE}"`).catch(() => undefined);
    await admin?.$disconnect();
  });

  it('the migration: the design agents in the runtime enum, the catalogue tables, the override table forced under RLS', async () => {
    const values = await sys(`SELECT unnest(enum_range(NULL::"AIAgent"))::text AS v`);
    expect(values.map((r) => r.v)).toEqual(expect.arrayContaining(['DESIGN_INTELLIGENCE', 'DESIGN_BRAND', 'DESIGN_QUALITY', 'DESIGN_MATERIALS', 'DESIGN_PRICING', 'DESIGN_ANALYTICS']));
    const rls = await sys(`SELECT relrowsecurity AS e, relforcerowsecurity AS f FROM pg_class WHERE relname = 'DesignWorkspaceSetting'`);
    expect(rls).toEqual([{ e: true, f: true }]);
    const pol = await sys(`SELECT polname FROM pg_policy WHERE polrelid = '"DesignWorkspaceSetting"'::regclass`);
    expect(pol.map((p) => p.polname)).toEqual(['DesignWorkspaceSetting_tenant_isolation']);
    expect(Number((await sys('SELECT count(*)::int AS n FROM "DesignMaterial"'))[0].n)).toBe(0); // nothing seeded
  });

  it('the catalogue: the Owner configures it, audited; no club reaches the Owner routes; invalid input refused', async () => {
    for (const who of ['adminA', 'coachA', 'adminB'] as Who[]) expect((await as(who).get(`${OWN}/catalogue/materials`)).status).toBe(403);
    expect((await as(null).get(`${OWN}/catalogue/materials`)).status).toBe(401);
    const poly = await as('owner').put(`${OWN}/catalogue/materials/poly-interlock`, { name: 'Polyester interlock (synthetic test data)', category: 'FABRIC', composition: '100% polyester',
      weightGsm: 140, forms: ['top', 'shorts'], printMethods: ['SUBLIMATION'], properties: ['moisture-wicking'], unitCostMinor: 450, currency: 'EUR', synthetic: true });
    expect(poly.status).toBe(200);
    const heavy = await as('owner').put(`${OWN}/catalogue/materials/poly-heavy`, { name: 'Heavy polyester (synthetic test data)', category: 'FABRIC',
      weightGsm: 220, forms: ['top'], printMethods: ['SUBLIMATION', 'SCREEN_PRINT'], properties: [], unitCostMinor: 900, currency: 'EUR', synthetic: true });
    expect(heavy.status).toBe(200);
    for (const bad of [{ name: 'x', category: 'METAL', forms: ['top'], printMethods: [], properties: [] }, { name: 'x', category: 'FABRIC', forms: [], printMethods: [], properties: [] },
      { name: 'x', category: 'FABRIC', forms: ['top'], printMethods: [], properties: [], unitCostMinor: 10 }]) expect((await as('owner').put(`${OWN}/catalogue/materials/bad-one`, bad)).status).toBe(400);
    const prod = await as('owner').put(`${OWN}/catalogue/products/football-jersey.classic-v`, { basePriceMinor: 2500, currency: 'EUR', minQuantity: 10, materialKeys: ['poly-interlock', 'poly-heavy'] });
    expect([prod.status, prod.body.data.product.basePriceMinor, prod.body.data.product.sizes.length > 5]).toEqual([200, 2500, true]);
    expect((await as('owner').put(`${OWN}/catalogue/products/socks.football`, { materialKeys: ['poly-heavy'] })).status).toBe(400); // not a socks material
    expect((await as('owner').put(`${OWN}/catalogue/products/football-jersey.classic-v`, { sizes: ['XXXXL'] })).status).toBe(400);
    const audit = await sys(`SELECT action FROM "PlatformAuditLog" WHERE action LIKE 'design.catalogue.%' ORDER BY "createdAt"`);
    expect(audit.map((a) => a.action)).toEqual(['design.catalogue.material.created', 'design.catalogue.material.created', 'design.catalogue.product.updated']);
  });

  it('a workspace override changes one club’s catalogue alone, and row-level security keeps it that club’s', async () => {
    const set = await as('owner').put(`${OWN}/workspaces/club/${A}/overrides/football-jersey.classic-v`, { basePriceMinor: 2000 });
    expect(set.status).toBe(200);
    const shirt = (r: request.Response) => r.body.data.products.find((p: Row) => p.key === 'football-jersey.classic-v');
    const a = shirt(await as('adminA').get(`${CLUB}/catalogue`)), b = shirt(await as('adminB').get(`${CLUB}/catalogue`));
    expect([a.basePriceMinor, a.source.price, b.basePriceMinor, b.source.price]).toEqual([2000, 'workspace', 2500, 'platform']);
    expect(a.materials.map((m: Row) => m.key).sort()).toEqual(['poly-heavy', 'poly-interlock']);
    expect(await inClub(B, 'SELECT count(*)::int AS n FROM "DesignWorkspaceSetting"')).toEqual([{ n: 0 }]);
    expect(await inClub(A, 'SELECT count(*)::int AS n FROM "DesignWorkspaceSetting"')).toEqual([{ n: 1 }]);
    expect((await as('adminA').put(`${OWN}/workspaces/club/${B}/overrides/football-jersey.classic-v`, { basePriceMinor: 1 })).status).toBe(403);
    expect((await as('owner').put(`${OWN}/workspaces/club/no-such-club/overrides/football-jersey.classic-v`, { basePriceMinor: 1 })).status).toBe(404);
  });

  it('the six design agents run through the agent runtime on the club’s own designs; every refusal writes nothing', async () => {
    const created = await as('adminA').post(`${CLUB}/projects`, { document: C.createDocument(tpl('football-jersey.json'), 'Completion shirt'), origin: 'EDITOR' });
    expect(created.status).toBe(201);
    projectA = created.body.data.project.id;
    const roster = await as('adminA').post(`${CLUB}/rosters`, { name: 'First team', entries: [{ name: 'A ONE', number: 1, top: 'M', shorts: 'M', socks: null, qty: 6 }, { name: 'B TWO', number: 2, top: 'L', shorts: 'L', socks: null, qty: 6 }] });
    expect(roster.status).toBe(201);
    const col = await as('adminA').post(`${CLUB}/collections`, { name: 'Home', season: '2026/27', rosterId: roster.body.data.roster.id, items: [{ projectId: projectA, role: 'HOME' }] });
    expect(col.status).toBe(201);
    collectionA = col.body.data.collection.id;

    const run = (agent: string, body: Row) => as('adminA').post(`${CLUB}/assist`, { agent, ...body });
    const results: Record<string, Row> = {};
    for (const [agent, body] of [['DESIGN_INTELLIGENCE', { projectId: projectA }], ['DESIGN_BRAND', { projectId: projectA }], ['DESIGN_QUALITY', { projectId: projectA }],
      ['DESIGN_MATERIALS', { collectionId: collectionA }], ['DESIGN_PRICING', { collectionId: collectionA }], ['DESIGN_ANALYTICS', {}]] as Array<[string, Row]>) {
      const r = await run(agent, body);
      expect([agent, r.status, r.body.data.job.status]).toEqual([agent, 201, 'SUCCESS']);
      expect(r.body.data.job.output.backend).toBe('deterministic');
      results[agent] = r.body.data.job.output.payload;
    }
    expect(results.DESIGN_QUALITY.verdict).toMatch(/^(ready|warnings|blocked)$/);
    expect(results.DESIGN_INTELLIGENCE.layers).toBeGreaterThan(0);
    // The estimate is the club's workspace price (2000) plus the cheapest allowed fabric (450), for its 12 sets.
    const line = results.DESIGN_PRICING.lines[0];
    expect([line.priced, line.qty, line.unitMinor, line.totalMinor, line.cheapestFabric, line.belowMinimum]).toEqual([true, 12, 2450, 29400, 'poly-interlock', false]);
    expect(results.DESIGN_MATERIALS.garments[0].fabrics.map((f: Row) => f.key).sort()).toEqual(['poly-heavy', 'poly-interlock']);
    const jobs = await sys(`SELECT agent::text AS a, status::text AS s, model, "costCents" AS c, "triggeredBy" AS t FROM "AIAgentJob" ORDER BY "createdAt"`);
    expect(jobs.every((j) => j.s === 'SUCCESS' && j.model === 'familista-design-deterministic-v1' && j.c === 0 && j.t === USERS.adminA.id)).toBe(true);

    // Negative controls: another club's design, a coach, a stopped assistant, an unknown agent. Nothing is written.
    const before = Number((await sys('SELECT count(*)::int AS n FROM "AIAgentJob"'))[0].n);
    expect((await as('adminB').post(`${CLUB}/assist`, { agent: 'DESIGN_QUALITY', projectId: projectA })).status).toBe(404);
    expect((await as('adminB').post(`${CLUB}/assist`, { agent: 'DESIGN_PRICING', collectionId: collectionA })).status).toBe(404);
    expect((await as('coachA').post(`${CLUB}/assist`, { agent: 'DESIGN_QUALITY', projectId: projectA })).status).toBe(403);
    expect((await as('adminA').post(`${CLUB}/assist`, { agent: 'TACTICAL', projectId: projectA })).status).toBe(400);
    expect((await as('owner').put(`${OWN}/rollout/${A}`, { assistant: 'off' })).status).toBe(200);
    const stopped = await as('adminA').post(`${CLUB}/assist`, { agent: 'DESIGN_QUALITY', projectId: projectA });
    expect([stopped.status, stopped.body.feature]).toEqual([403, 'club_design_assistant']);
    expect(Number((await sys('SELECT count(*)::int AS n FROM "AIAgentJob"'))[0].n)).toBe(before);
    expect((await as('owner').put(`${OWN}/rollout/${A}`, { assistant: 'default' })).status).toBe(200);
    // A club reads its own jobs only.
    expect((await as('adminB').get(`${CLUB}/assist`)).body.data.jobs).toEqual([]);
    expect((await as('adminA').get(`${CLUB}/assist`)).body.data.budget).toEqual({ perDay: 200, used: 6 });
  });

  it('the studio records its events on the Data Fabric, and analytics reads them apart from the database counts', async () => {
    const recorded = await waitFor(async () => Number((await sys(`SELECT count(*)::int AS n FROM "FabricEventHistory" WHERE "eventType" = 'design.agent.completed' AND "clubId" = $1`, A))[0].n) >= 6);
    expect(recorded).toBe(true);
    const types = await sys(`SELECT "eventType" AS t, count(*)::int AS n FROM "FabricEventHistory" WHERE "eventType" LIKE 'design.%' GROUP BY 1 ORDER BY 1`);
    expect(types.map((t) => t.t)).toEqual(expect.arrayContaining(['design.agent.completed', 'design.catalogue.changed', 'design.project.created', 'design.validation.completed']));
    const owner = (await as('owner').get(`${OWN}/analytics`)).body.data;
    expect(owner.scope).toBe('platform');
    expect(owner.historical.designs.CLUB).toBe(1);
    expect(owner.historical.templates['football-jersey.classic-v']).toBe(1);
    expect(owner.recorded.byType['design.agent.completed']).toBe(6);
    expect(owner.recorded.activeWorkspaces.club).toBe(1);
    expect(owner.agents.byAgent.DESIGN_QUALITY.SUCCESS).toBe(1);
    expect(owner.agents.validation.reports).toBe(1);
    const a = (await as('adminA').get(`${CLUB}/analytics`)).body.data, b = (await as('adminB').get(`${CLUB}/analytics`)).body.data;
    expect([a.scope, a.recorded.byType['design.project.created'], b.recorded.byType['design.project.created'], b.historical.designs.CLUB ?? 0]).toEqual(['club', 1, 0, 0]);
    expect(a.recorded.activeWorkspaces).toBeNull();
    for (const who of ['adminA', 'coachA'] as Who[]) expect((await as(who).get(`${OWN}/analytics`)).status).toBe(403);
    expect(JSON.stringify(owner)).not.toMatch(/Completion shirt|A ONE|Alpha FC/);
  });

  it('the Owner pages through workspaces and opens one: counts and design metadata, never a document', async () => {
    const page = (await as('owner').get(`${OWN}/workspaces?kind=club&limit=1`)).body.data;
    expect([page.total, page.workspaces.length, page.workspaces[0].name]).toEqual([2, 1, 'Alpha FC']);
    expect((await as('owner').get(`${OWN}/workspaces?kind=club&q=beta`)).body.data.workspaces.map((w: Row) => w.id)).toEqual([B]);
    const one = (await as('owner').get(`${OWN}/workspaces/club/${A}`)).body.data;
    expect([one.counts.designs, one.counts.collections, one.counts.rosters, one.overrides.length]).toEqual([1, 1, 1, 1]);
    expect(Object.keys(one.designs[0]).sort()).toEqual(['archived', 'headRevision', 'id', 'name', 'templateKey', 'updatedAt']);
    const roll = (await as('owner').get(`${OWN}/rollout?limit=1&offset=1`)).body.data;
    expect([roll.total, roll.clubs.length, roll.clubs[0].id, roll.keys.map((k: Row) => k.key)]).toEqual([2, 1, B, ['studio', 'teamKit', 'brandKit', 'manufacturing', 'reviews', 'assistant']]);
  });
});
