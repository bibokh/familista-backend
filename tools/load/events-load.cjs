'use strict';
// Events Center — isolated load and scalability test
// ─────────────────────────────────────────────────────────────────────────────
// Builds a throwaway PostgreSQL database of a realistic size (1,000 clubs, 20,000 registered users, their teams,
// fixtures, training sessions, events and entries), runs the built application against it in its own process, and
// drives it over HTTP:
//
//   1. a read sweep at rising numbers of simultaneous users (closed loop, no think time), each one a different
//      registered user on every iteration, with one in ten iterations trying another club's data on purpose;
//   2. registration storms on one event while the read load runs: hundreds of clubs at once for 64 places with a
//      waitlist, one team entered twenty times at once, thirty withdrawals at once, and an event with no waitlist;
//   3. a short phase with PostgreSQL's auto_explain on, to keep the real plans of the queries the load ran.
//
// It checks, rather than assumes: every event a club is shown is one it may see (and a negative control proves the
// check can see a leak), every cross-club request is refused, the counters match the rows, and no entry belongs to
// a team of another club. It measures latency per route (p50/p95/p99), throughput, the application's memory, CPU
// and event-loop delay, and PostgreSQL's own statement statistics (pg_stat_statements).
//
// Isolation: it refuses any database that is not on this machine, creates its own role (no superuser, no
// BYPASSRLS) and database, and drops both at the end. It ignores any DATABASE_URL it was given.
//
//   LOAD_ADMIN_URL=postgresql://<superuser>@localhost:5433/postgres npm run build && node tools/load/events-load.cjs <out-dir>
//
// Optional: LOAD_CLUBS (1000), LOAD_USERS_PER_CLUB (20), LOAD_SWEEP ("25,50,100,200"), LOAD_PHASE_SECONDS (40),
// LOAD_PG_LOG (PostgreSQL's log file, for the plans; skipped if unreadable), LOAD_KEEP_DB=1 to keep the database.
// Needs PostgreSQL with shared_preload_libraries = 'pg_stat_statements, auto_explain' for the statement statistics
// and the plans; without them the test still runs and says what it could not measure.
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { fork, spawnSync } = require('child_process');
const { randomBytes } = require('crypto');

const ROOT = path.resolve(__dirname, '..', '..');
const OUT = path.resolve(process.argv[2] || path.join(os.tmpdir(), 'events-load'));
const ADMIN_URL = process.env.LOAD_ADMIN_URL || '';
const CLUBS = Number(process.env.LOAD_CLUBS || 1000);
const PER_CLUB = Number(process.env.LOAD_USERS_PER_CLUB || 20);
const SWEEP = (process.env.LOAD_SWEEP || '25,50,100,200').split(',').map(Number);
const PHASE_S = Number(process.env.LOAD_PHASE_SECONDS || 40);
const PG_LOG = process.env.LOAD_PG_LOG || '';
const PORT = 47990;

if (!ADMIN_URL) { console.error('LOAD_ADMIN_URL is required: a superuser URL of a local PostgreSQL'); process.exit(2); }
{
  const host = new URL(ADMIN_URL).hostname;
  if (!['localhost', '127.0.0.1', '::1', '[::1]'].includes(host)) {
    console.error(`Refusing ${host}: this test runs only against a PostgreSQL on this machine, never a shared or production one.`);
    process.exit(2);
  }
}
if (!fs.existsSync(path.join(ROOT, 'dist/app.js'))) { console.error('Build first: npm run build'); process.exit(2); }
fs.mkdirSync(OUT, { recursive: true });

const tag = randomBytes(3).toString('hex');
const ROLE = `fam_load_${tag}`, PASSWORD = `pw_${randomBytes(12).toString('hex')}`, DB = `fam_load_${tag}`;
const urlFor = (database, user, password) => {
  const u = new URL(ADMIN_URL); u.pathname = `/${database}`;
  if (user) { u.username = user; u.password = password || ''; }
  return u.toString();
};
const APP_URL = urlFor(DB, ROLE, PASSWORD);
const SECRETS = { JWT_ACCESS_SECRET: randomBytes(32).toString('hex'), JWT_REFRESH_SECRET: randomBytes(32).toString('hex') };
// The application's config module is loaded with the token signer; it is pointed at the throwaway database only.
Object.assign(process.env, SECRETS, { DATABASE_URL: APP_URL, DIRECT_URL: APP_URL });
const { PrismaClient } = require(path.join(ROOT, 'node_modules/@prisma/client'));
const { signToken } = require(path.join(ROOT, 'dist/security/jwt-tokens'));

