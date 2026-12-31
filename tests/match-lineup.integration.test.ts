/**
 * The lineup of a match — on real PostgreSQL, through the real application, with row-level security on.
 *
 *   · every formation the board offers is stored and read back by a colleague exactly as it was sent;
 *   · a lineup no team can field is refused, and what was stored before stays as it was;
 *   · a save made from a version that is no longer the stored one is refused, also when the two arrive together;
 *   · a caller who sends no version is served as before, however many save at the same moment;
 *   · a lineup is read by the staff of that team and saved by those who manage it, and by nobody else;
 *   · on every route and stream that answers with a match, a side's lineup is its own staff's until kick-off; from then
 *     on whoever may open the match sees both sides' positions and formation, and the notes stay with the staff, those
 *     on the opponent among them;
 *   · a text or a version that cannot be stored is a bad request, and nothing of what came with it is written down;
 *   · the formation taken for a team's own is that of the side it plays on, and advice made from a match stays with the
 *     staff of the team it was made for.
 * Runs when PRODUCT_DESIGN_DB_DATABASE_URL names a server it may create roles and databases on.
 */
import fs from 'fs';
import path from 'path';
import vm from 'vm';
import http from 'http';
import type { AddressInfo } from 'net';
import { Writable } from 'stream';
import { randomBytes, randomUUID } from 'crypto';
import { spawnSync } from 'child_process';
import request from 'supertest';
import WebSocket from 'ws';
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
type Method = 'get' | 'put' | 'patch' | 'post' | 'delete';

function urlFor(database: string, user?: string, password?: string): string {
  const u = new URL(ADMIN_URL || 'postgresql://placeholder@localhost:5432/postgres');
  u.pathname = `/${database}`;
  if (user) { u.username = user; u.password = password ?? ''; }
  return u.toString();
}

