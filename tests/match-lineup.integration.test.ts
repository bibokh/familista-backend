/**
 * The lineup of a match — on real PostgreSQL, through the real application, with row-level security on.
 *
 *   · every formation the board offers is stored and read back by a colleague exactly as it was sent;
 *   · a lineup no team can field is refused, and what was stored before stays as it was;
 *   · a save made from a version that is no longer the stored one is refused, also when the two arrive together;
 *   · a caller who sends no version is served as before;
 *   · a lineup is read by the staff of that team and saved by those who manage it, and by nobody else.
 * Runs when PRODUCT_DESIGN_DB_DATABASE_URL names a server it may create roles and databases on.
 */
import fs from 'fs';
import path from 'path';
import vm from 'vm';
import { randomBytes, randomUUID } from 'crypto';
import { spawnSync } from 'child_process';
import request from 'supertest';
import type { Application } from 'express';
import { MembershipRole as R, PrismaClient } from '@prisma/client';

const ADMIN_URL = process.env.PRODUCT_DESIGN_DB_DATABASE_URL ?? '';
if (!ADMIN_URL && process.env.PRODUCT_DESIGN_DB_REQUIRED === '1') throw new Error('PRODUCT_DESIGN_DB_DATABASE_URL is required');
const suite = ADMIN_URL ? describe : describe.skip;

const tag = randomBytes(4).toString('hex');
const ROLE = `fam_mlu_${tag}`, DB_PASSWORD = `pw_${randomBytes(12).toString('hex')}`, DB = `fam_mlu_${tag}`;
const ROOT = path.join(__dirname, '..');
const V1 = '/api/v1';
type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
type Method = 'get' | 'put' | 'patch' | 'post';

function urlFor(database: string, user?: string, password?: string): string {
  const u = new URL(ADMIN_URL || 'postgresql://placeholder@localhost:5432/postgres');
  u.pathname = `/${database}`;
  if (user) { u.username = user; u.password = password ?? ''; }
  return u.toString();
}

/** The formations of the board, read from the page itself: a formation added there is asked for here. */
function boardFormations(): Record<string, Array<{ x: number; y: number; r: string }>> {
  const page = fs.readFileSync(path.join(ROOT, 'public/app.js'), 'utf8');
  const from = page.indexOf('\nfunction _ln('), start = page.indexOf('\nvar SQ_FORMATIONS = {'), end = page.indexOf('\n};', start);
  if (from < 0 || start < from || end < start) throw new Error('SQ_FORMATIONS is not where it was in public/app.js');
  const sandbox: Row = {};
  vm.runInNewContext(`${page.slice(from, end + 3)}\nout = JSON.stringify(SQ_FORMATIONS);`, sandbox);
  return JSON.parse(sandbox.out);
}
const FORMATIONS = boardFormations();

const id = () => randomUUID();
const A = id(), B = id();
const TEAM = { a1: id(), a2: id(), b1: id() };
const SQUAD = Array.from({ length: 14 }, id);
const CALLED_UP = id(), ELSEWHERE = id();

const ADMIN = id(), COACH = id(), ASSISTANT = id(), ANALYST = id(), SCOUT = id();
const PARENT = id(), TEAM_PARENT = id(), PLAYER = id(), TEAM_PLAYER = id(), EQUIPMENT = id();
const OTHER_COACH = id(), OTHER_CLUB = id(), COACH_WITH_CHILD = id(), FORMER_COACH = id();
const PASSWORD = `Test-${randomBytes(8).toString('hex')}!`;

/** Eleven of the first team in a formation, as the board sends them; `change` puts something else in a place. */
const eleven = (formation = '4-4-2', change: Record<number, Row> = {}): Row[] => FORMATIONS[formation].map((slot, i) => ({
  playerId: SQUAD[i], position: slot.r, x: slot.x, y: slot.y, isStarter: true, captainBand: i === 4, jerseyNumber: i + 1, ...change[i],
}));
const lineup = (formation = '4-4-2', more: Row = {}): Row => ({ side: 'HOME', formation, positions: eleven(formation), ...more });

