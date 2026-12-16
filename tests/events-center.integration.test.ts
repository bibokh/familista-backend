/**
 * Events Center — on real PostgreSQL, through the real application, with row-level security on.
 *
 * A freshly migrated database owned by a role that is neither a superuser nor exempt from RLS. Pinned, each refusal
 * beside the admission it mirrors:
 *   · visibility: a draft and a scheduled publication reach nobody; a platform event reaches the clubs it targets
 *     (by club, country or team) and a public one every club; a club's internal event never leaves the club — through
 *     the routes and in the database itself;
 *   · authority: only the Owner organises platform events and decides publication; only a club administrator
 *     organises the club's events; a team coach enters only their team; every refused write is audited;
 *   · lifecycle: publish, schedule, the clock's states, complete, cancel, archive; a stale edit is 409;
 *   · eligibility: age bands, target teams, per-club limits, duplicates;
 *   · concurrency: eight clubs racing for three places get exactly three, the rest wait in order, and a withdrawal
 *     promotes the first of them;
 *   · results, leaderboard (another club's player minimised), certificates kept to their club;
 *   · notices in the inbox, the team's calendar entry (it follows a move and leaves on cancel), and the lifecycle worker;
 *   · the platform design: the Owner's alone, versioned, and drawn by every event that chose no look of its own.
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
const ROLE = `fam_ev_${tag}`, PASSWORD = `pw_${randomBytes(12).toString('hex')}`, DB = `fam_ev_${tag}`;
const ROOT = path.join(__dirname, '..');
const EV = '/api/v1/events';
type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

function urlFor(database: string, user?: string, password?: string): string {
  const u = new URL(ADMIN_URL || 'postgresql://placeholder@localhost:5432/postgres');
  u.pathname = `/${database}`;
  if (user) { u.username = user; u.password = password ?? ''; }
  return u.toString();
}

const C1 = `ev-c1-${tag}`, C2 = `ev-c2-${tag}`, C3 = `ev-c3-${tag}`;
const RACE = Array.from({ length: 8 }, (_, i) => `ev-r${i}-${tag}`);
const T = { u12: `ev-t-u12-${tag}`, u19: `ev-t-u19-${tag}`, c2u13: `ev-t-c2u13-${tag}`, c3u15: `ev-t-c3u15-${tag}` };
const P = { kid: `ev-p-kid-${tag}`, kid2: `ev-p-kid2-${tag}`, c2kid: `ev-p-c2kid-${tag}`, old: `ev-p-old-${tag}` };

const U = {
  owner:  { id: `ev-owner-${tag}`, role: 'SUPER_ADMIN', clubId: C1 },
  adm1:   { id: `ev-adm1-${tag}`,  role: 'CLUB_ADMIN',  clubId: C1 },
  coach:  { id: `ev-coach-${tag}`, role: 'HEAD_COACH',  clubId: C1 },
  player: { id: `ev-plyr-${tag}`,  role: 'PLAYER',      clubId: C1 },
  adm2:   { id: `ev-adm2-${tag}`,  role: 'CLUB_ADMIN',  clubId: C2 },
  adm3:   { id: `ev-adm3-${tag}`,  role: 'CLUB_ADMIN',  clubId: C3 },
  ...Object.fromEntries(RACE.map((c, i) => [`race${i}`, { id: `ev-race${i}-${tag}`, role: 'CLUB_ADMIN', clubId: c }])),
} as Record<string, { id: string; role: string; clubId: string }>;

const hours = (h: number) => new Date(Date.now() + h * 3_600_000).toISOString();
const dob = (age: number) => { const d = new Date(); d.setUTCFullYear(d.getUTCFullYear() - age); d.setUTCMonth(0, 1); return d; };

suite('Events Center on real PostgreSQL', () => {
  let admin: PrismaClient;
  let db: PrismaClient;
  let app: Application;
  let signToken: (kind: string, claims: Row, opts: Row) => string;

  const as = (who: string) => {
    const auth = `Bearer ${signToken('access', { sub: U[who].id, role: U[who].role }, { expiresIn: '10m' })}`;
    return {
      get: (p: string) => request(app).get(p).set('Authorization', auth),
      post: (p: string, b: Row = {}) => request(app).post(p).set('Authorization', auth).send(b),
      patch: (p: string, b: Row = {}) => request(app).patch(p).set('Authorization', auth).send(b),
      put: (p: string, b: Row = {}) => request(app).put(p).set('Authorization', auth).send(b),
    };
  };
  const system = (fn: (tx: any) => Promise<any>): Promise<any> => db.$transaction(async (tx) => { // eslint-disable-line @typescript-eslint/no-explicit-any
    await tx.$executeRaw`SELECT set_config('familista.rls_mode', 'system', true)`;
    return fn(tx);
  });
  const asClub = (club: string, fn: (tx: any) => Promise<any>): Promise<any> => db.$transaction(async (tx) => { // eslint-disable-line @typescript-eslint/no-explicit-any
    await tx.$executeRaw`SELECT set_config('familista.rls_mode', 'club', true), set_config('familista.club_id', ${club}, true)`;
    return fn(tx);
  });
  const rejected = () => db.platformAuditLog.count({ where: { result: 'REJECTED', action: { startsWith: 'events.' } } });

  const platformEvent = (over: Row = {}) => ({
    scope: 'PLATFORM', category: 'TOURNAMENT', participation: 'TEAM', visibility: 'PUBLIC',
    title: 'Familista Club Cup', subtitle: 'Official tournament', startsAt: hours(72), endsAt: hours(96), ...over,
  });
  async function createPublished(who: string, body: Row): Promise<Row> {
    const c = await as(who).post(`${EV}/manage`, body);
    expect([c.status, c.body.message]).toEqual([201, undefined]);
    const p = await as(who).post(`${EV}/manage/${c.body.data.id}/publish`, {});
    expect(p.status).toBe(200);
    return p.body.data;
  }

  beforeAll(async () => {
    admin = new PrismaClient({ datasources: { db: { url: ADMIN_URL } } });
    await admin.$executeRawUnsafe(`CREATE ROLE "${ROLE}" LOGIN NOSUPERUSER NOBYPASSRLS CREATEDB PASSWORD '${PASSWORD}'`);
    await admin.$executeRawUnsafe(`CREATE DATABASE "${DB}" OWNER "${ROLE}"`);
    const url = urlFor(DB, ROLE, PASSWORD);
    const m = spawnSync('npx', ['prisma', 'migrate', 'deploy', '--schema=prisma/schema.prisma'], { cwd: ROOT, env: { ...process.env, DATABASE_URL: url, DIRECT_URL: url }, encoding: 'utf8', timeout: 180_000 });
    if (m.status !== 0) throw new Error(`prisma migrate deploy failed: ${m.stderr}`);
    db = new PrismaClient({ datasources: { db: { url } } });
    await system(async (tx) => {
      await tx.club.create({ data: { id: C1, name: 'Familista FC', city: 'Berlin', country: 'Germany' } });
      await tx.club.create({ data: { id: C2, name: 'Lisboa SC', city: 'Lisbon', country: 'Portugal' } });
      await tx.club.create({ data: { id: C3, name: 'Hamburg United', city: 'Hamburg', country: 'Germany' } });
      for (const [i, c] of RACE.entries()) await tx.club.create({ data: { id: c, name: `Race Club ${i}`, city: 'X', country: 'Spain' } });
      await tx.team.create({ data: { id: T.u12, clubId: C1, name: 'U13', kind: 'ACADEMY_U13' } });
      await tx.team.create({ data: { id: T.u19, clubId: C1, name: 'U19', kind: 'ACADEMY_U19' } });
      await tx.team.create({ data: { id: T.c2u13, clubId: C2, name: 'Sub-13', kind: 'ACADEMY_U13' } });
      await tx.team.create({ data: { id: T.c3u15, clubId: C3, name: 'U15', kind: 'ACADEMY_U15' } });
      for (const [i, c] of RACE.entries()) await tx.team.create({ data: { id: `ev-rt${i}-${tag}`, clubId: c, name: `U13 ${i}`, kind: 'ACADEMY_U13' } });
      for (const [k, u] of Object.entries(U)) {
        await tx.user.create({ data: { id: u.id, clubId: u.clubId, email: `${u.id}@test.invalid`, passwordHash: 'x', firstName: 'EV', lastName: k, role: u.role } });
      }
      await tx.membership.create({ data: { userId: U.adm1.id, clubId: C1, role: 'CLUB_ADMIN' } });
      await tx.membership.create({ data: { userId: U.coach.id, clubId: C1, teamId: T.u12, role: 'HEAD_COACH' } });
      await tx.membership.create({ data: { userId: U.player.id, clubId: C1, role: 'PLAYER' } });
      await tx.membership.create({ data: { userId: U.adm2.id, clubId: C2, role: 'CLUB_ADMIN' } });
      await tx.membership.create({ data: { userId: U.adm3.id, clubId: C3, role: 'CLUB_ADMIN' } });
      for (const [i, c] of RACE.entries()) await tx.membership.create({ data: { userId: U[`race${i}`].id, clubId: c, role: 'CLUB_ADMIN' } });
      const player = (id: string, clubId: string, teamId: string, first: string, last: string, age: number) => tx.player.create({ data: {
        id, clubId, teamId, firstName: first, lastName: last, number: 7, position: 'ST' as const, nationality: 'DE', flag: 'de', dateOfBirth: dob(age), height: 150, weight: 40,
      } });
      await player(P.kid, C1, T.u12, 'Lena', 'Kraus', 11);
      await player(P.kid2, C1, T.u12, 'Jonas', 'Weber', 11);
      await player(P.c2kid, C2, T.c2u13, 'Rui', 'Costa', 12);
      await player(P.old, C1, T.u19, 'Max', 'Senior', 18);
    });
    process.env.DATABASE_URL = url; process.env.DIRECT_URL = url; process.env.DB_RLS_CONTEXT = 'on';
    process.env.RATE_ACCOUNT_CAPACITY = '2000'; process.env.RATE_IP_CAPACITY = '5000'; process.env.RATE_TENANT_CAPACITY = '5000';
    /* eslint-disable @typescript-eslint/no-var-requires */
    signToken = require('../src/security/jwt-tokens').signToken;
    app = require('../src/app').createApp();
    /* eslint-enable @typescript-eslint/no-var-requires */
  }, 240_000);

  afterAll(async () => {
    await db?.$disconnect();
    await require('../src/config/database').prisma.$disconnect().catch(() => undefined); // eslint-disable-line @typescript-eslint/no-var-requires
    await admin?.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${DB}" WITH (FORCE)`).catch(() => undefined);
    await admin?.$executeRawUnsafe(`DROP ROLE IF EXISTS "${ROLE}"`).catch(() => undefined);
    await admin?.$disconnect();
  });

  it('a draft reaches nobody; a published platform event reaches the clubs it targets, a public one every club', async () => {
    expect((await request(app).get(EV)).status).toBe(401);
    const draft = (await as('owner').post(`${EV}/manage`, platformEvent({ title: 'Draft cup' }))).body.data;
    expect(draft.storedStatus).toBe('DRAFT');
    expect((await as('adm1').get(`${EV}/${draft.id}`)).status).toBe(404);

    const byCountry = await createPublished('owner', platformEvent({ title: 'German cup', visibility: 'TARGETED', targetCountries: ['germany'] }));
    const byTeam = await createPublished('owner', platformEvent({ title: 'Lisbon U13 day', visibility: 'TARGETED', targetTeamIds: [T.c2u13] }));
    const open = await createPublished('owner', platformEvent({ title: 'World open' }));
    expect(byCountry.status).toBe('REGISTRATION_OPEN');

    const titles = async (who: string) => ((await as(who).get(`${EV}?pageSize=50`)).body.data.rows as Row[]).map((r) => r.title).sort();
    expect(await titles('adm1')).toEqual(['German cup', 'World open']);
    expect(await titles('adm3')).toEqual(['German cup', 'World open']);
    expect(await titles('adm2')).toEqual(['Lisbon U13 day', 'World open']);
    expect((await as('adm2').get(`${EV}/${byCountry.id}`)).status).toBe(404);
    expect((await as('player').get(`${EV}/${open.id}`)).status).toBe(200);
    expect((await as('adm1').get(`${EV}/${byTeam.id}`)).status).toBe(404);

    // A scheduled publication is unseen until its time.
    const later = (await as('owner').post(`${EV}/manage`, platformEvent({ title: 'Later' }))).body.data;
    const sch = await as('owner').post(`${EV}/manage/${later.id}/publish`, { publishAt: hours(24) });
    expect(sch.body.data.storedStatus).toBe('SCHEDULED');
    expect((await as('adm1').get(`${EV}/${later.id}`)).status).toBe(404);
  });

  it('a club\'s internal event never leaves the club — through the routes and in the database', async () => {
    const ev = await createPublished('adm1', { category: 'ADMINISTRATIVE_SOCIAL', participation: 'INDIVIDUAL', title: 'Members evening', startsAt: hours(30), endsAt: hours(33) });
    expect(ev.scope).toBe('CLUB');
    expect((await as('player').get(`${EV}/${ev.id}`)).status).toBe(200);
    expect((await as('adm2').get(`${EV}/${ev.id}`)).status).toBe(404);
    expect((await as('adm2').get(`${EV}?pageSize=50`)).body.data.rows.map((r: Row) => r.id)).not.toContain(ev.id);
    // Underneath the application: club mode for another club reads no row of it, and cannot write one.
    expect(await asClub(C2, (tx) => tx.famEvent.count({ where: { id: ev.id } }))).toBe(0);
    expect(await asClub(C1, (tx) => tx.famEvent.count({ where: { id: ev.id } }))).toBe(1);
    await expect(asClub(C2, (tx) => tx.famEvent.update({ where: { id: ev.id }, data: { title: 'x' } }))).rejects.toThrow();
    await expect(asClub(C2, (tx) => tx.famEvent.create({ data: { scope: 'PLATFORM', category: 'CUSTOM', title: 'forged', startsAt: new Date(), endsAt: new Date(Date.now() + 1000), visibility: 'PUBLIC' } }))).rejects.toThrow();
    // No context at all is nothing.
    expect(await db.famEvent.count()).toBe(0);
  });

  it('authority: only the Owner organises platform events and decides publication; only a club administrator organises the club\'s; refusals are audited', async () => {
    const before = await rejected();
    expect((await as('adm1').post(`${EV}/manage`, platformEvent())).status).toBe(403);
    expect((await as('coach').post(`${EV}/manage`, { category: 'CUSTOM', participation: 'TEAM', title: 'Coach event', startsAt: hours(5), endsAt: hours(6) })).status).toBe(403);
    expect((await as('player').post(`${EV}/manage`, { category: 'CUSTOM', participation: 'TEAM', title: 'Player event', startsAt: hours(5), endsAt: hours(6) })).status).toBe(403);
    const mine = (await as('adm1').post(`${EV}/manage`, { category: 'FRIENDLY_MATCH', participation: 'TEAM', title: 'Friendly', startsAt: hours(5), endsAt: hours(6) })).body.data;
    // Another club's event does not exist for it: no existence is confirmed across clubs.
    expect((await as('adm2').patch(`${EV}/manage/${mine.id}`, { version: 1, title: 'Taken over' })).status).toBe(404);
    expect((await as('adm2').post(`${EV}/control/events/${mine.id}/publication`, { decision: 'APPROVED' })).status).toBe(403);
    // The Owner is checked before the request is read: a malformed request from anyone else is a refusal, never a 400.
    expect((await as('adm2').post(`${EV}/control/events/${mine.id}/publication`, { decision: 'MAYBE' })).status).toBe(403);
    expect((await as('adm1').get(`${EV}/control/events?pageSize=99999`)).status).toBe(403);
    expect((await as('adm1').get(`${EV}/control/overview`)).status).toBe(403);
    expect((await as('player').get(`${EV}/history`)).status).toBe(403);
    expect(await rejected()).toBe(before + 5);   // the five refused writes; refused reads answer 403 and write nothing
    // Optimistic edits: the second writer of the same version is refused.
    expect((await as('adm1').patch(`${EV}/manage/${mine.id}`, { version: 1, title: 'Friendly v2' })).status).toBe(200);
    expect((await as('adm1').patch(`${EV}/manage/${mine.id}`, { version: 1, title: 'Friendly stale' })).status).toBe(409);
    // Fields the server owns cannot be set by a client.
    const forged = await as('adm1').post(`${EV}/manage`, { category: 'CUSTOM', participation: 'TEAM', title: 'Forged', startsAt: hours(5), endsAt: hours(6), ownerClubId: C2, status: 'ACTIVE', registeredCount: 99, publication: 'APPROVED' });
    expect(forged.body.data).toMatchObject({ storedStatus: 'DRAFT', registeredCount: 0, publication: 'NONE', isOwnClub: true });
  });

  it('a club event goes outside its club only once the Owner approves', async () => {
    const ev = await createPublished('adm1', { category: 'TALENT_DISCOVERY', participation: 'INDIVIDUAL', visibility: 'PUBLIC', title: 'Open trials', startsAt: hours(48), endsAt: hours(52), ageMin: 8, ageMax: 16 });
    expect(ev.publication).toBe('PENDING');
    expect((await as('adm2').get(`${EV}/${ev.id}`)).status).toBe(404);
    expect((await as('owner').get(`${EV}/control/approvals`)).body.data.rows.map((r: Row) => r.id)).toContain(ev.id);
    const ok = await as('owner').post(`${EV}/control/events/${ev.id}/publication`, { decision: 'APPROVED', note: 'Fine' });
    expect(ok.body.data.publication).toBe('APPROVED');
    expect((await as('adm2').get(`${EV}/${ev.id}`)).status).toBe(200);
    // The organiser's creator is told.
    expect(await db.userNotification.count({ where: { userId: U.adm1.id, kind: 'EVENT_UPDATED' } })).toBeGreaterThanOrEqual(1);
  });

  it('the entry list names what each team already has then: its Match Center fixtures and training, never another club\'s', async () => {
    const start = Date.now() + 30 * 3_600_000, end = start + 4 * 3_600_000, M = 60_000;
    const comp = `ev-comp-${tag}`;
    await system(async (tx) => {
      await tx.competition.create({ data: { id: comp, name: 'Berlin Youth League', code: `BYL-${tag}`, season: '2026' } });
      const fx = (id: string, home: string, away: string, kick: number, status = 'SCHEDULED') =>
        tx.fixture.create({ data: { id: `${id}-${tag}`, competitionId: comp, homeTeamId: home, awayTeamId: away, scheduledAt: new Date(kick), status } });
      await fx('fx-in', T.u12, T.c2u13, start + 60 * M);           // kicks off while the event runs
      await fx('fx-before', T.c2u13, T.u12, start - 90 * M);       // still being played when it starts
      await fx('fx-early', T.u12, T.c2u13, start - 180 * M);       // over before it starts
      await fx('fx-off', T.u12, T.c2u13, start + 120 * M, 'CANCELLED');
      await fx('fx-c3', T.c3u15, T.c2u13, start + 60 * M);         // another club's match: not this club's business
      await tx.trainingSession.create({ data: { id: `ts-in-${tag}`, clubId: C1, teamId: T.u12, title: 'Finishing drills', scheduledAt: new Date(start + 30 * M), duration: 90 } });
      await tx.trainingSession.create({ data: { id: `ts-after-${tag}`, clubId: C1, teamId: T.u12, title: 'Recovery', scheduledAt: new Date(end + M), duration: 60 } });
      await tx.trainingSession.create({ data: { id: `ts-c2-${tag}`, clubId: C2, teamId: T.c2u13, title: 'Lisbon session', scheduledAt: new Date(start + 30 * M), duration: 60 } });
    });
    const ev = await createPublished('owner', platformEvent({ title: 'Clash check cup', ageMin: 12, ageMax: 16, startsAt: new Date(start).toISOString(), endsAt: new Date(end).toISOString() }));

    const mine = (await as('coach').get(`${EV}/${ev.id}/options`)).body.data;
    const u12 = (mine.candidates as Row[]).find((c) => c.id === T.u12) as Row;
    expect((u12.clashes as Row[]).map((c) => [c.kind, c.id, c.title])).toEqual([
      ['MATCH', `fx-before-${tag}`, 'Berlin Youth League'], ['TRAINING', `ts-in-${tag}`, 'Finishing drills'], ['MATCH', `fx-in-${tag}`, 'Berlin Youth League']]);
    // nothing of the other clubs: not their teams, their sessions or their own matches
    const text = JSON.stringify(mine);
    for (const leak of [T.c2u13, T.c3u15, `ts-c2-${tag}`, `fx-c3-${tag}`, 'Lisbon session']) expect(text).not.toContain(leak);

    // the other club sees its own team's side of the same fixtures, and its own session, and nothing of the first club's
    const theirs = (await as('adm2').get(`${EV}/${ev.id}/options`)).body.data;
    const c2 = (theirs.candidates as Row[]).find((c) => c.id === T.c2u13) as Row;
    expect((c2.clashes as Row[]).map((c) => c.id)).toEqual([`fx-before-${tag}`, `ts-c2-${tag}`, `fx-c3-${tag}`, `fx-in-${tag}`]);
    expect(JSON.stringify(theirs)).not.toContain('Finishing drills');
  });

  it('entering: a coach enters their own team, eligibility is checked, the team\'s calendar gets the event', async () => {
    const ev = await createPublished('owner', platformEvent({ title: 'U12–U16 cup', ageMin: 12, ageMax: 16, capacity: 10, maxPerClub: 1 }));
    const opts = (await as('coach').get(`${EV}/${ev.id}/options`)).body.data;
    expect(opts.candidates.map((c: Row) => [c.id, c.eligible])).toEqual([[T.u12, true]]);   // only the coach's team
    const adminOpts = (await as('adm1').get(`${EV}/${ev.id}/options`)).body.data.candidates as Row[];
    expect(adminOpts.find((c) => c.id === T.u19)).toMatchObject({ eligible: false, reason: 'Outside the event\'s age groups' });
    expect((await as('coach').post(`${EV}/${ev.id}/registrations`, { participantType: 'TEAM', teamId: T.u19 })).status).toBe(403);
    expect((await as('adm1').post(`${EV}/${ev.id}/registrations`, { participantType: 'TEAM', teamId: T.u19 })).status).toBe(409);
    expect((await as('adm1').post(`${EV}/${ev.id}/registrations`, { participantType: 'INDIVIDUAL', playerId: P.kid })).status).toBe(400);
    expect((await as('adm2').post(`${EV}/${ev.id}/registrations`, { participantType: 'TEAM', teamId: T.u12 })).status).toBe(404);
    const ok = await as('coach').post(`${EV}/${ev.id}/registrations`, { participantType: 'TEAM', teamId: T.u12 });
    expect([ok.status, ok.body.data.status]).toEqual([201, 'REGISTERED']);
    expect((await as('coach').post(`${EV}/${ev.id}/registrations`, { participantType: 'TEAM', teamId: T.u12 })).status).toBe(409);
    const cal = await asClub(C1, (tx) => tx.clubCalendarEntry.findMany({ where: { externalRef: { startsWith: `fam-event:${ev.id}:` } } }));
    expect(cal).toHaveLength(1);
    expect(cal[0]).toMatchObject({ teamId: T.u12, title: 'U12–U16 cup' });
    expect(await db.userNotification.count({ where: { userId: U.coach.id, kind: 'EVENT_REGISTRATION' } })).toBe(1);
    const detail = (await as('coach').get(`${EV}/${ev.id}`)).body.data;
    expect(detail.entries).toHaveLength(1);
    expect(detail.event.registeredCount).toBe(1);
    // Leaving takes the calendar entry away.
    const w = await as('coach').post(`${EV}/${ev.id}/registrations/${ok.body.data.id}/withdraw`, { reason: 'Clash' });
    expect(w.body.data.status).toBe('WITHDRAWN');
    expect(await asClub(C1, (tx) => tx.clubCalendarEntry.count({ where: { externalRef: { startsWith: `fam-event:${ev.id}:` } } }))).toBe(0);
  });

  it('eight clubs racing for three places get exactly three; the rest wait in order; a withdrawal promotes the first', async () => {
    const ev = await createPublished('owner', platformEvent({ title: 'Race cup', capacity: 3 }));
    const results = await Promise.all(RACE.map((_, i) => as(`race${i}`).post(`${EV}/${ev.id}/registrations`, { participantType: 'TEAM', teamId: `ev-rt${i}-${tag}` })));
    expect(results.every((r) => r.status === 201)).toBe(true);
    const statuses = results.map((r) => r.body.data.status);
    expect(statuses.filter((s) => s === 'REGISTERED')).toHaveLength(3);
    expect(statuses.filter((s) => s === 'WAITLISTED')).toHaveLength(5);
    const row = await system((tx) => tx.famEvent.findUnique({ where: { id: ev.id } }));
    expect([row.registeredCount, row.waitlistCount]).toEqual([3, 5]);
    const waiting = await system((tx) => tx.famEventRegistration.findMany({ where: { eventId: ev.id, status: 'WAITLISTED' }, orderBy: { waitlistedAt: 'asc' } }));
    const winner = results.findIndex((r) => r.body.data.status === 'REGISTERED');
    const w = await as(`race${winner}`).post(`${EV}/${ev.id}/registrations/${results[winner].body.data.id}/withdraw`, {});
    expect(w.body.data.promoted).toBe(1);
    const promoted = await system((tx) => tx.famEventRegistration.findUnique({ where: { id: waiting[0].id } }));
    expect(promoted.status).toBe('REGISTERED');
    const after = await system((tx) => tx.famEvent.findUnique({ where: { id: ev.id } }));
    expect([after.registeredCount, after.waitlistCount]).toEqual([3, 4]);
    // A club's entries are its own, in the database.
    expect(await asClub(RACE[0], (tx) => tx.famEventRegistration.count({ where: { eventId: ev.id } }))).toBe(1);
  });

  it('results, a leaderboard that minimises another club\'s player, certificates kept to their club', async () => {
    const ev = await createPublished('owner', platformEvent({
      title: 'Skills day', category: 'TRAINING_CHALLENGE', participation: 'INDIVIDUAL', ageMin: 10, ageMax: 14,
      startsAt: hours(-1), endsAt: hours(3), registrationClosesAt: hours(2),
    }));
    expect(ev.status).toBe('ACTIVE');
    const r1 = (await as('adm1').post(`${EV}/${ev.id}/registrations`, { participantType: 'INDIVIDUAL', playerId: P.kid })).body.data;
    const r2 = (await as('adm2').post(`${EV}/${ev.id}/registrations`, { participantType: 'INDIVIDUAL', playerId: P.c2kid })).body.data;
    expect((await as('adm1').post(`${EV}/${ev.id}/registrations`, { participantType: 'INDIVIDUAL', playerId: P.old })).status).toBe(409);
    expect((await as('adm1').put(`${EV}/manage/${ev.id}/results`, { entries: [{ registrationId: r1.id, rank: 1 }] })).status).toBe(403);
    expect((await as('owner').put(`${EV}/manage/${ev.id}/results`, { entries: [
      { registrationId: r2.id, rank: 1, score: 98.5, scoreUnit: 'pts' }, { registrationId: r1.id, rank: 2, score: 91, scoreUnit: 'pts' },
    ] })).status).toBe(200);
    const board = (await as('adm1').get(`${EV}/${ev.id}/leaderboard`)).body.data.rows as Row[];
    expect(board.map((b) => [b.position, b.name, b.ownClub])).toEqual([[1, 'Rui C.', false], [2, 'Lena Kraus', true]]);
    const asOwner = (await as('owner').get(`${EV}/manage/${ev.id}/participants`)).body.data.rows as Row[];
    expect(asOwner.map((r) => r.player.name).sort()).toEqual(['Lena Kraus', 'Rui Costa']);

    const aw = await as('owner').post(`${EV}/manage/${ev.id}/awards`, { registrationIds: [r1.id, r2.id], kind: 'CERTIFICATE', title: 'Participation certificate' });
    expect(aw.body.data.issued).toBe(2);
    expect((await as('owner').post(`${EV}/manage/${ev.id}/awards`, { registrationIds: [r1.id], kind: 'CERTIFICATE', title: 'Participation certificate' })).body.data.issued).toBe(0);
    const mine = (await as('adm1').get(`${EV}/awards`)).body.data;
    expect(mine.rows.map((w: Row) => w.recipient)).toEqual(['Lena Kraus']);
    expect(mine.rows[0].serial).toMatch(/^FAM-[0-9A-F]{12}$/);
    expect(await asClub(C2, (tx) => tx.famEventAward.count({ where: { eventId: ev.id } }))).toBe(1);
    const hist = (await as('adm1').get(`${EV}/history`)).body.data;
    expect(hist.rows.find((h: Row) => h.event.id === ev.id)).toMatchObject({ result: { rank: 2 }, awards: 1 });
    expect(await db.userNotification.count({ where: { userId: U.adm2.id, kind: 'EVENT_RESULT' } })).toBeGreaterThanOrEqual(2);
  });

  it('lifecycle: cancel tells the entrants, archive follows, the worker stores the clock\'s state and announces once', async () => {
    const ev = await createPublished('owner', platformEvent({ title: 'Winter camp', category: 'TRAINING_CAMP', participation: 'CLUB', startsAt: hours(100), endsAt: hours(120) }));
    expect((await as('coach').post(`${EV}/${ev.id}/registrations`, { participantType: 'CLUB' })).status).toBe(403);
    expect((await as('adm3').post(`${EV}/${ev.id}/registrations`, { participantType: 'CLUB' })).status).toBe(201);
    // The organiser moves, renames and relocates it: the entered club's calendar follows, and cancelling takes it out.
    const calOf = () => asClub(C3, (tx) => tx.clubCalendarEntry.findMany({ where: { externalRef: { startsWith: `fam-event:${ev.id}:` } } }));
    expect((await calOf()).map((c: Row) => [c.title, c.startsAt.toISOString()])).toEqual([['Winter camp', ev.startsAt]]);
    const [from, to] = [hours(110), hours(130)];
    const edit = await as('owner').patch(`${EV}/manage/${ev.id}`, { version: ev.version, title: 'Winter camp, Porto', location: 'Porto', startsAt: from, endsAt: to });
    expect(edit.status).toBe(200);
    expect((await calOf()).map((c: Row) => [c.title, c.location, c.startsAt.toISOString(), c.endsAt.toISOString()]))
      .toEqual([['Winter camp, Porto', 'Porto', from, to]]);
    expect((await as('owner').post(`${EV}/manage/${ev.id}/archive`, {})).status).toBe(409);
    expect((await as('owner').post(`${EV}/manage/${ev.id}/cancel`, { reason: 'Pitch closed' })).body.data.status).toBe('CANCELLED');
    expect(await db.userNotification.count({ where: { userId: U.adm3.id, kind: 'EVENT_UPDATED', title: 'Cancelled: Winter camp, Porto' } })).toBe(1);
    expect(await calOf()).toHaveLength(0);
    expect((await as('owner').post(`${EV}/manage/${ev.id}/archive`, {})).body.data.status).toBe('ARCHIVED');
    expect((await as('adm3').get(`${EV}?tab=archive`)).body.data.rows.map((r: Row) => r.id)).toContain(ev.id);

    // The worker: a published event whose start has passed is stored as ACTIVE; every announcement is sent once.
    const live = await createPublished('owner', platformEvent({ title: 'Clock cup', startsAt: hours(1), endsAt: hours(5) }));
    await system((tx) => tx.famEvent.update({ where: { id: live.id }, data: { startsAt: new Date(Date.now() - 60_000), reminderHours: 2 } }));
    const { eventsLifecycleTick } = require('../src/workers/events-lifecycle.worker'); // eslint-disable-line @typescript-eslint/no-var-requires
    await eventsLifecycleTick(new Date());
    const stored = await system((tx) => tx.famEvent.findUnique({ where: { id: live.id } }));
    expect(stored.status).toBe('ACTIVE');
    expect(stored.announcedAt).not.toBeNull();
    const notices = await db.userNotification.count({ where: { kind: 'EVENT_PUBLISHED', title: 'New event: Clock cup' } });
    expect(notices).toBeGreaterThanOrEqual(3);
    await eventsLifecycleTick(new Date());
    expect(await db.userNotification.count({ where: { kind: 'EVENT_PUBLISHED', title: 'New event: Clock cup' } })).toBe(notices);
  });

  it('the Owner\'s overview counts rows; calendar and upcoming read the same visibility', async () => {
    const ov = (await as('owner').get(`${EV}/control/overview`)).body.data;
    expect(ov.events.total).toBe(await system((tx) => tx.famEvent.count()));
    expect(ov.entries.byStatus.REGISTERED).toBe(await system((tx) => tx.famEventRegistration.count({ where: { status: 'REGISTERED' } })));
    const taking = await system((tx) => tx.$queryRawUnsafe(`SELECT count(DISTINCT "clubId")::int AS n FROM "FamEventRegistration" WHERE status IN ('REGISTERED', 'WAITLISTED')`));
    expect(taking[0].n).toBeGreaterThan(1);
    expect(ov.entries.clubsTakingPart).toBe(taking[0].n);
    const cal = (await as('adm2').get(`${EV}/calendar?from=${encodeURIComponent(hours(-48))}&to=${encodeURIComponent(hours(24 * 30))}`)).body.data;
    expect(cal.events.map((e: Row) => e.title)).not.toContain('German cup');
    expect(cal.events.map((e: Row) => e.title)).toContain('World open');
    const up = (await as('adm1').get(`${EV}/upcoming?limit=10`)).body.data.rows as Row[];
    expect(up.every((e) => new Date(e.startsAt).getTime() > Date.now())).toBe(true);
    expect((await as('adm1').get(`${EV}/calendar?from=${encodeURIComponent(hours(0))}&to=${encodeURIComponent(hours(24 * 90))}`)).status).toBe(400);
  });

  it('the Owner counts and filters by the state a reader is shown now, not a stored status the worker has not moved yet', async () => {
    /* eslint-disable @typescript-eslint/no-var-requires */
    const { effectiveStatus, effectiveStatusWhere } = require('../src/events-center/rules');
    /* eslint-enable @typescript-eslint/no-var-requires */
    const now = new Date();
    const h = (n: number) => new Date(now.getTime() + n * 3_600_000);
    // Every stored state, at every place the clock can be: before publication, inside and outside the registration
    // window, running, over. The stored status is deliberately stale for the time-driven ones.
    const stored = ['DRAFT', 'SCHEDULED', 'REGISTRATION_OPEN', 'ACTIVE', 'COMPLETED', 'CANCELLED', 'ARCHIVED'];
    const shapes = [
      { publishedAt: null, startsAt: h(48), endsAt: h(50) },
      { publishedAt: h(5), startsAt: h(48), endsAt: h(50) },
      { publishedAt: h(-5), startsAt: h(48), endsAt: h(50) },
      { publishedAt: h(-5), startsAt: h(48), endsAt: h(50), registrationOpensAt: h(10) },
      { publishedAt: h(-5), startsAt: h(48), endsAt: h(50), registrationClosesAt: h(-1) },
      { publishedAt: h(-5), startsAt: h(48), endsAt: h(50), registrationOpensAt: h(-3), registrationClosesAt: h(20) },
      { publishedAt: h(-5), startsAt: h(-1), endsAt: h(3) },
      { publishedAt: h(-50), startsAt: h(-10), endsAt: h(-2) },
    ];
    await system(async (tx) => {
      let i = 0;
      for (const status of stored) for (const sh of shapes) {
        await tx.famEvent.create({ data: { scope: 'PLATFORM', category: 'CUSTOM', participation: 'TEAM', visibility: 'PUBLIC', title: `Clock ${i++}`, status, ...sh } });
      }
    });
    const rows = await system((tx) => tx.famEvent.findMany({ select: { status: true, publishedAt: true, startsAt: true, endsAt: true, registrationOpensAt: true, registrationClosesAt: true } }));
    const expected: Record<string, number> = {};
    for (const r of rows) { const st = effectiveStatus(r, now); expected[st] = (expected[st] ?? 0) + 1; }
    // Every state is exercised, and the query agrees with the rule on every row of the database.
    expect(Object.keys(expected).sort()).toEqual([...stored].sort());
    for (const st of stored) expect([st, await system((tx) => tx.famEvent.count({ where: effectiveStatusWhere(st, now) }))]).toEqual([st, expected[st]]);
    const ov = (await as('owner').get(`${EV}/control/overview`)).body.data;
    for (const st of stored) expect([st, ov.events.byStatus[st] ?? 0]).toEqual([st, expected[st]]);
    const live = (await as('owner').get(`${EV}/control/events?status=ACTIVE&q=Clock&pageSize=100`)).body.data;
    expect(live.total).toBe(rows.length ? (await system((tx) => tx.famEvent.count({ where: { AND: [effectiveStatusWhere('ACTIVE', now), { title: { startsWith: 'Clock' } }] } }))) : 0);
    expect(live.rows.every((e: Row) => e.status === 'ACTIVE')).toBe(true);
  });

  it('the Owner\'s control room opens any event, a club\'s internal one included, through the same detail route', async () => {
    const internal = await createPublished('adm2', { scope: 'CLUB', category: 'TRAINING_CHALLENGE', participation: 'TEAM', visibility: 'CLUB_INTERNAL', title: 'Lisbon internal', startsAt: hours(30), endsAt: hours(40) });
    const d = await as('owner').get(`${EV}/${internal.id}`);
    expect([d.status, d.body.data?.event?.title, d.body.data?.event?.canManage]).toEqual([200, 'Lisbon internal', true]);
    expect((await as('owner').get(`${EV}/${internal.id}/leaderboard`)).status).toBe(200);
    expect((await as('owner').get(`${EV}/manage/${internal.id}/participants`)).status).toBe(200);
    // The reverse control: an administrator of another club still cannot find it.
    expect((await as('adm1').get(`${EV}/${internal.id}`)).status).toBe(404);
  });

  it('the platform design: only the Owner changes it, a stale version is 409, events with no look of their own follow it', async () => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { forgetDesign } = require('../src/events-center/design.service');
    forgetDesign();
    const built = (await as('adm1').get(`${EV}/design`)).body.data;
    expect([built.version, built.defaultLayout]).toEqual([0, 'list']);
    const builtTournament = built.categories.find((c: Row) => c.category === 'TOURNAMENT');
    expect(builtTournament.source).toEqual({ accent: 'built-in', artwork: 'built-in' });

    const follows = await createPublished('owner', platformEvent({ title: 'Design follower', accent: null, artwork: null }));
    const own = await createPublished('owner', platformEvent({ title: 'Design own', accent: 'teal', artwork: 'sprint' }));
    expect(follows.accent).toBe(builtTournament.accent);

    const change = { version: 0, defaultLayout: 'grid', styles: { TOURNAMENT: { accent: 'rose', artwork: 'award' } } };
    const before = await rejected();
    const refused = await as('adm1').put(`${EV}/control/design`, change);
    expect(refused.status).toBe(403);
    expect(await rejected()).toBe(before + 1);
    // A malformed design from a club administrator is refused and audited, not answered with the schema's 400.
    expect((await as('adm1').put(`${EV}/control/design`, {})).status).toBe(403);
    expect(await rejected()).toBe(before + 2);
    expect((await as('coach').put(`${EV}/control/design`, change)).status).toBe(403);
    expect((await as('owner').put(`${EV}/control/design`, { ...change, styles: { TOURNAMENT: { accent: 'neon' } } })).status).toBe(400);

    const saved = await as('owner').put(`${EV}/control/design`, change);
    expect([saved.status, saved.body.data.version, saved.body.data.defaultLayout]).toEqual([200, 1, 'grid']);
    expect(saved.body.data.categories.find((c: Row) => c.category === 'TOURNAMENT')).toMatchObject({ accent: 'rose', artwork: 'award', source: { accent: 'platform', artwork: 'platform' } });
    // A second Owner session still holding version 0 cannot overwrite the change unseen.
    expect((await as('owner').put(`${EV}/control/design`, { ...change, defaultLayout: 'list' })).status).toBe(409);
    expect(await db.platformAuditLog.count({ where: { action: 'events.design.update', result: 'SUCCESS' } })).toBe(1);

    // Every club now draws the follower in the platform's look; the organiser's own choice still wins.
    const rows = (await as('adm2').get(`${EV}?tab=all&q=Design`)).body.data.rows as Row[];
    expect(rows.find((r) => r.id === follows.id)).toMatchObject({ accent: 'rose', artwork: 'award' });
    expect(rows.find((r) => r.id === own.id)).toMatchObject({ accent: 'teal', artwork: 'sprint' });
    expect((await as('adm2').get(`${EV}/design`)).body.data.defaultLayout).toBe('grid');
    forgetDesign();
  });

  it('global publishing and club events together: one Familista event in two clubs beside each club\'s own; drafts stay with their organisers', async () => {
    const Q = 'Publishing';
    const list = async (who: string, tab: string) => (await as(who).get(`${EV}?tab=${tab}&q=${Q}&pageSize=50`)).body.data as { rows: Row[]; counts: Record<string, number> };
    const titles = async (who: string, tab: string) => (await list(who, tab)).rows.map((r) => r.title as string).sort();

    // The Owner creates one global event; until it is published no club sees it.
    const gDraft = (await as('owner').post(`${EV}/manage`, platformEvent({ title: 'Publishing global cup' }))).body.data;
    expect([gDraft.storedStatus, gDraft.audience]).toEqual(['DRAFT', 'GLOBAL']);
    expect(await titles('adm1', 'all')).toEqual([]);
    expect(await titles('adm2', 'global')).toEqual([]);
    const gp = await as('owner').post(`${EV}/manage/${gDraft.id}/publish`, {});
    expect(gp.status).toBe(200);
    expect(['DRAFT', 'SCHEDULED']).not.toContain(gp.body.data.storedStatus);

    // Each club's administrator creates the club's own event: a draft first, seen by its organisers only.
    const local = async (who: string, title: string) => {
      const c = await as(who).post(`${EV}/manage`, { category: 'ADMINISTRATIVE_SOCIAL', participation: 'INDIVIDUAL', title, startsAt: hours(40), endsAt: hours(42) });
      expect([c.status, c.body.data.scope, c.body.data.storedStatus, c.body.data.audience]).toEqual([201, 'CLUB', 'DRAFT', 'CLUB']);
      return c.body.data as Row;
    };
    const l1 = await local('adm1', 'Publishing night Familista FC');
    const l2 = await local('adm2', 'Publishing night Lisboa SC');
    expect(await titles('adm1', 'club')).toEqual(['Publishing night Familista FC']);
    const draftRow = (await list('adm1', 'club')).rows[0];
    expect([draftRow.storedStatus, draftRow.canManage]).toEqual(['DRAFT', true]);
    // Negative controls: a member of the club does not see the draft, nor does the club's "All", nor the other club.
    expect(await titles('player', 'club')).toEqual([]);
    expect(await titles('adm1', 'all')).toEqual(['Publishing global cup']);
    expect(await titles('adm2', 'club')).toEqual(['Publishing night Lisboa SC']);
    expect((await as('player').get(`${EV}/${l1.id}`)).status).toBe(404);

    // Published, each club sees the global event beside its own, labelled by who it belongs to.
    for (const [who, ev] of [['adm1', l1], ['adm2', l2]] as const) {
      const p = await as(who).post(`${EV}/manage/${ev.id}/publish`, {});
      expect(p.status).toBe(200);
      expect(['DRAFT', 'SCHEDULED']).not.toContain(p.body.data.storedStatus);
    }
    expect(await titles('adm1', 'all')).toEqual(['Publishing global cup', 'Publishing night Familista FC']);
    expect(await titles('adm2', 'all')).toEqual(['Publishing global cup', 'Publishing night Lisboa SC']);
    expect(await titles('player', 'all')).toEqual(['Publishing global cup', 'Publishing night Familista FC']);
    const rows = (await list('adm2', 'all')).rows;
    expect(rows.find((r) => r.id === gDraft.id)).toMatchObject({ audience: 'GLOBAL', organiser: { type: 'PLATFORM', club: null }, isOwnClub: false, canManage: false });
    expect(rows.find((r) => r.id === l2.id)).toMatchObject({ audience: 'CLUB', organiser: { type: 'CLUB', club: { name: 'Lisboa SC' } }, isOwnClub: true, canManage: true });
    // A member is shown no publication bookkeeping; an organiser is.
    expect('publishedAt' in (await list('player', 'all')).rows[0]).toBe(false);
    expect(rows.find((r) => r.id === l2.id)?.publishedAt).toEqual(expect.any(String));
    // The filters: "Global events" holds Familista's alone, "Club events" the club's alone; the chips count the same.
    expect(await titles('adm1', 'global')).toEqual(['Publishing global cup']);
    expect(await titles('adm2', 'club')).toEqual(['Publishing night Lisboa SC']);
    const counts = (await list('adm1', 'all')).counts;
    expect([counts.all, counts.global, counts.club]).toEqual([2, 1, 1]);
    // A targeted Familista event says so.
    const targeted = await createPublished('owner', platformEvent({ title: 'Publishing Lisbon day', visibility: 'TARGETED', targetClubIds: [C2] }));
    expect(targeted.audience).toBe('TARGETED');
    expect(await titles('adm2', 'global')).toEqual(['Publishing Lisbon day', 'Publishing global cup']);
    expect(await titles('adm1', 'global')).toEqual(['Publishing global cup']);

    // Isolation: neither club can see, edit, cancel or publish the other's event, through the routes or underneath them.
    expect((await as('adm1').get(`${EV}/${l2.id}`)).status).toBe(404);
    expect((await as('adm2').get(`${EV}/${l1.id}`)).status).toBe(404);
    expect((await as('adm1').patch(`${EV}/manage/${l2.id}`, { version: l2.version, title: 'Taken' })).status).toBe(404);
    expect((await as('adm2').post(`${EV}/manage/${l1.id}/cancel`, { reason: 'Not mine' })).status).toBe(404);
    expect((await as('adm1').post(`${EV}/manage/${gDraft.id}/cancel`, { reason: 'Not mine' })).status).toBe(403);
    expect(await asClub(C1, (tx) => tx.famEvent.count({ where: { id: l2.id } }))).toBe(0);

    // The club edits and cancels its own; the cancellation shows, the other club's event is untouched.
    const own = (await as('adm1').get(`${EV}/${l1.id}`)).body.data.event;
    const edited = await as('adm1').patch(`${EV}/manage/${l1.id}`, { version: own.version, title: 'Publishing night Familista FC (moved)' });
    expect([edited.status, edited.body.data.title]).toEqual([200, 'Publishing night Familista FC (moved)']);
    expect((await as('adm1').post(`${EV}/manage/${l1.id}/cancel`, { reason: 'Hall unavailable' })).body.data.status).toBe('CANCELLED');
    expect((await list('player', 'all')).rows.find((r) => r.id === l1.id)).toMatchObject({ status: 'CANCELLED' });
    expect((await as('adm2').get(`${EV}/${l2.id}`)).body.data.event.status).not.toBe('CANCELLED');
  });

  it('a saved design survives a new session and a cold cache, reaches every club, and creates no event', async () => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { forgetDesign } = require('../src/events-center/design.service');
    const before = await system((tx) => tx.famEvent.count());
    const cur = (await as('owner').get(`${EV}/design`)).body.data;
    const saved = await as('owner').put(`${EV}/control/design`, { version: cur.version, defaultLayout: 'list', styles: { TOURNAMENT: { accent: 'violet', artwork: 'trophy' } } });
    expect([saved.status, saved.body.data.version]).toEqual([200, cur.version + 1]);
    // Nothing was created or published by saving a look.
    expect(await system((tx) => tx.famEvent.count())).toBe(before);
    // A cold worker (a refresh, another instance, a login tomorrow) reads it back from the database, not from memory.
    forgetDesign();
    const fresh = (await as('owner').get(`${EV}/design`)).body.data;
    expect([fresh.version, fresh.defaultLayout]).toEqual([cur.version + 1, 'list']);
    expect(fresh.categories.find((c: Row) => c.category === 'TOURNAMENT')).toMatchObject({ accent: 'violet', artwork: 'trophy' });
    const row = await system((tx) => tx.famEventDesign.findUnique({ where: { id: 1 } }));
    expect(row?.version).toBe(cur.version + 1);
    // Both clubs draw the global event in the new look.
    for (const who of ['adm1', 'adm2']) {
      const r = ((await as(who).get(`${EV}?tab=global&q=Publishing global`)).body.data.rows as Row[])[0];
      expect(r).toMatchObject({ title: 'Publishing global cup', accent: 'violet', artwork: 'trophy' });
    }
    forgetDesign();
  });
});
