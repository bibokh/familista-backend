/**
 * Club role authorization — on real PostgreSQL, through the real application, with row-level security on.
 *
 * What somebody may do in a club is decided by the active membership they hold in THAT club. Every account below
 * carries an account role that disagrees with its membership on purpose, so an answer that read the account would show.
 *   · the permission matrix: for each area, which club roles are admitted and that every other one is refused;
 *   · the same person in two clubs is a different role in each;
 *   · a role change, a suspension, a reactivation and a removal are in force on the next request and after signing in again;
 *   · an account without an active membership reaches its own account and nothing of a club;
 *   · another club's rows are refused, including a player who is on no team;
 *   · a record is answered without the parts the reader's role does not cover, and says which;
 *   · platform authority is unchanged.
 * Runs when PRODUCT_DESIGN_DB_DATABASE_URL names a server it may create roles and databases on; CI requires it.
 */
import path from 'path';
import { randomBytes, randomUUID } from 'crypto';
import { spawnSync } from 'child_process';
import request from 'supertest';
import type { Application } from 'express';
import { MembershipRole, PrismaClient } from '@prisma/client';

const ADMIN_URL = process.env.PRODUCT_DESIGN_DB_DATABASE_URL ?? '';
if (!ADMIN_URL && process.env.PRODUCT_DESIGN_DB_REQUIRED === '1') throw new Error('PRODUCT_DESIGN_DB_DATABASE_URL is required');
const suite = ADMIN_URL ? describe : describe.skip;

const tag = randomBytes(4).toString('hex');
const ROLE = `fam_cra_${tag}`, DB_PASSWORD = `pw_${randomBytes(12).toString('hex')}`, DB = `fam_cra_${tag}`;
const ROOT = path.join(__dirname, '..');
const V1 = '/api/v1', PQ = `${V1}/phase-q`, PO = `${V1}/phase-o`;
type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

function urlFor(database: string, user?: string, password?: string): string {
  const u = new URL(ADMIN_URL || 'postgresql://placeholder@localhost:5432/postgres');
  u.pathname = `/${database}`;
  if (user) { u.username = user; u.password = password ?? ''; }
  return u.toString();
}

const id = () => randomUUID();
const A = id(), B = id();
const TEAM = { a1: id(), a2: id(), b1: id() };
const PLAYER = { a1: id(), a2: id(), aNoTeam: id(), b1: id() };
const REC = { injury: id(), injury2: id(), match: id(), match2: id(), training: id(), asset: id(), asset2: id(), clip: id(), clip2: id(), event: id(), event2: id(), device: id(), season: id(), session: id() };

const R = MembershipRole;
const ADMINS = [R.CLUB_OWNER, R.CLUB_ADMIN];
/** One person per club role. The coach works with team 1; everybody else is appointed to the whole club. */
const PEOPLE: ReadonlyArray<{ role: MembershipRole; team?: string; account: string }> = [
  { role: R.CLUB_OWNER, account: 'PLAYER' }, { role: R.CLUB_ADMIN, account: 'PLAYER' },
  { role: R.HEAD_COACH, team: TEAM.a1, account: 'CLUB_ADMIN' }, { role: R.ANALYST, account: 'CLUB_ADMIN' },
  { role: R.MEDICAL_STAFF, account: 'PARENT' }, { role: R.PHYSIO, account: 'PLAYER' },
  { role: R.SCOUT, account: 'CLUB_ADMIN' }, { role: R.FINANCE_MANAGER, account: 'PLAYER' },
  { role: R.PARENT, account: 'CLUB_ADMIN' }, { role: R.PLAYER, account: 'CLUB_ADMIN' },
];
const U: Record<string, string> = Object.fromEntries(PEOPLE.map((p) => [p.role, id()]));
const OWNER = id(), OUTSIDER = id(), B_ADMIN = id(), BOTH = id(), LEAVER = id(), COACH_AND_PARENT = id();
/** Two appointments in one club: medical staff of team 1 who scouts for all of it; head coach of team 1 with a child in team 2. */
const MEDIC_AND_SCOUT = id(), COACH_WITH_CHILD = id();
const PASSWORD = `Test-${randomBytes(8).toString('hex')}!`;

