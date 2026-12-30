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
 *   · who is fit to play is told to the staff of that team of that club, on every route that carries it, and to nobody else;
 *   · what a club pays its staff is read by that club's administrators, finance and club-wide head coach, and by the person;
 *   · an administrator appoints, changes and removes people within the teams he administers, and an invitation gives no more;
 *   · a register is kept by the technical staff and the physiotherapist, not by finance;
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
const REC = { injury: id(), injury2: id(), match: id(), match2: id(), training: id(), training2: id(), asset: id(), asset2: id(), clip: id(), clip2: id(), event: id(), event2: id(), device: id(), season: id(), session: id(), session2: id(), session3: id(), session4: id(), session5: id(), session6: id(), session7: id(), runtime: id(), news: id(), notice: id(), need: id(), approach: id() };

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
/** Staff with a contract: B’s coach, who is a parent in club A as well, and three of club A. */
const B_COACH = id(), A_COACH = id(), A_COACH_2 = id();
/** Keeps the accounts of team 1 only. */
const ACCOUNTS_OF_ONE = id();
/** Samples: one made for each club, and one of A’s that B has taken on. */
const SAMPLE = { a: id(), b: id(), taken: id() };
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
      // Contracts of the staff. A figure of club A starts with 55, one of club B with 99, what somebody asks for is 77 000.
      await person(B_COACH, B, 'HEAD_COACH'); await member(B_COACH, B, R.HEAD_COACH); await member(B_COACH, A, R.PARENT);
      await person(A_COACH, A, 'HEAD_COACH'); await member(A_COACH, A, R.FITNESS_COACH, TEAM.a1);
      await person(A_COACH_2, A, 'HEAD_COACH'); await member(A_COACH_2, A, R.FITNESS_COACH, TEAM.a2);
      for (const [userId, clubId, pay] of [[B_COACH, B, 99], [A_COACH, A, 55], [A_COACH_2, A, 55], [U.ANALYST, A, 55]] as Array<[string, string, number]>) {
        await tx.staffProfile.create({ data: { userId, careerIntent: 'OPEN_TO_OFFERS', wageExpectation: BigInt(77_000) } });
        await tx.staffEngagement.create({ data: { userId, clubId, role: R.FITNESS_COACH, contractEndsAt: new Date(Date.now() + 700 * 86_400_000), salary: BigInt(pay * 1000 + 111), releaseClause: BigInt(pay * 1000 + 222), renewalStatus: `talks-${pay}` } });
      }
      await tx.staffApproach.create({ data: { id: REC.approach, staffUserId: B_COACH, fromClubId: A, currentClubId: B, proposedRole: R.HEAD_COACH, salary: BigInt(66_111), compensation: BigInt(66_222), releaseClause: BigInt(66_333), bonuses: 'per point', message: 'our offer', status: 'SENT', messages: { create: { fromClubId: A, body: 'our last word', salary: BigInt(66_444) } } } });
      // Bills: one for a player of each team, one for the parent, one for the player, one in club B.
      await person(ACCOUNTS_OF_ONE, A, 'PLAYER'); await member(ACCOUNTS_OF_ONE, A, R.FINANCE_MANAGER, TEAM.a1);
      for (const [clubId, payer, amountCents] of [[A, { payerPlayerId: PLAYER.a1 }, 11_100], [A, { payerPlayerId: PLAYER.a2 }, 22_200], [A, { payerUserId: U.PARENT }, 33_300], [A, { payerUserId: U.PLAYER }, 44_400], [B, { payerUserId: BOTH }, 99_900]] as Array<[string, Row, number]>) {
        await tx.operationsPayment.create({ data: { clubId, ...payer, amountCents, category: 'MEMBERSHIP', notes: 'office note' } });
      }
      // Where somebody is signed in.
      for (const userId of [U.SCOUT, U.PARENT, B_ADMIN, OUTSIDER, OWNER]) {
        await tx.authSession.create({ data: { userId, refreshHash: `digest-${userId}`, ipAddress: '192.0.2.7', userAgent: 'Browser', expiresAt: new Date(Date.now() + 86_400_000) } });
      }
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
      expect(list.body.data[0].restricted).toEqual(['wage', 'injuries', 'load', 'terms', 'contact', 'fitness']);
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
    expect([noTeam.injuryImpact, noTeam.gpsTrend, noTeam.restricted]).toEqual([null, [], ['injuries', 'load', 'fitness']]);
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
    expect((await coach('get', `${V1}/players/${PLAYER.a2}`)).body.data.restricted).toEqual(['wage', 'injuries', 'load', 'terms', 'contact', 'fitness']);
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

  // ── who is fit to play ─────────────────────────────────────────────────────

  describe('who is fit to play', () => {
    const LEAGUE = id(), FIXTURE = id();
    /** What the records say. Every value belongs to one player only, so an answer that carries it says whose it is. */
    const FIT: Record<string, Row> = {
      [PLAYER.a1]: { condition: 61, medicalStatus: 'RECOVERING', isInjured: true },
      [PLAYER.a2]: { condition: 52, medicalStatus: 'INJURED', isInjured: true },
      [PLAYER.b1]: { condition: 47, medicalStatus: 'UNAVAILABLE', isInjured: true },
    };
    const WITHHELD = { condition: null, medicalStatus: null, isInjured: null };
    let before: Row[] = [];

    /** Every statement an answer makes about who is fit, at any depth: a value, a mark or a count. A null makes none. */
    const SAYS = /^(condition|medicalStatus|isInjured|injured|excused|recovering|suspended|available|injuredCount|teamCondition)$/;
    const statements = (value: unknown, at = ''): string[] => (value === null || typeof value !== 'object' ? [] : Object.entries(value as Row).flatMap(([k, v]) => {
      if (v !== null && typeof v !== 'object') return SAYS.test(k) || v === 'INJURED' || v === 'EXCUSED' ? [`${at}${k}=${String(v)}`] : [];
      return statements(v, `${at}${k}.`);
    }));
    const read = async (who: string, url: string) => {
      const r = await as(who)('get', `${V1}${url}`);
      return { url, status: r.status, says: statements(r.body), data: r.body.data as Row };
    };
    const names = async (who: string, q: string) => ((await as(who)('get', `${V1}/players?${q}`)).body.data as Row[]).map((p) => p.id).sort();

    const REGISTER = `/training/${REC.training}/attendance`, REPORT = `/training/reports?range=season&teamId=${TEAM.a1}`;
    const LEAGUE_MATCH = `/familista-league/fixtures/${FIXTURE}/match`, CENTRE_MATCH = `/match-center/fixtures/${FIXTURE}`;
    /** Everything a member of team 1 may open that is drawn from the players of a team. */
    const READS = ['/players', `/players/${PLAYER.a1}`, `/players/${PLAYER.a1}/attendance`, `/matches/${REC.match}`, '/training', `/training/${REC.training}`, REGISTER,
      '/training/reports?range=season', REPORT, '/analytics/overview', `/analytics/player/${PLAYER.a1}`,
      `/familista-league/teams/${TEAM.a1}`, `/familista-league/teams/${TEAM.b1}`, LEAGUE_MATCH, CENTRE_MATCH];

    beforeAll(() => system(async (tx) => {
      before = await tx.player.findMany({ where: { id: { in: Object.keys(FIT) } }, select: { id: true, condition: true, medicalStatus: true, isInjured: true } });
      for (const [pid, data] of Object.entries(FIT)) await tx.player.update({ where: { id: pid }, data });
      await tx.playerMatchStat.createMany({ data: [{ matchId: REC.match, playerId: PLAYER.a1 }, { matchId: REC.match2, playerId: PLAYER.a2 }] });
      await tx.playerTrainingStat.create({ data: { sessionId: REC.training2, playerId: PLAYER.a2 } });
      await tx.competition.create({ data: { id: LEAGUE, clubId: null, name: 'League', code: 'FAMILISTA-LEAGUE', season: '2026/27', rules: {} } });
      await tx.competitionTeam.createMany({ data: [{ competitionId: LEAGUE, teamId: TEAM.a1, clubId: A }, { competitionId: LEAGUE, teamId: TEAM.b1, clubId: B }] });
      await tx.fixture.create({ data: { id: FIXTURE, competitionId: LEAGUE, homeTeamId: TEAM.a1, awayTeamId: TEAM.b1, scheduledAt: new Date(Date.now() + 9e7), round: 1 } });
    }));
    afterAll(() => system(async (tx) => {
      await tx.fixture.deleteMany({ where: { competitionId: LEAGUE } });
      await tx.competitionTeam.deleteMany({ where: { competitionId: LEAGUE } });
      await tx.competition.deleteMany({ where: { id: LEAGUE } });
      await tx.playerMatchStat.deleteMany({ where: { matchId: { in: [REC.match, REC.match2] } } });
      await tx.playerTrainingStat.deleteMany({ where: { sessionId: REC.training2 } });
      for (const { id: pid, ...was } of before) await tx.player.update({ where: { id: pid }, data: was });
    }));

    it('a parent and a player of the team read none of it, on any route, and are told that it was left out', async () => {
      for (const who of [TEAM_PARENT, TEAM_PLAYER]) {
        const answers = await Promise.all(READS.map((url) => read(who, url)));
        expect(answers.map(({ url, status, says }) => [url, status, says])).toEqual(READS.map((url) => [url, 200, []]));
        const of = (url: string) => answers.find((a) => a.url === url)?.data as Row;
        expect(of(`/players/${PLAYER.a1}`)).toMatchObject({ lastName: 'N1', ...WITHHELD });
        for (const sheet of [`/matches/${REC.match}`, `/training/${REC.training}`]) expect(of(sheet).playerStats[0].player).toMatchObject({ lastName: 'N1', restricted: ['fitness'] });
        expect(of(REGISTER)).toMatchObject({ items: [{ playerId: PLAYER.a1, mark: null, restricted: ['fitness'] }], summary: { present: 0, injured: null, excused: null }, restricted: ['fitness'] });
        expect(of(REPORT)).toMatchObject({ attendance: { present: 0, injured: null, excused: null }, restricted: ['fitness'] });
        expect(of('/analytics/overview')).toMatchObject({ overview: { injuredCount: null, teamCondition: null }, restricted: ['fitness'] });
        expect(of(`/familista-league/teams/${TEAM.a1}`)).toMatchObject({ availability: { total: 1, available: null }, restricted: ['fitness'] });
      }
    });

    it('nor can they ask for it: a list is not filtered by what it withholds', async () => {
      for (const who of [TEAM_PARENT, TEAM_PLAYER]) for (const filter of ['isInjured=true', 'isInjured=false', 'medicalStatus=RECOVERING', 'paymentStatus=PAID']) {
        expect([filter, (await as(who)('get', `${V1}/players?${filter}`)).status]).toEqual([filter, 403]);
      }
      expect(await names(R.HEAD_COACH, 'isInjured=true')).toEqual([PLAYER.a1]);
      expect(await names(R.PHYSIO, 'isInjured=true')).toEqual([PLAYER.a1, PLAYER.a2].sort());
      // Head coach of team 1 with a child in team 2: the list has both teams, the filter answers for team 1.
      expect(await names(COACH_WITH_CHILD, 'limit=50')).toEqual([PLAYER.a1, PLAYER.a2, PLAYER.aNoTeam].sort());
      expect(await names(COACH_WITH_CHILD, 'isInjured=true')).toEqual([PLAYER.a1]);
      expect((await as(COACH_WITH_CHILD)('get', `${V1}/players?isInjured=true&teamId=${TEAM.a2}`)).status).toBe(403);
    });

    it('the staff read what they read before: the club, the technical, the medical, scouting and finance', async () => {
      for (const who of [R.CLUB_OWNER, R.CLUB_ADMIN, R.HEAD_COACH, R.ANALYST, R.MEDICAL_STAFF, R.PHYSIO, R.SCOUT, R.FINANCE_MANAGER]) {
        const [record, sheet] = [await read(who, `/players/${PLAYER.a1}`), await read(who, `/matches/${REC.match}`)];
        expect([who, record.status, sheet.status]).toEqual([who, 200, 200]);
        expect(record.data).toMatchObject(FIT[PLAYER.a1]);
        expect(record.data.restricted ?? []).not.toContain('fitness');
        expect(sheet.data.playerStats[0].player).toMatchObject(FIT[PLAYER.a1]);
      }
      for (const who of [R.HEAD_COACH, R.MEDICAL_STAFF, R.PHYSIO]) {
        const register = (await read(who, REGISTER)).data;
        expect([who, register.items[0].mark, register.summary.injured, register.summary.excused, register.restricted]).toEqual([who, 'INJURED', 1, 0, undefined]);
        expect((await read(who, REPORT)).data.attendance).toMatchObject({ injured: 1, excused: 0 });
        expect((await read(who, `/analytics/player/${PLAYER.a1}`)).data.player).toMatchObject({ condition: 61, isInjured: true });
        expect((await read(who, '/analytics/overview')).data.overview.injuredCount).toBe(2);
      }
    });

    it('it goes by the team: a coach who is a parent in another team is a parent there', async () => {
      const list = (await read(COACH_WITH_CHILD, '/players')).data as unknown as Row[];
      expect(list.find((p) => p.id === PLAYER.a1)).toMatchObject(FIT[PLAYER.a1]);
      expect(list.find((p) => p.id === PLAYER.a2)).toMatchObject(WITHHELD);
      for (const url of [`/players/${PLAYER.a2}`, `/matches/${REC.match2}`, `/training/${REC.training2}`, `/training/${REC.training2}/attendance`, `/training/reports?range=season&teamId=${TEAM.a2}`]) {
        expect(await read(COACH_WITH_CHILD, url)).toMatchObject({ url, status: 200, says: [] });
      }
      // The club's figures stay a coach's. Of the players named beside them, the other team's is told as to that team's parent.
      const top = (await read(COACH_WITH_CHILD, '/analytics/overview')).data.topPerformers as Row[];
      expect(top.filter((p) => p.condition !== null).map((p) => p.id)).toEqual([PLAYER.a1]);
    });

    it('it stops at the club: in a league match each side reads its own squad, whatever the appointment', async () => {
      const OURS = [61, 'RECOVERING', true], THEIRS = [47, 'UNAVAILABLE', true], NONE = [null, null, null];
      const squads = async (who: string, url: string) => {
        const { home, away } = (await read(who, url)).data.squads;
        return [home[0], away[0]].map((p: Row) => [p.condition, p.medicalStatus, p.isInjured]);
      };
      for (const url of [LEAGUE_MATCH, CENTRE_MATCH]) {
        // The scout, the physiotherapist and the administrator are appointed to every team, which is every team of club A.
        for (const who of [R.HEAD_COACH, R.SCOUT, R.PHYSIO, R.CLUB_ADMIN]) expect([who, await squads(who, url)]).toEqual([who, [OURS, NONE]]);
        // BOTH runs club B and is a parent in club A: the request acts for club B, and reads club B.
        for (const who of [B_ADMIN, BOTH]) expect([who, await squads(who, url)]).toEqual([who, [NONE, THEIRS]]);
      }
      expect(await squads(OWNER, LEAGUE_MATCH)).toEqual([OURS, THEIRS]);

      const record = async (who: string, team: string) => (await read(who, `/familista-league/teams/${team}`)).data.availability;
      const [count, none] = [{ total: 1, available: 0, injured: 1, suspended: 0, recovering: 0 }, { total: 1, available: null, injured: null, suspended: null, recovering: null }];
      expect([await record(R.SCOUT, TEAM.a1), await record(R.SCOUT, TEAM.b1), await record(B_ADMIN, TEAM.a1), await record(B_ADMIN, TEAM.b1)]).toEqual([count, none, none, count]);
    });

    it('another club, an account of no club and a suspended appointment are told nothing', async () => {
      for (const who of [OUTSIDER, SUSPENDED]) for (const url of READS) expect([who, url, (await read(who, url)).says]).toEqual([who, url, []]);
      for (const url of [`/players/${PLAYER.a1}`, `/matches/${REC.match}`, `/training/${REC.training}`, REGISTER, `/analytics/player/${PLAYER.a1}`]) {
        const r = await read(B_ADMIN, url);
        expect([url, [403, 404].includes(r.status), r.says]).toEqual([url, true, []]);
      }
      expect(await names(B_ADMIN, 'isInjured=true')).toEqual([PLAYER.b1]);
    });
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

  // ── the staff’s own contracts ──────────────────────────────────────────────

  const DIRECTORY = `${V1}/coaches/directory`;
  const cards = (body: Row): Row[] => (body.data.groups as Row[]).flatMap((g) => g.staff);

  it('the staff directory answers for the club that is open, and another club only to somebody who is in it', async () => {
    const clubsIn = async (who: string, q = '') => { const r = await as(who)('get', DIRECTORY + q); return [r.status, [...new Set((r.body.data?.groups ?? []).map((g: Row) => g.club.id))]]; };
    for (const who of [...PEOPLE.map((p) => p.role as string), EQUIPMENT]) {
      expect([who, await clubsIn(who)]).toEqual([who, [200, [A]]]);
      expect([who, await clubsIn(who, `?clubId=${B}`)]).toEqual([who, [403, []]]);
    }
    expect(await clubsIn(BOTH)).toEqual([200, [B]]);
    expect(((await clubsIn(OWNER))[1] as string[]).sort()).toEqual([A, B].sort());
  });

  it('what the club pays them is read by who keeps the contract, for the teams they keep it for', async () => {
    const paid = async (who: string, person: string, q = '') => { const c = cards((await as(who)('get', DIRECTORY + q)).body).find((x) => x.staffUserId === person); return c && [c.salary, c.releaseClause, c.renewalStatus, c.restricted]; };
    const read = [55_111, 55_222, 'talks-55', []];
    const kept = [null, null, null, ['terms']];
    for (const who of [R.CLUB_OWNER, R.CLUB_ADMIN, R.FINANCE_MANAGER, ADMIN_OF_ONE, LEAVER, OWNER, A_COACH]) expect([who, await paid(who, A_COACH)]).toEqual([who, read]);
    for (const who of [R.HEAD_COACH, R.ANALYST, R.MEDICAL_STAFF, R.PHYSIO, R.SCOUT]) expect([who, await paid(who, A_COACH)]).toEqual([who, kept]);
    // Administrator for team 1: that team’s staff. Of team 2 he is not even shown anybody who is not club-wide.
    await system((tx) => tx.membership.create({ data: { id: REC.approach, userId: U.SCOUT, clubId: A, role: R.CLUB_ADMIN, teamId: TEAM.a1 } }));
    expect([await paid(R.SCOUT, A_COACH), await paid(R.SCOUT, A_COACH_2)]).toEqual([read, kept]);
    await system((tx) => tx.membership.delete({ where: { id: REC.approach } }));
  });

  it('a parent, a player and a device read who works there, not who is leaving or what they ask', async () => {
    // SUSPENDED was a scout here once; what is left of him in the club is a parent.
    for (const who of [R.PARENT, R.PLAYER, TEAM_PARENT, TEAM_PLAYER, EQUIPMENT, SUSPENDED]) {
      const r = await as(who)('get', DIRECTORY);
      const analyst = cards(r.body).find((x) => x.staffUserId === U.ANALYST)!;
      expect([who, analyst.role, analyst.restricted]).toEqual([who, 'ANALYST', ['employment', 'terms']]);
      for (const f of ['salary', 'releaseClause', 'renewalStatus', 'contractEndsAt', 'contractStartedAt', 'employmentStatus', 'careerIntent', 'expectedSalary', 'compensationFee', 'availabilityDate']) expect([who, f, analyst[f]]).toEqual([who, f, null]);
      expect([who, r.body.data.totals.onTheMarket, r.body.data.totals.contractsEndingSoon]).toEqual([who, null, null]);
      expect([who, r.body.data.groups.length > 0, r.body.data.groups.filter((g: Row) => [g.activeContracts, g.contractsEndingSoon, g.onTheMarket].some((v) => v !== null) || !g.restricted.includes('employment'))]).toEqual([who, true, []]);
      const club = (await as(who)('get', `${V1}/coaches/clubs`)).body.data.items[0];
      expect([who, club.id, club.onTheMarket, club.contractsEndingSoon, club.restricted]).toEqual([who, A, null, null, ['employment']]);
    }
    expect((await as(R.SCOUT)('get', `${V1}/coaches/clubs`)).body.data.items[0].onTheMarket).toBe(3);
  });

  it('in two clubs, each club’s staff is read with the role held in that club', async () => {
    const both = as(BOTH); // administrator in B, a parent in A
    const of = async (clubId: string, person: string) => cards((await both('get', `${DIRECTORY}?clubId=${clubId}`)).body).find((x) => x.staffUserId === person)!;
    expect((await of(B, B_COACH)).salary).toBe(99_111);
    expect([(await of(A, U.ANALYST)).salary, (await of(A, U.ANALYST)).restricted]).toEqual([null, ['employment', 'terms']]);
    const teams = JSON.stringify((await both('get', `${V1}/coaches/clubs/${A}/teams`)).body);
    expect([/55111|55222|77000|talks-55/.test(teams), /OPEN_TO_OFFERS/.test(teams)]).toEqual([false, false]);
  });

  it('the market shows who somebody is and what he asks; what his club pays him it keeps', async () => {
    const market = async (who: string, person: string) => (await as(who)('get', `${V1}/staff-market/staff/${person}`)).body.data as Row;
    for (const who of [R.CLUB_OWNER, R.FINANCE_MANAGER, R.HEAD_COACH, R.SCOUT]) {
      const his = await market(who, B_COACH);
      expect([who, his.wageExpectation, his.contract.club.id, !!his.contract.endsAt]).toEqual([who, 77_000, B, true]);
      expect([who, his.contract.salary, his.contract.releaseClause, his.contract.renewalStatus, his.contract.restricted]).toEqual([who, null, null, null, ['terms']]);
      expect([who, /99111|99222|talks-99/.test(JSON.stringify((await as(who)('get', `${V1}/staff-market/compare?ids=${B_COACH},${A_COACH}`)).body))]).toEqual([who, false]);
    }
    expect((await market(BOTH, B_COACH)).contract).toMatchObject({ salary: 99_111, releaseClause: 99_222, renewalStatus: 'talks-99', restricted: [] });
    expect((await market(R.CLUB_ADMIN, A_COACH)).contract.salary).toBe(55_111);
    expect((await market(R.SCOUT, A_COACH)).contract.salary).toBeNull();
    const list = async (who: string) => (await as(who)('get', `${V1}/staff-market/my-staff`)).body.data.items.find((x: Row) => x.staffUserId === A_COACH);
    expect([(await list(R.FINANCE_MANAGER)).salary, (await list(R.PHYSIO)).salary, (await list(R.PHYSIO)).restricted]).toEqual([55_111, null, ['terms']]);
    const hires = async (who: string) => (await as(who)('get', `${V1}/staff-market/activity`)).body.data.completedHires.find((x: Row) => x.staffUserId === A_COACH);
    expect([(await hires(R.CLUB_ADMIN)).salary, (await hires(R.SCOUT)).salary]).toEqual([55_111, null]);
  });

  it('an offer’s figures are read by who negotiates for either club; that it is there, by the staff of both', async () => {
    const offer = async (who: string) => { const r = await as(who)('get', `${V1}/staff-market/approaches/${REC.approach}`); const d = r.body.data ?? {}; return [r.status, d.status, d.salary, d.compensation, d.releaseClause, d.bonuses, d.message, (d.messages ?? []).map((m: Row) => [m.body, m.salary]), d.restricted]; };
    for (const who of [R.CLUB_ADMIN, R.FINANCE_MANAGER, BOTH]) expect([who, await offer(who)]).toEqual([who, [200, 'SENT', 66_111, 66_222, 66_333, 'per point', 'our offer', [['our last word', 66_444]], []]]);
    for (const who of [R.SCOUT, R.PHYSIO, R.HEAD_COACH]) expect([who, await offer(who)]).toEqual([who, [200, 'SENT', null, null, null, null, null, [], ['terms']]]);
    expect((await as(R.PARENT)('get', `${V1}/staff-market/approaches/${REC.approach}`)).status).toBe(403);
  });

  it('an offer still being written is read and answered by the club that writes it; the other club hears of it when it is sent', async () => {
    const SM = `${V1}/staff-market`, offers = `${SM}/approaches`, TERMS = { staffUserId: A_COACH, proposedRole: R.HEAD_COACH, salary: 88_111, compensation: 88_222, message: 'still thinking' };
    const write = (more: Row) => as(B_ADMIN)('post', offers, { ...TERMS, ...more });
    const made = await write({ submit: false }), draft = made.body.data.id as string;
    expect([made.status, made.body.data.status, made.body.data.salary]).toEqual([201, 'DRAFT', 88_111]);
    const incoming = async () => { const r = await as(R.CLUB_ADMIN)('get', `${SM}/activity`); return [r.status, (r.body.data.incoming as Row[]).filter((x) => x.fromClub.id === B).map((x) => [x.id, x.status])]; };
    const others = async () => Promise.all([
      as(R.CLUB_ADMIN)('get', `${offers}/${draft}`), as(R.HEAD_COACH)('get', `${offers}/${draft}`),
      ...['counter', 'accept', 'reject', 'withdraw', 'viewed', 'interview'].map((step) => as(R.CLUB_ADMIN)('post', `${offers}/${draft}/${step}`, { salary: 1, message: 'm' })),
    ]).then((all) => all.map((r) => r.status));
    expect([await incoming(), await others()]).toEqual([[200, []], Array(8).fill(403)]);
    const kept = (await as(B_ADMIN)('get', `${offers}/${draft}`)).body.data;
    expect([kept.status, kept.salary, kept.message, kept.messages]).toEqual(['DRAFT', 88_111, 'still thinking', []]);

    // The club goes on writing it, and sends the same one. Once it is sent there is one offer, not two.
    // Somebody whose page has not seen the draft neither replaces it nor sends it.
    expect([(await write({ salary: 1 })).status, (await write({ salary: 1, submit: false })).status, (await write({ salary: 1, approachId: REC.approach })).status]).toEqual([409, 409, 409]);
    expect((await as(B_ADMIN)('get', `${offers}/${draft}`)).body.data).toMatchObject({ status: 'DRAFT', salary: 88_111 });
    const again = await write({ approachId: draft, submit: false, salary: 88_333 }), sent = await write({ approachId: draft, salary: 88_444, message: 'our offer' });
    expect([again.body.data.id, again.body.data.status, again.body.data.salary]).toEqual([draft, 'DRAFT', 88_333]);
    expect([sent.body.data.id, sent.body.data.status, sent.body.data.salary]).toEqual([draft, 'SENT', 88_444]);
    expect([(await write({})).status, (await write({ submit: false, approachId: draft })).status]).toEqual([409, 409]);
    expect(await incoming()).toEqual([200, [[draft, 'SENT']]]);
    expect((await as(R.CLUB_ADMIN)('get', `${offers}/${draft}`)).body.data.salary).toBe(88_444);
    expect((await as(R.CLUB_ADMIN)('post', `${offers}/${draft}/reject`)).status).toBe(200);

    // One given up before it was sent stays with the club that wrote it.
    const dropped = (await write({ submit: false })).body.data.id as string;
    expect((await as(B_ADMIN)('post', `${offers}/${dropped}/withdraw`)).body.data.status).toBe('WITHDRAWN');
    expect([await incoming(), (await as(R.CLUB_ADMIN)('get', `${offers}/${dropped}`)).status, (await as(B_ADMIN)('get', `${offers}/${dropped}`)).status]).toEqual([[200, [[draft, 'REJECTED']]], 403, 200]);
    // A page that still shows it does not turn it into a new offer.
    expect([(await write({ approachId: dropped })).status, (await write({ approachId: dropped, submit: false })).status, await incoming()]).toEqual([409, 409, [200, [[draft, 'REJECTED']]]]);
  });

  it('a club edits the record of its own staff, not of a parent who works elsewhere', async () => {
    const edit = (person: string) => as(R.CLUB_ADMIN)('patch', `${V1}/staff-market/staff/${person}`, { careerIntent: 'OPEN_TO_OFFERS', nationality: 'PT' });
    expect([(await edit(B_COACH)).status, (await edit(A_COACH)).status]).toEqual([403, 200]);
  });

  it('samples are made and removed in the clubs one administers', async () => {
    await system(async (tx) => {
      for (const [userId, home, now] of [[SAMPLE.a, A, A], [SAMPLE.b, B, B], [SAMPLE.taken, A, B]] as const) {
        await tx.user.create({ data: { id: userId, clubId: home, role: 'HEAD_COACH', email: `${userId}@test.invalid`, passwordHash: '!demo', firstName: 'S', lastName: 'Sample', staffProfile: { create: { isDemo: true } } } });
        await tx.membership.create({ data: { userId, clubId: now, role: R.SCOUT } });
      }
    });
    const left = () => system(async (tx) => (await tx.user.findMany({ where: { id: { in: Object.values(SAMPLE) } }, select: { id: true } })).map((u: Row) => u.id).sort());
    const made = (await as(BOTH)('post', `${V1}/coaches/demo-staff?scope=all`)).body.data; // a parent in A
    expect(made.clubsConsidered).toBe(1);
    expect(await system((tx) => tx.membership.count({ where: { clubId: A, isActive: true, user: { staffProfile: { isDemo: true } } } }))).toBe(1);
    expect((await as(R.CLUB_ADMIN)('delete', `${V1}/coaches/demo-staff`)).body.data.removed).toBe(1);
    expect(await left()).toEqual([SAMPLE.b, SAMPLE.taken].sort());
    // The rest belongs to B, whose administrator removes it: the people without a club made for it included.
    expect((await as(BOTH)('delete', `${V1}/coaches/demo-staff`)).body.data.removed).toBe(made.staffCreated + made.freeAgents + 1);
    expect(await left()).toEqual([SAMPLE.taken]);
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

  it('a bill is read by who keeps the accounts, by who pays it and by the guardian of the player it is for', async () => {
    const paid = async (who: string, payer: Row) => {
      const q = new URLSearchParams(payer as Record<string, string>);
      const [list, sum] = await Promise.all([as(who)('get', `${V1}/phase-p/finance/history?${q}`), as(who)('get', `${V1}/phase-p/finance/balance?${q}`)]);
      expect([who, sum.status]).toEqual([who, list.status]);
      return list.status === 200 ? [(list.body.data as Row[]).map((x) => [x.amountCents, x.notes]), sum.body.data.paymentCount] : list.status;
    };
    const a1 = { payerPlayerId: PLAYER.a1 }, a2 = { payerPlayerId: PLAYER.a2 }, parent = { payerUserId: U.PARENT }, player = { payerUserId: U.PLAYER };
    for (const who of FINANCE) expect([who, await paid(who, a1), await paid(who, a2), await paid(who, parent)]).toEqual([who, [[[11_100, 'office note']], 1], [[[22_200, 'office note']], 1], [[[33_300, 'office note']], 1]]);
    // The parent is the guardian of the player of team 1; what the office wrote beside a bill stays there.
    expect([await paid(R.PARENT, parent), await paid(R.PARENT, a1), await paid(R.PLAYER, player)]).toEqual([[[[33_300, null]], 1], [[[11_100, null]], 1], [[[44_400, null]], 1]]);
    expect([await paid(R.PARENT, a2), await paid(R.PARENT, player), await paid(R.PARENT, { ...a1, ...player }), await paid(R.PLAYER, a1), await paid(R.PLAYER, parent)]).toEqual([403, 403, 403, 403, 403]);
    for (const who of [R.HEAD_COACH, R.ANALYST, R.MEDICAL_STAFF, R.PHYSIO, R.SCOUT, TEAM_PARENT, TEAM_PLAYER, EQUIPMENT, SUSPENDED, OUTSIDER]) expect([who, await paid(who, a1), await paid(who, parent)]).toEqual([who, 403, 403]);
    expect([await paid(ACCOUNTS_OF_ONE, a1), await paid(ACCOUNTS_OF_ONE, a2), await paid(ACCOUNTS_OF_ONE, parent)]).toEqual([[[[11_100, 'office note']], 1], 403, 403]);
    // Another club's bills are not there to be asked for, by whichever name.
    expect([await paid(R.CLUB_ADMIN, { payerUserId: BOTH }), await paid(B_ADMIN, parent), await paid(B_ADMIN, a1), await paid(BOTH, a1)]).toEqual([[[], 0], [[], 0], [[], 0], [[], 0]]);
  });

  it('a list of the accounts answers for the teams they are kept for', async () => {
    await system(async (tx) => {
      for (const playerId of [PLAYER.a1, PLAYER.a2]) {
        await tx.playerContractRecord.create({ data: { clubId: A, playerId, startsAt: new Date(), weeklyWageCents: 700_000 } });
        await tx.playerContractStatus.upsert({ where: { playerId }, update: {}, create: { clubId: A, playerId, contractExpiry: new Date(Date.now() + 50 * 86_400_000), contractValueEur: 22_222 } });
      }
    });
    const named = { a1: PLAYER.a1, a2: PLAYER.a2, bill: '33300' }, about = (x: { status: number; body: unknown }) => [x.status, ...Object.entries(named).filter(([, v]) => JSON.stringify(x.body).includes(v)).map(([k]) => k)];
    for (const [path, all, one] of [[`${PO}/ops/payments`, ['a1', 'a2', 'bill'], ['a1']], [`${PO}/lifecycle/contracts`, ['a1', 'a2'], ['a1']], [`${PQ}/transfer/contracts-expiring`, ['a1', 'a2'], ['a1']]] as Array<[string, string[], string[]]>) {
      for (const who of FINANCE) expect([who, path, about(await as(who)('get', path))]).toEqual([who, path, [200, ...all]]);
      for (const who of [ACCOUNTS_OF_ONE, ADMIN_OF_ONE]) expect([who, path, about(await as(who)('get', path))]).toEqual([who, path, [200, ...one]]);
    }
    expect((await as(ACCOUNTS_OF_ONE)('get', `${PO}/ops/payments?payerPlayerId=${PLAYER.a2}`)).body.data ?? []).toEqual([]);
    // The figures of the whole club are for who keeps its accounts as a whole.
    const squad = async (who: string) => (await as(who)('get', `${PQ}/transfer/intelligence/squad`)).body as Row;
    expect((await squad(R.CLUB_ADMIN)).restricted).toEqual([]);
    expect((await squad(ADMIN_OF_ONE)).restricted ?? ['wages', 'contracts']).toEqual(['wages', 'contracts']);
  });

  it('a bill and a contract are changed by who administers the player’s team; the club’s totals, by who administers the club', async () => {
    const ids = { bill1: id(), bill2: id(), billClub: id(), deal1: id(), deal2: id() };
    await system(async (tx) => {
      for (const [key, payer] of [['bill1', { payerPlayerId: PLAYER.a1 }], ['bill2', { payerPlayerId: PLAYER.a2 }], ['billClub', { payerUserId: U.PARENT }]] as Array<['bill1' | 'bill2' | 'billClub', Row]>) await tx.operationsPayment.create({ data: { id: ids[key], clubId: A, amountCents: 1_000, currency: 'EUR', category: 'FEE', state: 'OVERDUE', ...payer } });
      for (const [key, playerId] of [['deal1', PLAYER.a1], ['deal2', PLAYER.a2]] as const) await tx.playerContractRecord.create({ data: { id: ids[key], clubId: A, playerId, startsAt: new Date(), weeklyWageCents: 1 } });
    });
    const bill = async (who: string, one: string) => (await as(who)('patch', `${PO}/ops/payments/${one}/state`, { state: 'PAID' })).status;
    const deal = async (who: string, one: string) => (await as(who)('patch', `${PO}/lifecycle/contracts/${one}/state`, { state: 'ACTIVE' })).status;
    const states = () => system(async (tx) => [
      ...(await Promise.all([ids.bill1, ids.bill2, ids.billClub].map((one) => tx.operationsPayment.findUnique({ where: { id: one } })))), ...(await Promise.all([ids.deal1, ids.deal2].map((one) => tx.playerContractRecord.findUnique({ where: { id: one } })))),
    ].map((x: Row) => x.state));
    const before = await states();
    expect([await bill(ADMIN_OF_ONE, ids.bill2), await bill(ADMIN_OF_ONE, ids.billClub), await deal(ADMIN_OF_ONE, ids.deal2)]).toEqual([403, 403, 403]);
    expect([await bill(B_ADMIN, ids.bill1), await deal(B_ADMIN, ids.deal1)].filter((x) => x < 400)).toEqual([]);
    expect(await states()).toEqual(before);
    expect([await bill(ADMIN_OF_ONE, ids.bill1), await deal(ADMIN_OF_ONE, ids.deal1)]).toEqual([200, 200]);
    expect([await bill(R.CLUB_ADMIN, ids.bill2), await bill(R.CLUB_ADMIN, ids.billClub), await deal(R.CLUB_ADMIN, ids.deal2)]).toEqual([200, 200, 200]);
    expect(await states()).toEqual(['PAID', 'PAID', 'PAID', 'ACTIVE', 'ACTIVE']);

    const charge = async (who: string, playerId: string) => (await as(who)('post', `${PO}/ops/payments`, { payerPlayerId: playerId, amountCents: 5, category: 'FEE' })).status;
    expect([await charge(ADMIN_OF_ONE, PLAYER.a1), await charge(ADMIN_OF_ONE, PLAYER.a2), await charge(R.CLUB_ADMIN, PLAYER.a2)]).toEqual([201, 403, 201]);
    const totals = async (who: string) => (await as(who)('get', `${V1}/phase-p/finance/club-summary`)).status;
    expect([await totals(R.CLUB_OWNER), await totals(R.CLUB_ADMIN), await totals(ADMIN_OF_ONE), await totals(ACCOUNTS_OF_ONE)]).toEqual([200, 200, 403, 403]);
  });

  it('a summary of the club’s accounts is asked for and read by who administers the whole club', async () => {
    /* eslint-disable-next-line @typescript-eslint/no-var-requires */
    const { runAgentJobNow } = require('../src/workers/ai-agent.worker');
    await system((tx) => tx.operationsPayment.create({ data: { clubId: A, payerPlayerId: PLAYER.a2, amountCents: 9_876_543, currency: 'EUR', category: 'FEE', state: 'OVERDUE' } }));
    await system((tx) => tx.operationsPayment.create({ data: { clubId: A, payerUserId: U.PARENT, amountCents: 100, currency: 'EUR', category: 'FEE', state: 'PAID', paidAt: new Date() } }));
    const run = `${V1}/ai-ops/agents/FINANCE/run`, queue = `${V1}/automation/agents/jobs`;
    for (const input of [{}, { teamId: TEAM.a1 }]) {
      expect([input, (await as(ADMIN_OF_ONE)('post', run, { kind: 'ACCOUNTS', input })).status, (await as(ADMIN_OF_ONE)('post', run, { kind: 'ACCOUNTS', ...input })).status]).toEqual([input, 403, 403]);
      expect([input, (await as(ADMIN_OF_ONE)('post', queue, { agent: 'FINANCE', kind: 'ACCOUNTS', ...input, input })).status]).toEqual([input, 403]);
    }
    for (const body of [{}, { teamId: TEAM.a1 }]) {
      const r = await as(R.CLUB_ADMIN)('post', run, { kind: 'FINANCE_SUMMARY', ...body });
      expect([body, r.status]).toEqual([body, 201]);
      await runAgentJobNow(r.body.data.id);
      const row = await system((tx) => tx.aIAgentJob.findUnique({ where: { id: r.body.data.id } }));
      // One somebody asked for earlier, filed under their team or under none.
      const older = async (who: string, teamId: string | null): Promise<string> => (await system((tx) => tx.aIAgentJob.create({ data: { clubId: A, teamId, agent: 'FINANCE', kind: 'ACCOUNTS', input: {}, output: row.output, status: row.status, triggeredBy: U[who] ?? who } }))).id;
      expect([row.teamId, JSON.stringify(row.output).includes(PLAYER.a2)]).toEqual([null, true]);
      const open = async (who: string, job = row.id as string) => { const x = await as(who)('get', `${V1}/ai-ops/jobs/${job}`); const l = await as(who)('get', `${queue}?limit=100`); return [x.status, JSON.stringify(x.body).includes(PLAYER.a2), JSON.stringify(l.body).includes(job)]; };
      for (const teamId of [TEAM.a1, null]) expect([teamId, await open(R.CLUB_ADMIN, await older(R.CLUB_ADMIN, teamId)), await open(ADMIN_OF_ONE, await older(ADMIN_OF_ONE, teamId))]).toEqual([teamId, [200, true, true], [404, false, false]]);
      expect([await open(R.CLUB_ADMIN), await open(ADMIN_OF_ONE), await open(ACCOUNTS_OF_ONE)]).toEqual([[200, true, true], [404, false, false], [404, false, false]]);
    }
    // What it warned of is told to the same people; what names no agent, or another, to everybody it was told to before.
    const other = await system((tx) => Promise.all(([[null, 'FORMATION_DRIFT'], ['CLUB_MANAGER', 'DEVICE_FLEET_STALE']] as const).map(([agent, kind]) => tx.aIAlert.create({ data: { clubId: A, agent, kind, severity: 'WARN', title: 'T', message: 'm' } }))));
    const alerts = async (who: string) => { const l = (await as(who)('get', `${V1}/ai-ops/alerts?limit=100`)).body.data as Row[]; return [l.some((x) => x.agent === 'FINANCE'), ...other.map((o: Row) => l.some((x) => x.id === o.id))]; };
    expect([await alerts(R.CLUB_ADMIN), await alerts(ADMIN_OF_ONE)]).toEqual([[true, true, true], [false, true, true]]);
    const warned = await system((tx) => tx.aIAlert.findFirst({ where: { clubId: A, agent: 'FINANCE' } }));
    const seen = async (who: string) => (await as(who)('post', `${V1}/ai-ops/alerts/${warned.id}/ack`)).status;
    expect([await seen(ADMIN_OF_ONE), await seen(R.CLUB_ADMIN)]).toEqual([404, 200]);
  });

  it('where somebody is signed in is read by themselves and by who administers the club, for its members', async () => {
    const seen = async (who: string, about?: string) => { const x = await as(who)('get', `${PO}/auth/sessions${about ? `?userId=${about}` : ''}`); return x.status === 200 ? (x.body.data as Row[]).map((s) => [s.userId, s.ipAddress, 'refreshHash' in s]) : x.status; };
    expect([await seen(U.PARENT), await seen(U.PARENT, U.PARENT), await seen(OUTSIDER)]).toEqual([[[U.PARENT, '192.0.2.7', false]], [[U.PARENT, '192.0.2.7', false]], [[OUTSIDER, '192.0.2.7', false]]]);
    for (const who of ADMINS) expect([who, await seen(who, U.SCOUT)]).toEqual([who, [[U.SCOUT, '192.0.2.7', false]]]);
    // Not somebody of another club, not an account that only names this club as its home, and not for a role held for one team.
    expect([await seen(R.CLUB_ADMIN, B_ADMIN), await seen(R.CLUB_ADMIN, OUTSIDER), await seen(R.CLUB_ADMIN, OWNER), await seen(ADMIN_OF_ONE, U.SCOUT), await seen(B_ADMIN, U.SCOUT)]).toEqual([403, 403, 403, 403, 403]);
    for (const who of [R.HEAD_COACH, R.SCOUT, R.FINANCE_MANAGER, R.PARENT, R.PLAYER, OUTSIDER]) expect([who, await seen(who, U.CLUB_ADMIN)]).toEqual([who, 403]);
    expect(await seen(OWNER, B_ADMIN)).toEqual([[B_ADMIN, '192.0.2.7', false]]);
  });

  it('the least a club would accept stays with the staff of that club', async () => {
    const listing = id(), FLOOR = 610_000, TM = `${V1}/transfer-market`;
    await system(async (tx) => {
      await tx.playerOfferToClub.create({ data: { playerId: PLAYER.a1, fromClubId: A, toClubId: B, askingPriceEur: 900_000n, minAcceptableEur: BigInt(FLOOR), message: 'for your staff' } });
      await tx.marketplaceItem.create({ data: { id: listing, clubId: A, kind: 'TRANSFER_LISTING', title: 'N2', status: 'ACTIVE', validUntil: new Date(Date.now() + 86_400_000), payload: { playerId: PLAYER.a2, channel: 'OPEN_MARKET', askingPriceEur: 900_000, minAcceptableEur: FLOOR } } });
    });
    const B_PARENT = id();
    await system(async (tx) => { await tx.user.create({ data: { id: B_PARENT, clubId: B, role: 'PARENT', email: `${B_PARENT}@test.invalid`, passwordHash: '!', firstName: 'T', lastName: 'P' } }); await tx.membership.create({ data: { userId: B_PARENT, clubId: B, role: R.PARENT } }); });
    // Offered to club B: its staff reads the price asked, not the least he would go for; a parent there reads neither.
    const board = await as(B_ADMIN)('get', `${TM}/offered-to-clubs`);
    expect((board.body.data.items as Row[]).map((i) => [i.playerId, i.askingPriceEur, i.minAcceptableEur])).toEqual([[PLAYER.a1, 900_000, null]]);
    expect((await as(B_PARENT)('get', `${TM}/offered-to-clubs`)).status).toBe(403);
    const own = [(await as(R.SCOUT)('get', `${TM}/offered-to-clubs/mine`)).body.data.items[0], (await as(R.CLUB_ADMIN)('get', `${TM}/offered-to-clubs/player/${PLAYER.a1}`)).body.data];
    expect(own.map((o: Row) => o.minAcceptableEur)).toEqual([FLOOR, FLOOR]);
    // On the open market everybody reads the listing; the floor only the staff of the club that set it.
    for (const [who, floor] of [[R.CLUB_ADMIN, FLOOR], [R.SCOUT, FLOOR], [R.PARENT, null], [R.PLAYER, null], [EQUIPMENT, null], [B_ADMIN, null], [B_PARENT, null]] as Array<[string, number | null]>) {
      const all = ((await as(who)('get', `${TM}/open-market`)).body.data.items as Row[]).find((i) => i.listingId === listing)!, one = (await as(who)('get', `${TM}/open-market/${listing}`)).body.data as Row;
      expect([who, all.askingPriceEur, all.minAcceptableEur, one.askingPriceEur, one.minAcceptableEur]).toEqual([who, 900_000, floor, 900_000, floor]);
    }
  });

  it('a club enters its own teams and players, and nothing is entered for it', async () => {
    const C = id(), C_ADMIN = id();
    await system(async (tx) => {
      await tx.club.create({ data: { id: C, name: 'Club C', city: 'X', country: 'Y' } });
      await tx.user.create({ data: { id: C_ADMIN, clubId: C, role: 'CLUB_ADMIN', email: `${C_ADMIN}@test.invalid`, passwordHash: '!', firstName: 'T', lastName: 'C' } });
      await tx.membership.create({ data: { userId: C_ADMIN, clubId: C, role: R.CLUB_ADMIN } });
    });
    const c = as(C_ADMIN), count = () => system(async (tx) => [await tx.team.count({ where: { clubId: C } }), await tx.player.count({ where: { clubId: C } })]);
    // A page opened before this still sends a sample squad for an empty club: it is answered, and none of it is kept.
    const sent = await c('post', `${V1}/transfer-market/bootstrap`, { teams: [{ name: 'First Team', kind: 'SENIOR', players: [{ legacyId: 'sq-8', firstName: 'Made', lastName: 'Up', number: 8 }] }] });
    expect([sent.status, sent.body.data.players]).toEqual([200, []]);
    expect(await count()).toEqual([0, 0]);

    const team = async (name: string, kind: string) => { const r = await c('post', `${V1}/teams`, { name, kind }); expect(r.status).toBe(201); return r.body.data.id as string; };
    const first = await team('First Team', 'SENIOR'), u17 = await team('U15–U17', 'ACADEMY_U17');
    const form = { firstName: 'Jonas', lastName: 'Reuter', number: 10, position: 'MC', nationality: 'Germany', flag: '🇩🇪', dateOfBirth: '2001-05-04', height: 181, weight: 76, overallRating: 64, teamId: first };
    const made = await c('post', `${V1}/players`, form);
    expect(made.status).toBe(201);
    // What was filled in is on the record; what was not is not given an amount.
    expect(made.body.data).toMatchObject({ firstName: 'Jonas', overallRating: 64, potential: 64, marketValue: 0, weeklyWage: 0, roles: null, morale: null, form: null, teamId: first });

    // A shirt number belongs to a team.
    const other = await c('post', `${V1}/players`, { ...form, firstName: 'Emil', dateOfBirth: '2010-02-11', teamId: u17 });
    expect(other.status).toBe(201);
    expect((await c('post', `${V1}/players`, { ...form, firstName: 'Paul' })).status).toBe(409);
    expect((await c('patch', `${V1}/players/${other.body.data.id}`, { teamId: first })).status).toBe(409);
    expect((await c('patch', `${V1}/players/${other.body.data.id}`, { teamId: first, number: 11 })).status).toBe(200);

    const id1 = made.body.data.id, edited = await c('patch', `${V1}/players/${id1}`, { roles: 'Box-to-box', morale: 'Good', form: 7, marketValue: 250_000 });
    expect(edited.body.data).toMatchObject({ roles: 'Box-to-box', morale: 'Good', form: 7, marketValue: 250_000, firstName: 'Jonas', number: 10 });
    expect((await c('patch', `${V1}/players/${id1}`, { roles: null, morale: null, form: null })).body.data).toMatchObject({ roles: null, morale: null, form: null });
    expect([(await c('patch', `${V1}/players/${id1}`, { form: 11 })).status, (await c('patch', `${V1}/players/${id1}`, { morale: 'Superb' })).status]).toEqual([400, 400]);

    // Condition, medical and payment status: nobody named one, so none is told, wherever the player is read.
    const NONE = { condition: null, medicalStatus: null, paymentStatus: null };
    expect(made.body.data).toMatchObject(NONE);
    const read = async () => [
      (await c('get', `${V1}/players/${id1}`)).body.data,
      ((await c('get', `${V1}/players?isActive=true`)).body.data as Row[]).find((p) => p.id === id1),
    ];
    for (const r of await read()) expect(r).toMatchObject(NONE);
    const club = async () => (await c('get', `${V1}/analytics/overview`)).body.data.overview.teamCondition;
    expect(await club()).toBeNull();
    expect(((await c('get', `${V1}/analytics/readiness`)).body.data as Row[]).map((r) => [r.fitnessScore, r.readinessScore])).toEqual([[null, null], [null, null]]);
    // Named, the same values are facts, also the ones the columns start with.
    const named = { condition: 100, medicalStatus: 'HEALTHY', paymentStatus: 'PAID' };
    expect((await c('patch', `${V1}/players/${id1}`, named)).body.data).toMatchObject(named);
    for (const r of await read()) expect(r).toMatchObject(named);
    expect(await club()).toBe(100);
    // The other player still has none, and an average counts only who has a figure.
    expect((await c('patch', `${V1}/players/${id1}`, { condition: 60 })).body.data.condition).toBe(60);
    expect(await club()).toBe(60);
    expect((await c('get', `${V1}/players/${other.body.data.id}`)).body.data).toMatchObject(NONE);
    // Nothing was written to answer that: the rows hold what they held.
    expect(await system((tx) => tx.player.findUnique({ where: { id: other.body.data.id }, select: { condition: true, medicalStatus: true, paymentStatus: true } })))
      .toEqual(named);

    // Removed from the squad: no longer listed, the record stays.
    expect((await c('delete', `${V1}/players/${id1}`)).status).toBeLessThan(300);
    expect(((await c('get', `${V1}/players?isActive=true`)).body.data as Row[]).map((p) => p.id)).toEqual([other.body.data.id]);
    expect(await count()).toEqual([2, 2]);

    // A new club has no transfer budget until its administrators or finance managers enter one.
    const budget = async () => { const r = (await c('get', `${V1}/transfer-market/balance`)).body.data; return [r.budgetEur, r.availableEur, r.budgetEntered]; };
    expect(await budget()).toEqual([0, 0, false]);
    expect((await c('put', `${V1}/transfer-market/budget`, { budgetEur: 1.5 })).status).toBe(400);
    expect((await c('put', `${V1}/transfer-market/budget`, { budgetEur: 750_000 })).status).toBe(200);
    expect(await budget()).toEqual([750_000, 750_000, true]);
    expect((await c('get', `${V1}/transfer-market/my-club`)).body.data.balance).toMatchObject({ budgetEur: 750_000, budgetEntered: true });

    // Another club's administrator adds nobody here, and a coach of one team only to that team.
    expect((await as(B_ADMIN)('post', `${V1}/players`, { ...form, number: 44 })).status).toBeGreaterThanOrEqual(400);
    const coach = as(R.HEAD_COACH);
    expect((await coach('post', `${V1}/players`, { ...form, number: 77, teamId: TEAM.a2 })).status).toBe(403);
    expect((await coach('post', `${V1}/teams`, { name: 'Another', kind: 'SENIOR' })).status).toBe(403);
    expect((await coach('put', `${V1}/transfer-market/budget`, { budgetEur: 1 })).status).toBe(403);
    expect(await count()).toEqual([2, 2]);
  });

  it('platform authority is not a membership and keeps its reach', async () => {
    const owner = as(OWNER);
    for (const p of [`${V1}/players`, `${PQ}/workload/injuries`, `${PO}/lifecycle/contracts`, `${PQ}/transfer/contracts-expiring`, `${V1}/me/context`]) {
      expect([p, (await owner('get', p)).status]).toEqual([p, 200]);
    }
    expect((await owner('get', `${V1}/players/${PLAYER.a1}`)).body.data.weeklyWage).toBe(4321);
  });

  // ── who appoints whom, and for which team ──────────────────────────────────

  describe('an administrator appoints within the teams he administers', () => {
    /** Administrators: of team 1, and of both teams one by one. The latter administers all of club B, which counts for nothing here. */
    const ONE = id(), EACH = id();
    /** Staff: the coach of each team and an analyst for the whole club. And somebody the club knows but has given nothing. */
    const COACH_1 = id(), COACH_2 = id(), WIDE = id(), NEWCOMER = id();
    /** The platform’s owner by its own record, who belongs to no club. */
    const PLATFORM = id();
    const NOT_YOUR_TEAM = 'You are not assigned to manage this team';
    const NOT_YOUR_CLUB = 'That belongs to the club rather than to a team, and only a club administrator may change it';
    const M = `${V1}/memberships`, I = `${V1}/invitations`;

    const appointment = async (userId: string, teamId: string | null): Promise<Row> => system((tx) => tx.membership.findFirst({ where: { userId, clubId: A, teamId } }));
    /** Everything the club has given out, and what is written about it. A refusal leaves both as they were. */
    const given = () => system(async (tx) => ({
      memberships: await tx.membership.findMany({ where: { clubId: A }, orderBy: { id: 'asc' }, select: { id: true, userId: true, role: true, teamId: true, isActive: true, status: true } }),
      invitations: await tx.clubInvitation.findMany({ where: { clubId: A }, orderBy: { id: 'asc' }, select: { id: true, status: true, tokenHash: true } }),
      log: await tx.membershipAuditLog.count({ where: { clubId: A } }),
    }));
    const refused = async (who: string, calls: Array<['post' | 'patch' | 'delete', string, Row, string?]>) => {
      const before = await given();
      for (const [method, url, body, message] of calls) {
        const r = await as(who)(method, url, body);
        expect([method, url, JSON.stringify(body), r.status, message ? r.body.message : undefined]).toEqual([method, url, JSON.stringify(body), 403, message]);
      }
      expect(await given()).toEqual(before);
    };

    beforeAll(() => system(async (tx) => {
      const person = async (userId: string, role: string, held: Array<[string, MembershipRole, string | null]>) => {
        await tx.user.create({ data: { id: userId, clubId: A, role, email: `${userId}@test.invalid`, passwordHash: 'unused', firstName: 'T', lastName: 'Appointed' } });
        for (const [clubId, memberRole, teamId] of held) await tx.membership.create({ data: { userId, clubId, role: memberRole, teamId } });
      };
      await person(ONE, 'CLUB_ADMIN', [[A, R.CLUB_ADMIN, TEAM.a1]]);
      await person(EACH, 'CLUB_ADMIN', [[A, R.CLUB_ADMIN, TEAM.a1], [A, R.CLUB_ADMIN, TEAM.a2], [B, R.CLUB_ADMIN, null]]);
      await tx.user.update({ where: { id: EACH }, data: { currentClubId: A } });
      await person(COACH_1, 'HEAD_COACH', [[A, R.HEAD_COACH, TEAM.a1]]);
      await person(COACH_2, 'HEAD_COACH', [[A, R.HEAD_COACH, TEAM.a2]]);
      await person(WIDE, 'ANALYST', [[A, R.ANALYST, null]]);
      await person(NEWCOMER, 'PLAYER', []);
      await person(PLATFORM, 'CLUB_ADMIN', []);
      await tx.platformAdmin.create({ data: { userId: PLATFORM, role: 'PLATFORM_OWNER' } });
    }));

    it('he cannot make himself, or anybody, more than his own team allows', async () => {
      // The way up this closes: head coach of the whole club, and from there every other team's players.
      await refused(ONE, [
        ['post', M, { userId: ONE, role: 'HEAD_COACH' }, NOT_YOUR_CLUB],
        ['post', M, { userId: ONE, role: 'HEAD_COACH', teamId: TEAM.a2 }, NOT_YOUR_TEAM],
        ['post', M, { userId: NEWCOMER, role: 'SCOUT' }, NOT_YOUR_CLUB],
        ['post', M, { userId: NEWCOMER, role: 'PARENT', teamId: TEAM.a2 }, NOT_YOUR_TEAM],
        ['post', M, { userId: NEWCOMER, role: 'CLUB_ADMIN', teamId: TEAM.a1 }, 'You can manage only roles below your own in this club'],
        ['post', M, { userId: NEWCOMER, role: 'CLUB_OWNER', teamId: TEAM.a1 }],
        ['post', M, { userId: NEWCOMER, role: 'SCOUT', teamId: TEAM.b1 }],
      ]);
      expect((await as(ONE)('get', `${V1}/players/${PLAYER.a2}`)).status).toBe(403);
      expect((await as(ONE)('patch', `${V1}/players/${PLAYER.a2}`, { nationality: 'FR' })).status).toBe(403);
      // Being head coach of the whole club as well does not make him its administrator.
      await refused(ADMIN_OF_ONE, [
        ['post', M, { userId: NEWCOMER, role: 'ANALYST' }, NOT_YOUR_CLUB],
        ['post', M, { userId: NEWCOMER, role: 'ANALYST', teamId: TEAM.a2 }, NOT_YOUR_TEAM],
      ]);
      // Nor does administering all of another club.
      await refused(EACH, [['post', M, { userId: NEWCOMER, role: 'ANALYST' }, NOT_YOUR_CLUB]]);
    });

    it('he cannot change, suspend, restore or end what somebody holds elsewhere in the club', async () => {
      const [own, other, wide] = [await appointment(COACH_1, TEAM.a1), await appointment(COACH_2, TEAM.a2), await appointment(WIDE, null)];
      for (const [m, message] of [[other, NOT_YOUR_TEAM], [wide, NOT_YOUR_CLUB]] as const) {
        await refused(ONE, [
          ['patch', `${M}/${m.id}/role`, { role: 'PARENT' }, message], ['patch', `${M}/${m.id}/team`, { teamId: TEAM.a1 }, message],
          ['post', `${M}/${m.id}/suspend`, { reason: 'x' }, message], ['delete', `${M}/${m.id}`, { reason: 'x' }, message],
        ]);
        expect((await as(R.CLUB_ADMIN)('post', `${M}/${m.id}/suspend`, { reason: 'x' })).status).toBe(200);
        await refused(ONE, [['post', `${M}/${m.id}/reactivate`, {}, message]]);
        expect((await as(R.CLUB_ADMIN)('post', `${M}/${m.id}/reactivate`, {})).status).toBe(200);
      }
      // His own staff he does not send to another team, nor to the whole club.
      await refused(ONE, [['patch', `${M}/${own.id}/team`, { teamId: TEAM.a2 }, NOT_YOUR_TEAM], ['patch', `${M}/${own.id}/team`, { teamId: null }, NOT_YOUR_CLUB]]);
      // The technical staff's own doors ask for the whole club, and still do.
      for (const [path, body] of [[`${COACH_2}/move`, { teamId: TEAM.a1 }], [`${COACH_1}/move`, { teamId: null }], [`${COACH_2}/release`, {}]] as const) {
        await refused(ONE, [['post', `${V1}/coaches/staff/${path}`, body]]);
        await refused(ADMIN_OF_ONE, [['post', `${V1}/coaches/staff/${path}`, body]]);
      }
      await refused(ONE, [['post', `${V1}/coaches/staff`, { firstName: 'N', lastName: 'N', role: 'HEAD_COACH' }]]);
    });

    it('for his own team he does all of it', async () => {
      const one = as(ONE);
      expect((await one('post', M, { userId: NEWCOMER, role: 'ANALYST', teamId: TEAM.a1 })).status).toBe(201);
      const m = await appointment(NEWCOMER, TEAM.a1);
      expect((await one('patch', `${M}/${m.id}/role`, { role: 'HEAD_COACH' })).status).toBe(200);
      expect((await one('post', `${M}/${m.id}/suspend`, { reason: 'x' })).status).toBe(200);
      expect((await one('post', `${M}/${m.id}/reactivate`, {})).status).toBe(200);
      expect((await one('delete', `${M}/${m.id}`, { reason: 'x' })).status).toBeLessThan(300);
      expect(await appointment(NEWCOMER, TEAM.a1)).toMatchObject({ role: 'HEAD_COACH', isActive: false });
      // An administrator of both teams moves somebody from one to the other, and back.
      const c = await appointment(COACH_1, TEAM.a1);
      for (const teamId of [TEAM.a2, TEAM.a1]) expect((await as(EACH)('patch', `${M}/${c.id}/team`, { teamId })).status).toBe(200);
    });

    it('an invitation reaches no further than the person who sends it', async () => {
      const to = (body: Row) => ({ email: `${id()}@test.invalid`, role: 'SCOUT', ...body });
      await refused(ONE, [
        ['post', I, to({}), NOT_YOUR_CLUB], ['post', I, to({ teamIds: [] }), NOT_YOUR_CLUB], ['post', I, to({ teamId: TEAM.a2 }), NOT_YOUR_TEAM],
        ['post', I, to({ teamIds: [TEAM.a1, TEAM.a2] }), NOT_YOUR_TEAM], ['post', I, to({ teamIds: [TEAM.b1] })], ['post', I, to({ role: 'CLUB_ADMIN', teamId: TEAM.a1 })],
      ]);
      const sent = async (who: string, body: Row) => { const r = await as(who)('post', I, to(body)); expect(r.status).toBe(201); return r.body.data.invitation.id as string; };
      for (const body of [{}, { teamId: TEAM.a2 }, { teamIds: [TEAM.a1, TEAM.a2] }]) {
        const invitation = await sent(R.CLUB_ADMIN, body);
        await refused(ONE, [['post', `${I}/${invitation}/resend`, {}], ['delete', `${I}/${invitation}`, {}]]);
        expect((await as(R.CLUB_ADMIN)('delete', `${I}/${invitation}`, {})).status).toBe(200);
      }
      const own = await sent(ONE, { teamId: TEAM.a1 });
      expect((await as(ONE)('post', `${I}/${own}/resend`, {})).status).toBe(200);
      expect((await as(ONE)('delete', `${I}/${own}`, {})).status).toBe(200);
    });

    it('an invitation still open gives what its sender may give on the day it is accepted, all of it or nothing', async () => {
      const invited = id();
      await system((tx) => tx.user.create({ data: { id: invited, clubId: B, role: 'PLAYER', email: `${invited}@test.invalid`, passwordHash: 'unused', firstName: 'T', lastName: 'Invited' } }));
      const r = await as(EACH)('post', I, { email: `${invited}@test.invalid`, role: 'ANALYST', teamIds: [TEAM.a1, TEAM.a2] });
      expect(r.status).toBe(201);
      const accept = () => as(invited)('post', `${I}/accept`, { token: r.body.data.token });
      const second = await appointment(EACH, TEAM.a2);
      const active = (isActive: boolean) => system((tx) => tx.membership.update({ where: { id: second.id }, data: { isActive } }));
      await active(false);
      expect((await accept()).status).toBe(403);
      expect(await system((tx) => tx.membership.count({ where: { userId: invited } }))).toBe(0);
      await active(true);
      expect((await accept()).status).toBeLessThan(300);
      expect(await system((tx) => tx.membership.count({ where: { userId: invited, clubId: A, role: 'ANALYST', isActive: true } }))).toBe(2);
    });

    it('who administers the whole club, and the platform’s owner, administer it as before', async () => {
      const clear = () => system((tx) => tx.membership.deleteMany({ where: { userId: NEWCOMER } }));
      await clear();
      for (const [who, role] of [[R.CLUB_ADMIN, 'HEAD_COACH'], [R.CLUB_OWNER, 'CLUB_ADMIN'], [PLATFORM, 'CLUB_OWNER']] as const) {
        for (const teamId of [null, TEAM.a2]) {
          const made = await as(who)('post', M, { userId: NEWCOMER, role, teamId });
          expect([who, teamId, made.status]).toEqual([who, teamId, 201]);
          const at = `${M}/${(await system((tx) => tx.membership.findFirst({ where: { userId: NEWCOMER, clubId: A, role, teamId } }))).id}`;
          const steps = [
            await as(who)('patch', `${at}/team`, { teamId: TEAM.a1 }), await as(who)('patch', `${at}/team`, { teamId }), await as(who)('post', `${at}/suspend`, {}),
            await as(who)('post', `${at}/reactivate`, {}), await as(who)('patch', `${at}/role`, { role: 'SCOUT' }), await as(who)('delete', at, {}),
          ];
          expect([who, teamId, ...steps.map((s) => s.status < 300)]).toEqual([who, teamId, true, true, true, true, true, true]);
          await clear();
        }
      }
      for (const who of [OWNER, PLATFORM, R.CLUB_ADMIN]) {
        const sent = await as(who)('post', I, { email: `${id()}@test.invalid`, role: who === R.CLUB_ADMIN ? 'HEAD_COACH' : 'CLUB_OWNER' });
        expect([who, sent.status]).toEqual([who, 201]);
        const at = `${I}/${sent.body.data.invitation.id}`;
        expect([(await as(who)('post', `${at}/resend`, {})).status, (await as(who)('delete', at, {})).status]).toEqual([200, 200]);
      }
      // The hierarchy stands: no peer, no president, and nobody of another club.
      const peer = await appointment(ONE, TEAM.a1), president = await appointment(U.CLUB_OWNER, null);
      await refused(R.CLUB_ADMIN, [['post', `${M}/${peer.id}/suspend`, {}], ['delete', `${M}/${president.id}`, {}], ['post', M, { userId: NEWCOMER, role: 'CLUB_ADMIN' }]]);
      await refused(B_ADMIN, [['post', `${M}/${peer.id}/suspend`, {}], ['post', M, { userId: NEWCOMER, role: 'SCOUT', teamId: TEAM.a1 }]]);
    });

    it('the screen is told which teams’ people somebody manages', async () => {
      const told = async (who: string) => { const e = (await as(who)('get', `${V1}/me/context`)).body.data.effectiveAccess; return [e.canManagePeople, e.managesPeopleOfTeams?.sort() ?? null]; };
      expect(await told(ONE)).toEqual([true, [TEAM.a1]]);
      expect(await told(ADMIN_OF_ONE)).toEqual([true, [TEAM.a1]]);
      expect(await told(EACH)).toEqual([true, [TEAM.a1, TEAM.a2].sort()]);
      for (const who of [R.CLUB_ADMIN, R.CLUB_OWNER, OWNER, PLATFORM]) expect(await told(who)).toEqual([true, null]);
      expect(await told(R.HEAD_COACH)).toEqual([false, []]);
    });
  });

  it('a register is kept by the technical staff and the physiotherapist, not by who keeps the accounts', async () => {
    const training = { trainingSessionId: REC.training, playerId: PLAYER.a1, mark: 'LATE' }, match = { matchId: REC.match, playerId: PLAYER.a1, mark: 'LATE' };
    const training2 = { trainingSessionId: REC.training2, playerId: PLAYER.a2, mark: 'LATE' }, match2 = { matchId: REC.match2, playerId: PLAYER.a2, mark: 'LATE' };
    const mark = async (who: string, t: Row, m: Row) => [(await as(who)('post', `${PO}/ops/attendance/training`, t)).status, (await as(who)('post', `${PO}/ops/attendance/match`, m)).status];
    const marks = () => system(async (tx) => [await tx.trainingAttendanceRecord.findMany({ orderBy: { id: 'asc' } }), await tx.matchAttendanceRecord.findMany({ orderBy: { id: 'asc' } })]);
    const before = await marks();
    // Finance, for the club or for one team, whatever the account says; and everybody else who never kept one.
    for (const who of [R.FINANCE_MANAGER, ACCOUNTS_OF_ONE, R.SCOUT, R.MEDICAL_STAFF, R.PARENT, R.PLAYER, EQUIPMENT, OUTSIDER, B_ADMIN]) expect([who, ...await mark(who, training, match)]).toEqual([who, 403, 403]);
    for (const account of ['COACH', 'CLUB_ADMIN'] as const) {
      await system((tx) => tx.user.update({ where: { id: U.FINANCE_MANAGER }, data: { role: account } }));
      require('../src/middleware/auth.middleware').forgetIdentity(U.FINANCE_MANAGER); // eslint-disable-line @typescript-eslint/no-var-requires
      expect(await mark(R.FINANCE_MANAGER, training, match)).toEqual([403, 403]);
    }
    expect(await marks()).toEqual(before);
    // Reading it, and the accounts, stay theirs.
    for (const p of [`${PO}/ops/attendance/training/${REC.training}`, `${PO}/ops/attendance/match/${REC.match}`, `${PO}/ops/payments`]) expect([p, (await as(R.FINANCE_MANAGER)('get', p)).status]).toEqual([p, 200]);

    // Who kept it still does. The analyst keeps the match's.
    for (const who of [R.CLUB_OWNER, R.CLUB_ADMIN, R.HEAD_COACH, R.PHYSIO, A_COACH, OWNER]) expect([who, ...await mark(who, training, match)]).toEqual([who, 201, 201]);
    expect(await mark(R.ANALYST, training, match)).toEqual([403, 201]);
    // Somebody who keeps the accounts and coaches team 1 keeps the registers of team 1.
    const BOTH_JOBS = id();
    await system(async (tx) => {
      await tx.user.create({ data: { id: BOTH_JOBS, clubId: A, role: 'COACH', email: `${BOTH_JOBS}@test.invalid`, passwordHash: 'unused', firstName: 'T', lastName: 'Both' } });
      await tx.membership.create({ data: { userId: BOTH_JOBS, clubId: A, role: R.FINANCE_MANAGER } });
      await tx.membership.create({ data: { userId: BOTH_JOBS, clubId: A, role: R.ASSISTANT_COACH, teamId: TEAM.a1 } });
    });
    expect([await mark(BOTH_JOBS, training, match), await mark(BOTH_JOBS, training2, match2)]).toEqual([[201, 201], [403, 403]]);
  });
});
