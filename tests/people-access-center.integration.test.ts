/**
 * SYSTEM › People & Access — the Owner's identity and access center, on real PostgreSQL.
 *
 * A freshly migrated database owned by a role that is not a superuser, the real application, row-level security on.
 * Pinned, each refusal beside the admission it mirrors:
 *   · every People & Access route answers only the Platform Owner — a club president, a club administrator and a
 *     scoped platform administrator are refused, a refused write is audited, and an unauthenticated call is 401;
 *   · a global suspension ends every session on the next request and keeps every membership; reactivation restores;
 *     the Owner cannot suspend themselves or another Owner account;
 *   · sessions carry the origin the sign-in reported; one can be ended, or all of them;
 *   · a president is replaced without the club ever having none; a successor invitation is created and revoked;
 *   · platform administrators: appointed, re-roled, suspended, removed — never to or from Owner authority, never by
 *     themselves;
 *   · a configurable policy is validated, versioned, and enforced where it says it is;
 *   · the audit names actor, target and outcome and never carries a secret;
 *   · club administration still works inside the hierarchy, and not across clubs.
 * Runs when PRODUCT_DESIGN_DB_DATABASE_URL names a server it may create roles and databases on; CI requires it.
 */
import path from 'path';
import { randomBytes } from 'crypto';
import { spawnSync } from 'child_process';
import request from 'supertest';
import type { Application } from 'express';
import { PrismaClient } from '@prisma/client';

const ADMIN_URL = process.env.PRODUCT_DESIGN_DB_DATABASE_URL ?? '';
if (!ADMIN_URL && process.env.PRODUCT_DESIGN_DB_REQUIRED === '1') throw new Error('PRODUCT_DESIGN_DB_DATABASE_URL is required');
const suite = ADMIN_URL ? describe : describe.skip;

const tag = randomBytes(4).toString('hex');
const ROLE = `fam_pa_${tag}`, PASSWORD = `pw_${randomBytes(12).toString('hex')}`, DB = `fam_pa_${tag}`;
const ROOT = path.join(__dirname, '..');
const PA = '/api/v1/system/people-access';
const C1 = `club-pa1-${tag}`, C2 = `club-pa2-${tag}`;
const SIGN_IN_PASSWORD = 'Correct-Horse-Battery-9!';
type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

function urlFor(database: string, user?: string, password?: string): string {
  const u = new URL(ADMIN_URL || 'postgresql://placeholder@localhost:5432/postgres');
  u.pathname = `/${database}`;
  if (user) { u.username = user; u.password = password ?? ''; }
  return u.toString();
}

const U = {
  owner:    { id: `pa-owner-${tag}`,  role: 'SUPER_ADMIN', clubId: C1 },
  owner2:   { id: `pa-owner2-${tag}`, role: 'SUPER_ADMIN', clubId: C1 },
  rowOwner: { id: `pa-rowown-${tag}`, role: 'CLUB_ADMIN',  clubId: C1 },
  scoped:   { id: `pa-scoped-${tag}`, role: 'CLUB_ADMIN',  clubId: C1 },
  pres:     { id: `pa-pres-${tag}`,   role: 'CLUB_ADMIN',  clubId: C1 },
  adm1:     { id: `pa-adm1-${tag}`,   role: 'CLUB_ADMIN',  clubId: C1 },
  adm2:     { id: `pa-adm2-${tag}`,   role: 'CLUB_ADMIN',  clubId: C1 },
  coach:    { id: `pa-coach-${tag}`,  role: 'HEAD_COACH',  clubId: C1 },
  player:   { id: `pa-player-${tag}`, role: 'PLAYER',      clubId: C1 },
  admC2:    { id: `pa-admc2-${tag}`,  role: 'CLUB_ADMIN',  clubId: C2 },
  presC2:   { id: `pa-presc2-${tag}`, role: 'CLUB_ADMIN',  clubId: C2 },
} as const;
type Who = keyof typeof U;
const MEMBERSHIPS: Array<[Who, string, string]> = [
  ['pres', C1, 'CLUB_OWNER'], ['adm1', C1, 'CLUB_ADMIN'], ['adm2', C1, 'CLUB_ADMIN'], ['coach', C1, 'HEAD_COACH'],
  ['player', C1, 'PLAYER'], ['admC2', C2, 'CLUB_ADMIN'], ['presC2', C2, 'CLUB_OWNER'],
];