suite('Club role authorization on real PostgreSQL', () => {
  let admin: PrismaClient;
  let db: PrismaClient;
  let app: Application;
  let signToken: (kind: string, claims: Row, opts: Row) => string;

  const call = (token: string | null, method: 'get' | 'post' | 'patch' | 'put' | 'delete', p: string, body?: Row) => {
    const r = request(app)[method](p);
    if (token) r.set('Authorization', `Bearer ${token}`);
    return body ? r.send(body) : r;
  };
  const tokenOf = (userId: string, tv = 0) => signToken('access', { sub: userId, role: 'CLUB_ADMIN', tv }, { expiresIn: '10m' });
  const as = (who: string) => (method: 'get' | 'post' | 'patch' | 'put' | 'delete', p: string, body?: Row) => call(tokenOf(U[who] ?? who), method, p, body);
  const signIn = async (userId: string): Promise<string> => {
    const r = await call(null, 'post', `${V1}/auth/login`, { email: `${userId}@test.invalid`, password: PASSWORD });
    expect(r.status).toBe(200);
    return r.body.data.accessToken ?? r.body.data.tokens.accessToken;
  };
  const system = (fn: (tx: any) => Promise<any>): Promise<any> => db.$transaction(async (tx) => { // eslint-disable-line @typescript-eslint/no-explicit-any
    await tx.$executeRaw`SELECT set_config('familista.rls_mode', 'system', true)`;
    return fn(tx);
  }, { timeout: 30_000 });
  const membershipOf = (userId: string, clubId: string): Promise<Row> => system((tx) => tx.membership.findFirst({ where: { userId, clubId } }));

  beforeAll(async () => {
    admin = new PrismaClient({ datasources: { db: { url: ADMIN_URL } } });
    await admin.$executeRawUnsafe(`CREATE ROLE "${ROLE}" LOGIN NOSUPERUSER NOBYPASSRLS CREATEDB PASSWORD '${DB_PASSWORD}'`);
    await admin.$executeRawUnsafe(`CREATE DATABASE "${DB}" OWNER "${ROLE}"`);
    const url = urlFor(DB, ROLE, DB_PASSWORD);
    const m = spawnSync('npx', ['prisma', 'migrate', 'deploy', '--schema=prisma/schema.prisma'], { cwd: ROOT, env: { ...process.env, DATABASE_URL: url, DIRECT_URL: url }, encoding: 'utf8', timeout: 180_000 });
    if (m.status !== 0) throw new Error(`prisma migrate deploy failed: ${m.stderr}`);
    process.env.DATABASE_URL = url; process.env.DIRECT_URL = url; process.env.DB_RLS_CONTEXT = 'on';
    process.env.RATE_ACCOUNT_CAPACITY = '5000'; process.env.RATE_IP_CAPACITY = '5000'; process.env.RATE_TENANT_CAPACITY = '5000';
    /* eslint-disable @typescript-eslint/no-var-requires */
    signToken = require('../src/security/jwt-tokens').signToken;
    const passwordHash = await require('../src/utils/password').hashPassword(PASSWORD);
    app = require('../src/app').createApp();
    /* eslint-enable @typescript-eslint/no-var-requires */

    db = new PrismaClient({ datasources: { db: { url } } });
    await system(async (tx) => {
      await tx.club.create({ data: { id: A, name: 'Club A', city: 'X', country: 'Y' } });
      await tx.club.create({ data: { id: B, name: 'Club B', city: 'X', country: 'Y' } });
      await tx.team.create({ data: { id: TEAM.a1, clubId: A, name: 'First team' } });
      await tx.team.create({ data: { id: TEAM.a2, clubId: A, name: 'Under 17', kind: 'ACADEMY_U17' } });
      await tx.team.create({ data: { id: TEAM.b1, clubId: B, name: 'First team' } });

      // A club that has been here for a while has its transfer balance.
      await tx.clubTransferBalance.createMany({ data: [{ clubId: A }, { clubId: B }] });

      const person = (userId: string, clubId: string, role: string) => tx.user.create({ data: { id: userId, clubId, role, email: `${userId}@test.invalid`, passwordHash, firstName: 'T', lastName: role } });
      const member = (userId: string, clubId: string, role: MembershipRole, teamId: string | null = null) => tx.membership.create({ data: { userId, clubId, role, teamId } });
      for (const p of PEOPLE) { await person(U[p.role], A, p.account); await member(U[p.role], A, p.role, p.team ?? null); }
      await person(OWNER, A, 'SUPER_ADMIN');
      await person(OUTSIDER, A, 'CLUB_ADMIN');
      await person(B_ADMIN, B, 'CLUB_ADMIN'); await member(B_ADMIN, B, R.CLUB_ADMIN);
      await person(BOTH, B, 'CLUB_ADMIN'); await member(BOTH, B, R.CLUB_ADMIN); await member(BOTH, A, R.PARENT);
      await person(COACH_AND_PARENT, A, 'HEAD_COACH'); await member(COACH_AND_PARENT, A, R.HEAD_COACH, TEAM.a1); await member(COACH_AND_PARENT, A, R.PARENT);
      await person(MEDIC_AND_SCOUT, A, 'SCOUT'); await member(MEDIC_AND_SCOUT, A, R.MEDICAL_STAFF, TEAM.a1); await member(MEDIC_AND_SCOUT, A, R.SCOUT);
      await person(COACH_WITH_CHILD, A, 'HEAD_COACH'); await member(COACH_WITH_CHILD, A, R.HEAD_COACH, TEAM.a1); await member(COACH_WITH_CHILD, A, R.PARENT, TEAM.a2);
      await person(LEAVER, A, 'HEAD_COACH'); await member(LEAVER, A, R.HEAD_COACH);

      const player = (pid: string, clubId: string, teamId: string | null, n: number) => tx.player.create({ data: {
        id: pid, clubId, teamId, firstName: 'P', lastName: `N${n}`, number: n, position: 'ST', nationality: 'DE', flag: 'de', dateOfBirth: new Date('2000-01-01'),
        height: 180, weight: 75, weeklyWage: 4321, parentEmail: 'family@test.invalid', notes: 'staff note', isInjured: n === 1,
      } });
      await player(PLAYER.a1, A, TEAM.a1, 1); await player(PLAYER.a2, A, TEAM.a2, 2); await player(PLAYER.aNoTeam, A, null, 3); await player(PLAYER.b1, B, TEAM.b1, 1);
      await tx.playerInjury.create({ data: { playerId: PLAYER.a1, injuryType: 'Strain', bodyPart: 'Hamstring', severity: 'MODERATE', notes: 'medical note' } });
      await tx.injuryRecord.create({ data: { id: REC.injury, clubId: A, playerId: PLAYER.a1, injuryDate: new Date(), bodyLocation: 'Hamstring', severity: 'MODERATE' } });
      await tx.injuryRecord.create({ data: { id: REC.injury2, clubId: A, playerId: PLAYER.a2, injuryDate: new Date(), bodyLocation: 'Ankle', severity: 'MINOR' } });
      await tx.playerContractStatus.create({ data: { clubId: A, playerId: PLAYER.a1, contractExpiry: new Date(Date.now() + 60 * 86_400_000), contractValueEur: 250_000, agentContact: 'agent@test.invalid', isExpiringSoon: true } });
      await tx.playerContractRecord.create({ data: { clubId: A, playerId: PLAYER.a1, startsAt: new Date(), weeklyWageCents: 432_100 } });
      const match = (mid: string, teamId: string) => tx.match.create({ data: { id: mid, clubId: A, teamId, homeTeam: 'A', awayTeam: 'Z', scheduledAt: new Date(), venue: 'Ground' } });
      await match(REC.match, TEAM.a1); await match(REC.match2, TEAM.a2);
      await tx.matchEvent.create({ data: { id: REC.event, clubId: A, matchId: REC.match, type: 'SHOT' } });
      await tx.matchEvent.create({ data: { id: REC.event2, clubId: A, matchId: REC.match2, type: 'SHOT' } });
      await tx.device.create({ data: { id: REC.device, clubId: A, serial: `D-${tag}`, model: 'TEST', hmacSecret: 'unused', status: 'ACTIVE' } });
      await tx.playerGuardianLink.create({ data: { clubId: A, playerId: PLAYER.a1, guardianUserId: U.PARENT, relationship: 'PARENT' } });
      await tx.playerContractStatus.create({ data: { clubId: B, playerId: PLAYER.b1, contractExpiry: new Date(Date.now() + 90 * 86_400_000), contractValueEur: 777 } });
      await tx.videoAsset.create({ data: { id: REC.asset, clubId: A, teamId: TEAM.a1, title: 'One' } });
      await tx.videoAsset.create({ data: { id: REC.asset2, clubId: A, teamId: TEAM.a2, title: 'Two' } });
      await tx.videoClip.create({ data: { id: REC.clip, clubId: A, assetId: REC.asset, title: 'One', startSec: 0, endSec: 5 } });
      await tx.videoClip.create({ data: { id: REC.clip2, clubId: A, assetId: REC.asset2, title: 'Two', startSec: 0, endSec: 5 } });
      await tx.playerSeasonStats.create({ data: { id: REC.season, clubId: A, playerId: PLAYER.aNoTeam, season: '2026', goals: 12 } });
    });
  }, 240_000);

  afterAll(async () => {
    await require('../src/config/database').prisma.$disconnect(); // eslint-disable-line @typescript-eslint/no-var-requires
    await db?.$disconnect();
    await admin?.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${DB}" WITH (FORCE)`);
    await admin?.$executeRawUnsafe(`DROP ROLE IF EXISTS "${ROLE}"`);
    await admin?.$disconnect();
  }, 60_000);

  // ── the matrix ─────────────────────────────────────────────────────────────

  const STAFF = PEOPLE.map((p) => p.role).filter((r) => r !== R.PARENT && r !== R.PLAYER);
  const MEDICAL = [...ADMINS, R.MEDICAL_STAFF, R.PHYSIO];
  const FINANCE = [...ADMINS, R.FINANCE_MANAGER];
  const RECRUITMENT = [...ADMINS, R.HEAD_COACH, R.ANALYST, R.SCOUT];
  const TECHNICAL = [...ADMINS, R.HEAD_COACH, R.ANALYST];
  const GPS = { topSpeed: 30, avgSpeed: 7, distance: 9000, sprintCount: 12, heartRateAvg: 150, heartRateMax: 190, playerLoad: 400 };
  const PUBLISHING = [...ADMINS, R.HEAD_COACH, R.ANALYST];

  it.each<[string, string, MembershipRole[]]>([
    ['the injury list',              `${PQ}/workload/injuries`, MEDICAL],
    ['one injury record',            `${PQ}/workload/injuries/${REC.injury}`, MEDICAL],
    ['a medical profile',            `${PQ}/workload/players/${PLAYER.a1}/medical`, MEDICAL],
    ['contracts that expire',        `${PQ}/transfer/contracts-expiring`, FINANCE],
    ['one contract',                 `${PQ}/transfer/contracts/${PLAYER.a1}`, FINANCE],
    ['contract records and wages',   `${PO}/lifecycle/contracts`, FINANCE],
    ['payments',                     `${PO}/ops/payments`, FINANCE],
    ['market values',                `${PQ}/transfer/market-values/squad`, [...RECRUITMENT, R.FINANCE_MANAGER]],
    ['scouting reports',             `${PQ}/transfer/reports`, RECRUITMENT],
    ['transfer targets',             `${PQ}/transfer/targets`, RECRUITMENT],
    ['guardians of a player',        `${PO}/ops/guardians/${PLAYER.a1}`, STAFF],
    ['body-sensor readings',         `${V1}/neuro/biomech`, [...TECHNICAL, R.MEDICAL_STAFF, R.PHYSIO]],
    ['the club’s billing account',   `${V1}/billing-j/account`, FINANCE],
    ['the club’s usage record',      `${V1}/billing-j/usage`, FINANCE],
    ['the club’s invoices',          `${V1}/billing-j/invoices`, FINANCE],
    ['the club’s transfer balance',  `${V1}/transfer-market/balance`, STAFF],
    ['offers in progress',           `${V1}/transfer-market/offers/activity`, STAFF],
    ['the scouting pipeline',        `${V1}/scouting`, STAFF],
    ['recruitment targets',          `${V1}/phase-m/recruitment/targets`, STAFF],
    ['talent discoveries',           `${V1}/phase-n/scouting/discoveries`, STAFF],
    ['alerts about people',          `${V1}/ai-ops/alerts`, STAFF],
    ['the staff market',             `${V1}/staff-market/summary`, STAFF],
    ['the club’s automations',       `${V1}/automation/tasks`, STAFF],
    ['the club’s devices',           `${V1}/device-infra/devices`, STAFF],
    ['device sessions',              `${V1}/devices/sessions`, STAFF],
    ['the club’s cameras',           `${V1}/vision/cameras`, STAFF],
    ['the public transfer market',   `${V1}/transfer-market/market`, PEOPLE.map((p) => p.role)],
  ])('%s: read by the roles it belongs to and by nobody else', async (_name, url, admitted) => {
    const answers = await Promise.all(PEOPLE.map(async (p) => [p.role, (await as(p.role)('get', url)).status] as const));
    expect(Object.fromEntries(answers)).toEqual(Object.fromEntries(PEOPLE.map((p) => [p.role, admitted.includes(p.role) ? 200 : 403])));
  });

  it.each<[string, 'post' | 'patch' | 'delete', string, Row | undefined, MembershipRole[]]>([
    ['record an injury',        'post',   `${PQ}/workload/injuries`, { playerId: PLAYER.a1, injuryDate: '2026-01-01', bodyLocation: 'Knee' }, MEDICAL],
    ['change an injury',        'patch',  `${PQ}/workload/injuries/${REC.injury}`, { notes: 'x' }, MEDICAL],
    ['delete an injury',        'delete', `${PQ}/workload/injuries/${REC.injury}`, undefined, MEDICAL],
    ['delete a match event',    'delete', `${PQ}/events/${REC.event}`, undefined, TECHNICAL],
    ['publish a clip',          'post',   `${PQ}/video/clips/${REC.clip}/share`, {}, PUBLISHING],
    ['delete a clip',           'delete', `${PQ}/video/clips/${REC.clip}`, undefined, TECHNICAL],
    ['rebuild season figures',  'post',   `${PQ}/stats/season-rollup`, { playerId: PLAYER.a1, season: '2026' }, TECHNICAL],
    ['write a contract record', 'post',   `${PO}/lifecycle/contracts`, { playerId: PLAYER.a1, startsAt: '2026-01-01T00:00:00.000Z' }, ADMINS],
    ['record a payment',        'post',   `${PO}/ops/payments`, { payerUserId: OUTSIDER, amountCents: 1, category: 'FEE' }, ADMINS],
    ['record sensor readings',  'post',   `${V1}/players/${PLAYER.aNoTeam}/gps`, GPS, [...TECHNICAL, R.MEDICAL_STAFF, R.PHYSIO]],
    ['analyse a match',         'post',   `${V1}/phase-s/intelligence/jobs/match/${REC.match}/analysis`, {}, TECHNICAL],
    ['ask the AI for a report', 'post',   `${V1}/players/${PLAYER.aNoTeam}/ai-analysis`, {}, STAFF],
    ['report for a device',     'post',   `${V1}/phase-l/security/attestation`, { deviceId: REC.device, nonce: 'n-0123456789', sigB64: 'AAAAAAAAAAAA' }, [...ADMINS, R.HEAD_COACH]],
    ['open the billing portal', 'post',   `${V1}/billing/portal`, {}, FINANCE],
    ['change the subscription', 'post',   `${V1}/billing/checkout`, { plan: 'PRO' }, FINANCE],
    ['set a wage',              'patch',  `${V1}/players/${PLAYER.a1}`, { weeklyWage: 1 }, ADMINS],
  ])('%s: refused to every other role, and nothing changes', async (_name, method, url, body, admitted) => {
    const refused = PEOPLE.filter((p) => !admitted.includes(p.role));
    const answers = await Promise.all(refused.map(async (p) => [p.role, (await as(p.role)(method, url, body)).status] as const));
    expect(Object.fromEntries(answers)).toEqual(Object.fromEntries(refused.map((p) => [p.role, 403])));
    const left = await system(async (tx) => [
      await tx.injuryRecord.count({ where: { clubId: A } }), await tx.matchEvent.count({ where: { id: REC.event } }),
      await tx.videoClip.count({ where: { clubId: A, shareToken: null } }), await tx.playerContractRecord.count(),
      (await tx.player.findUnique({ where: { id: PLAYER.a1 } })).weeklyWage,
      await tx.playerGpsData.count(), (await tx.device.findUnique({ where: { id: REC.device } })).status,
    ]);
    expect(left).toEqual([2, 1, 2, 1, 4321, 0, 'ACTIVE']);
  });

  it('the roles the work belongs to still do it', async () => {
    const injury = await as(R.PHYSIO)('post', `${PQ}/workload/injuries`, { playerId: PLAYER.a1, injuryDate: '2026-01-01', bodyLocation: 'Knee' });
    expect(injury.status).toBe(201);
    expect((await as(R.MEDICAL_STAFF)('patch', `${PQ}/workload/injuries/${injury.body.id}`, { notes: 'checked' })).status).toBe(200);
    expect((await as(R.CLUB_ADMIN)('delete', `${PQ}/workload/injuries/${injury.body.id}`)).status).toBe(204);
    const shared = await as(R.HEAD_COACH)('post', `${PQ}/video/clips/${REC.clip}/share`, {});
    expect([shared.status, typeof shared.body.shareToken]).toEqual([200, 'string']);
    // The link is shown to the people who may make one, and to nobody else.
    expect((await as(R.ANALYST)('get', `${PQ}/video/clips/${REC.clip}`)).body.shareToken).toBe(shared.body.shareToken);
    expect((await as(R.SCOUT)('get', `${PQ}/video/clips/${REC.clip}`)).body.shareToken ?? null).toBeNull();
    expect((await as(R.CLUB_ADMIN)('delete', `${PQ}/video/clips/${REC.clip}/share`)).status).toBe(200);
    expect((await as(R.CLUB_ADMIN)('patch', `${V1}/players/${PLAYER.a1}`, { weeklyWage: 4321 })).status).toBe(200);
    expect((await as(R.HEAD_COACH)('patch', `${V1}/players/${PLAYER.a1}`, { nationality: 'FR' })).status).toBe(200);
  });

  // ── what is inside a record ────────────────────────────────────────────────

  it('a player record leaves out what the reader’s role does not cover, and says so', async () => {
    const read = async (who: string) => (await as(who)('get', `${V1}/players/${PLAYER.a1}`)).body.data as Row;
    const [adminView, medicalView, coachView, financeView, parentView] = await Promise.all([R.CLUB_ADMIN, R.MEDICAL_STAFF, R.HEAD_COACH, R.FINANCE_MANAGER, R.SCOUT].map(read));
    expect([adminView.weeklyWage, adminView.injuries[0].bodyPart, adminView.restricted]).toEqual([4321, 'Hamstring', undefined]);
    expect([medicalView.weeklyWage, medicalView.injuries[0].bodyPart, medicalView.restricted]).toEqual([null, 'Hamstring', ['wage']]);
    // The coach plans with "out, since when, how badly" — never with the diagnosis or the wage.
    expect([coachView.weeklyWage, coachView.injuries[0].bodyPart, coachView.injuries[0].injuryType, coachView.injuries[0].notes, coachView.injuries[0].severity])
      .toEqual([null, null, null, null, 'MODERATE']);
    expect([financeView.weeklyWage, financeView.injuries[0].bodyPart]).toEqual([4321, null]);
    expect(parentView.restricted).toEqual(['wage', 'injuries']);

    for (const who of [R.PARENT, R.PLAYER]) {
      const list = await as(who)('get', `${V1}/players`);
      expect(list.status).toBe(200);
      for (const secret of ['4321', 'Hamstring', 'medical note', 'family@test.invalid', 'staff note']) expect(list.text).not.toContain(secret);
      expect(list.body.data[0].restricted).toEqual(['wage', 'injuries', 'terms', 'contact']);
    }
  });

  it('the recruitment card names the parts it leaves out', async () => {
    const url = `${PQ}/transfer/intelligence/player/${PLAYER.a1}`;
    const coach = (await as(R.HEAD_COACH)('get', url)).body, admin_ = (await as(R.CLUB_ADMIN)('get', url)).body;
    expect([coach.contract, coach.medical, coach.restricted]).toEqual([null, null, ['contract', 'medical']]);
    expect([admin_.contract.agentContact, admin_.medical.injuries.length, admin_.restricted]).toEqual(['agent@test.invalid', 1, []]);
    const squad = `${PQ}/transfer/intelligence/squad`;
    expect((await as(R.HEAD_COACH)('get', squad)).body).toMatchObject({ annualWageBillEur: null, expiringContracts: [], restricted: ['wages', 'contracts'] });
    expect((await as(R.CLUB_ADMIN)('get', squad)).body).toMatchObject({ annualWageBillEur: 4321 * 3 * 52, restricted: [] });
  });

  it('lists hold the caller’s own teams only', async () => {
    const titles = async (who: string) => ((await as(who)('get', `${PQ}/video/clips`)).body.items as Row[]).map((c) => c.title).sort();
    expect(await titles(R.HEAD_COACH)).toEqual(['One']);
    expect(await titles(R.CLUB_ADMIN)).toEqual(['One', 'Two']);
    // Having a child in the club as well does not turn one team's coach into the whole club's.
    expect(await titles(COACH_AND_PARENT)).toEqual(['One']);
    expect((await as(COACH_AND_PARENT)('get', `${PQ}/video/clips/${REC.clip2}`)).status).toBe(403);
    expect((await as(R.HEAD_COACH)('get', `${PQ}/video/clips/${REC.clip2}`)).status).toBe(403);
    for (const p of ['', '/stream', '/hls/index.m3u8']) expect((await as(R.HEAD_COACH)('get', `${PQ}/video/assets/${REC.asset2}${p}`)).status).toBe(403);
    expect((await as(R.HEAD_COACH)('post', `${PQ}/video/clips`, { assetId: REC.asset2, startSec: 0, endSec: 1 })).status).toBe(403);
  });

  it('the analytics follow the same rule as the record', async () => {
    const url = `${V1}/analytics/player/${PLAYER.a1}`;
    const [medical, coach] = await Promise.all([R.MEDICAL_STAFF, R.HEAD_COACH].map(async (w) => (await as(w)('get', url)).body.data as Row));
    expect([medical.injuryImpact.history[0].bodyLocation, medical.restricted]).toEqual(['Hamstring', undefined]);
    expect([coach.injuryImpact.totalInjuries, coach.injuryImpact.history[0].severity, coach.injuryImpact.history[0].bodyLocation, coach.injuryImpact.byBodyLocation, coach.restricted])
      .toEqual([1, 'MODERATE', null, {}, ['injuries']]);
    const noTeam = (await as(R.PARENT)('get', `${V1}/analytics/player/${PLAYER.aNoTeam}`)).body.data as Row;
    expect([noTeam.injuryImpact, noTeam.gpsTrend, noTeam.restricted]).toEqual([null, [], ['injuries']]);
    const team = `${V1}/analytics/team`;
    expect((await as(R.HEAD_COACH)('get', team)).body.data).toMatchObject({ injurySummary: { totalInjuries: 2, byBodyLocation: {}, byMechanism: {}, recentInjuries: [] }, restricted: ['injuries'] });
    expect((await as(R.CLUB_ADMIN)('get', team)).body.data.injurySummary.byBodyLocation).toEqual({ Hamstring: 1, Ankle: 1 });
  });

  // ── one person, two appointments in one club ───────────────────────────────

  it('a role given for one team is held for that team, whatever else the person is in the club', async () => {
    const medic = as(MEDIC_AND_SCOUT), coach = as(COACH_WITH_CHILD);
    // Medical staff of team 1; the scouting appointment covers the club and brings no medical file with it.
    expect((await medic('get', `${PQ}/workload/injuries/${REC.injury}`)).status).toBe(200);
    expect((await medic('get', `${PQ}/workload/injuries/${REC.injury2}`)).status).toBe(403);
    expect((await medic('patch', `${PQ}/workload/injuries/${REC.injury2}`, { notes: 'x' })).status).toBe(403);
    expect((await medic('delete', `${PQ}/workload/injuries/${REC.injury2}`)).status).toBe(403);
    expect((await medic('get', `${PQ}/workload/players/${PLAYER.a2}/medical`)).status).toBe(403);
    expect((await medic('post', `${PQ}/workload/injuries`, { playerId: PLAYER.a2, injuryDate: '2026-01-01', bodyLocation: 'Knee' })).status).toBe(403);
    expect(((await medic('get', `${PQ}/workload/injuries`)).body as Row[]).map((i) => i.id)).toEqual([REC.injury]);
    expect((await medic('get', `${V1}/players/${PLAYER.a2}`)).body.data.restricted).toEqual(['wage', 'injuries']);
    expect((await medic('get', `${PQ}/transfer/reports`)).status).toBe(200);
    // Head coach of team 1, a parent in team 2.
    expect((await coach('delete', `${PQ}/events/${REC.event2}`)).status).toBe(403);
    expect((await coach('post', `${PQ}/video/clips/${REC.clip2}/share`, {})).status).toBe(403);
    expect((await coach('get', `${V1}/players/${PLAYER.a2}`)).body.data.restricted).toEqual(['wage', 'injuries', 'terms', 'contact']);
    expect((await coach('get', `${V1}/players/${PLAYER.a1}`)).body.data.restricted).toEqual(['wage', 'injuries']);
    const shared = await coach('post', `${PQ}/video/clips/${REC.clip}/share`, {});
    expect(shared.status).toBe(200);
    expect((await coach('delete', `${PQ}/video/clips/${REC.clip}/share`)).status).toBe(200);
  });

  // ── whose record it is ─────────────────────────────────────────────────────

  it('a record is written for whom the address names, and only for the club’s own people', async () => {
    const club = as(R.CLUB_ADMIN), about = { contractExpiry: '2027-07-01', contractValueEur: 1 };
    const reading = await club('post', `${V1}/players/${PLAYER.aNoTeam}/gps`, { ...GPS, playerId: PLAYER.b1 });
    expect([reading.status, reading.body.data.playerId]).toEqual([201, PLAYER.aNoTeam]);
    expect((await club('post', `${V1}/players/${PLAYER.aNoTeam}/gps`, { ...GPS, distance: 'far' })).status).toBeLessThan(500);
    expect((await club('put', `${PQ}/transfer/contracts/${PLAYER.aNoTeam}`, { ...about, playerId: PLAYER.b1 })).body.playerId).toBe(PLAYER.aNoTeam);
    expect([403, 404]).toContain((await club('put', `${PQ}/transfer/contracts/${PLAYER.b1}`, about)).status);
    expect(await system(async (tx) => (await tx.playerContractStatus.findUnique({ where: { playerId: PLAYER.b1 } })))).toMatchObject({ clubId: B, contractValueEur: 777 });

    // The season's figures are rebuilt in the caller's club, whatever club the body names.
    expect((await club('post', `${PQ}/stats/season-rollup`, { playerId: PLAYER.a1, clubId: B, season: '2031' })).status).toBeLessThan(300);
    expect(await system(async (tx) => (await tx.playerSeasonStats.findMany({ where: { season: '2031' } })).map((s: Row) => s.clubId))).toEqual([A]);

    const athlete = await club('post', `${V1}/phase-n/identity/athletes`, { firstName: 'Q', lastName: 'Q', dateOfBirth: '2008-01-01T00:00:00.000Z', playerId: PLAYER.a1 });
    const move = (refs: Row) => club('post', `${V1}/phase-n/identity/transfers`, { athleteId: athlete.body.data.athlete.id, occurredAt: '2026-01-01T00:00:00.000Z', ...refs });
    expect((await move({ fromClubRef: B, toClubRef: B })).status).toBe(403);
    expect((await move({ fromClubRef: B, toClubRef: A })).status).toBe(403);
    expect((await move({ fromClubRef: 'An earlier club', toClubRef: A })).status).toBe(201);
  });

  it('consent and data requests: for oneself, for the player one is guardian of, or by who keeps the files', async () => {
    const consent = (who: string, about: Row) => as(who)('post', `${PO}/governance/consent`, { scope: 'MEDICAL', granted: true, ...about }).then((r) => r.status);
    const ask = (who: string, about: Row) => as(who)('post', `${PO}/governance/gdpr/requests`, { kind: 'EXPORT', ...about }).then((r) => r.status);
    expect([await consent(R.PARENT, { userId: U.PARENT }), await consent(R.PARENT, { playerId: PLAYER.a1 })]).toEqual([201, 201]);
    expect([await consent(R.PARENT, { userId: U.CLUB_ADMIN }), await consent(R.PARENT, { playerId: PLAYER.a2 }), await consent(R.SCOUT, { playerId: PLAYER.a1 })]).toEqual([403, 403, 403]);
    expect([await consent(R.MEDICAL_STAFF, { playerId: PLAYER.a2 }), await consent(R.CLUB_ADMIN, { userId: U.PARENT })]).toEqual([201, 201]);
    expect([await consent(R.CLUB_ADMIN, { playerId: PLAYER.b1 }), await consent(R.CLUB_ADMIN, { userId: B_ADMIN })]).toEqual([403, 403]);
    expect([await ask(R.PARENT, { subjectPlayerId: PLAYER.a1 }), await ask(R.PARENT, { subjectPlayerId: PLAYER.a2 }), await ask(R.CLUB_ADMIN, { subjectPlayerId: PLAYER.a2 })]).toEqual([201, 403, 201]);
    // Somebody who has left still asks about their own data, still sees where they are signed in, and speaks for nobody else.
    expect([await ask(OUTSIDER, { subjectUserId: OUTSIDER }), await ask(OUTSIDER, { subjectPlayerId: PLAYER.a1 }), await consent(OUTSIDER, { userId: OUTSIDER })]).toEqual([201, 403, 403]);
    expect((await as(OUTSIDER)('get', `${PO}/auth/sessions`)).status).toBe(200);
  });

  it('the market’s feed names the club’s own negotiations to its staff only', async () => {
    await system((tx) => tx.transferOffer.create({ data: { sellerClubId: A, buyerClubId: B, playerId: PLAYER.a1, feeEur: 1_000_000n, createdByClubId: B } }));
    const own = async (who: string) => ((await as(who)('get', `${V1}/transfer-market/feed`)).body.data.items as Row[]).filter((i) => i.scope === 'CLUB').length;
    expect([await own(R.CLUB_ADMIN), await own(R.PARENT), await own(R.PLAYER)]).toEqual([1, 0, 0]);
  });

  // ── one person, two clubs ──────────────────────────────────────────────────

  it('the same person is an administrator in one club and a parent in the other', async () => {
    const both = as(BOTH);
    expect((await both('get', `${PO}/lifecycle/contracts`)).status).toBe(200);
    expect((await both('patch', `${V1}/players/${PLAYER.b1}`, { nationality: 'FR' })).status).toBe(200);

    const sw = await both('post', `${V1}/me/context`, { clubId: A });
    expect(sw.status).toBe(200);
    for (const [method, url, body] of [
      ['patch', `${V1}/players/${PLAYER.a1}`, { nationality: 'IT' }], ['get', `${PO}/lifecycle/contracts`, undefined],
      ['get', `${PQ}/workload/injuries`, undefined], ['get', `${PO}/governance/consent`, undefined],
      ['delete', `${PO}/auth/users/${U.HEAD_COACH}/sessions`, undefined], ['post', `${V1}/billing-j/account/cancel`, {}],
      ['post', `${V1}/memberships`, { userId: OUTSIDER, role: 'PLAYER' }], ['get', `${V1}/platform/overview`, undefined],
    ] as Array<['get' | 'post' | 'patch' | 'put' | 'delete', string, Row | undefined]>) {
      const r = await both(method, url, body);
      expect([url, r.status === 403 || r.status === 404]).toEqual([url, true]);
    }
    const ctx = (await both('get', `${V1}/me/context`)).body.data;
    const { canManageClub, canReadMedicalRecords, canReadContracts, canUseTransferDesk } = ctx.effectiveAccess;
    expect([ctx.actingRole, canManageClub, canReadMedicalRecords, canReadContracts, canUseTransferDesk]).toEqual(['PARENT', false, false, false, false]);
    expect((await both('post', `${V1}/me/context`, { clubId: B })).status).toBe(200);
    expect((await both('get', `${PO}/lifecycle/contracts`)).status).toBe(200);
  });

  it('another club is refused every row of this one, a player without a team included', async () => {
    const b = as(B_ADMIN);
    const answers = await Promise.all([
      b('get', `${V1}/players/${PLAYER.a1}`), b('get', `${V1}/players/${PLAYER.aNoTeam}`),
      b('get', `${PQ}/stats/players/${PLAYER.aNoTeam}/profile`), b('get', `${PQ}/workload/players/${PLAYER.aNoTeam}/medical`),
      b('post', `${PQ}/workload/players/${PLAYER.aNoTeam}/recompute`), b('get', `${PQ}/workload/injuries/${REC.injury}`),
      b('delete', `${PQ}/workload/injuries/${REC.injury}`), b('post', `${PQ}/workload/injuries`, { playerId: PLAYER.a1, injuryDate: '2026-01-01', bodyLocation: 'Knee' }),
      b('get', `${PQ}/transfer/contracts/${PLAYER.aNoTeam}`),
      b('get', `${PQ}/video/clips/${REC.clip}`), b('post', `${PQ}/video/clips/${REC.clip}/share`, {}),
      b('post', `${PQ}/stats/season-rollup`, { playerId: PLAYER.aNoTeam, clubId: A, season: '2026' }), b('delete', `${PQ}/events/${REC.event}`),
    ]);
    expect(answers.map((r) => r.status === 403 || r.status === 404)).toEqual(answers.map(() => true));
    expect(await system(async (tx) => (await tx.playerSeasonStats.findUnique({ where: { id: REC.season } })).goals)).toBe(12);
    expect(((await b('get', `${PQ}/workload/injuries`)).body as Row[]).length).toBe(0);
    // Its own contract that expires is there; none of this club's is.
    expect(((await b('get', `${PQ}/transfer/contracts-expiring`)).body as Row[]).map((c) => c.playerId)).toEqual([PLAYER.b1]);
  });

  // ── a membership that changes ──────────────────────────────────────────────

  it('no active membership: the account itself answers, no club does', async () => {
    const out = as(OUTSIDER);
    for (const p of ['/players', '/training', '/matches', '/memberships', '/phase-q/workload/injuries', '/phase-o/lifecycle/contracts', '/events', '/scouting']) {
      const r = await out('get', V1 + p);
      expect([p, r.status, r.body.message]).toEqual([p, 403, 'No active membership for the current club']);
    }
    const ctx = await out('get', `${V1}/me/context`);
    expect([ctx.status, ctx.body.data.availableClubs, ctx.body.data.currentClubId]).toEqual([200, [], null]);
    expect((await out('post', `${V1}/me/context`, { clubId: A })).status).toBe(403);
    expect((await out('get', `${V1}/auth/me`)).status).toBe(200);
  });

  it('a new role, a suspension, a reactivation and a removal are each in force at once and after signing in again', async () => {
    const m = await membershipOf(LEAVER, A);
    const edit = (token: string) => call(token, 'patch', `${V1}/players/${PLAYER.a1}`, { nationality: 'ES' });
    let token = await signIn(LEAVER);
    expect((await edit(token)).status).toBe(200);

    expect((await as(R.CLUB_ADMIN)('patch', `${V1}/memberships/${m.id}/role`, { role: 'PARENT' })).status).toBe(200);
    expect((await edit(token)).status).toBe(403);
    expect((await edit(await signIn(LEAVER))).status).toBe(403);
    expect((await as(R.CLUB_ADMIN)('patch', `${V1}/memberships/${m.id}/role`, { role: 'HEAD_COACH' })).status).toBe(200);
    token = await signIn(LEAVER);
    expect((await edit(token)).status).toBe(200);

    expect((await as(R.CLUB_ADMIN)('post', `${V1}/memberships/${m.id}/suspend`, { reason: 'paused' })).status).toBe(200);
    expect((await edit(token)).status).toBe(401);
    token = await signIn(LEAVER);
    expect((await edit(token)).status).toBe(403);
    expect((await call(token, 'get', `${V1}/players`)).status).toBe(403);

    expect((await as(R.CLUB_ADMIN)('post', `${V1}/memberships/${m.id}/reactivate`, {})).status).toBe(200);
    expect((await edit(token)).status).toBe(200);

    expect((await as(R.CLUB_ADMIN)('delete', `${V1}/memberships/${m.id}`, { reason: 'left' })).status).toBeLessThan(300);
    expect((await edit(token)).status).toBe(401);
    token = await signIn(LEAVER);
    for (const p of ['/players', '/training', '/phase-q/workload/injuries', '/phase-o/lifecycle/contracts']) expect([p, (await call(token, 'get', V1 + p)).status]).toEqual([p, 403]);
    expect((await edit(token)).status).toBe(403);
    expect((await call(token, 'post', `${V1}/me/context`, { clubId: A })).status).toBe(403);
    expect((await call(token, 'post', `${V1}/realtime/ticket`, {})).status).toBe(403);
  });

  it('platform authority is not a membership and keeps its reach', async () => {
    const owner = as(OWNER);
    for (const p of [`${V1}/players`, `${PQ}/workload/injuries`, `${PO}/lifecycle/contracts`, `${PQ}/transfer/contracts-expiring`, `${V1}/me/context`]) {
      expect([p, (await owner('get', p)).status]).toEqual([p, 200]);
    }
    expect((await owner('get', `${V1}/players/${PLAYER.a1}`)).body.data.weeklyWage).toBe(4321);
  });
});