const log = (...a) => console.log(`[${new Date().toISOString().slice(11, 19)}]`, ...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const DAY = 86_400_000, HOUR = 3_600_000;
const NOW = Math.floor(Date.now() / HOUR) * HOUR;
const COUNTRIES = ['Germany', 'Portugal', 'Spain', 'France', 'Italy', 'Netherlands', 'Brazil', 'Egypt', 'Japan', 'United States'];
const CATEGORIES = ['TOURNAMENT', 'TRAINING_CHALLENGE', 'TALENT_DISCOVERY', 'FRIENDLY_MATCH', 'TRAINING_CAMP', 'ADMINISTRATIVE_SOCIAL'];
const KINDS = ['ACADEMY_U13', 'ACADEMY_U15', 'SENIOR'];
const pad = (n) => String(n).padStart(4, '0');

// A small deterministic generator, so two runs seed the same data.
let prng = 20261215;
const rand = () => { prng = (prng * 1103515245 + 12345) & 0x7fffffff; return prng / 0x7fffffff; };
const pick = (arr) => arr[Math.floor(rand() * arr.length)];

// ── The world ────────────────────────────────────────────────────────────────

const clubs = Array.from({ length: CLUBS }, (_, i) => ({ id: `ld-c${pad(i)}`, i, name: `Load Club ${i}`, city: `City ${i % 97}`, country: COUNTRIES[i % COUNTRIES.length] }));
const teamId = (i, k) => `ld-t${pad(i)}-${k}`;
const users = [];
for (const c of clubs) {
  for (let j = 0; j < PER_CLUB; j++) {
    const role = j === 0 ? 'CLUB_ADMIN' : j <= 3 ? 'HEAD_COACH' : j === 4 ? 'ANALYST' : j === 5 ? 'MEDICAL_STAFF' : j <= 12 ? 'PLAYER' : 'PARENT';
    users.push({ id: `ld-u${pad(c.i)}-${j}`, club: c, role, teamId: role === 'HEAD_COACH' ? teamId(c.i, j - 1) : null });
  }
}
const OWNER = { id: `ld-owner-${tag}`, club: clubs[0], role: 'SUPER_ADMIN' };
const adminOf = (c) => users[c.i * PER_CLUB];

/** Every seeded event, as the visibility rules see it: the ground truth the responses are checked against. */
const meta = new Map();
/** The isolation rule a club's reader is held to (src/events-center/rules.ts, visibleToClub), restated independently. */
function mayRead(m, club) {
  if (m.ownerClubId === club.id) return true;
  if (!m.published) return false;
  if (m.scope === 'CLUB' && (m.visibility === 'CLUB_INTERNAL' || m.publication !== 'APPROVED')) return false;
  if (m.visibility === 'PUBLIC') return true;
  if (m.visibility === 'TARGETED') return m.targetCountries.includes(club.country) || m.targetClubIds.includes(club.id);
  return false;
}

function buildEvents() {
  const events = [], regs = [];
  for (let p = 0; p < 60; p++) {
    const past = p >= 50;
    const startsAt = past ? new Date(NOW - (p - 49) * 2 * DAY) : new Date(NOW + (p + 1) * DAY);
    const participation = p % 6 === 5 ? 'CLUB' : 'TEAM';
    const visibility = p % 2 === 0 ? 'PUBLIC' : 'TARGETED';
    const ev = {
      id: `ld-pe${p}-${tag}`, scope: 'PLATFORM', ownerClubId: null, category: CATEGORIES[p % CATEGORIES.length],
      status: past ? 'COMPLETED' : 'REGISTRATION_OPEN', participation, visibility, publication: 'NONE',
      title: `Platform event ${p}`, location: COUNTRIES[p % 10], startsAt, endsAt: new Date(startsAt.getTime() + 2 * DAY),
      publishedAt: new Date(NOW - 20 * DAY), announcedAt: new Date(NOW - 20 * DAY), capacity: 64 + (p % 4) * 64, maxPerClub: 2,
      targetCountries: visibility === 'TARGETED' ? [COUNTRIES[p % 10], COUNTRIES[(p + 3) % 10]] : [], targetClubIds: [],
      createdById: OWNER.id, registeredCount: 0, completedAt: past ? new Date(startsAt.getTime() + 2 * DAY) : null,
    };
    events.push(ev);
    if (!past) {
      for (const c of clubs) {
        if ((c.i * 7 + p) % 25 !== 0 || !mayRead(asMeta(ev), c)) continue;
        const key = participation === 'TEAM' ? `team:${teamId(c.i, p % 3)}` : `club:${c.id}`;
        regs.push({ eventId: ev.id, clubId: c.id, participantType: participation, participantKey: key,
          teamId: participation === 'TEAM' ? teamId(c.i, p % 3) : null, status: 'REGISTERED', registeredById: adminOf(c).id });
        ev.registeredCount++;
      }
    }
  }
  for (const c of clubs) {
    for (let k = 0; k < 3; k++) {
      const draft = k === 1;
      const visibility = k === 2 && c.i % 10 <= 1 ? 'PUBLIC' : 'CLUB_INTERNAL';
      const publication = visibility === 'PUBLIC' ? (c.i % 10 === 0 ? 'APPROVED' : 'PENDING') : 'NONE';
      const startsAt = new Date(NOW + ((c.i + k * 17) % 55 + 1) * DAY + (k * 3 + 9) * HOUR);
      const ev = {
        id: `ld-ce${pad(c.i)}-${k}-${tag}`, scope: 'CLUB', ownerClubId: c.id, category: CATEGORIES[(c.i + k) % CATEGORIES.length],
        status: draft ? 'DRAFT' : 'REGISTRATION_OPEN', participation: 'TEAM', visibility, publication,
        title: `${c.name} event ${k}`, location: c.city, startsAt, endsAt: new Date(startsAt.getTime() + 3 * HOUR),
        publishedAt: draft ? null : new Date(NOW - 5 * DAY), announcedAt: draft ? null : new Date(NOW - 5 * DAY), capacity: 40, maxPerClub: null,
        targetCountries: [], targetClubIds: [], createdById: adminOf(c).id, registeredCount: 0, completedAt: null,
      };
      events.push(ev);
      if (k === 0) {
        for (let t = 0; t < 3; t++) {
          regs.push({ eventId: ev.id, clubId: c.id, participantType: 'TEAM', participantKey: `team:${teamId(c.i, t)}`, teamId: teamId(c.i, t),
            status: 'REGISTERED', registeredById: adminOf(c).id });
          ev.registeredCount++;
        }
      }
    }
  }
  for (const ev of events) meta.set(ev.id, asMeta(ev));
  return { events, regs };
}
function asMeta(ev) {
  return { scope: ev.scope, ownerClubId: ev.ownerClubId, visibility: ev.visibility, publication: ev.publication,
    published: !!ev.publishedAt, targetCountries: ev.targetCountries, targetClubIds: ev.targetClubIds, participation: ev.participation };
}

// ── Database ─────────────────────────────────────────────────────────────────

let admin, db;
const counts = {};
async function createDatabase() {
  admin = new PrismaClient({ datasources: { db: { url: ADMIN_URL } } });
  await admin.$executeRawUnsafe(`CREATE ROLE "${ROLE}" LOGIN NOSUPERUSER NOBYPASSRLS CREATEDB PASSWORD '${PASSWORD}'`);
  await admin.$executeRawUnsafe(`CREATE DATABASE "${DB}" OWNER "${ROLE}"`);
  const t0 = Date.now();
  const m = spawnSync('npx', ['prisma', 'migrate', 'deploy', '--schema=prisma/schema.prisma'],
    { cwd: ROOT, env: { ...process.env, DATABASE_URL: APP_URL, DIRECT_URL: APP_URL }, encoding: 'utf8', timeout: 300_000 });
  if (m.status !== 0) throw new Error(`prisma migrate deploy failed: ${m.stderr || m.stdout}`);
  log(`migrated in ${Math.round((Date.now() - t0) / 1000)} s`);
  db = new PrismaClient({ datasources: { db: { url: APP_URL } } });
}
const system = (fn) => db.$transaction(async (tx) => {
  await tx.$executeRaw`SELECT set_config('familista.rls_mode', 'system', true)`;
  return fn(tx);
}, { timeout: 600_000, maxWait: 60_000 });
async function insert(model, rows, size = 5000) {
  for (let i = 0; i < rows.length; i += size) await system((tx) => tx[model].createMany({ data: rows.slice(i, i + size) }));
  counts[model] = (counts[model] || 0) + rows.length;
}

async function seed() {
  const t0 = Date.now();
  await insert('club', clubs.map(({ id, name, city, country }) => ({ id, name, city, country })));
  await insert('team', clubs.flatMap((c) => KINDS.map((kind, k) => ({ id: teamId(c.i, k), clubId: c.id, name: kind.replace('ACADEMY_', ''), kind }))));
  await insert('user', [...users, OWNER].map((u) => ({ id: u.id, clubId: u.club.id, email: `${u.id}@load.invalid`, passwordHash: 'x',
    firstName: 'Load', lastName: u.id, role: u.role })));
  await insert('membership', users.map((u) => ({ userId: u.id, clubId: u.club.id, teamId: u.teamId, role: u.role })));
  await insert('competition', Array.from({ length: 100 }, (_, n) => ({ id: `ld-comp${n}-${tag}`, name: `Load League ${n}`, code: `LD${tag}${n}`, season: '2026/27' })));
  const fixtures = [];
  for (let i = 0; i + 1 < CLUBS; i += 2) {
    for (let k = 0; k < 3; k++) {
      for (let w = 0; w < 8; w++) {
        const home = w % 2 ? teamId(i + 1, k) : teamId(i, k), away = w % 2 ? teamId(i, k) : teamId(i + 1, k);
        fixtures.push({ competitionId: `ld-comp${(i / 2) % 100}-${tag}`, homeTeamId: home, awayTeamId: away,
          scheduledAt: new Date(NOW + (w * 7 + 5) * DAY + (10 + k * 2) * HOUR), status: 'SCHEDULED' });
      }
    }
  }
  await insert('fixture', fixtures);
  const sessions = [];
  for (const c of clubs) {
    for (let k = 0; k < 3; k++) {
      for (let w = 0; w < 8; w++) {
        for (const [d, h, len] of [[1, 18, 90], [3, 18, 90], [6, 10, 60]]) {
          sessions.push({ clubId: c.id, teamId: teamId(c.i, k), title: 'Training', scheduledAt: new Date(NOW + (w * 7 + d) * DAY + h * HOUR), duration: len });
        }
      }
    }
  }
  await insert('trainingSession', sessions);
  const { events, regs } = buildEvents();
  await insert('famEvent', events);
  await insert('famEventRegistration', regs);
  await admin.$executeRawUnsafe(`ALTER DATABASE "${DB}" SET auto_explain.log_min_duration = -1`).catch(() => undefined);
  const a2 = new PrismaClient({ datasources: { db: { url: urlFor(DB) } } });
  await a2.$executeRawUnsafe('ANALYZE');
  await a2.$disconnect();
  log(`seeded in ${Math.round((Date.now() - t0) / 1000)} s`, counts);
}

// ── The application, in its own process ─────────────────────────────────────

let child = null, msgId = 0;
const pending = new Map();
function ask(type) {
  return new Promise((resolve) => {
    const id = ++msgId; pending.set(id, resolve);
    child.send({ type, id });
  });
}
async function startServer() {
  child = fork(path.join(__dirname, 'events-load-server.cjs'), [], {
    execArgv: ['--expose-gc'],
    env: { ...process.env, ...SECRETS, NODE_ENV: 'production', DB_RLS_CONTEXT: 'on', DATABASE_URL: APP_URL, DIRECT_URL: APP_URL,
      LOAD_PORT: String(PORT), FRONTEND_URL: `http://127.0.0.1:${PORT}`, LOG_LEVEL: 'error',
      // One machine sends every request, from one address: the per-address and per-club limits are raised for the
      // measurement, as they would otherwise measure the limiter. Production keeps its own limits.
      RATE_ACCOUNT_CAPACITY: '1000000', RATE_IP_CAPACITY: '1000000', RATE_TENANT_CAPACITY: '1000000' },
    stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
  });
  let err = '';
  child.stderr.on('data', (d) => { err = (err + d).slice(-4000); });
  child.on('message', (m) => { const r = pending.get(m.id); if (r) { pending.delete(m.id); r(m); } else if (m.type === 'ready') child.emit('ready'); });
  await new Promise((ok, no) => { child.once('ready', ok); child.once('exit', (c) => no(new Error(`server exited ${c}: ${err}`))); });
}
async function stopServer() {
  if (!child) return;
  const c = child; child = null;
  await new Promise((r) => { c.once('exit', r); c.send({ type: 'stop' }); });
}

// ── HTTP ─────────────────────────────────────────────────────────────────────

const agent = new http.Agent({ keepAlive: true, maxSockets: 1024 });
const tokens = new Map();
const tokenOf = (u) => {
  let t = tokens.get(u.id);
  if (!t) { t = signToken('access', { sub: u.id, role: u.role }, { expiresIn: '60m' }); tokens.set(u.id, t); }
  return t;
};
function call(u, method, p, body) {
  const payload = body === undefined ? null : Buffer.from(JSON.stringify(body));
  return new Promise((resolve) => {
    const t0 = process.hrtime.bigint();
    const req = http.request({ host: '127.0.0.1', port: PORT, method, path: `/api/v1/events${p}`, agent,
      headers: { Authorization: `Bearer ${tokenOf(u)}`, Accept: 'application/json', ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': payload.length } : {}) } }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const ms = Number(process.hrtime.bigint() - t0) / 1e6;
        let json = null;
        try { json = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch (_) { /* not JSON */ }
        resolve({ status: res.statusCode, ms, json });
      });
    });
    req.on('error', (e) => resolve({ status: 0, ms: Number(process.hrtime.bigint() - t0) / 1e6, json: null, error: e.code }));
    if (payload) req.write(payload);
    req.end();
  });
}

// ── Recording ────────────────────────────────────────────────────────────────

function recorder() {
  const by = new Map();
  return {
    add(label, r, ok) {
      let s = by.get(label);
      if (!s) { s = { ms: [], ok: 0, bad: 0, statuses: {} }; by.set(label, s); }
      s.ms.push(r.ms); s.statuses[r.status] = (s.statuses[r.status] || 0) + 1;
      if (ok) s.ok++; else s.bad++;
    },
    summary(seconds) {
      const out = {};
      let total = 0;
      for (const [label, s] of by) {
        const a = s.ms.slice().sort((x, y) => x - y), q = (p) => a.length ? Math.round(a[Math.min(a.length - 1, Math.floor(p * a.length))] * 10) / 10 : null;
        out[label] = { n: a.length, ok: s.ok, unexpected: s.bad, statuses: s.statuses, p50: q(0.5), p95: q(0.95), p99: q(0.99), max: a.length ? Math.round(a[a.length - 1]) : null };
        total += a.length;
      }
      return { seconds, requests: total, rps: seconds ? Math.round(total / seconds) : null, routes: out };
    },
  };
}
const isolation = { rowsChecked: 0, ownRows: 0, foreignRows: 0, violations: [], controlFlagged: 0 };
/** Every seeded event id in a response, wherever it sits. */
function eventIds(json, acc = []) {
  if (Array.isArray(json)) { for (const x of json) eventIds(x, acc); return acc; }
  if (json && typeof json === 'object') {
    for (const [k, v] of Object.entries(json)) {
      if (k === 'id' && typeof v === 'string' && meta.has(v)) acc.push(v);
      else if (v && typeof v === 'object') eventIds(v, acc);
    }
  }
  return acc;
}
function checkRows(json, club, where) {
  const ids = eventIds(json);
  for (const id of ids) {
    const m = meta.get(id);
    isolation.rowsChecked++;
    if (m.ownerClubId === club.id) isolation.ownRows++; else isolation.foreignRows++;
    if (!mayRead(m, club) && isolation.violations.length < 50) isolation.violations.push({ where, club: club.id, event: id });
    // Negative control: the same rows judged as if a club in another country with no events had read them. A
    // checker that cannot flag these would also miss a real leak.
    const stranger = { id: 'ld-nobody', country: 'Nowhere' };
    if (!mayRead(m, stranger)) isolation.controlFlagged++;
  }
  return ids;
}

const internalEvents = () => [...meta.entries()].filter(([, m]) => m.scope === 'CLUB' && m.visibility === 'CLUB_INTERNAL' && m.published);
let INTERNAL = [];
let OPEN_TEAM = null;
const openPlatformTeamEvents = () => OPEN_TEAM || (OPEN_TEAM = [...meta.entries()].filter(([id, m]) => m.scope === 'PLATFORM' && m.participation === 'TEAM' && /ld-pe(\d+)-/.test(id) && Number(/ld-pe(\d+)-/.exec(id)[1]) < 50 && m.visibility === 'PUBLIC').map(([id]) => id));

/** One simultaneous user's session, repeated: as a different registered user each time. */
async function session(rec, vu, deadline) {
  const iso = (t) => encodeURIComponent(new Date(t).toISOString());
  while (Date.now() < deadline) {
    if (vu === 0) {
      // The Owner's control room, at a person's pace: the edge flood guard (src/app.ts, 1,200 requests a minute per
      // identity) stays at its production setting and would refuse a script that polled without pause.
      const r1 = await call(OWNER, 'GET', '/control/overview'); rec.add('owner.overview', r1, r1.status === 200);
      const r2 = await call(OWNER, 'GET', `/control/events?page=${1 + Math.floor(rand() * 20)}`); rec.add('owner.events', r2, r2.status === 200);
      await sleep(1500);
      continue;
    }
    const u = users[Math.floor(rand() * users.length)], club = u.club;
    const tab = pick(['all', 'all', 'all', 'upcoming', 'club', 'completed']);
    const list = await call(u, 'GET', `?tab=${tab}&page=1&pageSize=12`);
    rec.add('list', list, list.status === 200);
    const ids = list.status === 200 ? checkRows(list.json, club, `list:${tab}`) : [];
    if (ids.length) {
      const id = pick(ids);
      const d = await call(u, 'GET', `/${id}`); rec.add('detail', d, d.status === 200);
      if (d.status === 200) checkRows(d.json, club, 'detail');
      if ((u.role === 'CLUB_ADMIN' || u.role === 'HEAD_COACH') && meta.get(id).participation === 'TEAM') {
        const o = await call(u, 'GET', `/${id}/options`); rec.add('options', o, o.status === 200 || o.status === 409);
      }
    }
    if (rand() < 0.5) {
      const r = await call(u, 'GET', '/upcoming'); rec.add('upcoming', r, r.status === 200); if (r.status === 200) checkRows(r.json, club, 'upcoming');
    } else {
      const r = await call(u, 'GET', `/calendar?from=${iso(NOW)}&to=${iso(NOW + 30 * DAY)}`); rec.add('calendar', r, r.status === 200); if (r.status === 200) checkRows(r.json, club, 'calendar');
    }
    if (rand() < 0.1) {
      // Another club's internal event, by its id: refused, whatever the route.
      let other; do other = pick(INTERNAL); while (meta.get(other[0]).ownerClubId === club.id);
      const a = await call(u, 'GET', `/${other[0]}`); rec.add('cross-club.detail', a, a.status === 404 || a.status === 403);
      const b = await call(u, 'GET', `/${other[0]}/options`); rec.add('cross-club.options', b, b.status === 404 || b.status === 403);
      if (u.role === 'CLUB_ADMIN') {
        const foreign = clubs[(club.i + 1 + Math.floor(rand() * (CLUBS - 1))) % CLUBS];
        const c = await call(u, 'POST', `/${pick(openPlatformTeamEvents())}/registrations`, { participantType: 'TEAM', teamId: teamId(foreign.i, 0) });
        rec.add('cross-club.register', c, c.status === 404 || c.status === 403);
      }
    }
  }
}
async function readLoad(vus, seconds) {
  const rec = recorder(), deadline = Date.now() + seconds * 1000, t0 = Date.now();
  await Promise.all(Array.from({ length: vus }, (_, vu) => session(rec, vu, deadline)));
  return rec.summary((Date.now() - t0) / 1000);
}

/** Memory every second while `work` runs; CPU and event-loop delay over the whole of it. */
async function measured(name, work) {
  await ask('mark');
  const samples = [];
  let on = true;
  const sampler = (async () => { while (on) { samples.push(await ask('sample')); await sleep(1000); } })();
  const t0 = Date.now();
  const result = await work();
  on = false; await sampler;
  const mark = await ask('mark');
  const mb = (b) => Math.round(b / 1048576);
  const memory = { rssMaxMb: mb(Math.max(...samples.map((s) => s.rss))), heapUsedMaxMb: mb(Math.max(...samples.map((s) => s.heapUsed))),
    rssEndMb: mb(samples[samples.length - 1].rss) };
  const seconds = (Date.now() - t0) / 1000;
  const cpu = { userMs: mark.cpuUserMs, systemMs: mark.cpuSystemMs, coreShare: Math.round(((mark.cpuUserMs + mark.cpuSystemMs) / 1000 / seconds) * 100) / 100 };
  log(`${name}: ${seconds.toFixed(0)} s, rss max ${memory.rssMaxMb} MB, event loop p99 ${mark.lagP99} ms`);
  return { name, seconds, result, memory, cpu, eventLoop: { p50: mark.lagP50, p99: mark.lagP99, max: mark.lagMax } };
}

// ── Registration storms ──────────────────────────────────────────────────────

async function createPublished(body) {
  const c = await call(OWNER, 'POST', '/manage', body);
  if (c.status !== 201) throw new Error(`create failed: ${c.status} ${JSON.stringify(c.json).slice(0, 300)}`);
  const p = await call(OWNER, 'POST', `/manage/${c.json.data.id}/publish`, {});
  if (p.status !== 200) throw new Error(`publish failed: ${p.status} ${JSON.stringify(p.json).slice(0, 300)}`);
  return c.json.data.id;
}
async function storms() {
  const rec = recorder(), checks = {};
  const t0 = Date.now();
  const at = (d) => new Date(NOW + d * DAY).toISOString();
  // 1. Five hundred clubs at once, for sixty-four places with a waitlist, one entry per club.
  const big = await createPublished({ scope: 'PLATFORM', category: 'TOURNAMENT', participation: 'TEAM', visibility: 'PUBLIC',
    title: 'Load storm cup', startsAt: at(12), endsAt: at(13), capacity: 64, maxPerClub: 1, waitlist: true });
  const racers = clubs.slice(0, Math.min(500, CLUBS));
  const res = await Promise.all(racers.map((c) => call(adminOf(c), 'POST', `/${big}/registrations`, { participantType: 'TEAM', teamId: teamId(c.i, 0) })));
  res.forEach((r) => rec.add('register.storm', r, r.status === 201));
  const statuses = res.filter((r) => r.status === 201).map((r) => r.json.data.status);
  const rows = await system((tx) => tx.famEventRegistration.groupBy({ by: ['status'], where: { eventId: big }, _count: true }));
  const ev = await system((tx) => tx.famEvent.findUnique({ where: { id: big }, select: { registeredCount: true, waitlistCount: true } }));
  const byStatus = Object.fromEntries(rows.map((r) => [r.status, r._count]));
  checks.storm = { clubs: racers.length, created: statuses.length, registered: byStatus.REGISTERED || 0, waitlisted: byStatus.WAITLISTED || 0,
    counters: ev, errors5xx: res.filter((r) => r.status >= 500 || r.status === 0).length };
  const placed = Math.min(64, racers.length), waiting = racers.length - placed;
  checks.storm.ok = checks.storm.created === racers.length && checks.storm.registered === placed && checks.storm.waitlisted === waiting
    && ev.registeredCount === placed && ev.waitlistCount === waiting && checks.storm.errors5xx === 0;

  // 2. One team, twenty times at once, into another event: exactly one entry.
  const dupEvent = await createPublished({ scope: 'PLATFORM', category: 'FRIENDLY_MATCH', participation: 'TEAM', visibility: 'PUBLIC',
    title: 'Load duplicate cup', startsAt: at(14), endsAt: at(15), capacity: 100, waitlist: true });
  const c9 = clubs[CLUBS - 1];
  const dup = await Promise.all(Array.from({ length: 20 }, () => call(adminOf(c9), 'POST', `/${dupEvent}/registrations`, { participantType: 'TEAM', teamId: teamId(c9.i, 1) })));
  dup.forEach((r) => rec.add('register.same-team', r, r.status === 201 || r.status === 409));
  const dupRows = await system((tx) => tx.famEventRegistration.count({ where: { eventId: dupEvent } }));
  checks.sameTeam = { attempts: 20, created: dup.filter((r) => r.status === 201).length, conflicts: dup.filter((r) => r.status === 409).length, rows: dupRows };
  checks.sameTeam.ok = checks.sameTeam.created === 1 && checks.sameTeam.conflicts === 19 && dupRows === 1;

  // 3. Thirty of the sixty-four withdraw at once: thirty from the waitlist move up, oldest first, and the counts hold.
  const registered = await system((tx) => tx.famEventRegistration.findMany({ where: { eventId: big, status: 'REGISTERED' }, select: { id: true, clubId: true }, take: 30 }));
  const nextUp = await system((tx) => tx.famEventRegistration.findMany({ where: { eventId: big, status: 'WAITLISTED' }, orderBy: [{ waitlistedAt: 'asc' }, { createdAt: 'asc' }], select: { id: true }, take: 30 }));
  const clubById = new Map(clubs.map((c) => [c.id, c]));
  const wd = await Promise.all(registered.map((r) => call(adminOf(clubById.get(r.clubId)), 'POST', `/${big}/registrations/${r.id}/withdraw`, { reason: 'Load test' })));
  wd.forEach((r) => rec.add('withdraw', r, r.status === 200));
  const after = await system((tx) => tx.famEvent.findUnique({ where: { id: big }, select: { registeredCount: true, waitlistCount: true } }));
  const promoted = await system((tx) => tx.famEventRegistration.count({ where: { id: { in: nextUp.map((x) => x.id) }, status: 'REGISTERED' } }));
  const live = await system((tx) => tx.famEventRegistration.count({ where: { eventId: big, status: 'REGISTERED' } }));
  checks.withdrawals = { withdrawn: wd.filter((r) => r.status === 200).length, oldestThirtyPromoted: promoted, registeredRows: live, counters: after };
  const moved = Math.min(registered.length, waiting);
  checks.withdrawals.ok = checks.withdrawals.withdrawn === registered.length && promoted === moved && live === placed - registered.length + moved
    && after.registeredCount === live && after.waitlistCount === waiting - moved;

  // 4. No waitlist: two hundred clubs for ten places; the rest are told it is full.
  const small = await createPublished({ scope: 'PLATFORM', category: 'TALENT_DISCOVERY', participation: 'TEAM', visibility: 'PUBLIC',
    title: 'Load small cup', startsAt: at(16), endsAt: at(17), capacity: 10, waitlist: false });
  const few = clubs.slice(CLUBS - Math.min(200, CLUBS));
  const sm = await Promise.all(few.map((c) => call(adminOf(c), 'POST', `/${small}/registrations`, { participantType: 'TEAM', teamId: teamId(c.i, 2) })));
  sm.forEach((r) => rec.add('register.no-waitlist', r, r.status === 201 || r.status === 409));
  const smRows = await system((tx) => tx.famEventRegistration.count({ where: { eventId: small } }));
  checks.noWaitlist = { clubs: few.length, created: sm.filter((r) => r.status === 201).length, full: sm.filter((r) => r.status === 409).length, rows: smRows,
    errors5xx: sm.filter((r) => r.status >= 500 || r.status === 0).length };
  checks.noWaitlist.ok = checks.noWaitlist.created === Math.min(10, few.length) && smRows === checks.noWaitlist.created && checks.noWaitlist.full === few.length - checks.noWaitlist.created;
  return { ...rec.summary((Date.now() - t0) / 1000), checks };
}

// ── Database evidence ────────────────────────────────────────────────────────

async function statements() {
  const a = new PrismaClient({ datasources: { db: { url: urlFor(DB) } } });
  try {
    const rows = await a.$queryRawUnsafe(`
      SELECT left(regexp_replace(query, '\\s+', ' ', 'g'), 400) AS query, calls::int, round(total_exec_time::numeric, 1)::float AS total_ms,
             round(mean_exec_time::numeric, 3)::float AS mean_ms, round(max_exec_time::numeric, 1)::float AS max_ms, rows::int,
             shared_blks_hit::int AS hit, shared_blks_read::int AS read
      FROM pg_stat_statements s JOIN pg_database d ON d.oid = s.dbid
      WHERE d.datname = $1 AND query NOT ILIKE '%pg_stat_statements%' AND query NOT ILIKE 'SELECT set_config%' AND query NOT IN ('BEGIN', 'COMMIT')
      ORDER BY total_exec_time DESC LIMIT 25`, DB);
    return { available: true, rows };
  } catch (e) {
    return { available: false, reason: String(e.message).slice(0, 200) };
  } finally { await a.$disconnect(); }
}
async function resetStatements() {
  const a = new PrismaClient({ datasources: { db: { url: urlFor(DB) } } });
  try { await a.$executeRawUnsafe('CREATE EXTENSION IF NOT EXISTS pg_stat_statements'); await a.$executeRawUnsafe('SELECT pg_stat_statements_reset()'); return true; } catch (_) { return false; } finally { await a.$disconnect(); }
}
async function sizes() {
  const a = new PrismaClient({ datasources: { db: { url: urlFor(DB) } } });
  try {
    const db_ = await a.$queryRawUnsafe(`SELECT pg_size_pretty(pg_database_size($1)) AS size`, DB);
    const t = await a.$queryRawUnsafe(`SELECT relname AS table, n_live_tup::int AS rows, pg_size_pretty(pg_total_relation_size(relid)) AS total
      FROM pg_stat_user_tables WHERE relname IN ('Club','User','Membership','Team','Fixture','TrainingSession','FamEvent','FamEventRegistration','ClubCalendarEntry','UserNotification','PlatformAuditLog') ORDER BY relname`);
    const settings = await a.$queryRawUnsafe(`SELECT name, setting, unit FROM pg_settings WHERE name IN ('max_connections','shared_buffers','work_mem','effective_cache_size','server_version')`);
    return { database: db_[0].size, tables: t, settings };
  } finally { await a.$disconnect(); }
}
/** Real plans: auto_explain on for new sessions, a short read phase, and the plans PostgreSQL logged. */
async function capturePlans() {
  if (!PG_LOG || !fs.existsSync(PG_LOG)) return { available: false, reason: 'LOAD_PG_LOG not set or unreadable' };
  const set = (sql) => admin.$executeRawUnsafe(sql);
  await set(`ALTER DATABASE "${DB}" SET auto_explain.log_min_duration = 0`);
  await set(`ALTER DATABASE "${DB}" SET auto_explain.log_analyze = on`);
  await set(`ALTER DATABASE "${DB}" SET auto_explain.log_buffers = on`);
  await set(`ALTER DATABASE "${DB}" SET auto_explain.sample_rate = 0.2`);
  const from = fs.statSync(PG_LOG).size;
  await stopServer(); await startServer();          // new connections, which read the settings
  await readLoad(10, 20);
  await stopServer();
  for (const k of ['log_min_duration', 'log_analyze', 'log_buffers', 'sample_rate']) await set(`ALTER DATABASE "${DB}" RESET auto_explain.${k}`);
  await sleep(500);
  const text = fs.readFileSync(PG_LOG, 'utf8').slice(from);
  const entries = text.split(/\n(?=\d{4}-\d\d-\d\d \d\d:\d\d:\d\d)/).filter((e) => e.includes('plan:') && e.includes('Query Text:'));
  const byQuery = new Map();
  for (const e of entries) {
    const dur = Number((/duration: ([\d.]+) ms/.exec(e) || [])[1]);
    // The query text runs from "Query Text:" to the plan's first node, the first line carrying a cost or a timing.
    const lines = e.split('\n'), start = lines.findIndex((l) => l.includes('Query Text:'));
    const end = lines.findIndex((l, i) => i > start && /\((cost|actual)[= ]/.test(l));
    const q = lines.slice(start, end > start ? end : start + 1).join(' ').replace(/^.*Query Text:/, '').replace(/\s+/g, ' ').trim();
    if (!q || /^(BEGIN|COMMIT|SELECT set_config)/i.test(q)) continue;
    const key = q.slice(0, 220);
    const prev = byQuery.get(key);
    if (!prev || dur > prev.dur) byQuery.set(key, { dur, q, plan: e, n: (prev ? prev.n : 0) + 1 }); else prev.n++;
  }
  const plans = [...byQuery.values()].sort((a, b) => b.dur - a.dur);
  fs.writeFileSync(path.join(OUT, 'plans.txt'), plans.map((p) => `── ${p.dur} ms (slowest of ${p.n} sampled) ──\n${p.plan}\n`).join('\n'));
  const seqOnBig = plans.filter((p) => /Seq Scan on "?(FamEvent|FamEventRegistration|Fixture|TrainingSession|User|Membership)"?\b/.test(p.plan));
  return { available: true, statements: plans.length, slowestMs: plans.length ? plans[0].dur : null,
    over10ms: plans.filter((p) => p.dur > 10).map((p) => ({ ms: p.dur, query: p.q.slice(0, 240) })),
    seqScansOnLargeTables: seqOnBig.map((p) => ({ ms: p.dur, query: p.q.slice(0, 240), node: (/Seq Scan on [^\n]+/.exec(p.plan) || [''])[0].trim() })) };
}
async function integrity() {
  return system(async (tx) => {
    const wrongClub = await tx.$queryRawUnsafe(`SELECT count(*)::int AS n FROM "FamEventRegistration" r JOIN "Team" t ON t.id = r."teamId" WHERE t."clubId" <> r."clubId"`);
    const counters = await tx.$queryRawUnsafe(`SELECT count(*)::int AS n FROM "FamEvent" e
      WHERE e."registeredCount" <> (SELECT count(*) FROM "FamEventRegistration" r WHERE r."eventId" = e.id AND r.status = 'REGISTERED')
         OR e."waitlistCount" <> (SELECT count(*) FROM "FamEventRegistration" r WHERE r."eventId" = e.id AND r.status = 'WAITLISTED')`);
    const duplicates = await tx.$queryRawUnsafe(`SELECT count(*)::int AS n FROM (SELECT "eventId", "participantKey" FROM "FamEventRegistration" WHERE status IN ('REGISTERED','WAITLISTED') GROUP BY 1, 2 HAVING count(*) > 1) d`);
    const calendarForeign = await tx.$queryRawUnsafe(`SELECT count(*)::int AS n FROM "ClubCalendarEntry" c JOIN "FamEventRegistration" r ON c."externalRef" = 'fam-event:' || r."eventId" || ':' || r.id WHERE c."clubId" <> r."clubId"`);
    const out = { entriesOfAnotherClubsTeam: wrongClub[0].n, eventsWithCountersOff: counters[0].n, duplicateActiveEntries: duplicates[0].n, calendarRowsInAnotherClub: calendarForeign[0].n };
    out.ok = Object.values(out).every((v) => v === 0);
    return out;
  });
}

// ── Run ──────────────────────────────────────────────────────────────────────

async function main() {
  const startedAt = new Date().toISOString();
  const machine = { cpus: os.cpus().length, cpuModel: os.cpus()[0].model, memoryGb: Math.round(os.totalmem() / 1073741824), node: process.version, platform: `${os.type()} ${os.release()}` };
  log(`isolated database ${DB}; ${CLUBS} clubs × ${PER_CLUB} users`);
  await createDatabase();
  await seed();
  INTERNAL = internalEvents();
  const stats = await resetStatements();
  await startServer();
  const phases = [];
  phases.push(await measured('warm-up, 10 simultaneous users', () => readLoad(10, 15)));
  const gcStart = await ask('gc');
  for (const vus of SWEEP) phases.push(await measured(`read mix, ${vus} simultaneous users`, () => readLoad(vus, PHASE_S)));
  const mid = SWEEP[Math.floor(SWEEP.length / 2)];
  phases.push(await measured(`registration storms under a ${mid}-user read load`, async () => {
    const [reads, storm] = await Promise.all([readLoad(mid, 25), (async () => { await sleep(3000); return storms(); })()]);
    return { reads, storm };
  }));
  const gcEnd = await ask('gc');
  const pgStatements = stats ? await statements() : { available: false, reason: 'pg_stat_statements is not loaded' };
  const integ = await integrity();
  await stopServer();
  const plans = await capturePlans();
  const report = {
    startedAt, finishedAt: new Date().toISOString(), machine, isolation: { database: DB, role: `${ROLE} (NOSUPERUSER NOBYPASSRLS)`, rls: 'DB_RLS_CONTEXT=on', production: 'not touched' },
    population: { clubs: CLUBS, registeredUsers: users.length, platformOwner: 1, rows: counts },
    simultaneousUsers: SWEEP, phaseSeconds: PHASE_S, phases,
    memory: { heapAfterGcStartMb: Math.round(gcStart.heapUsed / 1048576), heapAfterGcEndMb: Math.round(gcEnd.heapUsed / 1048576), gcExposed: gcStart.exposed },
    crossTenant: { ...isolation, violations: isolation.violations.length, violationSamples: isolation.violations.slice(0, 10) },
    integrity: integ, pgStatements, plans, database: await sizes(),
  };
  fs.writeFileSync(path.join(OUT, 'results.json'), JSON.stringify(report, null, 2));
  log(`results in ${path.join(OUT, 'results.json')}`);
  const storm = phases[phases.length - 1].result.storm.checks;
  const ok = isolation.violations.length === 0 && isolation.controlFlagged > 0 && integ.ok && Object.values(storm).every((c) => c.ok)
    && phases.every((p) => Object.entries((p.result.routes ? p.result : p.result.reads).routes).every(([, r]) => r.unexpected === 0));
  console.log(`VERDICT ${ok ? 'PASS' : 'FAIL'} — cross-tenant violations ${isolation.violations.length} (control flagged ${isolation.controlFlagged}), integrity ${integ.ok}, storms ${JSON.stringify(Object.fromEntries(Object.entries(storm).map(([k, v]) => [k, v.ok])))}`);
  return ok;
}

main().then(async (ok) => {
  await cleanup(); process.exit(ok ? 0 : 1);
}).catch(async (e) => {
  console.error(e); await cleanup(); process.exit(1);
});
async function cleanup() {
  try { await stopServer(); } catch (_) { /* gone */ }
  try { await db?.$disconnect(); } catch (_) { /* gone */ }
  if (admin && process.env.LOAD_KEEP_DB !== '1') {
    await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${DB}" WITH (FORCE)`).catch(() => undefined);
    await admin.$executeRawUnsafe(`DROP ROLE IF EXISTS "${ROLE}"`).catch(() => undefined);
  }
  try { await admin?.$disconnect(); } catch (_) { /* gone */ }
  agent.destroy();
}