suite('SYSTEM › People & Access on real PostgreSQL', () => {
  let admin: PrismaClient;
  let db: PrismaClient;
  let app: Application;
  let signToken: (kind: string, claims: Row, opts: Row) => string;
  const mail: Array<{ to: string; text: string }> = [];

  const token = (who: Who, tv?: number) =>
    `Bearer ${signToken('access', { sub: U[who].id, role: U[who].role, ...(tv === undefined ? {} : { tv }) }, { expiresIn: '10m' })}`;
  const as = (who: Who, tv?: number) => {
    const auth = token(who, tv);
    return {
      get: (p: string) => request(app).get(p).set('Authorization', auth),
      post: (p: string, b: Row = {}) => request(app).post(p).set('Authorization', auth).send(b),
      patch: (p: string, b: Row = {}) => request(app).patch(p).set('Authorization', auth).send(b),
      del: (p: string) => request(app).delete(p).set('Authorization', auth),
    };
  };
  const system = <T>(fn: (tx: any) => Promise<T>) => db.$transaction(async (tx) => { // eslint-disable-line @typescript-eslint/no-explicit-any
    await tx.$executeRaw`SELECT set_config('familista.rls_mode', 'system', true)`;
    return fn(tx);
  });
  const membershipOf = (who: Who, club: string) => system((tx) => tx.membership.findFirst({ where: { userId: U[who].id, clubId: club }, orderBy: { createdAt: 'desc' } })) as Promise<{ id: string; role: string; isActive: boolean; status: string } | null>;
  const rejectedCount = () => db.platformAuditLog.count({ where: { result: 'REJECTED' } });

  beforeAll(async () => {
    admin = new PrismaClient({ datasources: { db: { url: ADMIN_URL } } });
    await admin.$executeRawUnsafe(`CREATE ROLE "${ROLE}" LOGIN NOSUPERUSER NOBYPASSRLS CREATEDB PASSWORD '${PASSWORD}'`);
    await admin.$executeRawUnsafe(`CREATE DATABASE "${DB}" OWNER "${ROLE}"`);
    const url = urlFor(DB, ROLE, PASSWORD);
    const m = spawnSync('npx', ['prisma', 'migrate', 'deploy', '--schema=prisma/schema.prisma'], { cwd: ROOT, env: { ...process.env, DATABASE_URL: url, DIRECT_URL: url }, encoding: 'utf8', timeout: 180_000 });
    if (m.status !== 0) throw new Error(`prisma migrate deploy failed: ${m.stderr}`);
    db = new PrismaClient({ datasources: { db: { url } } });
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { hashPassword } = require('../src/utils/password');
    const hash = await hashPassword(SIGN_IN_PASSWORD);
    await system(async (tx) => {
      await tx.club.create({ data: { id: C1, name: 'People FC', city: 'X' } });
      await tx.club.create({ data: { id: C2, name: 'Other FC', city: 'Y' } });
      for (const [k, u] of Object.entries(U)) {
        await tx.user.create({ data: { id: u.id, clubId: u.clubId, email: `${u.id}@test.invalid`, passwordHash: hash, firstName: 'PA', lastName: k, role: u.role } });
      }
      for (const [who, club, role] of MEMBERSHIPS) await tx.membership.create({ data: { userId: U[who].id, clubId: club, role } });
      await tx.platformAdmin.create({ data: { userId: U.rowOwner.id, role: 'PLATFORM_OWNER' } });
      await tx.platformAdmin.create({ data: { userId: U.scoped.id, role: 'PLATFORM_ADMIN' } });
    });
    process.env.DATABASE_URL = url; process.env.DIRECT_URL = url; process.env.DB_RLS_CONTEXT = 'on';
    process.env.RATE_ACCOUNT_CAPACITY = '500'; process.env.RATE_IP_CAPACITY = '2000'; process.env.RATE_TENANT_CAPACITY = '2000';
    process.env.RATE_AUTH_CAPACITY = '200';
    /* eslint-disable @typescript-eslint/no-var-requires */
    signToken = require('../src/security/jwt-tokens').signToken;
    require('../src/platform/email/service').setEmailProvider({
      name: 'test', isConfigured: () => true, configurationProblem: () => null,
      send: async (msg: { to: { address: string }; text: string }) => { mail.push({ to: msg.to.address, text: msg.text }); return { ok: true, providerName: 'test', providerMessageId: 'm', failureClass: null, failureCode: null, latencyMs: 1 }; },
    });
    app = require('../src/app').createApp();
    /* eslint-enable @typescript-eslint/no-var-requires */
  }, 240_000);

  afterAll(async () => {
    /* eslint-disable @typescript-eslint/no-var-requires */
    require('../src/platform/email/service').setEmailProvider(null);
    require('../src/platform/people-access/policies').forgetPolicies();
    await db?.$disconnect();
    await require('../src/config/database').prisma.$disconnect().catch(() => undefined);
    /* eslint-enable @typescript-eslint/no-var-requires */
    await admin?.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${DB}" WITH (FORCE)`).catch(() => undefined);
    await admin?.$executeRawUnsafe(`DROP ROLE IF EXISTS "${ROLE}"`).catch(() => undefined);
    await admin?.$disconnect();
  });

  // ── 1 · Owner only, on every route ────────────────────────────────────────
  it('every People & Access route refuses everybody but the Platform Owner, and audits a refused write', async () => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const router = require('../src/routes/system.routes').default;
    const routes: Array<{ method: string; path: string }> = router.stack
      .filter((l: Row) => l.route && String(l.route.path).startsWith('/people-access'))
      .flatMap((l: Row) => Object.keys(l.route.methods).map((method) => ({ method, path: String(l.route.path).replace(/:[A-Za-z]+/g, 'x0000000-0000-4000-8000-000000000000') })));
    expect(routes.length).toBeGreaterThanOrEqual(26);
    const before = await rejectedCount();
    let writes = 0;
    for (const r of routes) {
      const url = `/api/v1/system${r.path}`;
      expect((await (request(app) as Row)[r.method](url).send({})).status).toBe(401);
      for (const who of ['pres', 'adm1', 'scoped'] as Who[]) {
        const res = await (as(who) as Row)[r.method === 'delete' ? 'del' : r.method](url, {});
        expect([r.method, r.path, who, res.status]).toEqual([r.method, r.path, who, 403]);
      }
      if (r.method !== 'get') writes += 3;
    }
    expect(await rejectedCount()).toBe(before + writes);
    // The narrowed Owner rule, positively: an active PLATFORM_OWNER row is the Owner, whatever the account role.
    expect((await as('rowOwner').get(`${PA}/overview`)).status).toBe(200);
  });

  // ── 2 · Overview and the directory read the database ─────────────────────
  it('the overview and the directory are counts and rows of the database, paged in it', async () => {
    const ov = (await as('owner').get(`${PA}/overview`)).body.data;
    expect(ov.users.total).toBe(await db.user.count());
    expect(ov.presidents.clubs).toBe(2);
    expect(ov.presidents.vacant).toBe(0);
    expect(ov.platformAdmins.total).toBe(2);
    const page1 = (await as('owner').get(`${PA}/users?pageSize=4&sort=email&dir=asc`)).body.data;
    const page2 = (await as('owner').get(`${PA}/users?pageSize=4&page=2&sort=email&dir=asc`)).body.data;
    expect(page1.total).toBe(Object.keys(U).length);
    expect(page1.rows).toHaveLength(4);
    expect(page1.rows.map((r: Row) => r.id)).not.toEqual(expect.arrayContaining([page2.rows[0].id]));
    const found = (await as('owner').get(`${PA}/users?search=player`)).body.data;
    expect(found.rows.map((r: Row) => r.id)).toEqual([U.player.id]);
    expect(found.rows[0].clubs[0]).toMatchObject({ clubId: C1, clubName: 'People FC', role: 'PLAYER', active: true });
    const kinds = (await as('owner').get(`${PA}/users?kind=platform`)).body.data;
    expect(kinds.rows.map((r: Row) => r.id).sort()).toEqual([U.rowOwner.id, U.scoped.id].sort());
    expect(JSON.stringify(page1)).not.toMatch(/passwordHash|tokenHash|\$2[aby]\$/);
  });

  // ── 3 · Sessions ─────────────────────────────────────────────────────────
  it('a sign-in records its origin; one session or every session can be ended', async () => {
    const login = () => request(app).post('/api/v1/auth/login')
      .set('User-Agent', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36')
      .send({ email: `${U.coach.id}@test.invalid`, password: SIGN_IN_PASSWORD });
    expect((await login()).status).toBe(200);
    expect((await login()).status).toBe(200);
    const list = (await as('owner').get(`${PA}/sessions?userId=${U.coach.id}`)).body.data;
    expect(list.total).toBe(2);
    expect(list.rows[0]).toMatchObject({ device: 'Chrome · Windows', user: { id: U.coach.id } });
    expect(list.rows[0]).not.toHaveProperty('tokenHash');
    const one = list.rows[0].id;
    expect((await as('owner').post(`${PA}/sessions/${one}/end`)).status).toBe(200);
    expect(await db.refreshToken.count({ where: { userId: U.coach.id } })).toBe(1);
    // Ending every session bumps the token version: a token minted before is refused on its next request.
    const coachNow = as('coach', 0);
    expect((await coachNow.get('/api/v1/auth/me')).status).toBe(200);
    expect((await as('owner').post(`${PA}/users/${U.coach.id}/sessions/end`, { reason: 'Lost laptop' })).status).toBe(200);
    expect(await db.refreshToken.count({ where: { userId: U.coach.id } })).toBe(0);
    expect((await coachNow.get('/api/v1/auth/me')).status).toBe(401);
    // The Owner's own sessions, and another Owner's, are theirs to end.
    expect((await as('owner').post(`${PA}/users/${U.owner.id}/sessions/end`, { reason: 'test' })).status).toBe(403);
    expect((await as('owner').post(`${PA}/users/${U.owner2.id}/sessions/end`, { reason: 'test' })).status).toBe(403);
  });

  // ── 4 · Global suspension ────────────────────────────────────────────────
  it('a global suspension stops the account at once and keeps its memberships; reactivation restores it', async () => {
    const player = as('player', 0);
    expect((await player.get('/api/v1/auth/me')).status).toBe(200);
    const res = await as('owner').post(`${PA}/users/${U.player.id}/suspend`, { reason: 'Account compromised' });
    expect(res.status).toBe(200);
    expect((await player.get('/api/v1/auth/me')).status).toBe(401);
    const row = await db.user.findUnique({ where: { id: U.player.id } });
    expect(row).toMatchObject({ isActive: false, tokenVersion: 1 });
    expect(await membershipOf('player', C1)).toMatchObject({ isActive: true, role: 'PLAYER' });
    // Recovery is refused while suspended; a suspended account cannot sign in either.
    expect((await as('owner').post(`${PA}/users/${U.player.id}/recovery`)).status).toBe(403);
    expect((await as('owner').post(`${PA}/users/${U.player.id}/reactivate`, { reason: 'Verified identity' })).status).toBe(200);
    expect((await as('player', 2).get('/api/v1/auth/me')).status).toBe(200);
    // Recovery goes to the account's own address and the link never comes back to the Owner.
    mail.length = 0;
    const rec = await as('owner').post(`${PA}/users/${U.player.id}/recovery`);
    expect(rec.status).toBe(200);
    expect(mail.map((m) => m.to)).toEqual([`${U.player.id}@test.invalid`]);
    expect(JSON.stringify(rec.body)).not.toMatch(/reset|token=/i);
    // Protections: not oneself, not another Owner.
    const before = await rejectedCount();
    expect((await as('owner').post(`${PA}/users/${U.owner.id}/suspend`, { reason: 'self' })).status).toBe(403);
    expect((await as('owner').post(`${PA}/users/${U.owner2.id}/suspend`, { reason: 'peer' })).status).toBe(403);
    expect((await as('owner').post(`${PA}/users/${U.rowOwner.id}/suspend`, { reason: 'peer' })).status).toBe(403);
    expect(await rejectedCount()).toBe(before + 3);
    expect(await db.user.count({ where: { id: { in: [U.owner.id, U.owner2.id, U.rowOwner.id] }, isActive: true } })).toBe(3);
  });

  // ── 5 · Presidents ───────────────────────────────────────────────────────
  it('a president is replaced without the club ever having none, and successor invitations are real', async () => {
    const list = (await as('owner').get(`${PA}/presidents?search=People`)).body.data;
    expect(list.rows).toHaveLength(1);
    expect(list.rows[0]).toMatchObject({ clubId: C1, state: 'SEATED' });
    const seat = list.rows[0].presidents[0];
    expect(seat.userId).toBe(U.pres.id);

    const rep = await as('owner').post(`${PA}/presidents/${C1}/replace`, {
      fromMembershipId: seat.membershipId, toUserId: U.adm2.id, outgoing: 'CLUB_ADMIN', reason: 'Elected successor',
    });
    expect(rep.status).toBe(200);
    expect(rep.body.data.stepDown).toBe('DONE');
    const seated = await db.membership.findMany({ where: { clubId: C1, role: 'CLUB_OWNER', isActive: true } });
    expect(seated.map((m) => m.userId)).toEqual([U.adm2.id]);
    expect(await db.membership.findUnique({ where: { id: seat.membershipId } })).toMatchObject({ role: 'CLUB_ADMIN', isActive: true });
    // The history names it.
    const hist = (await as('owner').get(`${PA}/presidents/history?clubId=${C1}`)).body.data;
    expect(hist.rows.map((r: Row) => r.change.from + '>' + r.change.to)).toEqual(expect.arrayContaining(['CLUB_OWNER>CLUB_ADMIN']));

    const inv = await as('owner').post(`${PA}/presidents/${C1}/invite`, { email: `succ-${tag}@test.invalid`, reason: 'Board vote' });
    expect(inv.status).toBe(200);
    expect(inv.body.data).toMatchObject({ delivery: 'SENT', link: null });
    const row = await db.clubInvitation.findUnique({ where: { id: inv.body.data.invitationId } });
    expect(row).toMatchObject({ role: 'CLUB_OWNER', status: 'PENDING', clubId: C1 });
    expect((await as('owner').post(`${PA}/presidential-invitations/${row!.id}/resend`)).status).toBe(200);
    expect((await as('owner').post(`${PA}/presidential-invitations/${row!.id}/revoke`, { reason: 'Withdrawn' })).status).toBe(200);
    expect(await db.clubInvitation.findUnique({ where: { id: row!.id } })).toMatchObject({ status: 'REVOKED' });

    // A club president reaches none of it, and still cannot appoint one through the club door.
    expect((await as('adm2').post(`${PA}/presidents/${C1}/appoint`, { userId: U.coach.id, reason: 'x' })).status).toBe(403);
    const coachSeat = await membershipOf('coach', C1);
    expect((await as('adm2').patch(`/api/v1/memberships/${coachSeat!.id}/role`, { role: 'CLUB_OWNER' })).status).toBe(403);
    expect(await membershipOf('coach', C1)).toMatchObject({ role: 'HEAD_COACH' });
  });

  // ── 6 · Platform administrators ─────────────────────────────────────────
  it('platform administrators are appointed and managed below Owner authority, never by themselves', async () => {
    const before = await rejectedCount();
    expect((await as('owner').post(`${PA}/platform-admins`, { userId: U.coach.id, role: 'PLATFORM_OWNER', reason: 'escalate' })).status).toBe(403);
    const made = await as('owner').post(`${PA}/platform-admins`, { userId: U.coach.id, role: 'PLATFORM_SUPPORT', reason: 'Support rota' });
    expect(made.status).toBe(200);
    const id = made.body.data.id as string;
    // A scoped role is not Owner authority.
    expect((await as('coach').get(`${PA}/overview`)).status).toBe(403);
    expect((await as('owner').post(`${PA}/platform-admins/${id}/role`, { role: 'PLATFORM_OWNER', reason: 'escalate' })).status).toBe(403);
    expect((await as('owner').post(`${PA}/platform-admins/${id}/role`, { role: 'PLATFORM_READ_ONLY', reason: 'Narrower' })).status).toBe(200);
    expect((await as('owner').post(`${PA}/platform-admins/${id}/suspend`, { reason: 'Leave' })).status).toBe(200);
    expect((await as('owner').post(`${PA}/platform-admins/${id}/reactivate`, { reason: 'Back' })).status).toBe(200);
    // Owner assignments are immutable here, and nobody acts on their own row.
    const ownerRow = await db.platformAdmin.findUnique({ where: { userId: U.rowOwner.id } });
    expect((await as('owner').post(`${PA}/platform-admins/${ownerRow!.id}/suspend`, { reason: 'lockout' })).status).toBe(403);
    expect((await as('rowOwner').post(`${PA}/platform-admins/${ownerRow!.id}/role`, { role: 'PLATFORM_ADMIN', reason: 'self' })).status).toBe(403);
    expect(await rejectedCount()).toBe(before + 4);
    expect((await as('owner').post(`${PA}/platform-admins/${id}/revoke`, { reason: 'Rota ended' })).status).toBe(200);
    expect(await db.platformAdmin.findUnique({ where: { id } })).toBeNull();
    const listed = (await as('owner').get(`${PA}/platform-admins`)).body.data;
    expect(listed.activity.map((a: Row) => a.action)).toEqual(expect.arrayContaining(['people-access.platform-admin.appoint', 'people-access.platform-admin.revoke']));
    expect(listed.matrix.roles.find((r: Row) => r.role === 'PLATFORM_READ_ONLY').capabilities.every((c: string) => c.endsWith(':read'))).toBe(true);
  });

  // ── 7 · Policies ─────────────────────────────────────────────────────────
  it('a policy change is validated, versioned, audited and enforced', async () => {
    const p0 = (await as('owner').get(`${PA}/policies`)).body.data;
    expect(p0.immutable.length).toBeGreaterThan(5);
    const ttl = p0.configurable.find((p: Row) => p.key === 'invitation.ttlDays');
    expect(ttl).toMatchObject({ value: 7, version: 0 });
    expect((await as('owner').post(`${PA}/policies/invitation.ttlDays`, { value: 99, reason: 'Too long', expectedVersion: 0 })).status).toBe(400);
    expect((await as('owner').post(`${PA}/policies/invitation.ttlDays`, { value: 3, reason: 'Shorter window', expectedVersion: 0 })).status).toBe(200);
    expect((await as('owner').post(`${PA}/policies/invitation.ttlDays`, { value: 4, reason: 'Stale write', expectedVersion: 0 })).status).toBe(409);
    expect((await as('owner').post(`${PA}/policies/no.such`, { value: 1, reason: 'Nothing', expectedVersion: 0 })).status).toBe(404);
    // Enforced: an invitation written now expires in three days.
    const sent = await as('adm1').post('/api/v1/invitations', { email: `ttl-${tag}@test.invalid`, role: 'ANALYST' });
    expect(sent.status).toBe(201);
    const inv = await db.clubInvitation.findFirst({ where: { email: `ttl-${tag}@test.invalid` } });
    const days = (inv!.expiresAt.getTime() - inv!.createdAt.getTime()) / 86_400_000;
    expect(days).toBeGreaterThan(2.99);
    expect(days).toBeLessThan(3.01);
    // Sessions per account: one.
    expect((await as('owner').post(`${PA}/policies/session.maxPerAccount`, { value: 1, reason: 'One device each', expectedVersion: 0 })).status).toBe(200);
    for (let i = 0; i < 2; i++) {
      expect((await request(app).post('/api/v1/auth/login').send({ email: `${U.coach.id}@test.invalid`, password: SIGN_IN_PASSWORD })).status).toBe(200);
    }
    expect(await db.refreshToken.count({ where: { userId: U.coach.id } })).toBe(1);
    const p1 = (await as('owner').get(`${PA}/policies`)).body.data;
    expect(p1.configurable.find((p: Row) => p.key === 'invitation.ttlDays')).toMatchObject({ value: 3, version: 1, history: [expect.objectContaining({ reason: 'Shorter window' })] });
  });

  // ── 8 · The audit ───────────────────────────────────────────────────────
  it('the audit names actor, target and outcome across the three trails, and never a secret', async () => {
    const all = (await as('owner').get(`${PA}/audit?pageSize=100`)).body.data;
    expect(all.counts.PLATFORM).toBeGreaterThan(10);
    expect(all.counts.MEMBERSHIP).toBeGreaterThan(0);
    const rejected = (await as('owner').get(`${PA}/audit?source=PLATFORM&outcome=REJECTED&pageSize=100`)).body.data;
    expect(rejected.rows.length).toBeGreaterThan(0);
    expect(rejected.rows.every((r: Row) => r.outcome === 'REJECTED' && r.source === 'PLATFORM')).toBe(true);
    const suspended = all.rows.find((r: Row) => r.action === 'people-access.user.suspend' && r.outcome === 'SUCCESS');
    expect(suspended).toMatchObject({ actorId: U.owner.id, targetId: U.player.id, reason: 'Account compromised' });
    expect(suspended.actor).toMatchObject({ email: `${U.owner.id}@test.invalid` });
    const text = JSON.stringify(all);
    expect(text).not.toMatch(/passwordHash|tokenHash|refreshToken|\$2[aby]\$|reset-password|token=/i);
    for (const m of mail) {
      const link = /https?:\/\/\S+/.exec(m.text)?.[0];
      if (link) expect(text).not.toContain(link);
    }
  });

  // ── 9 · Club administration still works, inside the hierarchy and its club ─
  it('legitimate club administration works; equals, seniors and other clubs are refused', async () => {
    const coach = await membershipOf('coach', C1);
    expect((await as('adm1').post(`/api/v1/memberships/${coach!.id}/suspend`, {})).status).toBe(200);
    expect((await as('adm1').post(`/api/v1/memberships/${coach!.id}/reactivate`, {})).status).toBe(200);
    const peer = await membershipOf('pres', C1); // the former president, now an administrator
    expect((await as('adm1').post(`/api/v1/memberships/${peer!.id}/suspend`, {})).status).toBe(403);
    const otherClub = await membershipOf('presC2', C2);
    expect([403, 404]).toContain((await as('adm1').post(`/api/v1/memberships/${otherClub!.id}/suspend`, {})).status);
    expect([403, 404]).toContain((await as('admC2').post(`/api/v1/memberships/${coach!.id}/suspend`, {})).status);
    expect(await membershipOf('presC2', C2)).toMatchObject({ isActive: true, status: 'ACTIVE' });
  });

  // ── 10 · The inspector and the roles view read the guards ─────────────────
  it('the inspector answers what the guards would, and the roles view covers every club role', async () => {
    const adm = (await as('owner').get(`${PA}/inspect?userId=${U.adm1.id}&clubId=${C1}`)).body.data;
    expect(adm.platform).toMatchObject({ owner: false, scoped: null });
    expect(adm.clubs[0].effective).toMatchObject({ strongestRole: 'CLUB_ADMIN', manageClub: true, appointPresident: false });
    expect(adm.clubs[0].effective.manageableRoles).not.toContain('CLUB_ADMIN');
    expect(adm.clubs[0].effective.manageableRoles).toContain('HEAD_COACH');
    const scoped = (await as('owner').get(`${PA}/inspect?userId=${U.scoped.id}`)).body.data;
    expect(scoped.platform).toMatchObject({ owner: false, scoped: { role: 'PLATFORM_ADMIN', active: true } });
    const roles = (await as('owner').get(`${PA}/roles`)).body.data;
    const listed = roles.club.flatMap((g: Row) => g.roles.map((r: Row) => r.role)).sort();
    const enumRoles = (await db.$queryRawUnsafe<Array<{ v: string }>>(`SELECT unnest(enum_range(NULL::"MembershipRole"))::text AS v`)).map((r) => r.v).sort();
    expect(listed).toEqual(enumRoles);
  });
});
