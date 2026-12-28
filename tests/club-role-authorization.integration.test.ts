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
const REC = { injury: id(), injury2: id(), match: id(), match2: id(), training: id(), training2: id(), asset: id(), asset2: id(), clip: id(), clip2: id(), event: id(), event2: id(), device: id(), season: id(), session: id(), session2: id(), session3: id(), session4: id(), session5: id(), session6: id(), session7: id(), runtime: id(), news: id(), notice: id(), need: id() };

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
/** Administrator for team 1 who is head coach of the whole club: the administrator’s work reaches team 1. */
const ADMIN_OF_ONE = id();
/** A parent and a player who belong to team 1, as most do: they read what the team reads. */
const TEAM_PARENT = id(), TEAM_PLAYER = id();
/** A scout of club A until the appointment was suspended, and a parent there still. */
const SUSPENDED = id();
/** The account the club’s equipment signs in with. */
const EQUIPMENT = id();
const GPS = { topSpeed: 30, avgSpeed: 7, distance: 9000, sprintCount: 12, heartRateAvg: 150, heartRateMax: 190, playerLoad: 400 };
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
      await person(ADMIN_OF_ONE, A, 'CLUB_ADMIN'); await member(ADMIN_OF_ONE, A, R.CLUB_ADMIN, TEAM.a1); await member(ADMIN_OF_ONE, A, R.HEAD_COACH);
      await person(TEAM_PARENT, A, 'PARENT'); await member(TEAM_PARENT, A, R.PARENT, TEAM.a1); await person(TEAM_PLAYER, A, 'PLAYER'); await member(TEAM_PLAYER, A, R.PLAYER, TEAM.a1);
      await person(SUSPENDED, A, 'SCOUT'); await member(SUSPENDED, A, R.PARENT); await tx.membership.create({ data: { userId: SUSPENDED, clubId: A, role: R.SCOUT, isActive: false } });
      await person(EQUIPMENT, A, 'PLAYER'); await member(EQUIPMENT, A, R.DEVICE);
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
      // What the staff works with: a week at risk for a player of each team, a register, sensors, a message about an offer.
      const week = new Date(Date.now() - 86_400_000);
      for (const playerId of [PLAYER.a1, PLAYER.a2]) {
        await tx.workloadRecord.create({ data: { clubId: A, playerId, weekStart: week, acuteLoad: 900, chronicLoad: 480, trainingStressBalance: -30, acwr: 1.87, isHighRisk: true, injuryRiskScore: 0.93 } });
        await tx.playerGpsData.create({ data: { playerId, ...GPS, riskScore: 88 } });
        await tx.trainingAttendanceRecord.create({ data: { clubId: A, trainingSessionId: playerId === PLAYER.a1 ? REC.training : REC.training2, playerId, mark: 'INJURED', notes: 'staff note' } });
        await tx.matchAttendanceRecord.create({ data: { clubId: A, matchId: playerId === PLAYER.a1 ? REC.match : REC.match2, playerId, mark: 'INJURED', notes: 'staff note' } });
      }
      await tx.trainingSession.create({ data: { id: REC.training, clubId: A, teamId: TEAM.a1, title: 'T', status: 'completed', scheduledAt: week, duration: 60 } });
      await tx.trainingSession.create({ data: { id: REC.training2, clubId: A, teamId: TEAM.a2, title: 'T2', status: 'completed', scheduledAt: week, duration: 60 } });
      await tx.playerTrainingStat.create({ data: { sessionId: REC.training, playerId: PLAYER.a1, notes: 'staff note' } });
      await tx.deviceSession.create({ data: { id: REC.session, clubId: A, teamId: TEAM.a1, deviceModel: 'TEST', deviceSerial: `S1-${tag}`, startedAt: week, sessionKey: 'signing-key' } });
      await tx.deviceSession.create({ data: { id: REC.session2, clubId: A, teamId: TEAM.a2, deviceModel: 'TEST', deviceSerial: `S2-${tag}`, startedAt: week, sessionKey: 'signing-key' } });
      // Recorded for a training of team 2 and for its match, without naming the team; and one for the club.
      await tx.deviceSession.create({ data: { id: REC.session3, clubId: A, trainingSessionId: REC.training2, deviceModel: 'TEST', deviceSerial: `S3-${tag}`, startedAt: week } });
      await tx.deviceSession.create({ data: { id: REC.session4, clubId: A, matchId: REC.match2, deviceModel: 'TEST', deviceSerial: `S4-${tag}`, startedAt: week } });
      await tx.deviceSession.create({ data: { id: REC.session5, clubId: A, deviceModel: 'TEST', deviceSerial: `S5-${tag}`, startedAt: week } });
      // And one for his own team's match and training, which do not name it either.
      await tx.deviceSession.create({ data: { id: REC.session6, clubId: A, matchId: REC.match, deviceModel: 'TEST', deviceSerial: `S6-${tag}`, startedAt: week } });
      await tx.deviceSession.create({ data: { id: REC.session7, clubId: A, trainingSessionId: REC.training, deviceModel: 'TEST', deviceSerial: `S7-${tag}`, startedAt: week } });
      await tx.edgeVisionRuntime.create({ data: { id: REC.runtime, clubId: A, label: 'R' } });
      await tx.clubRecruitmentNeed.create({ data: { id: REC.need, clubId: A, positions: 'ST', note: 'desk note', createdById: U.CLUB_ADMIN } });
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
  const PERFORMANCE = [...TECHNICAL, R.MEDICAL_STAFF, R.PHYSIO];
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
    ['body-sensor readings',         `${V1}/neuro/biomech`, PERFORMANCE],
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
    ['a team’s readiness',           `${PQ}/workload/teams/${TEAM.a1}/readiness`, PERFORMANCE],
    ['the training load',            `${V1}/analytics/gps-load`, PERFORMANCE],
    ['the training register',        `${V1}/phase-p/reports/attendance/training`, STAFF],
    ['the match register',           `${V1}/phase-p/reports/attendance/match`, STAFF],
    ['a player’s attendance',        `${V1}/phase-p/reports/attendance/players/${PLAYER.a1}`, STAFF],
    ['who came to a match',          `${PO}/ops/attendance/match/${REC.match}`, STAFF],
    ['the club’s dashboard',         `${V1}/home/dashboard`, STAFF],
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
    ['record sensor readings',  'post',   `${V1}/players/${PLAYER.aNoTeam}/gps`, GPS, PERFORMANCE],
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
    expect(left).toEqual([2, 1, 2, 1, 4321, 2, 'ACTIVE']);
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
    expect([parentView.restricted, financeView.restricted, coachView.restricted]).toEqual([['wage', 'injuries', 'load'], ['injuries', 'load'], ['wage', 'injuries']]);

    for (const who of [R.PARENT, R.PLAYER]) {
      const list = await as(who)('get', `${V1}/players`);
      expect(list.status).toBe(200);
      for (const secret of ['4321', 'Hamstring', 'medical note', 'family@test.invalid', 'staff note']) expect(list.text).not.toContain(secret);
      expect(list.body.data[0].restricted).toEqual(['wage', 'injuries', 'load', 'terms', 'contact']);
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
    expect([noTeam.injuryImpact, noTeam.gpsTrend, noTeam.restricted]).toEqual([null, [], ['injuries', 'load']]);
    const scout = (await as(R.SCOUT)('get', url)).body.data as Row;
    expect([scout.injuryImpact.totalInjuries, scout.gpsTrend, scout.restricted, coach.gpsTrend.length]).toEqual([1, [], ['injuries', 'load'], 1]);
    // Medical staff of one team who scouts for the club: the other team's medical file stays shut.
    const other = (await as(MEDIC_AND_SCOUT)('get', `${V1}/analytics/player/${PLAYER.a2}`)).body.data as Row;
    expect([other.injuryImpact.totalInjuries, other.injuryImpact.history[0].bodyLocation, other.restricted]).toEqual([1, null, ['injuries', 'load']]);
    const team = `${V1}/analytics/team`;
    expect((await as(R.HEAD_COACH)('get', team)).body.data).toMatchObject({ injurySummary: { totalInjuries: 1, byBodyLocation: {}, byMechanism: {}, recentInjuries: [] }, restricted: ['injuries'] });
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
    expect((await medic('get', `${V1}/players/${PLAYER.a2}`)).body.data.restricted).toEqual(['wage', 'injuries', 'load']);
    expect((await medic('get', `${PQ}/transfer/reports`)).status).toBe(200);
    // Head coach of team 1, a parent in team 2.
    expect((await coach('delete', `${PQ}/events/${REC.event2}`)).status).toBe(403);
    expect((await coach('post', `${PQ}/video/clips/${REC.clip2}/share`, {})).status).toBe(403);
    expect((await coach('get', `${V1}/players/${PLAYER.a2}`)).body.data.restricted).toEqual(['wage', 'injuries', 'load', 'terms', 'contact']);
    expect((await coach('get', `${V1}/players/${PLAYER.a1}`)).body.data.restricted).toEqual(['wage', 'injuries']);
    const shared = await coach('post', `${PQ}/video/clips/${REC.clip}/share`, {});
    expect(shared.status).toBe(200);
    expect((await coach('delete', `${PQ}/video/clips/${REC.clip}/share`)).status).toBe(200);
  });

  it('a row that names its team itself is asked for by the role held for that team', async () => {
    const coach = as(COACH_WITH_CHILD), medic = as(MEDIC_AND_SCOUT);
    const opening = (teamId: string) => ({ teamId, deviceModel: 'FAMILISTA_WEARABLE_V1', deviceSerial: `N-${teamId}`, startedAt: new Date().toISOString() });
    const fixture = (teamId: string) => ({ teamId, homeTeam: 'H', awayTeam: 'A', isHome: true, competition: 'FRIENDLY', scheduledAt: new Date().toISOString() });
    const theirs = await Promise.all([
      coach('delete', `${PQ}/video/assets/${REC.asset2}`), coach('post', `${PQ}/video/assets/confirm-upload`, { assetId: REC.asset2 }),
      coach('post', `${V1}/devices/sessions`, opening(TEAM.a2)), coach('post', `${V1}/devices/sessions/${REC.session2}/close`, {}),
      coach('get', `${V1}/devices/sessions/${REC.session2}/packets`), coach('get', `${PQ}/workload/teams/${TEAM.a2}/readiness`),
      coach('patch', `${V1}/players/${PLAYER.a1}`, { teamId: TEAM.a2 }), coach('put', `${V1}/players/${PLAYER.a1}`, { teamId: TEAM.a2 }), coach('post', `${V1}/players`, { teamId: TEAM.a2 }),
      coach('post', `${V1}/matches`, fixture(TEAM.a2)), coach('patch', `${V1}/matches/${REC.match}`, { teamId: TEAM.a2 }), coach('put', `${V1}/matches/${REC.match}`, { teamId: TEAM.a2 }),
      medic('get', `${PQ}/workload/teams/${TEAM.a2}/readiness`), medic('post', `${PO}/governance/consent`, { scope: 'MEDICAL', granted: true, playerId: PLAYER.a2 }),
    ]);
    expect(theirs.map((r) => r.status)).toEqual(theirs.map(() => 403));
    const mine = await Promise.all([
      coach('get', `${V1}/devices/sessions/${REC.session}/packets`), coach('get', `${PQ}/workload/teams/${TEAM.a1}/readiness`),
      medic('get', `${PQ}/workload/teams/${TEAM.a1}/readiness`),
    ]);
    expect(mine.map((r) => r.status)).toEqual([200, 200, 200]);
    expect((await medic('post', `${PO}/governance/consent`, { scope: 'MEDICAL', granted: true, playerId: PLAYER.a1 })).status).toBe(201);
    const left = await system(async (tx) => [
      await tx.videoAsset.count({ where: { id: REC.asset2 } }), await tx.deviceSession.count({ where: { teamId: TEAM.a2, endedAt: null } }),
      (await tx.player.findUnique({ where: { id: PLAYER.a1 } })).teamId, (await tx.match.findUnique({ where: { id: REC.match } })).teamId,
    ]);
    expect(left).toEqual([1, 1, TEAM.a1, TEAM.a1]);
    const added = await coach('post', `${V1}/matches`, fixture(TEAM.a1));
    expect([added.status, (await coach('patch', `${V1}/matches/${added.body.data.id}`, { teamId: TEAM.a1, venue: 'V' })).status]).toEqual([201, 200]);
    await system((tx) => tx.match.delete({ where: { id: added.body.data.id } }));
  });

  it('a row named in the body, the query or by its own id is asked for by the role held for its team', async () => {
    const day = new Date().toISOString(), packet = { kind: 'GPS', capturedAt: day, payload: { x: 1, y: 2 } };
    const wearable = (more: Row) => ({ deviceModel: 'FAMILISTA_WEARABLE_V1', deviceSerial: `R-${id()}`, ...more });
    // Each is what the staff of one team do every day, for a player, a match, a training session or a sensor of the other.
    const forTeam = (training: string, match: string, player: string, session: string, team: string): Array<['get' | 'post', string, Row?]> => [
      ['get',  `${PO}/ops/attendance/training/${training}`], ['get', `${PO}/ops/attendance/match/${match}`],
      ['post', `${PO}/ops/attendance/training`, { trainingSessionId: training, playerId: player, mark: 'PRESENT' }],
      ['post', `${PO}/ops/attendance/match`, { matchId: match, playerId: player, mark: 'PRESENT' }],
      ['post', `${PO}/lifecycle/evaluations`, { playerId: player, kind: 'TECHNICAL', payload: { pace: 1 } }],
      ['get',  `${V1}/devices/sessions/${session}`], ['get', `${V1}/devices/sessions/${session}/packets`],
      ['post', `${V1}/devices/sessions/${session}/packets`, packet], ['post', `${V1}/devices/sessions/${session}/packets/batch`, { packets: [packet] }],
      ['post', `${V1}/devices/sessions`, wearable({ trainingSessionId: training })], ['post', `${V1}/devices/sessions`, wearable({ matchId: match })],
      ['get',  `${V1}/matches/${match}`], ['get', `${V1}/spatial/matches/${match}/twin/anchors`], ['get', `${V1}/vision/matches/${match}/frames`],
      ['post', `${V1}/ai-ops/alerts`, { kind: 'NOTE', title: 'T', message: 'm', playerId: player }], ['get', `${V1}/neuro/biomech?playerId=${player}`],
      ['post', `${V1}/automation/tasks`, { name: 'Weekly', kind: 'CUSTOM', schedule: '0 0 * * 0', teamId: team }],
    ];
    const states = (who: string, asked: Array<['get' | 'post', string, Row?]>) => Promise.all(asked.map(async ([m, u, b]) => [m, u, (await as(who)(m, u, b)).status] as const));
    for (const who of [R.HEAD_COACH, COACH_WITH_CHILD]) {
      const theirs = forTeam(REC.training2, REC.match2, PLAYER.a2, REC.session2, TEAM.a2).filter(([, u]) => who === R.HEAD_COACH || !/matches\//.test(u));
      expect(await states(who, theirs)).toEqual(theirs.map(([m, u]) => [m, u, 403]));
    }
    // A session that names no team is that of the match or the training it recorded.
    for (const s of [REC.session3, REC.session4]) expect([(await as(R.HEAD_COACH)('get', `${V1}/devices/sessions/${s}`)).status, (await as(R.HEAD_COACH)('post', `${V1}/devices/sessions/${s}/packets`, packet)).status]).toEqual([403, 403]);
    for (const s of [REC.session5, REC.session6, REC.session7]) expect((await as(R.HEAD_COACH)('get', `${V1}/devices/sessions/${s}`)).status).toBe(200);
    // Nor does his own match carry a reading into another team's session, or its equipment to that team.
    for (const kind of ['sensor-packet', 'fusion-packet']) expect((await as(R.HEAD_COACH)('post', `${V1}/matches/${REC.match}/${kind}`, { ...packet, deviceSessionId: REC.session2 })).status).toBe(403);
    expect((await as(R.HEAD_COACH)('post', `${V1}/device-infra/devices`, { serial: `D-${tag}`, model: 'FAMILISTA_WEARABLE_V1', teamId: TEAM.a2 })).status).toBe(403);
    expect((await as(R.HEAD_COACH)('post', `${V1}/edge/nodes`, { serial: `E-${tag}`, kind: 'JETSON', teamId: TEAM.a2 })).status).toBe(403);
    // A player of his own put on the other team's register is refused as well.
    expect((await as(R.HEAD_COACH)('post', `${PO}/ops/attendance/training`, { trainingSessionId: REC.training2, playerId: PLAYER.a1, mark: 'ABSENT' })).status).toBe(403);
    const other = [
      ['post', `${V1}/predictive/matches/${REC.match2}/run`, {}], ['post', `${V1}/ai/analyze-player/${PLAYER.a2}`, {}], ['post', `${V1}/neuro/streams`, { cameraId: id(), sessionRef: 's', matchId: REC.match2 }],
      ['post', `${V1}/phase-m/training/recovery`, { playerId: PLAYER.a2 }], ['post', `${V1}/phase-m/economics/asset-value`, { playerId: PLAYER.a2 }], ['post', `${V1}/phase-n/identity/links`, { playerId: PLAYER.a2 }],
      ['post', `${V1}/neuro/runtimes/${REC.runtime}/inference`, { matchId: REC.match2, kind: 'K', payload: {} }], ['post', `${PQ}/video/assets/request-upload`, { matchId: REC.match2, title: 'T', filename: 'a.mp4', contentType: 'video/mp4' }],
      ['post', `${PQ}/video/clips`, { assetId: REC.asset, matchId: REC.match2, title: 'T', startSec: 0, endSec: 1 }], ['post', `${PQ}/video/playlists`, { title: 'T', clipIds: [REC.clip, REC.clip2] }],
    ] as Array<['post', string, Row]>;
    expect(await states(R.HEAD_COACH, other)).toEqual(other.map(([m, u]) => [m, u, 403]));
    const mine = await as(R.HEAD_COACH)('post', `${PQ}/video/playlists`, { title: 'Mine', clipIds: [REC.clip] });
    expect([mine.status, (await as(R.HEAD_COACH)('get', `${PQ}/video/playlists/${mine.body.id}`)).body.items.map((i: Row) => i.clipId)]).toEqual([201, [REC.clip]]);
    await system((tx) => tx.videoPlaylist.delete({ where: { id: mine.body.id } }));
    expect(await states(TEAM_PARENT, [['get', `${V1}/spatial/matches/${REC.match2}/frame`], ['get', `${V1}/spatial/matches/${REC.match2}/twin`], ['get', `${V1}/vision/matches/${REC.match2}/frames`]])).toEqual([
      ['get', `${V1}/spatial/matches/${REC.match2}/frame`, 403], ['get', `${V1}/spatial/matches/${REC.match2}/twin`, 403], ['get', `${V1}/vision/matches/${REC.match2}/frames`, 403]]);
    expect(await system(async (tx) => [
      (await tx.trainingAttendanceRecord.findMany({ where: { trainingSessionId: REC.training2 } })).map((r: Row) => [r.playerId, r.mark]), (await tx.matchAttendanceRecord.findMany({ where: { matchId: REC.match2 } })).map((r: Row) => r.mark),
      await tx.playerEvaluationRecord.count(), await tx.sensorPacket.count(), await tx.deviceSession.count(), await tx.aIAlert.count(),
    ])).toEqual([[[PLAYER.a2, 'INJURED']], ['INJURED'], 0, 0, 7, 0]);

    // The same work for his own team, and the lists hold it and nothing else.
    const own = forTeam(REC.training, REC.match, PLAYER.a1, REC.session, TEAM.a1).filter(([m]) => m === 'get');
    expect(await states(R.HEAD_COACH, own)).toEqual(own.map(([m, u]) => [m, u, 200]));
    const list = async (who: string) => ((await as(who)('get', `${V1}/devices/sessions`)).body.data as Row[]).map((d) => d.id).sort();
    expect([await list(R.HEAD_COACH), await list(R.CLUB_ADMIN)]).toEqual([[REC.session, REC.session5, REC.session6, REC.session7].sort(), [REC.session, REC.session2, REC.session3, REC.session4, REC.session5, REC.session6, REC.session7].sort()]);
    const written = await Promise.all([
      as(R.HEAD_COACH)('post', `${PO}/ops/attendance/training`, { trainingSessionId: REC.training, playerId: PLAYER.a1, mark: 'PRESENT' }),
      as(R.HEAD_COACH)('post', `${PO}/ops/attendance/match`, { matchId: REC.match, playerId: PLAYER.a1, mark: 'PRESENT' }),
      as(R.HEAD_COACH)('post', `${PO}/lifecycle/evaluations`, { playerId: PLAYER.a1, kind: 'TECHNICAL', payload: { pace: 1 } }),
      as(R.HEAD_COACH)('post', `${V1}/devices/sessions/${REC.session}/packets`, packet), as(R.CLUB_ADMIN)('post', `${V1}/devices/sessions/${REC.session2}/packets`, packet),
    ]);
    expect(written.map((w) => w.status)).toEqual([201, 201, 201, 201, 201]);
    // The register as it was, for the tests that read it.
    await system(async (tx) => { for (const t of [tx.trainingAttendanceRecord, tx.matchAttendanceRecord]) await t.updateMany({ where: { playerId: PLAYER.a1 }, data: { mark: 'INJURED', notes: 'staff note' } }); });
  });

  it('the key a sensor session signs with is told on opening it, and never again', async () => {
    const admin_ = as(R.CLUB_ADMIN);
    const opened = await admin_('post', `${V1}/devices/sessions`, { teamId: TEAM.a2, deviceModel: 'FAMILISTA_WEARABLE_V1', deviceSerial: `K-${tag}` });
    expect([opened.status, typeof opened.body.data.sessionKey]).toEqual([201, 'string']);
    const { id: own, sessionKey } = opened.body.data;
    const read = await Promise.all([admin_('get', `${V1}/devices/sessions`), admin_('get', `${V1}/devices/sessions/${own}`), admin_('get', `${V1}/devices/sessions/${REC.session}`), as(R.SCOUT)('get', `${V1}/devices/sessions`)]);
    const closed = await admin_('post', `${V1}/devices/sessions/${own}/close`, {});
    for (const r of [...read, closed]) expect([r.status, r.text.includes('sessionKey'), r.text.includes(sessionKey), r.text.includes('signing-key')]).toEqual([200, false, false, false]);
    await system((tx) => tx.deviceSession.delete({ where: { id: own } }));
    // Nor do the club's devices and cameras tell theirs.
    for (const list of ['device-infra/devices', 'vision/cameras']) expect([list, (await admin_('get', `${V1}/${list}`)).text.includes('hmacSecret')]).toEqual([list, false]);
  });

  it('an account given to the club’s equipment sees which sessions there are, not what was recorded in them', async () => {
    const equipment = as(EQUIPMENT), session = `${V1}/devices/sessions/${REC.session2}`;
    const seen = ((await equipment('get', `${V1}/devices/sessions`)).body.data as Row[]).map((d) => d.id);
    expect([seen.includes(REC.session), seen.includes(REC.session2)]).toEqual([true, true]);
    const packet = { kind: 'GPS', capturedAt: new Date().toISOString(), payload: { x: 1, y: 2 } };
    expect([(await equipment('get', session)).status, (await equipment('get', `${session}/packets`)).status, (await equipment('post', `${session}/packets`, packet)).status]).toEqual([200, 403, 403]);
  });

  it('an administrator of one team administers that team, and the club’s own affairs need the whole club', async () => {
    const one = as(ADMIN_OF_ONE);
    expect((await one('patch', `${V1}/teams/${TEAM.a1}`, { name: 'First team' })).status).toBe(200);
    expect((await one('patch', `${V1}/teams/${TEAM.a2}`, { name: 'Renamed' })).status).toBe(403);
    expect((await one('delete', `${V1}/coaches/demo-staff`)).status).toBe(403);
    expect((await as(R.CLUB_ADMIN)('delete', `${V1}/coaches/demo-staff`)).status).toBeLessThan(300);
  });

  // ── load, attendance and what the staff wrote ──────────────────────────────

  it('training load is read by the technical and medical staff, each for their own teams', async () => {
    const names = (rows: Row[]) => rows.map((r) => r.playerId ?? r.id).sort();
    const club = [PLAYER.a1, PLAYER.a2].sort();
    const overview = async (who: string) => (await as(who)('get', `${V1}/analytics/overview`)).body.data as Row;
    for (const [who, players] of [[R.CLUB_ADMIN, club], [R.MEDICAL_STAFF, club], [R.HEAD_COACH, [PLAYER.a1]], [COACH_WITH_CHILD, [PLAYER.a1]], [MEDIC_AND_SCOUT, [PLAYER.a1]], [R.SCOUT, []], [R.PARENT, []], [R.PLAYER, []]] as Array<[string, string[]]>) {
      expect([who, names((await overview(who)).highRiskPlayers)]).toEqual([who, players]);
    }
    for (const list of ['readiness', 'risks']) {
      const read = async (who: string) => { const d = (await as(who)('get', `${V1}/analytics/${list}`)).body.data; return JSON.stringify(d); };
      expect([(await read(R.CLUB_ADMIN)).includes(PLAYER.a2), (await read(COACH_WITH_CHILD)).includes(PLAYER.a1), (await read(COACH_WITH_CHILD)).includes(PLAYER.a2)]).toEqual([true, true, false]);
    }

    // The team's tactics are for everybody assigned to it; who is overloaded is not among them.
    const tactics = async (who: string, team: string) => (await as(who)('get', `${V1}/tactical-ai/teams/${team}`)).body.data as Row;
    expect([names((await tactics(R.HEAD_COACH, TEAM.a1)).playerWorkloadRisk), (await tactics(R.HEAD_COACH, TEAM.a1)).restricted]).toEqual([[PLAYER.a1], undefined]);
    for (const [who, team] of [[TEAM_PARENT, TEAM.a1], [TEAM_PLAYER, TEAM.a1], [R.SCOUT, TEAM.a1], [COACH_WITH_CHILD, TEAM.a2]] as const) {
      const t = await tactics(who, team);
      expect([t.playerWorkloadRisk, t.restricted, typeof t.avgScores]).toEqual([[], ['load'], 'object']);
    }
    const live = async (who: string, match: string) => (await as(who)('get', `${V1}/matches/${match}/live-intelligence`)).body.data as Row;
    expect((await live(R.HEAD_COACH, REC.match)).restricted).toBeUndefined();
    for (const [who, match] of [[TEAM_PARENT, REC.match], [R.SCOUT, REC.match], [COACH_WITH_CHILD, REC.match2]] as const) {
      const b = await live(who, match);
      expect([b.restricted, b.fatigueIndicators, b.predictions?.fatigueRisk ?? null]).toEqual([['load'], [], null]);
    }

    const sensors = async (who: string) => (await as(who)('get', `${V1}/players/${PLAYER.a1}/stats`)).body.data.gpsAverages;
    expect([await sensors(R.HEAD_COACH), await sensors(TEAM_PARENT), await sensors(R.SCOUT), await sensors(R.FINANCE_MANAGER)]).toEqual([expect.objectContaining({ _avg: expect.anything() }), null, null, null]);
    // The same readings inside the player's record and the squad list.
    const shown = async (who: string) => Promise.all([`${V1}/players/${PLAYER.a1}`, `${V1}/players`].map(async (u) => (await as(who)('get', u)).text.includes('"riskScore":88')));
    for (const [who, seen] of [[R.HEAD_COACH, true], [R.MEDICAL_STAFF, true], [R.ANALYST, true], [R.SCOUT, false], [R.FINANCE_MANAGER, false], [TEAM_PARENT, false]] as const) expect([who, await shown(who)]).toEqual([who, [seen, seen]]);
  });

  it('a register counts the reader’s own teams, and names nobody else’s player', async () => {
    const report = (who: string, q = '') => as(who)('get', `${V1}/phase-p/reports/attendance/training${q}`);
    expect([(await report(R.CLUB_ADMIN)).body.data.total, (await report(R.HEAD_COACH)).body.data.total, (await report(COACH_WITH_CHILD)).body.data.total]).toEqual([2, 1, 1]);
    expect((await report(R.CLUB_ADMIN, `?teamId=${TEAM.a2}`)).body.data.total).toBe(1);
    expect((await report(R.HEAD_COACH, `?teamId=${TEAM.a2}`)).status === 403 || (await report(R.HEAD_COACH, `?teamId=${TEAM.a2}`)).body.data.total === 0).toBe(true);
    for (const who of [R.HEAD_COACH, COACH_WITH_CHILD]) for (const kind of ['training', 'match']) {
      expect((await as(who)('get', `${V1}/phase-p/reports/attendance/${kind}?playerId=${PLAYER.a2}`)).status).toBe(403);
    }
    expect((await as(R.HEAD_COACH)('get', `${V1}/phase-p/reports/attendance/match?playerId=${PLAYER.a1}`)).body.data.byMark.INJURED).toBe(1);
    // The registers themselves are the staff's, not the team's.
    for (const who of [TEAM_PARENT, TEAM_PLAYER]) for (const register of [`training/${REC.training}`, `match/${REC.match}`]) expect((await as(who)('get', `${PO}/ops/attendance/${register}`)).status).toBe(403);
  });

  it('what the staff wrote about a player stays with the staff', async () => {
    const urls = [`${V1}/training/${REC.training}`, `${V1}/training`, `${V1}/training/${REC.training}/attendance`, `${V1}/players/${PLAYER.a1}/attendance`];
    for (const url of urls) {
      const [coach, parent, player] = await Promise.all([R.HEAD_COACH, TEAM_PARENT, TEAM_PLAYER].map((w) => as(w)('get', url)));
      expect([url, coach.status, parent.status, player.status]).toEqual([url, 200, 200, 200]);
      expect([url, coach.text.includes('staff note'), parent.text.includes('staff note'), player.text.includes('staff note')]).toEqual([url, true, false, false]);
    }
  });

  it('the club’s people are listed to its staff; a member reads their own places in it', async () => {
    const list = async (who: string, q = '') => ((await as(who)('get', `${V1}/memberships${q}`)).body.data as Row[]).map((m) => m.userId ?? m.user?.id);
    expect(new Set(await list(R.CLUB_ADMIN)).size).toBeGreaterThan(5);
    expect([await list(R.PARENT), await list(R.PLAYER, `?userId=${U.CLUB_ADMIN}`)]).toEqual([[U.PARENT], [U.PLAYER]]);
  });

  // ── the club's transfer news ───────────────────────────────────────────────

  it('news of an offer reaches the receiving club’s staff, and only them', async () => {
    const inbox = async (who: string) => ((await as(who)('get', `${V1}/phase-p/notifications/inbox`)).body.data as Row[] | { items: Row[] });
    const kinds = async (who: string) => { const b = await inbox(who); return (Array.isArray(b) ? b : b.items).map((n) => n.kind).sort(); };
    const made = await as(B_ADMIN)('post', `${V1}/transfer-market/offers`, { playerId: PLAYER.a2, feeEur: 1000, offerEur: 1000, amountEur: 1000 });
    expect(made.status).toBeLessThan(300);
    const told = await Promise.all(PEOPLE.map(async (p) => [p.role, (await kinds(p.role)).includes('TRANSFER_OFFER_RECEIVED')] as const));
    expect(Object.fromEntries(told)).toEqual(Object.fromEntries(PEOPLE.map((p) => [p.role, p.role !== R.PARENT && p.role !== R.PLAYER])));

    // Written to the club's active staff and to nobody else, whatever their account says: a reader's inbox is not the only thing that keeps it from them.
    const staffOf = await system(async (tx) => (await tx.membership.findMany({ where: { clubId: A, isActive: true, role: { notIn: [R.PARENT, R.PLAYER, R.DEVICE] } } })).map((m: Row) => m.userId));
    const rows: string[] = await system(async (tx) => (await tx.userNotification.findMany({ where: { clubId: A, kind: 'TRANSFER_OFFER_RECEIVED' } })).map((n: Row) => n.userId));
    expect(rows.filter((u) => u !== OWNER).sort()).toEqual([...new Set(staffOf as string[])].sort());
    expect([rows.includes(OUTSIDER), rows.includes(BOTH), rows.includes(U.PARENT)]).toEqual([false, false, false]);

    // A message somebody was sent before the rule is not theirs to open now; what else they were sent still is.
    await system(async (tx) => {
      await tx.userNotification.create({ data: { id: REC.news, clubId: A, userId: U.PARENT, kind: 'TRANSFER_OFFER_RECEIVED', title: 'An offer', body: '€1M' } });
      await tx.userNotification.create({ data: { id: REC.notice, clubId: A, userId: U.PARENT, kind: 'SYSTEM', title: 'A notice' } });
    });
    expect(await kinds(R.PARENT)).toEqual(['SYSTEM']);
    // Nor is it for somebody who is staff of another club only, or was staff here once.
    await system((tx) => tx.userNotification.createMany({ data: [BOTH, SUSPENDED].map((userId) => ({ clubId: A, userId, kind: 'TRANSFER_OFFER_RECEIVED', title: 'An offer' })) }));
    expect([await kinds(BOTH), await kinds(SUSPENDED)]).toEqual([[], []]);
    expect(JSON.stringify((await as(R.PARENT)('get', `${V1}/phase-p/notifications/inbox/counts`)).body.data)).not.toContain('TRANSFER');
    expect((await as(R.PARENT)('patch', `${V1}/phase-p/notifications/inbox/${REC.news}/read`, {})).status).toBe(404);
    expect((await as(R.PARENT)('delete', `${V1}/phase-p/notifications/inbox/${REC.news}`)).status).toBe(404);
    expect((await as(R.PARENT)('patch', `${V1}/phase-p/notifications/inbox/read-all`, {})).status).toBe(200);
    expect(await system(async (tx) => [(await tx.userNotification.findUnique({ where: { id: REC.news } })).readAt, (await tx.userNotification.findUnique({ where: { id: REC.notice } })).readAt])).toEqual([null, expect.any(Date)]);

    const needs = async (who: string) => (await as(who)('get', `${V1}/transfer-market/needs`)).text.includes('desk note');
    expect([await needs(R.CLUB_ADMIN), await needs(R.PARENT)]).toEqual([true, false]);
    const matches = async (who: string) => { const r = await as(who)('get', `${V1}/transfer-market/needs/${REC.need}/matches`); return [r.status, r.text.includes('desk note')]; };
    expect([await matches(R.CLUB_ADMIN), await matches(R.PARENT)]).toEqual([[200, true], [200, false]]);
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
    // A guardian speaks for the child in the club that recorded it, not from another one.
    await system((tx) => tx.playerGuardianLink.create({ data: { clubId: B, playerId: PLAYER.a2, guardianUserId: U.PARENT, relationship: 'PARENT' } }));
    expect([await ask(R.PARENT, { subjectPlayerId: PLAYER.a2 }), await consent(R.PARENT, { playerId: PLAYER.a2 })]).toEqual([403, 403]);
    // Somebody who has left still asks about their own data, still sees where they are signed in, and speaks for nobody else.
    expect([await ask(OUTSIDER, { subjectUserId: OUTSIDER }), await ask(OUTSIDER, { subjectPlayerId: PLAYER.a1 }), await consent(OUTSIDER, { userId: OUTSIDER })]).toEqual([201, 403, 403]);
    expect((await as(OUTSIDER)('get', `${PO}/auth/sessions`)).status).toBe(200);
  });

  it('the market’s feed names the club’s own negotiations to its staff only', async () => {
    await system((tx) => tx.transferOffer.create({ data: { sellerClubId: A, buyerClubId: B, playerId: PLAYER.a1, feeEur: 1_000_000n, createdByClubId: B } }));
    const about = JSON.stringify(PLAYER.a1);
    const own = async (who: string) => ((await as(who)('get', `${V1}/transfer-market/feed`)).body.data.items as Row[]).filter((i) => i.scope === 'CLUB' && JSON.stringify(i).includes(about)).length;
    expect([await own(R.CLUB_ADMIN), await own(R.PARENT), await own(R.PLAYER)]).toEqual([1, 0, 0]);
  });

  it('what was found about a team, by the AI layer or in a plan, is read by the people of that team', async () => {
    // Where a record may belong: the first five are team 1's to read, the last two everybody's, the rest team 2's.
    const PLACES: Record<string, Row> = {
      team: { teamId: TEAM.a1 }, player: { playerId: PLAYER.a1 }, match: { matchId: REC.match }, calledUp: { playerId: PLAYER.a2, matchId: REC.match }, lentOut: { playerId: PLAYER.a1, matchId: REC.match2 },
      otherTeam: { teamId: TEAM.a2 }, otherPlayer: { playerId: PLAYER.a2 }, otherMatch: { matchId: REC.match2 },
      noTeam: { playerId: PLAYER.aNoTeam }, club: {},
    };
    const MINE = ['team', 'player', 'match', 'calledUp', 'lentOut', 'noTeam', 'club'], ALL = Object.keys(PLACES);
    const placed: Record<string, Record<string, string>> = {};
    const base = { clubId: A }, player = ({ playerId, ...rest }: Row) => { void playerId; return rest; }, day = new Date();
    await system(async (tx) => {
      const put = async (name: string, table: string, row: (at: Row) => Row, places = ALL) => {
        placed[name] = {};
        for (const place of places) placed[name][place] = (await tx[table].create({ data: { ...base, ...row(PLACES[place]) } })).id;
      };
      await put('tacticalAlert', 'aIAlert', (at) => ({ ...at, kind: 'FORMATION_DRIFT' }));
      await put('medicalAlert', 'aIAlert', (at) => ({ ...at, kind: 'FATIGUE' }));
      await put('recommendation', 'aIRecommendation', (at) => ({ ...at, agent: 'TACTICAL', kind: 'TACTICAL_ADJUSTMENT', content: {} }));
      const byMatch = ['team', 'match', 'otherTeam', 'otherMatch', 'club'];
      await put('report', 'aIReport', (at) => ({ ...player(at), agent: 'MATCH_OPS', kind: 'MATCH_SUMMARY', title: 'T', content: 'C' }), byMatch);
      await put('tacticalPrediction', 'prediction', (at) => ({ ...at, kind: 'TACTICAL_COLLAPSE', score: 0.5, components: {} }));
      await put('medicalPrediction', 'prediction', (at) => ({ ...at, kind: 'INJURY_RISK', score: 0.5, components: {} }));
      await put('coaching', 'coachRecommendation', (at) => ({ ...at, kind: 'TACTICAL', rationale: 'R', payload: {} }));
      await put('job', 'aIAgentJob', (at) => ({ ...at, agent: 'TACTICAL', kind: 'INTELLIGENCE.TACTICAL_ADVISOR', input: {} }), ['team', 'otherTeam', 'club']);
      await put('scan', 'aIAgentJob', (at) => ({ ...at, agent: 'MEDICAL', kind: 'INTELLIGENCE.INJURY_RISK_SCAN', input: {} }), ['team', 'otherTeam', 'club']);
      await put('loadPlan', 'loadDistributionPlan', (at) => ({ ...at, weekStart: day, payload: {} }), ['team', 'otherTeam', 'club']);
      await put('recovery', 'recoveryPlan', (at) => ({ ...at, fromDate: day, toDate: day, payload: {} }), ['player', 'otherPlayer', 'noTeam']);
    });
    const seen = (name: string, body: unknown) => { const text = JSON.stringify(body); return Object.keys(placed[name]).filter((k) => text.includes(placed[name][k])); };
    const of = (name: string, places: string[]) => Object.keys(placed[name]).filter((k) => places.includes(k));
    const lists: Array<[string, string]> = [
      ['tacticalAlert', `${V1}/ai-ops/alerts?limit=200`], ['recommendation', `${V1}/ai-ops/recommendations?limit=200`], ['report', `${V1}/ai-ops/reports?limit=200`],
      ['tacticalPrediction', `${V1}/predictive/predictions?limit=200`], ['coaching', `${V1}/phase-l/coaching/recommendations`],
      ['job', `${V1}/automation/agents/jobs?limit=100`], ['job', `${V1}/phase-s/intelligence/jobs?limit=50`], ['loadPlan', `${V1}/phase-m/training/plans`], ['recovery', `${V1}/phase-m/training/plans`],
    ];
    const medical: Array<[string, string]> = [['medicalAlert', lists[0][1]], ['medicalPrediction', lists[3][1]], ['scan', lists[5][1]], ['scan', lists[6][1]]];
    const reads = (who: string, asked: Array<[string, string]>) => Promise.all(asked.map(async ([name, p]) => [name, p, seen(name, (await as(who)('get', p)).body)]));
    const wanted = (asked: Array<[string, string]>, places: string[]) => asked.map(([name, p]) => [name, p, of(name, places)]);
    expect(await reads(R.HEAD_COACH, lists)).toEqual(wanted(lists, MINE));
    expect(await reads(COACH_WITH_CHILD, lists)).toEqual(wanted(lists, MINE));
    expect(await reads(R.CLUB_ADMIN, lists)).toEqual(wanted(lists, ALL));
    // Medical records are the medical staff's: one team's, or the club's.
    expect(await reads(R.HEAD_COACH, medical)).toEqual(wanted(medical, []));
    expect(await reads(R.MEDICAL_STAFF, medical)).toEqual(wanted(medical, ALL));
    // Who is medical staff of one team and scouts for the club reads that team's; a scan of no team in particular is of every team.
    const mine = (name: string) => (name === 'scan' ? ['team'] : MINE);
    expect(await reads(MEDIC_AND_SCOUT, medical)).toEqual(medical.map(([name, p]) => [name, p, of(name, mine(name))]));
    expect((await as(R.SCOUT)('get', `${V1}/phase-m/training/plans`)).status).toBe(403);

    // Asked for under a match, the lists are that match's.
    for (const [name, at] of [['tacticalAlert', 'alerts'], ['recommendation', 'recommendations'], ['report', 'reports']]) {
      expect([at, seen(name, (await as(R.HEAD_COACH)('get', `${V1}/matches/${REC.match}/${at}?limit=200`)).body)]).toEqual([at, of(name, ['match', 'calledUp'])]);
      expect((await as(R.HEAD_COACH)('get', `${V1}/matches/${REC.match2}/${at}`)).status).toBe(403);
      // The path says which match, whatever the query adds.
      expect([at, seen(name, (await as(R.CLUB_ADMIN)('get', `${V1}/matches/${REC.match}/${at}?matchId=${REC.match2}`)).body)]).toEqual([at, of(name, ['match', 'calledUp'])]);
    }

    // One record by its id: the same people, and for anybody else there is none.
    const one = (name: string, place: string): Array<['get' | 'post', string]> => {
      const it = placed[name][place];
      if (/Alert/.test(name)) return ['ack', 'resolve'].map((v) => ['post', `${V1}/ai-ops/alerts/${it}/${v}`]);
      if (name === 'recommendation') return [['post', `${V1}/ai-ops/recommendations/${it}/ack`]];
      if (name === 'report') return [['get', `${V1}/ai-ops/reports/${it}`]];
      return [['get', `${V1}/ai-ops/jobs/${it}`], ['get', `${V1}/automation/agents/jobs/${it}`], ['get', `${V1}/phase-s/intelligence/jobs/${it}`]];
    };
    for (const [who, names] of [[R.HEAD_COACH, ['tacticalAlert', 'recommendation', 'report', 'job']], [MEDIC_AND_SCOUT, ['medicalAlert', 'scan']]] as Array<[string, string[]]>) {
      for (const name of names) for (const place of Object.keys(placed[name])) for (const [m, p] of one(name, place)) {
        expect([name, place, p, (await as(who)(m, p)).status]).toEqual([name, place, p, mine(name).includes(place) ? 200 : 404]);
      }
    }
    // The refusal is the answer to an id that names nothing; muting and cancelling ask the same.
    const [refused, nothing] = [await as(R.HEAD_COACH)('get', `${V1}/ai-ops/reports/${placed.report.otherTeam}`), await as(R.HEAD_COACH)('get', `${V1}/ai-ops/reports/${id()}`)];
    expect([refused.status, refused.body.message]).toEqual([nothing.status, nothing.body.message]);
    expect((await as(R.HEAD_COACH)('post', `${V1}/ai-ops/alerts/${placed.tacticalAlert.otherTeam}/mute`)).status).toBe(404);
    expect((await as(R.HEAD_COACH)('post', `${V1}/automation/agents/jobs/${placed.job.otherTeam}/cancel`, {})).status).toBe(404);
    expect((await as(R.HEAD_COACH)('post', `${V1}/automation/agents/jobs/${placed.job.team}/cancel`, {})).status).toBe(200);
    expect(await system(async (tx) => [(await tx.aIAlert.findUnique({ where: { id: placed.tacticalAlert.otherTeam } })).status, (await tx.aIAgentJob.findUnique({ where: { id: placed.job.otherTeam } })).status])).toEqual(['OPEN', 'PENDING']);

    // A job started for a team or a match is that team's from the start; one from before says it in its input.
    const started = [await as(R.CLUB_ADMIN)('post', `${V1}/ai-ops/agents/TACTICAL/run`, { kind: 'REVIEW', matchId: REC.match2 }), await as(R.CLUB_ADMIN)('post', `${V1}/phase-s/intelligence/jobs/teams/${TEAM.a2}/injury-risk`, {}), await as(R.CLUB_ADMIN)('post', `${V1}/phase-s/intelligence/jobs/match/${REC.match2}/analysis`, {})];
    expect(started.map((r) => r.status)).toEqual([201, 202, 202]);
    const [earlier, before] = await system((tx) => Promise.all([TEAM.a1, TEAM.a2].map((entityId) => tx.aIAgentJob.create({ data: { ...base, agent: 'TACTICAL', kind: 'INTELLIGENCE.TACTICAL_ADVISOR', input: { entityId } } }))));
    const jobIds = started.map((r) => r.body.data?.id ?? r.body.id ?? r.body.job?.id);
    expect(await system(async (tx) => Promise.all(jobIds.map(async (j) => (await tx.aIAgentJob.findUnique({ where: { id: j } }))?.teamId)))).toEqual([TEAM.a2, TEAM.a2, TEAM.a2]);
    const opens = async (who: string, job: Row) => (await as(who)('get', `${V1}/phase-s/intelligence/jobs/${job.id}`)).status;
    expect([await opens(R.HEAD_COACH, earlier), await opens(R.HEAD_COACH, before), await opens(R.CLUB_ADMIN, before)]).toEqual([200, 404, 200]);
  });

  it('a job is about one team, works on that team and is read by its people', async () => {
    const { runAgentJobNow } = require('../src/workers/ai-agent.worker') as typeof import('../src/workers/ai-agent.worker'); // eslint-disable-line @typescript-eslint/no-var-requires
    const NAMED = { a1: PLAYER.a1, a2: PLAYER.a2, aNoTeam: PLAYER.aNoTeam }, players = { id: { in: Object.values(NAMED) } };
    const was = await system((tx) => tx.player.findMany({ where: players, select: { id: true, isInjured: true, medicalStatus: true, condition: true } }));
    await system((tx) => tx.player.updateMany({ where: players, data: { isInjured: true, medicalStatus: 'INJURED', condition: 10 } }));
    const run = `${V1}/ai-ops/agents`, queue = `${V1}/automation/agents/jobs`, scan = `${V1}/phase-s/intelligence/jobs/teams`;
    const start = async (who: string, url: string, body: Row, open: string[] = [MEDIC_AND_SCOUT, R.MEDICAL_STAFF]): Promise<[number, string | null, string[]]> => {
      const r = await as(who)('post', url, body), job = r.body.data?.id ?? r.body.id ?? r.body.job?.id;
      if (!job) return [r.status, null, []];
      await runAgentJobNow(job);
      const row = await system((tx) => tx.aIAgentJob.findUnique({ where: { id: job } }));
      const readers = await Promise.all(open.map((k) => as(k)('get', `${V1}/ai-ops/jobs/${job}`)));
      // Who the answer names, and whether team 1's staff and the club's open it.
      return [r.status, row.teamId, [...Object.entries(NAMED).filter(([, v]) => JSON.stringify(row.output).includes(v)).map(([k]) => k), ...readers.map((x) => String(x.status))]];
    };
    try {
      // What the input names is asked for like anything else the request names.
      for (const input of [{ teamId: TEAM.a2 }, { matchId: REC.match2 }, { playerId: PLAYER.a2 }]) {
        expect([input, (await as(MEDIC_AND_SCOUT)('post', `${run}/MEDICAL/run`, { input })).status, (await as(MEDIC_AND_SCOUT)('post', queue, { agent: 'MEDICAL', kind: 'SCAN', input })).status]).toEqual([input, 403, 403]);
      }
      expect((await as(R.HEAD_COACH)('post', queue, { agent: 'MATCH_OPS', kind: 'MATCH_RECAP', input: { matchId: REC.match2 } })).status).toBe(403);
      // Team 1's doctor names nothing: the scan is team 1's. The club's doctor: every team's, for those who look after all of them.
      expect(await start(MEDIC_AND_SCOUT, `${run}/MEDICAL/run`, {})).toEqual([201, TEAM.a1, ['a1', '200', '200']]);
      expect(await start(MEDIC_AND_SCOUT, queue, { agent: 'MEDICAL', kind: 'SCAN', input: {} })).toEqual([201, TEAM.a1, ['a1', '200', '200']]);
      expect(await start(R.MEDICAL_STAFF, `${run}/MEDICAL/run`, {})).toEqual([201, null, ['a1', 'a2', 'aNoTeam', '404', '200']]);
      // A scan of one team goes through that team, whichever way it was asked for.
      expect(await start(R.CLUB_ADMIN, `${scan}/${TEAM.a1}/injury-risk`, {})).toEqual([202, TEAM.a1, ['a1', '200', '200']]);
      expect(await start(R.MEDICAL_STAFF, `${run}/MEDICAL/run`, { teamId: TEAM.a1, input: {} })).toEqual([201, TEAM.a1, ['a1', '200', '200']]);
      expect(await start(R.MEDICAL_STAFF, `${run}/MEDICAL/run`, { input: { teamId: TEAM.a1 } })).toEqual([201, TEAM.a1, ['a1', '200', '200']]);
      expect(await start(R.MEDICAL_STAFF, queue, { agent: 'MEDICAL', kind: 'SCAN', input: { playerId: PLAYER.a2 } })).toEqual([201, TEAM.a2, ['a2', '404', '200']]);
      // A shortlist goes through the same players that its readers may look up. One of no declared kind is its requester's alone.
      const desk = [R.HEAD_COACH, R.ANALYST], recruit = `${V1}/phase-s/intelligence/jobs/recruitment`;
      expect(await start(R.HEAD_COACH, `${run}/SCOUTING/run`, {}, desk)).toEqual([201, TEAM.a1, ['a1', '200', '404']]);
      expect(await start(R.HEAD_COACH, queue, { agent: 'SCOUTING', kind: 'SHORTLIST', teamId: TEAM.a1, input: {} }, desk)).toEqual([201, TEAM.a1, ['a1', '200', '404']]);
      expect(await start(R.ANALYST, `${run}/SCOUTING/run`, {}, desk)).toEqual([201, null, ['a1', 'a2', 'aNoTeam', '404', '200']]);
      expect(await start(R.HEAD_COACH, recruit, {}, desk)).toEqual([202, TEAM.a1, ['a1', '200', '200']]);
      expect(await start(R.ANALYST, recruit, {}, desk)).toEqual([202, null, ['a1', 'a2', 'aNoTeam', '404', '200']]);
      expect(await start(R.ANALYST, recruit, { teamId: TEAM.a2 }, desk)).toEqual([202, TEAM.a2, ['a2', '404', '200']]);
      expect((await as(R.HEAD_COACH)('post', recruit, { teamId: TEAM.a2 })).status).toBe(403);
      // What the server puts together for a team's job is about that team.
      const told = async (team: string) => {
        const { body } = await as(R.CLUB_ADMIN)('post', `${V1}/phase-s/intelligence/jobs/teams/${team}/tactical`, {});
        const text = JSON.stringify((await system((tx) => tx.aIAgentJob.findUnique({ where: { id: body.data?.id ?? body.id ?? body.job?.id } }))).input);
        return [REC.match, REC.match2].map((m) => text.includes(m));
      };
      expect([await told(TEAM.a1), await told(TEAM.a2)]).toEqual([[true, false], [false, true]]);
      // The recap of a match is that of the match's team.
      expect(await start(R.CLUB_ADMIN, queue, { agent: 'MATCH_OPS', kind: 'MATCH_RECAP', input: { matchId: REC.match2 } })).toEqual([201, TEAM.a2, ['404', '200']]);
      expect((await as(R.CLUB_ADMIN)('post', `${run}/MEDICAL/run`, { teamId: TEAM.a1, input: { matchId: REC.match2 } })).status).toBe(400);
    } finally {
      await system((tx) => Promise.all(was.map(({ id: one, ...data }: Row) => tx.player.update({ where: { id: one }, data }))));
    }
  });

  it('sensors, cameras, edge nodes and questions to the AI name rows of the caller’s team', async () => {
    const [rig, node, assetB, clipB] = [id(), id(), id(), id()];
    const packets = await system(async (tx) => {
      await tx.cameraRig.create({ data: { id: rig, clubId: A, label: 'Rig' } });
      await tx.edgeNode.create({ data: { id: node, clubId: A, kind: 'CAMERA' } });
      await tx.videoAsset.create({ data: { id: assetB, clubId: B, title: 'B' } });
      await tx.videoClip.create({ data: { id: clipB, clubId: B, assetId: assetB, title: 'B', startSec: 0, endSec: 1 } });
      return Promise.all([PLAYER.a1, PLAYER.a2].map(async (playerId) => (await tx.biomechanicalPacket.create({ data: { clubId: A, playerId, monotonicMs: 1n, deviceTsMs: 1n } })).id));
    });
    const coach = as(R.HEAD_COACH);
    const about = (match: string, player: string): Array<['post', string, Row]> => [
      ['post', `${V1}/neuro/rigs/${rig}/sync-sessions`, { matchId: match }],
      ['post', `${V1}/neuro/biomech/${REC.device}/packet`, { playerId: player, payload: { deviceTsMs: Date.now() } }],
      ['post', `${V1}/edge/nodes/${node}/inference`, { matchId: match, kind: 'K', payload: {}, capturedAt: 1 }],
    ];
    const states = (asked: Array<['post', string, Row]>) => Promise.all(asked.map(async ([m, u, b]) => [u, (await coach(m, u, b)).status]));
    expect(await states(about(REC.match2, PLAYER.a2))).toEqual(about(REC.match2, PLAYER.a2).map(([, u]) => [u, 403]));
    expect(await states(about(REC.match, PLAYER.a1))).toEqual(about(REC.match, PLAYER.a1).map(([, u]) => [u, 201]));
    const listed = async (who: string) => { const t = JSON.stringify((await as(who)('get', `${V1}/neuro/biomech`)).body); return packets.map((p: string) => t.includes(p)); };
    expect([await listed(R.HEAD_COACH), await listed(R.CLUB_ADMIN)]).toEqual([[true, false], [true, true]]);
    expect((await coach('post', `${V1}/ai/analyze`, { prompt: 'How is he?', playerId: PLAYER.a2 })).status).toBe(403);
    expect((await coach('get', `${V1}/predictive/predictions?matchId=${REC.match2}`)).status).toBe(403);
    // A playlist holds the club's own clips.
    expect([403, 404]).toContain((await as(R.CLUB_ADMIN)('post', `${PQ}/video/playlists`, { title: 'T', clipIds: [REC.clip, clipB] })).status);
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