/** The formations of the first team's board, read from the page itself: a formation added there is asked for here. */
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
const THEIR_COACH = id(), THEIR_PARENT = id(), PLATFORM = id(), LEAGUE = id();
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

  const newMatch = async (teamId: string = TEAM.a1, clubId: string = A): Promise<string> => {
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
  /** Resolves once so many statements in this database wait for a lock: the saves under test have reached it. */
  const somebodyWaits = async (many = 1): Promise<void> => {
    for (let i = 0; i < 200; i++) {
      const [{ n }] = await admin.$queryRawUnsafe<Array<{ n: number }>>(`SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = '${DB}' AND wait_event_type = 'Lock'`);
      if (n >= many) return;
      await new Promise((r) => setTimeout(r, 25));
    }
    throw new Error('nothing waited for the row');
  };
  /** A save, or many, that start while another transaction holds what they need, and go on once that one has committed. */
  const overtaken = async <T>(first: (tx: any) => Promise<unknown>, second: () => PromiseLike<T>, many = 1): Promise<T> => { // eslint-disable-line @typescript-eslint/no-explicit-any
    let answer: Promise<T> | undefined;
    await system(async (tx) => {
      await first(tx);
      answer = Promise.resolve(second());
      await somebodyWaits(many);
    });
    return answer!;
  };

  beforeAll(async () => {
    admin = new PrismaClient({ datasources: { db: { url: ADMIN_URL } } });
    await admin.$executeRawUnsafe(`CREATE ROLE "${ROLE}" LOGIN NOSUPERUSER NOBYPASSRLS CREATEDB PASSWORD '${DB_PASSWORD}'`);
    // Not the time zone of the server that runs this: a time is stored as it was, whatever zone the database speaks in.
    await admin.$executeRawUnsafe(`ALTER ROLE "${ROLE}" SET timezone TO 'Asia/Tokyo'`);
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
    const { LEAGUE_CODE } = require('../src/competition/familista-league.bootstrap');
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
      await person(THEIR_COACH, B, 'PLAYER', [R.HEAD_COACH, TEAM.b1]);
      await person(THEIR_PARENT, B, 'HEAD_COACH', [R.PARENT, TEAM.b1]);
      await person(PLATFORM, A, 'SUPER_ADMIN');
      const player = (pid: string, clubId: string, teamId: string, n: number) => tx.player.create({ data: {
        id: pid, clubId, teamId, firstName: 'P', lastName: `N${n}`, number: n, position: 'ST', nationality: 'DE', flag: 'de', dateOfBirth: new Date('2000-01-01'), height: 180, weight: 75,
      } });
      for (const [i, pid] of SQUAD.entries()) await player(pid, A, TEAM.a1, i + 1);
      await player(CALLED_UP, A, TEAM.a2, 30); await player(ELSEWHERE, B, TEAM.b1, 1);
      await tx.competition.create({ data: { id: LEAGUE, clubId: null, code: LEAGUE_CODE, name: 'League', season: '2026/27' } });
      for (const [teamId, clubId] of [[TEAM.a1, A], [TEAM.a2, A], [TEAM.b1, B]]) await tx.competitionTeam.create({ data: { competitionId: LEAGUE, teamId, clubId } });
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

  // ── a crowd ───────────────────────────────────────────────────────────────

  describe('any number of saves that name no version', () => {
    const CROWD = 40, HELD = 20; // so many save at once; the other transaction lets go once so many of them wait for it
    const numbered = (n: number): Row => {
      const formation = Object.keys(FORMATIONS)[n % Object.keys(FORMATIONS).length];
      return lineup(formation, { notes: `by ${n}`, positions: eleven(formation, { 0: { x: n } }) });
    };
    const crowd = (match: string, more: (n: number) => Row = () => ({})) => () => Promise.all(Array.from({ length: CROWD }, (_, n) => save(n % 2 ? ASSISTANT : COACH, match, { ...numbered(n), ...more(n) })));
    const statuses = (answers: request.Response[]): Row => answers.reduce((c: Row, a) => ({ ...c, [a.status]: (c[a.status] ?? 0) + 1 }), {});
    const versionOf = (a: request.Response): string => a.body.data.updatedAt;
    const holding = { lineup: (match: string) => (tx: any) => tx.$executeRaw`SELECT 1 FROM "MatchLineup" WHERE "matchId" = ${match} FOR UPDATE`, match: (match: string) => (tx: any) => tx.$executeRaw`SELECT 1 FROM "Match" WHERE "id" = ${match} FOR UPDATE` }; // eslint-disable-line @typescript-eslint/no-explicit-any

    it.each([
      ['over a stored lineup, crossing each other', true, true], ['over a stored lineup, as they come', true, false],
      ['as the first ones, crossing each other', false, true], ['as the first ones, as they come', false, false],
    ])('forty at the same moment %s: all are served, and the last one is what is stored', async (_how, stands, crossing) => {
      const match = await newMatch();
      // The stored version stands ahead of the clock, as after a save from a server whose clock runs fast.
      const ahead = new Date(Date.now() + (stands && crossing ? 3_600_000 : 0));
      if (stands) {
        expect((await save(COACH, match, lineup())).status).toBe(201);
        await system((tx) => tx.matchLineup.updateMany({ where: { matchId: match }, data: { updatedAt: ahead } }));
      }
      const answers = crossing ? await overtaken(stands ? holding.lineup(match) : holding.match(match), crowd(match), HELD) : await crowd(match)();
      expect(statuses(answers)).toEqual({ 201: CROWD });
      expect(answers.map((a) => a.body.data)).toEqual(answers.map((_, n) => expect.objectContaining(numbered(n))));

      const { rows, match: { formationHome }, log } = await stored(match);
      const [row] = rows, last = answers.find((a) => versionOf(a) === row.updatedAt.toISOString())!;
      expect([rows.length, last.body.data.notes, formationHome, log]).toEqual([1, row.notes, row.formation, CROWD + (stands ? 1 : 0)]);
      expect(row).toMatchObject(numbered(Number(row.notes.slice(3))));

      // Each got a version of its own, later than the one it wrote over, and only the last of them opens the door again.
      const versions = answers.map(versionOf).sort();
      expect([new Set(versions).size, versions[CROWD - 1]]).toEqual([CROWD, versionOf(last)]);
      if (stands) expect(Date.parse(versions[0])).toBeGreaterThan(ahead.getTime());
      for (const expectedUpdatedAt of [versions[0], versions[CROWD - 2]]) expect((await save(COACH, match, lineup('4-4-2', { expectedUpdatedAt }))).status).toBe(409);
      expect((await save(COACH, match, lineup('4-4-2', { expectedUpdatedAt: versionOf(last) }))).status).toBe(201);
    }, 60_000);

    it('beside them, those who name the stored version: one at most is served, and only when nobody was before it', async () => {
      for (let round = 0; round < 3; round++) {
        const match = await newMatch();
        const expectedUpdatedAt = versionOf(await save(COACH, match, lineup()));
        const answers = await overtaken(holding.lineup(match), crowd(match, (n) => (n % 4 ? {} : { expectedUpdatedAt })), HELD);
        const [free, naming] = [answers.filter((_, n) => n % 4), answers.filter((_, n) => n % 4 === 0)];
        expect(statuses(free)).toEqual({ 201: free.length });
        expect(naming.filter((a) => ![201, 409].includes(a.status))).toEqual([]);
        const served = naming.filter((a) => a.status === 201), versions = answers.filter((a) => a.status === 201).map(versionOf).sort();
        expect(served.map(versionOf)).toEqual(served.length ? [versions[0]] : []);
        expect((await stored(match)).rows.map((r: Row) => r.updatedAt.toISOString())).toEqual([versions[versions.length - 1]]);
      }
    }, 60_000);

    it('what such a save does not name stays as the one before it left it, and the version is the time it was saved', async () => {
      const match = await newMatch();
      const from = Date.now() - 2000;
      const first = await save(COACH, match, { side: 'HOME', positions: eleven() });
      expect(first.body.data).toMatchObject({ formation: null, notes: null });
      await save(COACH, match, lineup('4-3-3', { notes: 'Press high' }));
      const second = await save(COACH, match, { side: 'HOME', notes: '', positions: eleven() });
      expect(second.body.data).toMatchObject({ id: first.body.data.id, createdAt: first.body.data.createdAt, formation: '4-3-3', notes: '' });
      for (const time of [first.body.data.createdAt, versionOf(first), versionOf(second)]) expect([time, Date.parse(time) > from && Date.parse(time) < Date.now() + 2000]).toEqual([time, true]);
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

  // ── who reads it, wherever a match is answered ────────────────────────────

  describe('until kick-off it is the staff’s, wherever a match is answered', () => {
    /** What can be told of a match: of each side its positions, formation and notes, the same of the staff's snapshot, and their notes on the opponent. */
    const MARKS: Record<string, string> = {
      P: '12.3456', F: '4-1-2-1-2', N: 'Home notes', p: '34.5678', f: '3-1-4-2', n: 'Away notes', S: '56.789', T: '5-2-1-2', U: 'Snapshot notes', O: 'Notes on them',
    };
    const told = (text: string): string => Object.keys(MARKS).filter((k) => text.includes(MARKS[k])).join('');
    const REFUSED = 'refused';
    interface Prepared { match: string; fixture: string }

    /**
     * A match of the first team at home, prepared by both sides: its own staff saved a lineup and a snapshot, and the other
     * team has a lineup of its own players on the other side.
     */
    const prepared = async (away: string = TEAM.b1): Promise<Prepared> => {
      const [match, fixture] = [await newMatch(), id()];
      await system((tx) => tx.fixture.create({ data: { id: fixture, competitionId: LEAGUE, homeTeamId: TEAM.a1, awayTeamId: away, scheduledAt: new Date(), matchId: match } }));
      expect((await save(COACH, match, lineup(MARKS.F, { notes: MARKS.N, positions: eleven(MARKS.F, { 0: { x: Number(MARKS.P) } }) }))).status).toBe(201);
      const at56 = { playerId: SQUAD[0], side: 'HOME', x: Number(MARKS.S), y: 20 };
      await system(async (tx) => {
        await tx.matchLineup.create({ data: { matchId: match, side: 'AWAY', formation: MARKS.f, notes: MARKS.n, positions: [away === TEAM.b1 ? ELSEWHERE : CALLED_UP].map((playerId) => ({ playerId, x: Number(MARKS.p), y: 20, isStarter: true })) } });
        await tx.match.update({ where: { id: match }, data: { formationAway: MARKS.f } });
        await tx.matchTacticalSnapshot.create({ data: { matchId: match, takenAtMin: 0, formation: MARKS.T, notes: MARKS.U, positions: [at56] } });
        await tx.digitalTwinFrame.create({ data: { clubId: A, matchId: match, takenAtMs: BigInt(Date.now()), state: { players: [at56], phase: { formation: MARKS.T, notes: MARKS.U } } } });
        await tx.aIRecommendation.create({ data: { clubId: A, matchId: match, agent: 'TACTICAL', kind: 'TACTICAL_ADJUSTMENT', title: 'Brief', content: { formation: MARKS.F } } });
      });
      const noted = await call(tokenOf(COACH), 'patch', `${V1}/matches/${match}`, { opponentNotes: MARKS.O });
      expect([noted.status, told(noted.text)]).toEqual([200, 'FO']);
      return { match, fixture };
    };
    const put = (match: string, status: string) => system((tx) => tx.match.update({ where: { id: match }, data: { status } }));

    /** Of each route: what the team's staff are told before kick-off and after it, and what others who may open it are told after; null where it is the staff's alone. */
    const MATCHES: Record<string, [string, string, string | null]> = {
      '/:id': ['PFNSTUO', 'PFNpfSTUO', 'PFpfST'],
      '/:id/lineups': ['PFN', 'PFNpf', null],
      '/:id/tactical': ['STU', 'STU', 'ST'],
      '/:id/ai-features': ['PFNSTUO', 'PFNpfSTUO', 'PFpfST'],
      '/:id/live-intelligence': ['PF', 'PFpf', 'PFpf'],
      '/:id/tactical-state': ['STU', 'STU', 'ST'],
      '/:id/brain': ['STU', 'STU', 'ST'],
      '/:id/replay': ['STU', 'STU', 'ST'],
      '/:id/audit': ['FO', 'FfO', null],
      '/:id/recommendations': ['F', 'F', null],
      // These answer with what is measured or noted during a match, and with no lineup.
      '/:id/timeline': ['', '', ''], '/:id/fusion': ['', '', ''], '/:id/annotations': ['', '', ''], '/:id/alerts': ['', '', null], '/:id/reports': ['', '', null],
    };
    const league = (p: Prepared) => `${V1}/familista-league/fixtures/${p.fixture}/match`;
    const centre = (p: Prepared) => `${V1}/match-center/fixtures/${p.fixture}`;
    const list = async (who: string, p: Prepared): Promise<string> => {
      const r = await call(tokenOf(who), 'get', `${V1}/matches?limit=100`);
      expect(r.status).toBe(200);
      const row = r.body.data.find((m: Row) => m.id === p.match);
      return row ? told(JSON.stringify(row)) : REFUSED;
    };
    const ask = async (who: string, url: string): Promise<string> => {
      const r = await call(tokenOf(who), 'get', url);
      expect([url, [200, 403].includes(r.status)]).toEqual([url, true]);
      return r.status === 200 ? told(r.text) : REFUSED;
    };
    /** What this person is told of a match on every route, by route. */
    const everywhere = async (who: string, p: Prepared): Promise<Row> => {
      const out: Row = {};
      for (const route of Object.keys(MATCHES)) out[route] = await ask(who, `${V1}/matches${route.replace(':id', p.match)}`);
      return { ...out, list: await list(who, p), tactics: await ask(who, `${V1}/tactical-ai/matches/${p.match}`), league: await ask(who, league(p)), centre: await ask(who, centre(p)) };
    };
    const column = (i: 0 | 1 | 2, more: Row): Row => ({ ...Object.fromEntries(Object.entries(MATCHES).map(([route, of]) => [route, of[i] ?? REFUSED])), ...more });
    /** The record of who changed what is for those who answer for the team. */
    const audit = (who: string, told: string): Row => (who === ASSISTANT ? { '/:id/audit': REFUSED } : { '/:id/audit': told });
    /** Those who may open a match of the team and are not of its staff. */
    const OTHERS = { 'a parent of the team': TEAM_PARENT, 'a player of the team': TEAM_PLAYER, 'the team’s equipment': EQUIPMENT, 'the coach of another team with a child in this one': COACH_WITH_CHILD };
    const STAFF = { 'the head coach': COACH, 'the assistant coach': ASSISTANT, 'the club’s administrator': ADMIN };

    it('every route that reads one match is asked here', () => {
      const routes = fs.readFileSync(path.join(ROOT, 'src/routes/match.routes.ts'), 'utf8');
      const reading = [...routes.matchAll(/router\.get\('(\/:id[^']*)'/g)].map((m) => m[1]);
      expect(reading.sort()).toEqual([...Object.keys(MATCHES), '/:id/live'].sort());
    });

    it('before kick-off: the staff of the team see their own side everywhere, and nobody else sees anything of it', async () => {
      const p = await prepared();
      const got: Row = {}, wanted: Row = {};
      for (const [name, who] of Object.entries(STAFF)) { got[name] = await everywhere(who, p); wanted[name] = column(0, { ...audit(who, 'FO'), list: 'FO', tactics: 'F', league: 'PF', centre: 'PF' }); }
      for (const [name, who] of Object.entries(OTHERS)) {
        got[name] = await everywhere(who, p);
        wanted[name] = { ...Object.fromEntries(Object.entries(MATCHES).map(([route, of]) => [route, of[2] === null ? REFUSED : ''])), list: '', tactics: '', league: '', centre: '' };
      }
      expect(got).toEqual(wanted);
    }, 60_000);

    it('from kick-off on: whoever may open the match sees both sides’ positions and formation, and the notes stay with the staff', async () => {
      const p = await prepared();
      const started = await call(tokenOf(COACH), 'post', `${V1}/matches/${p.match}/live/start`, {});
      expect([started.status, told(started.text)]).toEqual([200, 'FfO']);
      const got: Row = {}, wanted: Row = {};
      for (const [name, who] of Object.entries(STAFF)) { got[name] = await everywhere(who, p); wanted[name] = column(1, { ...audit(who, 'FfO'), list: 'FfO', tactics: 'F', league: 'PFpf', centre: 'PFpf' }); }
      for (const [name, who] of Object.entries(OTHERS)) { got[name] = await everywhere(who, p); wanted[name] = column(2, { list: 'Ff', tactics: 'F', league: 'PFpf', centre: 'PFpf' }); }
      expect(got).toEqual(wanted);
    }, 60_000);

    it('the League and the Match Centre show the two clubs each its own side before kick-off, and everybody both after it', async () => {
      const p = await prepared();
      const people = { 'their coach': THEIR_COACH, 'their administrator': OTHER_CLUB, 'their parent': THEIR_PARENT, 'our coach': COACH, 'our parent': TEAM_PARENT, 'our coach of another team': OTHER_COACH };
      const both = async (): Promise<Row> => {
        const out: Row = {};
        for (const [name, who] of Object.entries(people)) out[name] = [await ask(who, league(p)), await ask(who, centre(p))];
        return out;
      };
      expect(await both()).toEqual({ 'their coach': ['pf', 'pf'], 'their administrator': ['pf', 'pf'], 'their parent': ['', ''], 'our coach': ['PF', 'PF'], 'our parent': ['', ''], 'our coach of another team': ['', REFUSED] });
      await put(p.match, 'LIVE');
      expect(await both()).toEqual({ ...Object.fromEntries(Object.keys(people).map((name) => [name, ['PFpf', 'PFpf']])), 'our coach of another team': ['PFpf', REFUSED] });
    });

    it('an opponent of the same club is an opponent too, and who runs the club is of both staffs', async () => {
      const p = await prepared(TEAM.a2);
      const both = async (): Promise<Row> => ({
        home: [await ask(COACH, league(p)), await ask(COACH, centre(p)), await ask(COACH, `${V1}/matches/${p.match}`)],
        away: [await ask(OTHER_COACH, league(p)), await ask(OTHER_COACH, centre(p)), await ask(OTHER_COACH, `${V1}/matches/${p.match}`)],
        club: [await ask(ADMIN, league(p)), await ask(ADMIN, centre(p)), await ask(ADMIN, `${V1}/matches/${p.match}`)],
      });
      expect(await both()).toEqual({ home: ['PF', 'PF', 'PFNSTUO'], away: ['pf', 'pf', REFUSED], club: ['PFpf', 'PFpf', 'PFNpfnSTUO'] });
      await put(p.match, 'FT');
      expect(await both()).toEqual({ home: ['PFpf', 'PFpf', 'PFNpfSTUO'], away: ['PFpf', 'PFpf', REFUSED], club: ['PFpf', 'PFpf', 'PFNpfnSTUO'] });
    });

    it('kick-off is the recorded status, not the clock', async () => {
      const p = await prepared();
      const hour = 3_600_000;
      const shown: Row = {};
      for (const [status, scheduledAt] of [['SCHEDULED', -hour], ['POSTPONED', -hour], ['CANCELLED', -hour], ['LIVE', hour], ['HALFTIME', hour], ['FT', hour], ['ABANDONED', hour]] as const) {
        await system((tx) => tx.match.update({ where: { id: p.match }, data: { status, scheduledAt: new Date(Date.now() + scheduledAt) } }));
        shown[status] = [await ask(THEIR_PARENT, league(p)), await ask(TEAM_PARENT, `${V1}/matches/${p.match}`), await ask(COACH, `${V1}/matches/${p.match}`)];
      }
      const before = ['', '', 'PFNSTUO'], after = ['PFpf', 'PFpfST', 'PFNpfSTUO'];
      expect(shown).toEqual({ SCHEDULED: before, POSTPONED: before, CANCELLED: before, LIVE: after, HALFTIME: after, FT: after, ABANDONED: after });
    });

    it('nothing worked out from a lineup tells of it either: the answers are those of a match nobody has prepared', async () => {
      const [p, blank] = [await prepared(), await newMatch()];
      const plain = async (who: string, match: string, url: string): Promise<unknown> => {
        const r = await call(tokenOf(who), 'get', url.replace(':id', match));
        expect(r.status).toBe(200);
        const text = r.text.split(match).join('match');
        return JSON.parse(text, (key, value) => (['computedAt', 'generatedAt', 'changedAtMs', 'haveSnapshot'].includes(key) ? undefined : value));
      };
      for (const url of ['/matches/:id/live-intelligence', '/matches/:id/tactical-state', '/matches/:id/brain', '/matches/:id/replay', '/matches/:id/tactical', '/tactical-ai/matches/:id'].map((u) => V1 + u)) {
        for (const who of [TEAM_PARENT, COACH_WITH_CHILD]) expect([url, await plain(who, p.match, url)]).toEqual([url, await plain(who, blank, url)]);
        expect(await plain(COACH, p.match, url)).not.toEqual(await plain(COACH, blank, url));
      }
    });

    it('the figures worked out from the positions are those of the sides one is shown', async () => {
      const [both, own] = [await newMatch(), await newMatch()];
      await system((tx) => tx.fixture.create({ data: { competitionId: LEAGUE, homeTeamId: TEAM.a1, awayTeamId: TEAM.a2, scheduledAt: new Date(), matchId: both } }));
      // One's own team close together, and an opponent with a man at either end.
      const close = eleven('4-4-2', Object.fromEntries(Array.from({ length: 11 }, (_, i) => [i, { x: 60 + i, y: 45 + i }])));
      for (const match of [both, own]) expect((await save(COACH, match, lineup('4-4-2', { positions: close }))).status).toBe(201);
      await system((tx) => tx.matchLineup.create({ data: { matchId: both, side: 'AWAY', formation: MARKS.f, positions: Array.from({ length: 11 }, (_, i) => ({ playerId: i ? id() : CALLED_UP, x: i > 1 ? 40 : i * 80, y: 50, isStarter: true })) } }));
      const figures = async (who: string, match: string): Promise<Row> => {
        const { matchId, computedAt, predictions, ...rest } = (await call(tokenOf(who), 'get', `${V1}/matches/${match}/live-intelligence`)).body.data;
        expect([matchId, typeof computedAt]).toEqual([match, 'string']);
        return { ...rest, ...predictions };
      };
      const [ours, alone, all] = [await figures(COACH, both), await figures(COACH, own), await figures(ADMIN, both)];
      expect(ours).toEqual(alone);
      // Each of these is another one with the opponent in it.
      for (const figure of ['spatialAnalysis', 'tacticalBoard', 'shapeCollapse', 'counterThreat']) expect([figure, all[figure]]).not.toEqual([figure, alone[figure]]);
    });

    it('what the staff write down about the opponent is their own work: they read it back, and others from kick-off on', async () => {
      const match = await newMatch();
      expect((await save(COACH, match, { side: 'AWAY', formation: MARKS.f, notes: MARKS.n, positions: [{ name: 'Opponent', x: Number(MARKS.p), y: 20, isStarter: true }] })).status).toBe(201);
      const one = (who: string) => ask(who, `${V1}/matches/${match}`);
      expect([await one(ASSISTANT), await one(TEAM_PARENT)]).toEqual(['pfn', '']);
      await put(match, 'LIVE');
      expect([await one(ASSISTANT), await one(TEAM_PARENT)]).toEqual(['pfn', 'pf']);
    });

    it('the other team’s own lineup is not written over, nor told by the answer to a change', async () => {
      const p = await prepared();
      const edited = await call(tokenOf(COACH), 'patch', `${V1}/matches/${p.match}`, { venue: 'New ground' });
      expect([edited.status, told(edited.text)]).toEqual([200, 'FO']);
      const before = await stored(p.match);
      const over = await save(COACH, p.match, { side: 'AWAY', positions: [{ name: 'Opponent', isStarter: true }] });
      expect([over.status, told(over.text), await stored(p.match)]).toEqual([403, '', before]);
      // Turning the match round does not make the other side one's own: the fixture says who plays where.
      expect((await call(tokenOf(COACH), 'patch', `${V1}/matches/${p.match}`, { isHome: false })).status).toBe(200);
      expect((await save(COACH, p.match, lineup('4-4-2', { side: 'AWAY' }))).status).not.toBe(201);
      expect([await ask(COACH, league(p)), (await save(COACH, p.match, lineup())).status]).toEqual(['PF', 201]);
    });

    it.each([['that names no version', {}], ['that saw no lineup', { expectedUpdatedAt: null }]] as Array<[string, Row]>)('nor written over when it is stored while a save %s is on its way', async (_way, version) => {
      const match = await newMatch();
      await system((tx) => tx.fixture.create({ data: { competitionId: LEAGUE, homeTeamId: TEAM.a1, awayTeamId: TEAM.a2, scheduledAt: new Date(), matchId: match } }));
      const theirs = [{ playerId: CALLED_UP, isStarter: true }];
      const answer = await overtaken(async (tx) => {
        await tx.match.update({ where: { id: match }, data: { formationAway: MARKS.f } });
        await tx.matchLineup.create({ data: { matchId: match, side: 'AWAY', formation: MARKS.f, notes: MARKS.n, positions: theirs } });
      }, () => save(COACH, match, { side: 'AWAY', formation: MARKS.F, positions: [{ name: 'Opponent', isStarter: true }], ...version }));
      const { rows, match: { formationAway }, log } = await stored(match);
      expect([answer.status, told(answer.text), rows.map((r: Row) => [r.formation, r.notes, r.positions]), formationAway, log]).toEqual([403, '', [[MARKS.f, MARKS.n, theirs]], MARKS.f, 0]);
    });

    it('a match filed against no team is the staff’s of the club', async () => {
      const match = id();
      await system((tx) => tx.match.create({ data: { id: match, clubId: A, homeTeam: 'A', awayTeam: 'Z', scheduledAt: new Date(), formationHome: MARKS.F, opponentNotes: MARKS.O } }));
      const one = (who: string) => ask(who, `${V1}/matches/${match}`);
      expect([await one(COACH), await one(OTHER_COACH), await one(TEAM_PARENT), await one(PARENT)]).toEqual(['FO', 'FO', '', '']);
      await put(match, 'LIVE');
      expect([await one(TEAM_PARENT), await one(PARENT)]).toEqual(['F', 'F']);
    });

    // ── whatever the match is changed to ──────────────────────────────────────

    describe('whose it is stays as it was written, whatever is changed on the match since', () => {
      const change = async (who: string, match: string, body: Row): Promise<Row> => {
        const r = await call(tokenOf(who), 'patch', `${V1}/matches/${match}`, body);
        expect([body, r.status]).toEqual([body, 200]);
        return r.body.data;
      };
      /** A picture taken now, which shows the last snapshot there was. */
      const frame = (match: string) => system((tx) => tx.digitalTwinFrame.create({ data: { clubId: A, matchId: match, takenAtMs: BigInt(Date.now()), state: { players: [{ playerId: SQUAD[0], side: 'HOME', x: Number(MARKS.S), y: 20 }], phase: { formation: MARKS.T, notes: MARKS.U } } } }));
      /** A match no fixture knows of, prepared by the first team through the application alone. */
      const friendly = async (): Promise<Prepared> => {
        const made = await call(tokenOf(COACH), 'post', `${V1}/matches`, { teamId: TEAM.a1, homeTeam: 'A', awayTeam: 'Z', isHome: true, competition: 'FRIENDLY', scheduledAt: new Date(Date.now() + 9e7).toISOString() });
        expect(made.status).toBe(201);
        const match = made.body.data.id;
        expect((await save(COACH, match, lineup(MARKS.F, { notes: MARKS.N, positions: eleven(MARKS.F, { 0: { x: Number(MARKS.P) } }) }))).status).toBe(201);
        await change(COACH, match, { opponentNotes: MARKS.O });
        const at56 = { playerId: SQUAD[0], side: 'HOME', x: Number(MARKS.S), y: 20 };
        expect((await call(tokenOf(COACH), 'post', `${V1}/matches/${match}/tactical`, { takenAtMin: 0, formation: MARKS.T, notes: MARKS.U, positions: [at56] })).status).toBe(201);
        await frame(match);
        return { match, fixture: id() };
      };
      /** The same as a fixture against the under 17, whose own coach saved their lineup while the match was in their hands. */
      const savedByBoth = async (): Promise<Prepared> => {
        const p = await friendly();
        await system(async (tx) => {
          await tx.fixture.create({ data: { id: p.fixture, competitionId: LEAGUE, homeTeamId: TEAM.a1, awayTeamId: TEAM.a2, scheduledAt: new Date(), matchId: p.match } });
          await tx.aIRecommendation.create({ data: { clubId: A, matchId: p.match, teamId: TEAM.a1, agent: 'TACTICAL', kind: 'TACTICAL_ADJUSTMENT', title: 'Brief', content: { formation: MARKS.F } } });
        });
        await change(ADMIN, p.match, { teamId: TEAM.a2 });
        expect((await save(OTHER_COACH, p.match, { side: 'AWAY', formation: MARKS.f, notes: MARKS.n, positions: [{ playerId: CALLED_UP, x: Number(MARKS.p), y: 20, isStarter: true }] })).status).toBe(201);
        await change(ADMIN, p.match, { teamId: TEAM.a1 });
        return p;
      };
      const OPPONENTS: Record<string, [string, boolean]> = { 'of another club': [TEAM.b1, false], 'of the same club': [TEAM.a2, false], 'of the same club, who saved it themselves': [TEAM.a2, true] };

      it.each(Object.keys(OPPONENTS))('the team’s own staff change its team, its side and its status: they are told of their own work and not of the opponent’s, who is %s', async (name) => {
        const [away, themselves] = OPPONENTS[name];
        const p = themselves ? await savedByBoth() : await prepared(away);
        const back = async () => { await put(p.match, 'SCHEDULED'); await change(COACH, p.match, { teamId: TEAM.a1, isHome: true }); };
        const before = await everywhere(COACH, p);
        expect(before).toEqual(column(0, { list: 'FO', tactics: 'F', league: 'PF', centre: 'PF' }));
        for (const edit of [{ isHome: false }, { teamId: null }, { teamId: null, isHome: false }, { status: 'POSTPONED' }, { status: 'CANCELLED', teamId: null, isHome: false }]) {
          const answer = await change(COACH, p.match, edit);
          expect([edit, told(JSON.stringify(answer)), await everywhere(COACH, p)]).toEqual([edit, 'FO', before]);
          // Without a team anybody of the club's staff may open it: they are told of their own team's work, and the parents of nothing.
          if (edit.teamId === null) {
            const theirs = away === TEAM.a2 ? 'pfn' : '';
            expect([edit, await ask(OTHER_COACH, `${V1}/matches/${p.match}`), await ask(OTHER_COACH, `${V1}/matches/${p.match}/audit`), await ask(TEAM_PARENT, `${V1}/matches/${p.match}`)]).toEqual([edit, theirs, themselves ? 'f' : '', '']);
          }
          await back();
        }
        // Once it has begun the notes are still each staff's own.
        await put(p.match, 'LIVE');
        for (const edit of [{ isHome: false }, { teamId: null, isHome: false }]) {
          await change(COACH, p.match, edit);
          expect([edit, await ask(COACH, `${V1}/matches/${p.match}`), await ask(COACH, `${V1}/matches/${p.match}/lineups`)]).toEqual([edit, 'PFNpfSTUO', 'PFNpf']);
          await change(COACH, p.match, { teamId: TEAM.a1, isHome: true });
        }
      }, 60_000);

      it('the opponent’s lineup is not written over after such a change, and one’s own still is', async () => {
        const p = await savedByBoth();
        await change(COACH, p.match, { teamId: null, isHome: false });
        const before = await stored(p.match);
        expect((await save(COACH, p.match, lineup('4-4-2', { side: 'AWAY' }))).status).toBe(403);
        await change(COACH, p.match, { isHome: true });
        // Their coach is staff of the club too, and this is not his team's.
        expect((await save(OTHER_COACH, p.match, { side: 'HOME', positions: [{ playerId: CALLED_UP, isStarter: true }] })).status).toBe(403);
        expect((await stored(p.match)).rows).toEqual(before.rows);
        expect((await save(COACH, p.match, lineup())).status).toBe(201);
        // Nor is its formation taken for one's own in a snapshot.
        await change(COACH, p.match, { isHome: false });
        expect((await call(tokenOf(COACH), 'post', `${V1}/matches/${p.match}/tactical`, { takenAtMin: 1, positions: [] })).body.data.formation).toBeNull();
      });

      const routes = Object.keys(MATCHES).filter((r) => r !== '/:id/recommendations');
      const one = async (who: string, match: string): Promise<Row> => {
        const out: Row = {};
        for (const route of routes) out[route] = await ask(who, `${V1}/matches${route.replace(':id', match)}`);
        return { ...out, list: await list(who, { match, fixture: '' }), tactics: await ask(who, `${V1}/tactical-ai/matches/${match}`) };
      };
      const nothing = Object.fromEntries([...routes, 'list', 'tactics'].map((r) => [r, '']));

      it('a match given to another team of the club carries nothing of what the team before it prepared, and gives it back whole', async () => {
        const { match } = await friendly();
        const ours = await one(COACH, match);
        expect(ours).toEqual({ ...nothing, '/:id': 'PFNSTUO', '/:id/lineups': 'PFN', '/:id/tactical': 'STU', '/:id/ai-features': 'PFNSTUO', '/:id/live-intelligence': 'PF', '/:id/tactical-state': 'STU', '/:id/brain': 'STU', '/:id/replay': 'STU', '/:id/audit': 'FO', list: 'FO', tactics: 'F' });
        const given = await change(ADMIN, match, { teamId: TEAM.a2 });
        expect(told(JSON.stringify(given))).toBe('FO');
        await frame(match);
        expect([await one(OTHER_COACH, match), await ask(COACH, `${V1}/matches/${match}`)]).toEqual([nothing, REFUSED]);
        await change(ADMIN, match, { teamId: TEAM.a1 });
        expect(await one(COACH, match)).toEqual(ours);
        // Without a team it is open to the staff of the club, and still the first team's work.
        await change(COACH, match, { teamId: null });
        expect([await one(OTHER_COACH, match), await one(COACH, match)]).toEqual([nothing, ours]);
        await put(match, 'LIVE');
        expect([await ask(OTHER_COACH, `${V1}/matches/${match}`), await ask(OTHER_COACH, `${V1}/matches/${match}/audit`)]).toEqual(['PFST', 'F']);
      }, 60_000);

      it('the answers to those who run the match are told by the same rule', async () => {
        const { match } = await friendly();
        await change(ADMIN, match, { teamId: TEAM.a2 });
        const answers: Row = {};
        for (const step of ['start', 'halftime', 'resume', 'finalize']) {
          const r = await call(tokenOf(OTHER_COACH), 'post', `${V1}/matches/${match}/live/${step}`, {});
          answers[step] = [r.status, told(r.text)];
        }
        // From kick-off on the formation is everybody's, and what the first team noted is still its own.
        expect(answers).toEqual({ start: [200, 'F'], halftime: [200, 'F'], resume: [200, 'F'], finalize: [200, 'F'] });
        // What is made is its maker's. No answer of the match's routes is sent past the rule.
        const source = fs.readFileSync(path.join(ROOT, 'src/controllers/match.controller.ts'), 'utf8');
        expect([...source.matchAll(/return send(?!NoContent)\w+\(res, (?!data\)|await presentMatch(?:es)?\(|out\.items\.map\(\(entry\) => presentMatchAudit\()(.*)/g)].map((m) => m[1])).toEqual([]);
      });

      it('the team it was given to prepares it anew, and each is told of its own', async () => {
        const { match } = await friendly();
        await change(ADMIN, match, { teamId: TEAM.a2 });
        // Its page shows no lineup, and a save that saw none is the first one.
        const theirs = { side: 'HOME', formation: MARKS.f, notes: MARKS.n, expectedUpdatedAt: null, positions: [{ playerId: CALLED_UP, x: Number(MARKS.p), y: 20, isStarter: true }] };
        expect((await call(tokenOf(OTHER_COACH), 'post', `${V1}/matches/${match}/tactical`, { takenAtMin: 1, positions: [] })).body.data.formation).toBeNull();
        expect((await save(OTHER_COACH, match, theirs)).status).toBe(201);
        await change(OTHER_COACH, match, { venue: 'New ground' });
        const shown = async (who: string) => [await ask(who, `${V1}/matches/${match}`), await ask(who, `${V1}/matches/${match}/lineups`), await ask(who, `${V1}/matches/${match}/audit`), await list(who, { match, fixture: '' }), await ask(who, `${V1}/matches/${match}/replay`)];
        expect(await shown(OTHER_COACH)).toEqual(['pfn', 'pfn', 'f', 'f', '']);
        await change(ADMIN, match, { teamId: TEAM.a1 });
        expect(await shown(COACH)).toEqual(['STUO', '', 'FO', 'O', 'STU']);
        expect((await save(COACH, match, lineup(MARKS.F, { expectedUpdatedAt: null }))).status).toBe(201);
        expect(await shown(ADMIN)).toEqual(['FSTUO', 'F', 'FfO', 'FO', 'STU']);
      }, 60_000);

      it('called up, sold or gone since: the players of a lineup do not change whose it is', async () => {
        const { match } = await friendly();
        const all = await one(COACH, match);
        await system((tx) => tx.player.updateMany({ where: { id: { in: SQUAD.slice(1) } }, data: { teamId: TEAM.a2 } }));
        const calledUp = [await one(COACH, match)];
        await system((tx) => tx.player.updateMany({ where: { id: { in: SQUAD.slice(1) } }, data: { clubId: B, teamId: TEAM.b1 } }));
        calledUp.push(await one(COACH, match));
        await system((tx) => tx.player.updateMany({ where: { id: { in: SQUAD.slice(1) } }, data: { clubId: A, teamId: TEAM.a1 } }));
        expect(calledUp).toEqual([all, all]);
        // One that names nobody known any more, and that the log does not know of: the staff of the match keep it, and nobody else has it.
        const p = await prepared();
        await system((tx) => tx.matchLineup.updateMany({ where: { matchId: p.match, side: 'AWAY' }, data: { positions: [{ playerId: id(), x: Number(MARKS.p), y: 20, isStarter: true }] } }));
        expect([await ask(COACH, `${V1}/matches/${p.match}/lineups`), await ask(THEIR_COACH, league(p)), await ask(TEAM_PARENT, `${V1}/matches/${p.match}`)]).toEqual(['PFNpfn', '', '']);
      }, 60_000);

      it('the log tells each what it may, entry by entry', async () => {
        const { match } = await friendly();
        const log = async (who: string): Promise<string[]> => (await call(tokenOf(who), 'get', `${V1}/matches/${match}/audit?limit=50`)).body.data.map((e: Row) => `${e.action}: ${told(JSON.stringify(e.before))}>${told(JSON.stringify(e.after))}`).reverse();
        await change(ADMIN, match, { teamId: TEAM.a2 });
        await change(OTHER_COACH, match, { formationHome: MARKS.f });
        await change(OTHER_COACH, match, { opponentNotes: MARKS.n });
        const whole = ['CREATE: >', 'LINEUP_SET: >F', 'UPDATE: F>FO', 'SNAPSHOT_TAKEN: >', 'UPDATE: FO>FO', 'UPDATE: FO>fO', 'UPDATE: fO>fn'];
        expect(await log(ADMIN)).toEqual(whole);
        expect(await log(OTHER_COACH)).toEqual(['CREATE: >', 'LINEUP_SET: >', 'UPDATE: >', 'SNAPSHOT_TAKEN: >', 'UPDATE: >', 'UPDATE: >f', 'UPDATE: f>fn']);
        await change(ADMIN, match, { teamId: TEAM.a1 });
        expect(await log(COACH)).toEqual([...whole.slice(0, 5), 'UPDATE: FO>O', 'UPDATE: O>', 'UPDATE: >']);
      });
    });

    // ── a fixture and the match it names ──────────────────────────────────────

    describe('a fixture that names somebody else’s match', () => {
      const cups: Record<string, string> = {};
      beforeAll(async () => {
        for (const [who, clubId] of [[ADMIN, A], [OTHER_CLUB, B]]) {
          const made = await call(tokenOf(who), 'post', `${V1}/phase-q/competitions`, { name: 'Cup', shortName: 'C', code: `CUP${tag}`, season: '2026/27', format: 'LEAGUE' });
          expect(made.status).toBe(201);
          cups[clubId] = made.body.id;
        }
        await system(async (tx) => { for (const teamId of [TEAM.a1, TEAM.a2, TEAM.b1]) await tx.competitionTeam.create({ data: { competitionId: cups[A], teamId, clubId: teamId === TEAM.b1 ? B : A } }); });
      });
      const stray = (clubId: string, homeTeamId: string, awayTeamId: string, matchId: string | null): Promise<string> => system(async (tx) => (await tx.fixture.create({ data: { competitionId: cups[clubId], clubId, homeTeamId, awayTeamId, scheduledAt: new Date(), matchId } })).id);
      const centreOf = async (who: string, fixture: string): Promise<Row> => (await call(tokenOf(who), 'get', `${V1}/match-center/fixtures/${fixture}`)).body.data;

      it('shows nobody more of it than the match does, before kick-off and after it, and takes nothing from its own staff', async () => {
        const p = await prepared();
        await system((tx) => tx.playerMatchStats.create({ data: { matchId: p.match, playerId: SQUAD[0], clubId: A, teamId: TEAM.a1, goals: 3, minutesPlayed: 90 } }));
        const before = await everywhere(COACH, p);
        const theirs = await ask(THEIR_COACH, league(p));
        // In the other club's own competition, against this very team; and in the club's own, between two teams the match was never of.
        for (const [who, clubId, home, away] of [[THEIR_COACH, B, TEAM.b1, TEAM.a1], [OTHER_COACH, A, TEAM.a2, TEAM.b1]]) {
          // The same page, before any fixture of the competition names the match.
          const plain = await stray(clubId, home, away, null), page = await centreOf(who, plain);
          const fixture = await stray(clubId, home, away, p.match);
          for (const status of ['SCHEDULED', 'LIVE']) {
            await put(p.match, status);
            const [shown, blank] = [await centreOf(who, fixture), page].map((d, i) => JSON.parse(JSON.stringify(d).split([fixture, plain][i]).join('fixture')));
            expect([status, shown]).toEqual([status, { ...blank, fixture: { ...blank.fixture, scheduledAt: shown.fixture.scheduledAt }, scheduling: { ...blank.scheduling, localKickoff: shown.scheduling.localKickoff } }]);
            expect(shown.match).toBeNull();
          }
          await put(p.match, 'SCHEDULED');
          expect([await everywhere(COACH, p), await ask(THEIR_COACH, league(p))]).toEqual([before, theirs]);
          expect((await save(COACH, p.match, lineup(MARKS.F, { notes: MARKS.N, positions: eleven(MARKS.F, { 0: { x: Number(MARKS.P) } }) }))).status).toBe(201);
        }
      }, 60_000);

      it('the League still follows the match, and nothing is done to it through the other fixture', async () => {
        const [match, leagues] = [await newMatch(), id()];
        const strayed = await stray(B, TEAM.b1, TEAM.a1, match);
        await system((tx) => tx.fixture.create({ data: { id: leagues, competitionId: LEAGUE, homeTeamId: TEAM.a1, awayTeamId: TEAM.b1, scheduledAt: new Date(), matchId: match } }));
        expect((await call(tokenOf(COACH), 'patch', `${V1}/matches/${match}`, { status: 'POSTPONED' })).status).toBe(200);
        expect(await system(async (tx) => [(await tx.fixture.findUnique({ where: { id: leagues } })).status, (await tx.fixture.findUnique({ where: { id: strayed } })).status])).toEqual(['POSTPONED', 'SCHEDULED']);
      });

      it('a season’s figures take nothing from it either', async () => {
        const [match, fixture] = [await newMatch(), id()], other = { competitionId: LEAGUE, homeTeamId: TEAM.a2, awayTeamId: TEAM.b1 };
        await system(async (tx) => {
          await tx.match.update({ where: { id: match }, data: { shots: 77, possession: 61 } });
          await tx.playerMatchStats.create({ data: { matchId: match, playerId: SQUAD[1], clubId: A, teamId: TEAM.a1, goals: 55, minutesPlayed: 90 } });
          await tx.standingsEntry.createMany({ data: [TEAM.a1, TEAM.a2].map((teamId, i) => ({ competitionId: LEAGUE, teamId, position: i + 1 })), skipDuplicates: true });
          await tx.fixture.create({ data: { ...other, id: fixture, scheduledAt: new Date(), status: 'PLAYED', homeScore: 1, awayScore: 0 } });
        });
        const season = async (change: Row): Promise<string[]> => {
          await system((tx) => tx.fixture.update({ where: { id: fixture }, data: change }));
          const L = require('../src/competition/familista-league.service'); // eslint-disable-line @typescript-eslint/no-var-requires
          return system(async () => [JSON.stringify(await L.getTeamStats(LEAGUE)), JSON.stringify(await L.getLeaderboards(LEAGUE))]);
        };
        const without = await season({});
        expect(await season({ matchId: match })).toEqual(without);
        // Beside it, a fixture of the match's own team: both tell of it.
        expect((await season({ homeTeamId: TEAM.a1 })).map((said, i) => said.includes(['77', '55'][i]))).toEqual([true, true]);
        await system(async (tx) => { await tx.fixture.delete({ where: { id: fixture } }); await tx.playerMatchStats.deleteMany({ where: { matchId: match } }); });
      });

      it('an agreed kick-off moves the match of the fixture, and nobody else’s', async () => {
        const kickoff = new Date(Date.now() + 30 * 864e5); kickoff.setUTCHours(14, 0, 0, 0);
        const moved = async (fixture: string, match: string): Promise<[number, boolean, boolean]> => {
          const request = id();
          await system((tx) => tx.fixtureChangeRequest.create({ data: { id: request, fixtureId: fixture, requestedByClubId: A, opponentClubId: B, currentKickoff: new Date(), proposedKickoff: kickoff, timeZone: 'UTC', reason: 'Ground', status: 'AWAITING_COMPETITION_APPROVAL' } }));
          const r = await call(tokenOf(PLATFORM), 'post', `${V1}/match-center/change-requests/${request}/action`, { action: 'APPROVE' });
          const at = await system(async (tx) => [await tx.fixture.findUnique({ where: { id: fixture } }), await tx.match.findUnique({ where: { id: match } })].map((x: Row) => x.scheduledAt.getTime() === kickoff.getTime()));
          return [r.status, at[0], at[1]];
        };
        const [match, leagues] = [await newMatch(), id()];
        const strayed = await stray(B, TEAM.b1, TEAM.a1, match);
        await system((tx) => tx.fixture.create({ data: { id: leagues, competitionId: LEAGUE, homeTeamId: TEAM.a1, awayTeamId: TEAM.b1, scheduledAt: new Date(), matchId: match } }));
        expect([await moved(strayed, match), await moved(leagues, match)]).toEqual([[200, true, false], [200, true, true]]);
      });

      it('is not made: a fixture is tied to a match of one of its teams by who manages that team', async () => {
        const [ours, theirs, clubs] = [await newMatch(), await newMatch(TEAM.a2), await newMatch(null as unknown as string)];
        const foreign = await newMatch(TEAM.b1, B);
        const make = (who: string, clubId: string, homeTeamId: string, awayTeamId: string, matchId: unknown) => call(tokenOf(who), 'post', `${V1}/phase-q/competitions/${cups[clubId]}/fixtures`, { competitionId: cups[clubId], homeTeamId, awayTeamId, scheduledAt: new Date().toISOString(), matchId });
        const count = () => system((tx) => tx.fixture.count());
        const before = await count();
        const answers: Row = {
          'another club’s match': (await make(OTHER_CLUB, B, TEAM.b1, TEAM.a1, ours)).status,
          'another club’s, asked the other way': (await make(ADMIN, A, TEAM.a1, TEAM.b1, foreign)).status,
          'a match of a team not in it': (await make(ADMIN, A, TEAM.a1, TEAM.b1, theirs)).status,
          'a match of no team': (await make(ADMIN, A, TEAM.a1, TEAM.a2, clubs)).status,
          'a match of the other team, which he does not manage': (await make(COACH, A, TEAM.a1, TEAM.a2, theirs)).status,
          'no match': (await make(ADMIN, A, TEAM.a1, TEAM.b1, id())).status,
          'no id': (await make(ADMIN, A, TEAM.a1, TEAM.b1, { not: null })).status,
        };
        const refused = { 'another club’s match': 403, 'another club’s, asked the other way': 403, 'a match of a team not in it': 400, 'a match of no team': 400, 'a match of the other team, which he does not manage': 403, 'no match': 404, 'no id': 400 };
        expect([answers, await count()]).toEqual([refused, before]);

        const made = await make(COACH, A, TEAM.a1, TEAM.b1, undefined);
        expect([made.status, made.body.matchId]).toEqual([201, null]);
        const tie = (who: string, matchId: unknown, fixture = made.body.id) => call(tokenOf(who), 'patch', `${V1}/phase-q/competitions/fixtures/${fixture}`, { matchId });
        const theirFixture = await stray(B, TEAM.b1, TEAM.a1, null);
        expect([await tie(OTHER_CLUB, ours, theirFixture), await tie(ADMIN, theirs), await tie(ADMIN, foreign), await tie(COACH, theirs), await tie(ADMIN, id())].map((r) => r.status)).toEqual([403, 400, 403, 403, 404]);
        expect(await system((tx) => tx.fixture.count({ where: { id: { in: [made.body.id, theirFixture] }, matchId: null } }))).toBe(2);

        // Beside them, one's own: on making it, on changing it, and untied again.
        expect([(await make(COACH, A, TEAM.a2, TEAM.a1, ours)).body.matchId, (await make(OTHER_CLUB, B, TEAM.b1, TEAM.a1, foreign)).body.matchId]).toEqual([ours, foreign]);
        expect([await tie(COACH, ours), await tie(COACH, null)].map((r) => [r.status, r.body.matchId])).toEqual([[200, ours], [200, null]]);
        // Many at once are made without a match, whatever the request says.
        const many = await call(tokenOf(ADMIN), 'post', `${V1}/phase-q/competitions/${cups[A]}/fixtures/generate-round-robin`, { startDate: new Date().toISOString(), matchId: foreign, fixtures: [{ matchId: foreign }] });
        expect([many.status, many.body.created]).toEqual([201, 6]);
        expect(await system((tx) => tx.fixture.count({ where: { competitionId: cups[A], round: { not: null }, matchId: { not: null } } }))).toBe(0);
      });

      it('the platform ties its own as before: the League by itself, and an administrator by hand', async () => {
        const [byItself, byHand] = [id(), await newMatch()];
        await system((tx) => tx.fixture.create({ data: { id: byItself, competitionId: LEAGUE, homeTeamId: TEAM.a2, awayTeamId: TEAM.b1, scheduledAt: new Date() } }));
        await system(() => require('../src/competition/familista-league.admin.service').ensureFixtureMatches(LEAGUE)); // eslint-disable-line @typescript-eslint/no-var-requires
        const made = await system((tx) => tx.fixture.findUnique({ where: { id: byItself }, include: { match: true } }));
        expect([made.match.clubId, made.match.teamId]).toEqual([A, TEAM.a2]);
        expect((await save(OTHER_COACH, made.matchId, { side: 'HOME', formation: MARKS.F, positions: [{ playerId: CALLED_UP, isStarter: true }] })).status).toBe(201);
        const p = { match: made.matchId, fixture: byItself };
        expect([await ask(OTHER_COACH, league(p)), await ask(THEIR_COACH, league(p))]).toEqual(['F', '']);
        const tied = await call(tokenOf(PLATFORM), 'post', `${V1}/phase-q/competitions/${LEAGUE}/fixtures`, { competitionId: LEAGUE, homeTeamId: TEAM.a1, awayTeamId: TEAM.b1, scheduledAt: new Date().toISOString(), matchId: byHand });
        expect([tied.status, tied.body.matchId, tied.body.clubId]).toEqual([201, byHand, null]);
      });
    });

    describe('live', () => {
      let server: http.Server;
      let port = 0;
      let intel: { startIntelBroadcaster: () => void; stopIntelBroadcaster: () => void };
      let sockets: { close: (done: () => void) => void };
      beforeAll(async () => {
        intel = require('../src/live-intelligence/intel-broadcaster'); // eslint-disable-line @typescript-eslint/no-var-requires
        server = http.createServer(app);
        sockets = require('../src/realtime/match-ws').mountMatchWebSocket(server); // eslint-disable-line @typescript-eslint/no-var-requires
        await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
        port = (server.address() as AddressInfo).port;
        intel.startIntelBroadcaster();
      });
      afterAll(async () => {
        intel.stopIntelBroadcaster();
        await new Promise<void>((done) => sockets.close(() => done()));
        server.closeAllConnections();
        await new Promise((done) => server.close(done));
      });

      interface Heard { text: () => string; close: () => void }
      /** The event stream of a match as this person receives it, once it has said what the match is at. */
      const listen = async (who: string, match: string): Promise<Heard> => {
        let text = '';
        const req = http.get({ host: '127.0.0.1', port, path: `${V1}/matches/${match}/live?token=${tokenOf(who)}` }, (res) => { res.setEncoding('utf8'); res.on('data', (d) => { text += d; }); });
        req.on('error', () => undefined);
        await until(() => text.includes('event: LIVE_STATE_UPDATE'));
        return { text: () => text, close: () => req.destroy() };
      };
      /** The match socket, opened as the page opens it. */
      const connect = async (who: string, match: string): Promise<Heard> => {
        const { body } = await call(tokenOf(who), 'post', `${V1}/realtime/ticket`, {});
        const ws = new WebSocket(`ws://127.0.0.1:${port}/ws/match/${match}?ticket=${body.data?.ticket ?? body.ticket}`);
        let text = '';
        ws.on('message', (d) => { text += String(d); });
        await until(() => text.includes('hello'));
        return { text: () => text, close: () => ws.terminate() };
      };
      const until = async (seen: () => boolean): Promise<void> => {
        for (let i = 0; i < 400; i++) { if (seen()) return; await new Promise((r) => setTimeout(r, 25)); }
        throw new Error('it did not arrive');
      };

      it('the streams follow the same rule: one save, told to each by what they are for the team', async () => {
        const p = await prepared();
        const round = async (): Promise<Row> => {
          const heard: Record<string, Heard> = {
            'the coach, events': await listen(COACH, p.match), 'a parent, events': await listen(TEAM_PARENT, p.match), 'the coach with a child, events': await listen(COACH_WITH_CHILD, p.match),
            'the coach, socket': await connect(COACH, p.match), 'a parent, socket': await connect(TEAM_PARENT, p.match),
          };
          expect((await save(COACH, p.match, lineup(MARKS.F, { positions: eleven(MARKS.F, { 0: { x: Number(MARKS.P) } }) }))).status).toBe(201);
          await until(() => Object.values(heard).every((h) => h.text().includes('INTEL_UPDATE') && h.text().includes('LINEUP_SET')));
          await new Promise((r) => setTimeout(r, 100));
          const out = Object.fromEntries(Object.entries(heard).map(([who, h]) => [who, told(h.text())]));
          // Whose lineups a picture carries is for the way out, not for the page.
          expect(Object.values(heard).filter((h) => h.text().includes('"begun"'))).toEqual([]);
          Object.values(heard).forEach((h) => h.close());
          return out;
        };
        expect(await round()).toEqual({ 'the coach, events': 'PFSTU', 'a parent, events': '', 'the coach with a child, events': '', 'the coach, socket': 'PF', 'a parent, socket': '' });
        await put(p.match, 'LIVE');
        expect(await round()).toEqual({ 'the coach, events': 'PFpfSTU', 'a parent, events': 'PFpfST', 'the coach with a child, events': 'PFpfST', 'the coach, socket': 'PFpf', 'a parent, socket': 'PFpf' });
      }, 60_000);
    });
  });

  // ── what cannot be stored ─────────────────────────────────────────────────

  describe('what cannot be stored is a bad request, whatever is saved with it', () => {
    const HALF = '\ud83d', NUL = '\u0000', NOTES = 'What the staff think', POSITION = 'QXZ';
    /** A lineup with something in it that is told from everything else in the log. */
    const plan = (more: Row = {}): Row => lineup('4-4-2', { notes: NOTES, positions: eleven('4-4-2', { 0: { position: POSITION } }), ...more });
    const opponent = (row: Row): Row => ({ side: 'AWAY', notes: NOTES, positions: [{ name: 'Opponent', position: POSITION, isStarter: true, ...row }] });
    const lines: string[] = [];
    let ear: Row, level: string;

    beforeAll(() => {
      const winston = require('winston'), { logger } = require('../src/utils/logger'); // eslint-disable-line @typescript-eslint/no-var-requires
      ear = new winston.transports.Stream({ level: 'silly', stream: new Writable({ write(line, _encoding, done) { lines.push(String(line)); done(); } }) });
      level = logger.level; logger.level = 'silly'; logger.add(ear);
    });
    afterAll(() => {
      const { logger } = require('../src/utils/logger'); // eslint-disable-line @typescript-eslint/no-var-requires
      logger.remove(ear); logger.level = level;
    });
    /** The answer to a request, and which of these the log tells from its start to its end. */
    const heard = async (ask: () => PromiseLike<request.Response>, of: string[], about: string): Promise<[number, string[]]> => {
      lines.length = 0;
      const { status } = await ask();
      await new Promise((r) => setTimeout(r, 30));
      const text = lines.join('');
      expect(text).toContain(about);
      return [status, of.filter((x) => text.includes(x))];
    };
    const VERSIONS: Record<string, (match: string, side: string) => Promise<Row>> = {
      'that names no version': async () => ({}),
      'that saw no lineup': async () => ({ expectedUpdatedAt: null }),
      'that names the stored version': async (match, side) => ({ expectedUpdatedAt: (await save(COACH, match, side === 'HOME' ? lineup() : opponent({ name: 'Before' }))).body.data.updatedAt }),
    };

    it.each(Object.keys(VERSIONS))('in the notes, a name or a position of a save %s', async (way) => {
      const answers: Row = {}, wanted: Row = {};
      for (const [what, bad] of Object.entries({ 'half a character': HALF, 'a character with no place in a text': NUL })) {
        const bodies: Record<string, Row> = {
          notes: plan({ notes: `${NOTES} ${bad}` }), 'the position of a player': plan({ positions: eleven('4-4-2', { 0: { position: POSITION }, 1: { position: `A${bad}` } }) }),
          'the notes on an opponent': { ...opponent({}), notes: `${NOTES} ${bad}` }, 'the name of an opponent': opponent({ name: `Name ${bad}` }), 'the position of an opponent': opponent({ position: `${POSITION}${bad}` }),
        };
        for (const [where, body] of Object.entries(bodies)) {
          const match = await newMatch();
          const version = await VERSIONS[way](match, body.side), before = await stored(match);
          const answer = await heard(() => save(COACH, match, { ...body, ...version }), [NOTES, POSITION, SQUAD[0]], match);
          answers[`${where}: ${what}`] = [...answer, await stored(match)];
          wanted[`${where}: ${what}`] = [400, [], before];
        }
      }
      expect(answers).toEqual(wanted);
    }, 60_000);

    it('a version that no date can follow', async () => {
      const match = await newMatch();
      expect((await save(COACH, match, lineup())).status).toBe(201);
      const before = await stored(match);
      const answers: Row = {};
      const ask = async (expectedUpdatedAt: string) => { answers[expectedUpdatedAt] = await heard(() => save(COACH, match, plan({ expectedUpdatedAt })), [NOTES, POSITION, SQUAD[0]], match); };
      for (const version of ['9999-12-31T23:59:59.999Z', '9999-12-31T23:59:59.999-14:00', '9999-12-31T23:59:59.9999Z', '9999-12-31T23:59:59.998Z', '0000-01-01T00:00:00Z']) await ask(version);
      expect(answers).toEqual({
        '9999-12-31T23:59:59.999Z': [400, []], '9999-12-31T23:59:59.999-14:00': [400, []], '9999-12-31T23:59:59.9999Z': [400, []],
        // Beside them, those that are dates and not the stored one.
        '9999-12-31T23:59:59.998Z': [409, []], '0000-01-01T00:00:00Z': [409, []],
      });
      expect(await stored(match)).toEqual(before);
    });

    it('beside them: every whole character is stored and read back as it was sent', async () => {
      const match = await newMatch(), notes = 'Näher ran 🙂 — ﻿مرحبا\n\t\u0001\uffff', name = 'Ñandú 👩‍👩‍👧 \u2028';
      expect([(await save(COACH, match, lineup('4-4-2', { notes }))).status, (await save(COACH, match, { side: 'AWAY', notes, positions: [{ name, position: '⚽', isStarter: true }] })).status]).toEqual([201, 201]);
      const rows: Row[] = (await load(COACH, match)).body.data;
      expect(rows.map((r) => [r.side, r.notes])).toEqual([['HOME', notes], ['AWAY', notes]]);
      expect(rows[1].positions).toEqual([{ name, position: '⚽', isStarter: true }]);
    });

    it('the notes of a snapshot, and the notes and the name on an entry of the timeline', async () => {
      const match = await newMatch(), at = `${V1}/matches/${match}`, coach = tokenOf(COACH);
      const goal = { occurredAtMin: 1, kind: 'TACTICAL_NOTE', side: 'AWAY' };
      const entry = (await call(coach, 'post', `${at}/timeline`, { ...goal, opponentName: 'Ñandú 🙂', notes: 'Kept 🙂' })).body.data;
      const kept = () => system(async (tx) => [
        (await tx.matchTimeline.findMany({ where: { matchId: match } })).map((e: Row) => [e.opponentName, e.notes]), await tx.matchTacticalSnapshot.count({ where: { matchId: match } }),
      ]);
      expect(await kept()).toEqual([[['Ñandú 🙂', 'Kept 🙂']], 0]);
      for (const bad of [HALF, NUL]) {
        const text = `${NOTES} ${bad}`;
        const answers = [
          await heard(() => call(coach, 'post', `${at}/tactical`, { takenAtMin: 1, positions: [], notes: text }), [NOTES], match),
          await heard(() => call(coach, 'post', `${at}/timeline`, { ...goal, notes: text }), [NOTES], match),
          await heard(() => call(coach, 'post', `${at}/timeline`, { ...goal, opponentName: text }), [NOTES], match),
          await heard(() => call(coach, 'patch', `${at}/timeline/${entry.id}`, { notes: text }), [NOTES], match),
        ];
        expect(answers).toEqual(answers.map(() => [400, []]));
      }
      expect(await kept()).toEqual([[['Ñandú 🙂', 'Kept 🙂']], 0]);
      expect((await call(coach, 'post', `${at}/tactical`, { takenAtMin: 1, positions: [], notes: 'Kept 🙂' })).body.data.notes).toBe('Kept 🙂');
      // An entry is taken out whatever is said about it: a reason that cannot be kept is none, as one that is too long.
      const gone = await heard(() => call(coach, 'delete', `${at}/timeline/${entry.id}`, { reason: `${NOTES} ${HALF}` }), [NOTES], match);
      const [log] = await system((tx) => tx.matchAuditLog.findMany({ where: { matchId: match, action: 'TIMELINE_DELETED' } }));
      expect([gone, log.reason]).toEqual([[204, []], null]);
    });
  });

  // ── what is made from it ──────────────────────────────────────────────────

  describe('what is made from it', () => {
    const OURS = '4-1-2-1-2', THEIRS = '3-1-4-2', SEEN = '5-2-1-2';
    const patch = async (match: string, change: Row): Promise<void> => { expect((await call(tokenOf(ADMIN), 'patch', `${V1}/matches/${match}`, change)).status).toBe(200); };
    /** A match of the first team, on one side of a fixture against the club's under 17. */
    const against17 = async (side: 'HOME' | 'AWAY'): Promise<string> => {
      const match = await newMatch(), [homeTeamId, awayTeamId] = side === 'HOME' ? [TEAM.a1, TEAM.a2] : [TEAM.a2, TEAM.a1];
      await system((tx) => tx.fixture.create({ data: { competitionId: LEAGUE, homeTeamId, awayTeamId, scheduledAt: new Date(), matchId: match } }));
      return match;
    };
    const noted = (side: string, formation: string): Row => ({ side, formation, positions: [{ name: 'Opponent', isStarter: true }] });
    const saved = async (who: string, match: string, body: Row): Promise<void> => { expect((await save(who, match, body)).status).toBe(201); };
    const snapshot = async (who: string, match: string, more: Row = {}): Promise<string | null> => {
      const r = await call(tokenOf(who), 'post', `${V1}/matches/${match}/tactical`, { takenAtMin: 0, positions: [], ...more });
      expect(r.status).toBe(201);
      return r.body.data.formation;
    };
    /** A job of an agent on a match, started and run: what it stored. */
    const run = async (who: string, agent: string, match: string): Promise<Row> => {
      const r = await call(tokenOf(who), 'post', `${V1}/ai-ops/agents/${agent}/run`, { matchId: match });
      expect(r.status).toBe(201);
      await require('../src/workers/ai-agent.worker').runAgentJobNow(r.body.data.id); // eslint-disable-line @typescript-eslint/no-var-requires
      return system(async (tx) => ({
        job: await tx.aIAgentJob.findUnique({ where: { id: r.body.data.id } }),
        advice: await tx.aIRecommendation.findFirst({ where: { matchId: match }, orderBy: { createdAt: 'desc' } }),
        report: await tx.aIReport.findFirst({ where: { matchId: match }, orderBy: { createdAt: 'desc' } }),
      }));
    };
    /** The formation the tactical agent took for the team's, in its advice and in what the job answered. */
    const brief = async (who: string, match: string): Promise<string> => {
      const { job, advice } = await run(who, 'tactical', match);
      expect([job.status, JSON.stringify(job.output).includes(`**Formation:** ${advice.content.formation} `)]).toEqual(['SUCCESS', true]);
      return advice.content.formation;
    };

    it.each(['HOME', 'AWAY'] as const)('the formation taken for the team’s own is that of the side it plays on: %s', async (side) => {
      const other = side === 'HOME' ? 'AWAY' : 'HOME';
      const withFixture = await against17(side), without = await newMatch();
      await patch(without, { isHome: side === 'HOME' });
      const out: Row = {};
      for (const [name, match] of Object.entries({ withFixture, without })) {
        await saved(COACH, match, noted(other, THEIRS));
        // Only the opponent is noted: there is no formation of the team's own yet. An agent reads the latest snapshot first.
        const none = [await brief(COACH, match), await snapshot(COACH, match), await brief(COACH, match)];
        await saved(COACH, match, lineup(OURS, { side }));
        out[name] = [none, await brief(COACH, match), await snapshot(COACH, match), await snapshot(COACH, match, { formation: SEEN }), await brief(COACH, match)];
      }
      const wanted = [['—', null, '—'], OURS, OURS, SEEN, SEEN];
      expect(out).toEqual({ withFixture: wanted, without: wanted });
    });

    it('a match moved to the club’s other team is that team’s from then on: its formation, not the one before', async () => {
      const match = await against17('HOME');
      await saved(COACH, match, lineup(OURS));
      expect([await snapshot(COACH, match), await snapshot(COACH, match, { formation: SEEN }), await brief(COACH, match)]).toEqual([OURS, SEEN, SEEN]);
      await patch(match, { teamId: TEAM.a2 });
      // Changes that leave it with its team do not count as a move.
      await patch(match, { venue: 'New ground' });
      expect([await brief(OTHER_COACH, match), await snapshot(OTHER_COACH, match), await brief(OTHER_COACH, match)]).toEqual(['—', null, '—']);
      await saved(OTHER_COACH, match, { side: 'AWAY', formation: THEIRS, positions: [{ playerId: CALLED_UP, isStarter: true }] });
      expect([await brief(OTHER_COACH, match), await snapshot(OTHER_COACH, match)]).toEqual([THEIRS, THEIRS]);
      expect(await snapshot(OTHER_COACH, match, { formation: SEEN })).toBe(SEEN);
      await patch(match, { venue: 'Another ground' });
      expect(await brief(OTHER_COACH, match)).toBe(SEEN);
      // And back again: what the first team made before is its own.
      await patch(match, { teamId: TEAM.a1 });
      expect([await brief(COACH, match), await snapshot(COACH, match)]).toEqual([OURS, OURS]);
    });

    it('nor when both play it on the same side: the formation the team before noted there is not the present one’s', async () => {
      const match = await newMatch();
      await saved(COACH, match, lineup(OURS));
      expect(await brief(COACH, match)).toBe(OURS);
      await patch(match, { teamId: TEAM.a2 });
      expect([await brief(OTHER_COACH, match), await snapshot(OTHER_COACH, match)]).toEqual(['—', null]);
      await saved(OTHER_COACH, match, { side: 'HOME', formation: THEIRS, positions: [{ playerId: CALLED_UP, isStarter: true }] });
      await patch(match, { venue: 'New ground' });
      expect(await snapshot(OTHER_COACH, match)).toBe(THEIRS);
    });

    it('what the club’s staff took down while the match was filed against no team stays with it', async () => {
      const match = await newMatch();
      await patch(match, { teamId: null });
      expect(await snapshot(COACH, match, { formation: SEEN })).toBe(SEEN);
      await patch(match, { teamId: TEAM.a1 });
      expect(await brief(COACH, match)).toBe(SEEN);
    });

    it('advice on a match stays with the staff of the team it was made for, when the match moves and when it is deleted', async () => {
      const match = await against17('HOME');
      await saved(COACH, match, lineup(OURS));
      const { advice } = await run(COACH, 'tactical', match), { report } = await run(COACH, 'match_ops', match);
      const made = { advice: advice.id, report: report.id };
      const PEOPLE = { COACH, ASSISTANT, ADMIN, OTHER_COACH, COACH_WITH_CHILD, OTHER_CLUB, THEIR_COACH, TEAM_PARENT };
      /** Which of the two each is told of, in the lists and by its own id. */
      const readers = async (): Promise<Row> => {
        const out: Row = {};
        for (const [name, who] of Object.entries(PEOPLE)) {
          const lists = await Promise.all(['recommendations', 'reports'].map((l) => call(tokenOf(who), 'get', `${V1}/ai-ops/${l}?limit=200`)));
          const byId = [await call(tokenOf(who), 'post', `${V1}/ai-ops/recommendations/${made.advice}/ack`), await call(tokenOf(who), 'get', `${V1}/ai-ops/reports/${made.report}`)];
          out[name] = [Object.entries(made).filter(([, one]) => lists.some((l) => l.text.includes(one))).map(([k]) => k), byId.map((r) => r.status)];
        }
        return out;
      };
      const all = ['advice', 'report'];
      const theirs = { COACH: [all, [200, 200]], ASSISTANT: [all, [200, 200]], ADMIN: [all, [200, 200]] };
      const others = { OTHER_COACH: [[], [404, 404]], COACH_WITH_CHILD: [[], [404, 404]], OTHER_CLUB: [[], [404, 404]], THEIR_COACH: [[], [404, 404]], TEAM_PARENT: [[], [403, 403]] };
      const told = { made: await readers() } as Row;
      await patch(match, { teamId: TEAM.a2 });
      told.moved = await readers();
      told.underTheMatch = (await call(tokenOf(OTHER_COACH), 'get', `${V1}/matches/${match}/recommendations`)).body.data;
      expect((await call(tokenOf(ADMIN), 'delete', `${V1}/matches/${match}`)).status).toBeLessThan(300);
      told.deleted = await readers();
      expect(told).toEqual({ made: { ...theirs, ...others }, moved: { ...theirs, ...others }, underTheMatch: [], deleted: { ...theirs, ...others } });
    });

    it('what is written by hand is filed the same way: with the team it names, else with its match’s; about a player, with neither', async () => {
      const match = await newMatch(), by = tokenOf(ADMIN);
      const advice = { agent: 'TACTICAL', kind: 'BY_HAND', content: {} }, report = { agent: 'MATCH_OPS', kind: 'BY_HAND', title: 'T', content: 'C' };
      const filed: Row = {};
      for (const [name, to, body] of [
        ['advice on the match', 'recommendations', { ...advice, matchId: match }], ['advice for a team', 'recommendations', { ...advice, teamId: TEAM.a2 }],
        ['advice for nobody', 'recommendations', advice], ['advice on a player called up', 'recommendations', { ...advice, matchId: match, playerId: CALLED_UP }],
        ['a report on the match', 'reports', { ...report, matchId: match }], ['a report for nobody', 'reports', report],
      ] as Array<[string, string, Row]>) {
        const r = await call(by, 'post', `${V1}/ai-ops/${to}`, body);
        expect([name, r.status]).toEqual([name, 201]);
        filed[name] = await system(async (tx) => (await tx[to === 'reports' ? 'aIReport' : 'aIRecommendation'].findUnique({ where: { id: r.body.data.id } })).teamId);
      }
      expect(filed).toEqual({
        'advice on the match': TEAM.a1, 'advice for a team': TEAM.a2, 'advice for nobody': null, 'advice on a player called up': null, 'a report on the match': TEAM.a1, 'a report for nobody': null,
      });
    });
  });
});