suite('The lineup of a match on real PostgreSQL', () => {
  let admin: PrismaClient;
  let db: PrismaClient;
  let app: Application;
  let signToken: (kind: string, claims: Row, opts: Row) => string;

  const call = (token: string | null, method: Method, p: string, body?: Row) => {
    const r = request(app)[method](p);
    if (token) r.set('Authorization', `Bearer ${token}`);
    return body ? r.send(body) : r;
  };
  const tokenOf = (userId: string) => signToken('access', { sub: userId, role: 'CLUB_ADMIN', tv: 0 }, { expiresIn: '10m' });
  const at = (match: string) => `${V1}/matches/${match}/lineups`;
  const save = (who: string, match: string, body: Row) => call(tokenOf(who), 'put', at(match), body);
  const load = (who: string, match: string) => call(tokenOf(who), 'get', at(match));
  const system = (fn: (tx: any) => Promise<any>, timeout = 30_000): Promise<any> => db.$transaction(async (tx) => { // eslint-disable-line @typescript-eslint/no-explicit-any
    await tx.$executeRaw`SELECT set_config('familista.rls_mode', 'system', true)`;
    return fn(tx);
  }, { timeout });

  const newMatch = async (teamId = TEAM.a1, clubId = A): Promise<string> => {
    const match = id();
    await system((tx) => tx.match.create({ data: { id: match, clubId, teamId, homeTeam: 'A', awayTeam: 'Z', scheduledAt: new Date(), venue: 'Ground' } }));
    return match;
  };
  /** Everything a save writes: the rows, the match's own copy of the formation, and the entries of its log. */
  const stored = (match: string): Promise<Row> => system(async (tx) => ({
    rows: await tx.matchLineup.findMany({ where: { matchId: match } }),
    match: await tx.match.findUnique({ where: { id: match }, select: { formationHome: true, formationAway: true } }),
    log: await tx.matchAuditLog.count({ where: { matchId: match } }),
  }));
  /** Resolves once a statement in this database waits for a lock: the save under test has reached it. */
  const somebodyWaits = async (): Promise<void> => {
    for (let i = 0; i < 200; i++) {
      const [{ n }] = await admin.$queryRawUnsafe<Array<{ n: number }>>(`SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = '${DB}' AND wait_event_type = 'Lock'`);
      if (n > 0) return;
      await new Promise((r) => setTimeout(r, 25));
    }
    throw new Error('nothing waited for the row');
  };
  /** A save that starts while another transaction holds what it needs, and goes on once that one has committed. */
  const overtaken = async (first: (tx: any) => Promise<unknown>, second: () => request.Test): Promise<request.Response> => { // eslint-disable-line @typescript-eslint/no-explicit-any
    let answer: Promise<request.Response> | undefined;
    await system(async (tx) => {
      await first(tx);
      answer = Promise.resolve(second());
      await somebodyWaits();
    });
    return answer!;
  };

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
      await tx.club.createMany({ data: [{ id: A, name: 'Club A', city: 'X', country: 'Y' }, { id: B, name: 'Club B', city: 'X', country: 'Y' }] });
      await tx.team.create({ data: { id: TEAM.a1, clubId: A, name: 'First team' } });
      await tx.team.create({ data: { id: TEAM.a2, clubId: A, name: 'Under 17', kind: 'ACADEMY_U17' } });
      await tx.team.create({ data: { id: TEAM.b1, clubId: B, name: 'First team' } });
      // The account role disagrees with the membership on purpose: what somebody may do is the membership's to say.
      const person = async (userId: string, clubId: string, account: string, ...held: Array<[R, string | null, boolean?]>) => {
        await tx.user.create({ data: { id: userId, clubId, role: account, email: `${userId}@test.invalid`, passwordHash, firstName: 'T', lastName: account } });
        for (const [role, teamId, isActive = true] of held) await tx.membership.create({ data: { userId, clubId, role, teamId, isActive } });
      };
      await person(ADMIN, A, 'PLAYER', [R.CLUB_ADMIN, null]);
      await person(COACH, A, 'PLAYER', [R.HEAD_COACH, TEAM.a1]);
      await person(ASSISTANT, A, 'PLAYER', [R.ASSISTANT_COACH, TEAM.a1]);
      await person(ANALYST, A, 'PLAYER', [R.ANALYST, TEAM.a1]);
      await person(SCOUT, A, 'HEAD_COACH', [R.SCOUT, null]);
      await person(PARENT, A, 'HEAD_COACH', [R.PARENT, null]);
      await person(TEAM_PARENT, A, 'HEAD_COACH', [R.PARENT, TEAM.a1]);
      await person(PLAYER, A, 'HEAD_COACH', [R.PLAYER, null]);
      await person(TEAM_PLAYER, A, 'HEAD_COACH', [R.PLAYER, TEAM.a1]);
      await person(EQUIPMENT, A, 'HEAD_COACH', [R.DEVICE, TEAM.a1]);
      await person(OTHER_COACH, A, 'HEAD_COACH', [R.HEAD_COACH, TEAM.a2]);
      await person(COACH_WITH_CHILD, A, 'HEAD_COACH', [R.HEAD_COACH, TEAM.a2], [R.PARENT, TEAM.a1]);
      await person(FORMER_COACH, A, 'HEAD_COACH', [R.HEAD_COACH, TEAM.a1, false]);
      await person(OTHER_CLUB, B, 'CLUB_ADMIN', [R.CLUB_ADMIN, null]);
      const player = (pid: string, clubId: string, teamId: string, n: number) => tx.player.create({ data: {
        id: pid, clubId, teamId, firstName: 'P', lastName: `N${n}`, number: n, position: 'ST', nationality: 'DE', flag: 'de', dateOfBirth: new Date('2000-01-01'), height: 180, weight: 75,
      } });
      for (const [i, pid] of SQUAD.entries()) await player(pid, A, TEAM.a1, i + 1);
      await player(CALLED_UP, A, TEAM.a2, 30); await player(ELSEWHERE, B, TEAM.b1, 1);
    });
  }, 240_000);

  afterAll(async () => {
    await require('../src/config/database').prisma.$disconnect(); // eslint-disable-line @typescript-eslint/no-var-requires
    await db?.$disconnect();
    await admin?.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${DB}" WITH (FORCE)`);
    await admin?.$executeRawUnsafe(`DROP ROLE IF EXISTS "${ROLE}"`);
    await admin?.$disconnect();
  }, 60_000);

  // ── what the board offers ─────────────────────────────────────────────────

  describe('what the board offers', () => {
    const signIn = async (userId: string): Promise<string> => {
      const r = await call(null, 'post', `${V1}/auth/login`, { email: `${userId}@test.invalid`, password: PASSWORD });
      expect(r.status).toBe(200);
      return r.body.data.accessToken ?? r.body.data.tokens.accessToken;
    };

    it('stores every formation of the board, and a colleague who signs in reads it as it was sent', async () => {
      expect(Object.keys(FORMATIONS)).toEqual(expect.arrayContaining(['4-4-2', '4-2-3-1', '4-1-2-1-2']));
      expect(Object.keys(FORMATIONS).length).toBeGreaterThanOrEqual(21);
      const [coach, assistant, match] = [await signIn(COACH), await signIn(ASSISTANT), await newMatch()];
      const answers: Row = {}, wanted: Row = {};
      for (const formation of Object.keys(FORMATIONS)) {
        const sent = lineup(formation, { notes: `Plan for ${formation}` });
        const saved = await call(coach, 'put', at(match), sent);
        const read = await call(assistant, 'get', at(match));
        const { body: { data: [row, ...others] } } = read;
        answers[formation] = [saved.status, read.status, others, row?.formation, row?.notes, row?.positions, row?.updatedAt === saved.body.data?.updatedAt, (await stored(match)).match.formationHome];
        wanted[formation] = [201, 200, [], formation, sent.notes, sent.positions, true, formation];
      }
      expect(answers).toEqual(wanted);
    }, 120_000);

    it('refuses what is no formation, and stores nothing', async () => {
      const match = await newMatch();
      for (const formation of ['442', '4-4', '4-4-2x', '4-1-2-1-1-1', '10-0-0', '']) expect([formation, (await save(COACH, match, lineup('4-4-2', { formation }))).status]).toEqual([formation, 400]);
      expect(await stored(match)).toEqual({ rows: [], match: { formationHome: null, formationAway: null }, log: 0 });
    });

    it('keeps the match itself editable, and takes the snapshot, in a formation of five lines', async () => {
      const match = await newMatch();
      expect((await save(COACH, match, lineup('4-1-2-1-2'))).status).toBe(201);
      // The edit form of a match sends back the formation it was given.
      const edited = await call(tokenOf(COACH), 'patch', `${V1}/matches/${match}`, { venue: 'New ground', formationHome: '4-1-2-1-2', formationAway: '4-1-2-1-2' });
      expect([edited.status, edited.body.data?.venue, edited.body.data?.formationHome]).toEqual([200, 'New ground', '4-1-2-1-2']);
      const snapshot = await call(tokenOf(COACH), 'post', `${V1}/matches/${match}/tactical`, { takenAtMin: 10, formation: '4-1-2-1-2', positions: [] });
      expect([snapshot.status, snapshot.body.data?.formation]).toEqual([201, '4-1-2-1-2']);
    });
  });

  // ── what no team can field ────────────────────────────────────────────────

  describe('what no team can field', () => {
    const twelfth = { playerId: SQUAD[11], position: 'ST', x: 50, y: 30, isStarter: true };
    const REFUSED: Array<[string, () => Row[], number[]]> = [
      ['twelve starters', () => [...eleven(), twelfth], [400]],
      ['the same player twice', () => eleven('4-4-2', { 10: { playerId: SQUAD[0] } }), [400]],
      ['the same player on the pitch and off it', () => [...eleven(), { playerId: SQUAD[0], isStarter: false }], [400]],
      ['two captains', () => eleven('4-4-2', { 7: { captainBand: true } }), [400]],
      ['a captain on the pitch and one off it', () => [...eleven(), { ...twelfth, isStarter: false, captainBand: true }], [400]],
      ['another club’s player', () => eleven('4-4-2', { 10: { playerId: ELSEWHERE } }), [403, 404]],
      ['a player who does not exist', () => eleven('4-4-2', { 10: { playerId: id() } }), [404]],
    ];

    it.each(REFUSED)('%s: refused, with a lineup stored and without one', async (_name, positions, statuses) => {
      const match = await newMatch();
      const first = await save(COACH, match, lineup('4-3-3', { positions: positions() }));
      expect(statuses).toContain(first.status);
      expect(await stored(match)).toEqual({ rows: [], match: { formationHome: null, formationAway: null }, log: 0 });

      expect((await save(COACH, match, lineup('4-4-2', { notes: 'Kept' }))).status).toBe(201);
      const before = await stored(match);
      const [{ updatedAt }] = before.rows;
      for (const version of [{}, { expectedUpdatedAt: updatedAt.toISOString() }]) {
        expect(statuses).toContain((await save(COACH, match, lineup('4-3-3', { positions: positions(), notes: 'Lost', ...version }))).status);
      }
      expect(await stored(match)).toEqual(before);
    });

    it('beside them: eleven with one captain, with none, with a player called up from another team, and with a bench', async () => {
      const match = await newMatch();
      const bench = SQUAD.slice(11).map((playerId) => ({ playerId, isStarter: false }));
      for (const positions of [eleven(), eleven('4-4-2', { 4: { captainBand: false } }), eleven('4-4-2', { 10: { playerId: CALLED_UP } }), [...eleven(), ...bench], eleven().slice(0, 7)]) {
        expect((await save(COACH, match, lineup('4-4-2', { positions }))).status).toBe(201);
        expect((await stored(match)).rows[0].positions).toEqual(positions);
      }
    });

    it('an opponent’s side is still free text', async () => {
      const match = await newMatch();
      const positions = Array.from({ length: 13 }, (_, i) => ({ name: `Opponent ${i + 1}`, isStarter: true }));
      expect((await save(COACH, match, { side: 'AWAY', formation: '4-3-3', positions })).status).toBe(201);
      expect((await stored(match)).rows).toEqual([expect.objectContaining({ side: 'AWAY', positions })]);
    });
  });

  // ── two people, one lineup ────────────────────────────────────────────────

  describe('two people, one lineup', () => {
    const shown = async (who: string, match: string): Promise<string> => (await load(who, match)).body.data[0].updatedAt;

    it('a save from a version that is no longer the stored one is refused and changes nothing', async () => {
      const match = await newMatch();
      const first = await save(COACH, match, lineup('4-4-2', { expectedUpdatedAt: null }));
      expect(first.status).toBe(201);
      const seen = await shown(ASSISTANT, match);
      expect(seen).toBe(first.body.data.updatedAt);

      // The colleague who read it saves from what he read. That is now the stored version.
      const second = await save(ASSISTANT, match, lineup('4-3-3', { expectedUpdatedAt: seen }));
      expect([second.status, second.body.data.formation]).toEqual([201, '4-3-3']);
      const before = await stored(match);

      for (const expectedUpdatedAt of [first.body.data.updatedAt, null, '2020-01-01T00:00:00.000Z', new Date(Date.parse(second.body.data.updatedAt) + 1).toISOString(), new Date(Date.parse(second.body.data.updatedAt) - 1).toISOString()]) {
        const stale = await save(COACH, match, lineup('3-5-2', { expectedUpdatedAt, notes: 'Lost' }));
        expect([expectedUpdatedAt, stale.status, stale.body.success, stale.body.data]).toEqual([expectedUpdatedAt, 409, false, undefined]);
      }
      expect(await stored(match)).toEqual(before);

      // Having read it again, he may save.
      expect((await save(COACH, match, lineup('3-5-2', { expectedUpdatedAt: await shown(COACH, match) }))).status).toBe(201);
    });

    it('a version of a lineup that is not there is refused, and what is no version is a bad request', async () => {
      const match = await newMatch();
      expect((await save(COACH, match, lineup('4-4-2', { expectedUpdatedAt: new Date().toISOString() }))).status).toBe(409);
      for (const expectedUpdatedAt of ['', 'yesterday', '2026-01-01', 1767225600000, true, {}]) expect([expectedUpdatedAt, (await save(COACH, match, lineup('4-4-2', { expectedUpdatedAt }))).status]).toEqual([expectedUpdatedAt, 400]);
      expect(await stored(match)).toEqual({ rows: [], match: { formationHome: null, formationAway: null }, log: 0 });
    });

    it('the version is the lineup’s of that side: the other side does not make it stale', async () => {
      const match = await newMatch();
      const home = await save(COACH, match, lineup('4-4-2', { expectedUpdatedAt: null }));
      const away = { side: 'AWAY', formation: '4-3-3', positions: [{ name: 'Opponent', isStarter: true }], expectedUpdatedAt: null };
      expect((await save(COACH, match, away)).status).toBe(201);
      expect((await save(COACH, match, lineup('3-5-2', { expectedUpdatedAt: home.body.data.updatedAt }))).status).toBe(201);
    });

    it('two first saves at once leave one lineup: the winner’s, and the other is told', async () => {
      for (let round = 0; round < 8; round++) {
        const match = await newMatch();
        const answers = await Promise.all([save(COACH, match, lineup('4-4-2', { expectedUpdatedAt: null })), save(ASSISTANT, match, lineup('4-3-3', { expectedUpdatedAt: null }))]);
        expect(answers.map((a) => a.status).sort()).toEqual([201, 409]);
        const { rows, log } = await stored(match), winner = answers.find((a) => a.status === 201)!.body.data;
        expect([rows.length, rows[0].formation, rows[0].updatedAt.toISOString(), log]).toEqual([1, winner.formation, winner.updatedAt, 1]);
      }
    });

    it('two first saves at once that send no version are both served, and leave one lineup', async () => {
      for (let round = 0; round < 8; round++) {
        const match = await newMatch();
        const answers = await Promise.all([save(COACH, match, lineup('4-4-2')), save(ASSISTANT, match, lineup('4-3-3'))]);
        expect(answers.map((a) => a.status)).toEqual([201, 201]);
        const { rows, match: { formationHome }, log } = await stored(match);
        expect([rows.length, formationHome, log]).toEqual([1, rows[0].formation, 2]);
      }
    });

    it('many saves from the same version at once: one is stored, the others are told', async () => {
      const match = await newMatch();
      let version = (await save(COACH, match, lineup())).body.data.updatedAt;
      for (let round = 0; round < 5; round++) {
        const formations = ['4-3-3', '3-5-2', '5-3-2', '4-5-1'];
        const answers = await Promise.all(formations.map((f, i) => save(i % 2 ? ASSISTANT : COACH, match, lineup(f, { expectedUpdatedAt: version }))));
        expect(answers.map((a) => a.status).sort()).toEqual([201, 409, 409, 409]);
        const winner = answers.find((a) => a.status === 201)!.body.data, { rows } = await stored(match);
        expect([rows.length, rows[0].formation, rows[0].updatedAt.toISOString()]).toEqual([1, winner.formation, winner.updatedAt]);
        version = winner.updatedAt;
      }
    });

    // The order is forced here, not left to chance: the save reads, then waits for a row another transaction is writing.
    it('a save overtaken between its reading and its writing is refused, not stored over the other', async () => {
      const match = await newMatch();
      const { updatedAt: expectedUpdatedAt } = (await save(COACH, match, lineup())).body.data;
      const { log } = await stored(match);
      const other = { formation: '5-4-1', notes: 'The other’s', updatedAt: new Date(Date.parse(expectedUpdatedAt) + 5) };
      const answer = await overtaken((tx) => tx.matchLineup.updateMany({ where: { matchId: match }, data: other }), () => save(ASSISTANT, match, lineup('4-3-3', { expectedUpdatedAt })));
      expect(answer.status).toBe(409);
      const after = await stored(match);
      expect([after.rows, after.match.formationHome, after.log]).toEqual([[expect.objectContaining(other)], '4-4-2', log]);
    });

    it('a first save overtaken by another is refused when it saw none, and served when it sent no version', async () => {
      for (const [version, status, formation] of [[{ expectedUpdatedAt: null }, 409, '5-4-1'], [{}, 201, '4-3-3']] as const) {
        const match = await newMatch();
        const answer = await overtaken((tx) => tx.matchLineup.create({ data: { matchId: match, side: 'HOME', formation: '5-4-1', positions: eleven('5-4-1') } }), () => save(ASSISTANT, match, lineup('4-3-3', version)));
        const { rows } = await stored(match);
        expect([answer.status, rows.map((r: Row) => r.formation)]).toEqual([status, [formation]]);
      }
    });

    it('no version is given twice, also when the clock stands behind the stored one', async () => {
      const match = await newMatch();
      await save(COACH, match, lineup());
      const ahead = new Date(Date.now() + 3_600_000);
      await system((tx) => tx.matchLineup.updateMany({ where: { matchId: match }, data: { updatedAt: ahead } }));
      const versions = [ahead.toISOString()];
      for (let i = 0; i < 3; i++) {
        const r = await save(COACH, match, lineup('4-4-2', i % 2 ? {} : { expectedUpdatedAt: versions[i] }));
        expect(r.status).toBe(201);
        versions.push(r.body.data.updatedAt);
      }
      expect(versions).toEqual([...new Set(versions)].sort());
    });

    it('a save that sends no version is served as before: it replaces what is there and keeps what it does not name', async () => {
      const match = await newMatch();
      const first = await save(COACH, match, lineup('4-4-2', { notes: 'Press high' }));
      const second = await save(ASSISTANT, match, { side: 'HOME', positions: eleven('4-3-3') });
      expect([first.status, second.status, second.body.message]).toEqual([201, 201, 'Lineup saved']);
      expect(Object.keys(second.body.data).sort()).toEqual(['createdAt', 'formation', 'id', 'matchId', 'notes', 'positions', 'side', 'updatedAt']);
      expect(second.body.data).toMatchObject({ id: first.body.data.id, createdAt: first.body.data.createdAt, formation: '4-4-2', notes: 'Press high', positions: eleven('4-3-3') });
      expect((await stored(match)).log).toBe(2);
    });
  });

  // ── whose it is ───────────────────────────────────────────────────────────

  describe('whose it is', () => {
    it('is read by the staff of the team and saved by those who manage it, and by nobody else', async () => {
      const match = await newMatch();
      expect((await save(COACH, match, lineup('4-4-2', { notes: 'Staff only' }))).status).toBe(201);
      const { updatedAt } = (await stored(match)).rows[0];
      const asks = async (token: string | null): Promise<Array<number | boolean>> => {
        const read = await call(token, 'get', at(match));
        const before = await stored(match);
        const write = await call(token, 'put', at(match), lineup('4-3-3', { expectedUpdatedAt: before.rows[0].updatedAt.toISOString() }));
        const after = await stored(match);
        // Whether anything of the lineup was told, and whether anything of it was changed.
        return [read.status, read.text.includes('Staff only') || read.text.includes(SQUAD[0]), write.status, JSON.stringify(after) !== JSON.stringify(before)];
      };
      const NOTHING = [403, false, 403, false], READS = [200, true, 403, false], BOTH = [200, true, 201, true];
      const people: Record<string, [string, Array<number | boolean>]> = {
        'a parent': [PARENT, NOTHING], 'a parent of the team': [TEAM_PARENT, NOTHING],
        'a player': [PLAYER, NOTHING], 'a player of the team': [TEAM_PLAYER, NOTHING], 'the team’s equipment': [EQUIPMENT, NOTHING],
        'the coach of another team': [OTHER_COACH, NOTHING], 'the coach of another team with a child in this one': [COACH_WITH_CHILD, NOTHING],
        'a coach whose appointment ended': [FORMER_COACH, NOTHING], 'another club': [OTHER_CLUB, NOTHING],
        'the team’s analyst': [ANALYST, READS], 'the club’s scout': [SCOUT, READS],
        'the head coach': [COACH, BOTH], 'the assistant coach': [ASSISTANT, BOTH], 'the club’s administrator': [ADMIN, BOTH],
      };
      const got: Row = { nobody: await asks(null), 'a token that is none': await asks('not.a.token') };
      for (const [who, [userId]] of Object.entries(people)) got[who] = await asks(tokenOf(userId));
      expect(got).toEqual({ nobody: [401, false, 401, false], 'a token that is none': [401, false, 401, false], ...Object.fromEntries(Object.entries(people).map(([who, [, wanted]]) => [who, wanted])) });
      expect((await stored(match)).rows[0].updatedAt.getTime()).toBeGreaterThan(updatedAt.getTime());
    });

    it('those refused are at home elsewhere: the other coach with his own team, the other club with its own match', async () => {
      const [own, theirs] = [await newMatch(TEAM.a2), await newMatch(TEAM.b1, B)];
      const one = (playerId: string) => ({ side: 'HOME', formation: '4-4-2', positions: [{ playerId, isStarter: true }], expectedUpdatedAt: null });
      expect([(await save(OTHER_COACH, own, one(CALLED_UP))).status, (await load(OTHER_COACH, own)).status]).toEqual([201, 200]);
      expect([(await save(OTHER_CLUB, theirs, one(ELSEWHERE))).status, (await load(OTHER_CLUB, theirs)).status]).toEqual([201, 200]);
      expect([(await save(COACH, theirs, one(ELSEWHERE))).status, (await load(COACH, theirs)).status]).toEqual([403, 403]);
    });

    it('a match that does not exist is not found', async () => {
      expect([(await load(COACH, id())).status, (await save(COACH, id(), lineup())).status]).toEqual([404, 404]);
    });
  });
});
