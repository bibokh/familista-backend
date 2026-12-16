/**
 * The agents' emergency stop, on real PostgreSQL, across real processes.
 *
 * Every process here is a separate Node process running the real application code (tests/fixtures/agent-stop-process.ts):
 * an API process that serves the Owner's request, and a worker process that runs agent jobs, the way production runs
 * them once `WEB_CONCURRENCY > 1` or a second instance is up. Nothing is shared between them but the database (and,
 * where a test says so, Redis).
 *
 * F-1 (docs/fleao/AUDIT.md): the stop used to be one variable in one process. Engaged through the API, it never reached
 * the worker, and a restart released it. The first two tests reproduce exactly that and must fail on the old code.
 *
 * Runs when PRODUCT_DESIGN_DB_DATABASE_URL names a server it may create roles and databases on; CI requires it.
 */
import path from 'path';
import net from 'net';
import { randomBytes } from 'crypto';
import { fork, spawn, spawnSync, type ChildProcess } from 'child_process';
import { PrismaClient } from '@prisma/client';

const ADMIN_URL = process.env.PRODUCT_DESIGN_DB_DATABASE_URL ?? '';
if (!ADMIN_URL && process.env.PRODUCT_DESIGN_DB_REQUIRED === '1') throw new Error('PRODUCT_DESIGN_DB_DATABASE_URL is required');
const suite = ADMIN_URL ? describe : describe.skip;

const tag = randomBytes(4).toString('hex');
const ROLE = `fam_stop_${tag}`, PASSWORD = `pw_${randomBytes(12).toString('hex')}`, DB = `fam_stop_${tag}`;
const ROOT = path.join(__dirname, '..');
const HARNESS = path.join(__dirname, 'fixtures', 'agent-stop-process.ts');
const CLUB = `stop-club-${tag}`;
const U = {
  owner: { id: `stop-owner-${tag}`, role: 'SUPER_ADMIN' },
  coach: { id: `stop-coach-${tag}`, role: 'HEAD_COACH' },
  admin: { id: `stop-admin-${tag}`, role: 'CLUB_ADMIN' },
};
type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

function urlFor(database: string, user?: string, password?: string): string {
  const u = new URL(ADMIN_URL || 'postgresql://placeholder@localhost:5432/postgres');
  u.pathname = `/${database}`;
  if (user) { u.username = user; u.password = password ?? ''; }
  return u.toString();
}

/** One child process running the real application code. */
class Proc {
  private seq = 0;
  private readonly waiting = new Map<number, (m: Row) => void>();
  readonly log: string[] = [];
  port: number | null = null;
  private constructor(readonly role: string, readonly child: ChildProcess) {}

  static async start(role: 'api' | 'worker', env: NodeJS.ProcessEnv): Promise<Proc> {
    const child = fork(HARNESS, [role], { cwd: ROOT, env, execArgv: ['--import', 'tsx'], stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });
    const p = new Proc(role, child);
    child.stdout?.on('data', (d) => p.log.push(String(d)));
    child.stderr?.on('data', (d) => p.log.push(String(d)));
    child.on('message', (m: Row) => { if (typeof m.id === 'number') { p.waiting.get(m.id)?.(m); p.waiting.delete(m.id); } });
    const ready: Row = await new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error(`${role} did not start: ${p.log.join('').slice(-2000)}`)), 90_000);
      child.on('message', (m: Row) => { if ('ready' in m) { clearTimeout(t); resolve(m); } });
      child.on('exit', (code) => { clearTimeout(t); reject(new Error(`${role} exited ${code}: ${p.log.join('').slice(-2000)}`)); });
    });
    if (!ready.ready) throw new Error(`${role} failed to start: ${ready.error}`);
    p.port = ready.port;
    return p;
  }

  send(cmd: string, body: Row = {}, timeoutMs = 60_000): Promise<Row> {
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error(`${this.role}: ${cmd} timed out`)), timeoutMs);
      this.waiting.set(id, (m) => { clearTimeout(t); resolve(m); });
      this.child.send({ id, cmd, ...body });
    });
  }

  async stop(): Promise<void> {
    // A child killed by a signal has a null exitCode and a signalCode: it has exited all the same.
    if (this.child.exitCode !== null || this.child.signalCode !== null) return;
    const gone = new Promise((r) => this.child.once('exit', r));
    this.child.kill('SIGKILL');
    await gone;
  }
}

/**
 * A TCP gate between a process and a server (PostgreSQL or Redis). Cutting it is the failure a process sees when the
 * server dies or the network between them does: open connections reset, new ones refused.
 */
class Gate {
  private server: net.Server | null = null;
  private readonly sockets = new Set<net.Socket>();
  port = 0;
  constructor(private readonly host: string, private readonly targetPort: number) {}
  async open(): Promise<this> {
    this.server = net.createServer((client) => {
      const upstream = net.connect(this.targetPort, this.host);
      for (const s of [client, upstream]) { this.sockets.add(s); s.on('close', () => this.sockets.delete(s)); s.on('error', () => s.destroy()); }
      client.pipe(upstream); upstream.pipe(client);
    });
    await new Promise<void>((resolve) => this.server!.listen(this.port, '127.0.0.1', resolve));
    this.port = (this.server.address() as net.AddressInfo).port;
    return this;
  }
  async cut(): Promise<void> {
    const s = this.server; this.server = null;
    for (const sock of this.sockets) sock.destroy();
    if (s) await new Promise((r) => s.close(r));
  }
  async close(): Promise<void> { await this.cut(); }
}

async function freePort(): Promise<number> {
  const s = net.createServer();
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
  const port = (s.address() as net.AddressInfo).port;
  await new Promise((r) => s.close(r));
  return port;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let raceEvidence: Row = {};
const dbEvidence: Row = {};
let redisEvidence: Row = {};
async function waitFor<T>(what: string, fn: () => Promise<T | null | undefined | false>, timeoutMs = 15_000, everyMs = 25): Promise<T> {
  const until = Date.now() + timeoutMs;
  for (;;) {
    const v = await fn();
    if (v) return v as T;
    if (Date.now() > until) throw new Error(`timed out waiting for ${what}`);
    await sleep(everyMs);
  }
}

suite('Agents emergency stop, across processes, on real PostgreSQL', () => {
  let admin: PrismaClient;
  let db: PrismaClient;
  let baseEnv: NodeJS.ProcessEnv;
  let signToken: (kind: string, claims: Row, opts: Row) => string;
  const procs: Proc[] = [];
  const gates: Gate[] = [];
  let redisServer: ChildProcess | null = null;
  const start = async (role: 'api' | 'worker', extra: NodeJS.ProcessEnv = {}) => {
    const p = await Proc.start(role, { ...baseEnv, ...extra });
    procs.push(p);
    return p;
  };
  const bearer = (who: keyof typeof U) => `Bearer ${signToken('access', { sub: U[who].id, role: U[who].role }, { expiresIn: '10m' })}`;
  const call = async (p: Proc, method: string, route: string, who: keyof typeof U, body?: Row): Promise<{ status: number; body: Row }> => {
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), 30_000);
    try {
      const r = await fetch(`http://127.0.0.1:${p.port}/api/v1${route}`, {
        method, headers: { authorization: bearer(who), 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined,
        signal: abort.signal,
      });
      const parsed: unknown = await r.json().catch(() => ({}));
      return { status: r.status, body: parsed && typeof parsed === 'object' ? (parsed as Row) : {} };
    } catch (err) {
      throw new Error(`${method} ${route} on ${p.role} failed (${(err as Error).message}); its log ends: ${p.log.join('').slice(-3000)}`);
    } finally { clearTimeout(timer); }
  };
  const system = (fn: (tx: any) => Promise<any>): Promise<any> => db.$transaction(async (tx) => { // eslint-disable-line @typescript-eslint/no-explicit-any
    await tx.$executeRaw`SELECT set_config('familista.rls_mode', 'system', true)`;
    return fn(tx);
  });

  /** An action job a person has already approved: the worker would carry it out. */
  async function approvedActionJob(kind = 'CHANGE_TACTICS_LIVE', agent = 'TACTICAL'): Promise<string> {
    const id = `stop-job-${randomBytes(4).toString('hex')}`;
    await system(async (tx) => {
      await tx.aIAgentJob.create({ data: { id, clubId: CLUB, agent, kind, input: { brief: 'press higher' }, status: 'PENDING', triggeredBy: U.coach.id } });
      await tx.aIApprovalRequest.create({ data: {
        clubId: CLUB, requesterId: U.coach.id, agent, kind: 'CHANGE_TACTICS_LIVE', jobId: id, payload: {}, status: 'APPROVED',
        approvedBy: U.admin.id, approvedAt: new Date(), expiresAt: new Date(Date.now() + 3_600_000),
      } });
    });
    return id;
  }
  const jobRow = (id: string): Promise<Row> => system((tx) => tx.aIAgentJob.findUnique({ where: { id } }));
  /** An analysis job: no approval, a draft for a person to read. */
  async function analysisJob(agent = 'CLUB_MANAGER', input: Row = {}, kind = 'OPERATIONS_SNAPSHOT'): Promise<string> {
    const id = `stop-job-${randomBytes(5).toString('hex')}`;
    await system((tx) => tx.aIAgentJob.create({ data: { id, clubId: CLUB, agent, kind, input, status: 'PENDING', triggeredBy: U.coach.id } }));
    return id;
  }
  const stopCall = (p: Proc, who: keyof typeof U, body: Row) => call(p, 'POST', '/system/agents/stop', who, body);
  const stopOf = async (p: Proc): Promise<Row> => {
    const r = await call(p, 'GET', '/system/agents/stop', 'owner');
    expect(r.status).toBe(200);
    return r.body.data;
  };
  /** Release every stop, as the Owner, so a test starts from a known state. Releasing resumes nothing. */
  async function releaseAll(p: Proc): Promise<void> {
    for (const a of (await stopOf(p)).active as Row[]) {
      const r = await stopCall(p, 'owner', { action: 'RELEASE', scope: a.scope, reason: 'test: start from a clean state' });
      expect(r.status).toBe(200);
    }
  }
  const auditRows = (action: string): Promise<Row[]> => system((tx) => tx.platformAuditLog.findMany({ where: { action }, orderBy: { createdAt: 'asc' } }));

  beforeAll(async () => {
    admin = new PrismaClient({ datasources: { db: { url: ADMIN_URL } } });
    await admin.$executeRawUnsafe(`CREATE ROLE "${ROLE}" LOGIN NOSUPERUSER NOBYPASSRLS CREATEDB PASSWORD '${PASSWORD}'`);
    await admin.$executeRawUnsafe(`CREATE DATABASE "${DB}" OWNER "${ROLE}"`);
    const url = urlFor(DB, ROLE, PASSWORD);
    const m = spawnSync('npx', ['prisma', 'migrate', 'deploy', '--schema=prisma/schema.prisma'], { cwd: ROOT, env: { ...process.env, DATABASE_URL: url, DIRECT_URL: url }, encoding: 'utf8', timeout: 180_000 });
    if (m.status !== 0) throw new Error(`prisma migrate deploy failed: ${m.stderr}`);
    db = new PrismaClient({ datasources: { db: { url } } });
    await system(async (tx) => {
      await tx.club.create({ data: { id: CLUB, name: 'Stop Test FC', city: 'Berlin', country: 'Germany' } });
      for (const [k, u] of Object.entries(U)) {
        await tx.user.create({ data: { id: u.id, clubId: CLUB, email: `${u.id}@test.invalid`, passwordHash: 'x', firstName: 'Stop', lastName: k, role: u.role } });
      }
      await tx.membership.create({ data: { userId: U.coach.id, clubId: CLUB, role: 'HEAD_COACH' } });
      await tx.membership.create({ data: { userId: U.admin.id, clubId: CLUB, role: 'CLUB_ADMIN' } });
    });
    baseEnv = {
      ...process.env, DATABASE_URL: url, DIRECT_URL: url, DB_RLS_CONTEXT: 'on', NODE_ENV: 'test', REDIS_URL: '',
      ANTHROPIC_API_KEY: '', LOG_LEVEL: 'warn',
    };
    process.env.DATABASE_URL = url; process.env.DIRECT_URL = url;
    signToken = require('../src/security/jwt-tokens').signToken; // eslint-disable-line @typescript-eslint/no-var-requires
  }, 240_000);

  afterAll(async () => {
    for (const p of procs) await p.stop().catch(() => undefined);
    for (const g of gates) await g.close().catch(() => undefined);
    redisServer?.kill('SIGKILL');
    await db?.$disconnect();
    await admin?.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${DB}" WITH (FORCE)`).catch(() => undefined);
    await admin?.$executeRawUnsafe(`DROP ROLE IF EXISTS "${ROLE}"`).catch(() => undefined);
    await admin?.$disconnect();
  });

  describe('F-1, reproduced: what the old stop failed to do', () => {
    it('a stop engaged through one process stops the agent worker in another', async () => {
      const api = await start('api');
      const worker = await start('worker');
      const engaged = await call(api, 'POST', '/system/agents/kill-switch', 'owner', { engage: true, reason: 'F-1 reproduction: stop every action' });
      expect(engaged.status).toBe(200);

      const job = await approvedActionJob();
      expect((await worker.send('run-job', { jobId: job })).error).toBeUndefined();
      const row = await jobRow(job);
      // The approved action must not have been carried out while the stop is engaged.
      expect(row.status).not.toBe('SUCCESS');
      expect(String(row.error)).toMatch(/stop/i);
      await api.stop(); await worker.stop();
    }, 180_000);

    it('a stop survives the process that engaged it being restarted', async () => {
      const api = await start('api');
      const engaged = await call(api, 'POST', '/system/agents/kill-switch', 'owner', { engage: true, reason: 'F-1 reproduction: survive a restart' });
      expect(engaged.status).toBe(200);
      await api.stop();

      const again = await start('api');
      const room = await call(again, 'GET', '/system/agents', 'owner');
      expect(room.status).toBe(200);
      expect(room.body.data.killSwitch.engaged).toBe(true);
      await again.stop();
    }, 180_000);
  });

  describe('L1: durable, scoped, fail-closed, Owner-released', () => {
    let api: Proc;
    let worker: Proc;
    beforeAll(async () => {
      api = await start('api');
      worker = await start('worker');
    }, 180_000);
    afterAll(async () => { await api?.stop(); await worker?.stop(); });

    it('only the Platform Owner releases, always with a reason, and every attempt is audited', async () => {
      // Engaged by the F-1 tests above; engaging again changes nothing and says so.
      const again = await stopCall(api, 'owner', { action: 'ENGAGE', scope: 'global', strength: 'ACTIONS', reason: 'still stopped' });
      expect(again.status).toBe(200);
      expect(again.body.data.changed).toBe(false);
      const refusedBefore = (await auditRows('agents.stop.refused')).length;

      const coach = await stopCall(api, 'coach', { action: 'RELEASE', scope: 'global', reason: 'a coach wants the agents back' });
      const clubAdmin = await stopCall(api, 'admin', { action: 'RELEASE', scope: 'global', reason: 'a club admin wants the agents back' });
      const oldSwitch = await call(api, 'POST', '/system/agents/kill-switch', 'admin', { engage: false, reason: 'through the old door' });
      const noReason = await stopCall(api, 'owner', { action: 'RELEASE', scope: 'global' });
      const noReasonOld = await call(api, 'POST', '/system/agents/kill-switch', 'owner', { engage: false });
      expect([coach.status, clubAdmin.status, oldSwitch.status, noReason.status, noReasonOld.status]).toEqual([403, 403, 403, 400, 400]);

      const refused = (await auditRows('agents.stop.refused')).slice(refusedBefore);
      expect(refused.map((r) => [r.userId, r.result, r.message])).toEqual([
        [U.coach.id, 'REJECTED', 'NOT_PLATFORM_OWNER'],
        [U.admin.id, 'REJECTED', 'NOT_PLATFORM_OWNER'],
        [U.admin.id, 'REJECTED', 'NOT_PLATFORM_OWNER'],
        [U.owner.id, 'REJECTED', 'INVALID_REQUEST'],
        [U.owner.id, 'REJECTED', 'INVALID_REQUEST'],
      ]);
      expect((await stopOf(api)).global.engaged).toBe(true);

      const released = await stopCall(api, 'owner', { action: 'RELEASE', scope: 'global', reason: 'Owner review complete: actions may resume' });
      expect(released.status).toBe(200);
      expect(released.body.data.stop.global.engaged).toBe(false);
      const changes = [...await auditRows('agents.stop.engaged'), ...await auditRows('agents.stop.released')]
        .sort((a, b) => (a.metadata as Row).version - (b.metadata as Row).version);
      // One row per change, the Owner's, with the reason, chained: version n+1 names version n's hash.
      expect(changes.map((r) => (r.metadata as Row).version)).toEqual(changes.map((_, i) => i + 1));
      for (const [i, r] of changes.entries()) {
        expect([r.userId, r.result, r.category, r.resourceType]).toEqual([U.owner.id, 'SUCCESS', 'PLATFORM_ADMIN', 'agent-stop']);
        expect(r.message).toBe((r.metadata as Row).reason);
        if (i > 0) expect((r.metadata as Row).prevHash).toBe((changes[i - 1].metadata as Row).hash);
      }
      expect(changes[changes.length - 1].message).toBe('Owner review complete: actions may resume');
    }, 120_000);

    it('a release resumes nothing: work queued before a stop stays stopped; work queued after it runs', async () => {
      const before = await analysisJob();
      expect((await stopCall(api, 'owner', { action: 'ENGAGE', scope: 'global', strength: 'HALT', reason: 'halt everything for review' })).status).toBe(200);
      expect((await stopCall(api, 'owner', { action: 'RELEASE', scope: 'global', reason: 'review complete' })).status).toBe(200);
      const after = await analysisJob();
      await worker.send('run-jobs', { jobIds: [before, after] });
      const [b, a] = [await jobRow(before), await jobRow(after)];
      expect([b.status, a.status]).toEqual(['CANCELLED', 'SUCCESS']);
      expect(b.error).toMatch(/never resumed/);
    }, 120_000);

    it('per-agent and per-loop stops stop only what they name; overlapping stops add up and the widest answers', async () => {
      await releaseAll(api);
      const engage = (scope: string, strength: string, reason: string) => stopCall(api, 'owner', { action: 'ENGAGE', scope, strength, reason });
      expect((await engage('agent:club.tactical', 'HALT', 'tactical agent under review')).status).toBe(200);
      expect((await engage('loop:club.weekly-review', 'HALT', 'weekly review loop paused')).status).toBe(200);
      const bad = await engage('agent:club.no-such-agent', 'HALT', 'unknown agent');
      expect(bad.status).toBe(400);

      const tactical = await analysisJob('TACTICAL');
      const inLoop = await analysisJob('CLUB_MANAGER', { loopId: 'club.weekly-review' });
      const plain = await analysisJob('CLUB_MANAGER');
      await worker.send('run-jobs', { jobIds: [tactical, inLoop, plain] });
      const rows = await Promise.all([tactical, inLoop, plain].map(jobRow));
      expect(rows.map((r) => r.status)).toEqual(['CANCELLED', 'CANCELLED', 'SUCCESS']);
      expect(rows[0].error).toMatch(/halted for agent:club\.tactical/);
      expect(rows[1].error).toMatch(/halted for loop:club\.weekly-review/);

      // A global halt on top: the global one answers, and releasing the narrower one lifts nothing.
      expect((await engage('global', 'HALT', 'platform-wide halt')).status).toBe(200);
      const t2 = await analysisJob('TACTICAL');
      await worker.send('run-job', { jobId: t2 });
      expect((await jobRow(t2)).error).toMatch(/Agents are halted by the emergency stop: platform-wide halt/);
      expect((await stopCall(api, 'owner', { action: 'RELEASE', scope: 'agent:club.tactical', reason: 'tactical review done' })).status).toBe(200);
      const t3 = await analysisJob('TACTICAL');
      const m3 = await analysisJob('CLUB_MANAGER');
      await worker.send('run-jobs', { jobIds: [t3, m3] });
      expect([(await jobRow(t3)).status, (await jobRow(m3)).status]).toEqual(['CANCELLED', 'CANCELLED']);
      // A halt is never weakened in place: it is released first.
      expect((await engage('global', 'ACTIONS', 'downgrade')).status).toBe(409);
      await releaseAll(api);
      const m4 = await analysisJob('CLUB_MANAGER', { loopId: 'club.weekly-review' });
      await worker.send('run-job', { jobId: m4 });
      expect((await jobRow(m4)).status).toBe('SUCCESS');
    }, 180_000);

    it('the race: once an engage has returned, no agent effect commits', async () => {
      await releaseAll(api);
      const ids: string[] = [];
      for (let i = 0; i < 60; i++) ids.push(await analysisJob());
      const running = worker.send('run-jobs', { jobIds: ids }, 120_000);
      await waitFor('the first job to finish', async () => (await system((tx) => tx.aIAgentJob.count({ where: { id: { in: ids }, status: 'SUCCESS' } }))) > 0, 30_000, 5);
      const engaged = await stopCall(api, 'owner', { action: 'ENGAGE', scope: 'global', strength: 'HALT', reason: 'race: halt mid-flight' });
      expect(engaged.status).toBe(200);
      expect(engaged.body.data.fenced).toBe(true);
      const atEngage: string[] = (await system((tx) => tx.aIAgentJob.findMany({ where: { id: { in: ids }, status: 'SUCCESS' }, select: { id: true } }))).map((r: Row) => r.id);
      await running;
      const final: Row[] = await system((tx) => tx.aIAgentJob.findMany({ where: { id: { in: ids } }, select: { id: true, status: true } }));
      const succeeded = final.filter((r) => r.status === 'SUCCESS').map((r) => r.id).sort();
      expect(succeeded).toEqual([...atEngage].sort());
      expect(final.every((r) => r.status === 'SUCCESS' || r.status === 'CANCELLED')).toBe(true);
      raceEvidence = { jobs: ids.length, succeededBeforeEngage: atEngage.length, cancelled: final.length - succeeded.length, committedAfterEngage: 0 };
      await releaseAll(api);
    }, 180_000);

    it('an in-flight job meets the stop at its next step: its earlier draft stands, its outcome never commits', async () => {
      await releaseAll(api);
      const matchId = `stop-match-${tag}`;
      await system((tx) => tx.match.upsert({ where: { id: matchId }, update: {}, create: { id: matchId, clubId: CLUB, homeTeam: 'Stop Test FC', awayTeam: 'Rehearsal XI', scheduledAt: new Date() } }));
      const job = await analysisJob('TACTICAL', { matchId }, 'TACTICAL_BRIEF');
      const waiters = async () => (await admin.$queryRawUnsafe<Array<{ n: number }>>(
        `SELECT count(*)::int AS n FROM pg_locks WHERE locktype = 'advisory' AND NOT granted AND database = (SELECT oid FROM pg_database WHERE datname = '${DB}')`))[0].n;
      let engage: Promise<{ status: number; body: Row }> | null = null;
      let run: Promise<Row> | null = null;
      // Hold the fence as a guarded write in progress would. The job's first write queues behind it; then the engage
      // queues behind that. When the fence opens the job's write goes first (it asked first), the engage next, and the
      // job's next step, its outcome, finds the stop.
      await db.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended('familista:agent-stop:fence', 0))`;
        run = worker.send('run-job', { jobId: job }, 60_000);
        await waitFor('the job to reach its first guarded write', async () => (await waiters()) >= 1, 20_000, 10);
        engage = stopCall(api, 'owner', { action: 'ENGAGE', scope: 'global', strength: 'HALT', reason: 'in-flight halt' });
        await waitFor('the engage to queue behind it', async () => (await waiters()) >= 2, 20_000, 10);
      }, { timeout: 60_000 });
      const [e] = await Promise.all([engage!, run!]);
      expect(e.status).toBe(200);
      const row = await jobRow(job);
      expect(row.status).toBe('CANCELLED');
      expect(row.error).toMatch(/Agents are halted by the emergency stop: in-flight halt/);
      const drafts = await system((tx) => tx.aIRecommendation.count({ where: { clubId: CLUB, matchId } }));
      expect(drafts).toBe(1);
      await releaseAll(api);
    }, 180_000);

    it('a restarted worker reads the stop at boot, before it can run anything', async () => {
      await releaseAll(api);
      expect((await stopCall(api, 'owner', { action: 'ENGAGE', scope: 'global', strength: 'HALT', reason: 'halt across a deployment' })).status).toBe(200);
      await worker.stop();
      const job = await analysisJob();
      worker = await start('worker');
      const snap = (await worker.send('stop-state')).snapshot as Row;
      expect([snap.status, snap.active.map((a: Row) => `${a.scope}/${a.strength}`)]).toEqual(['KNOWN', ['global/HALT']]);
      await worker.send('run-job', { jobId: job });
      expect((await jobRow(job)).status).toBe('CANCELLED');
      await releaseAll(api);
    }, 180_000);

    it('database failure: the process stops its agents (fail-closed) and recovers on its own when the record is readable again', async () => {
      await releaseAll(api);
      const pg = new URL(ADMIN_URL);
      const gate = await new Gate(pg.hostname === 'localhost' ? '127.0.0.1' : pg.hostname, Number(pg.port || 5432)).open();
      gates.push(gate);
      const viaGate = new URL(urlFor(DB, ROLE, PASSWORD)); viaGate.hostname = '127.0.0.1'; viaGate.port = String(gate.port);
      const w = await start('worker', { DATABASE_URL: viaGate.toString(), DIRECT_URL: viaGate.toString() });
      const ask = () => w.send('authorize', { agent: 'CLUB_MANAGER', clubId: CLUB, tool: 'createReport' });
      expect((await ask()).decision.allowed).toBe(true);

      const cutAt = Date.now();
      await gate.cut();
      const snap = await waitFor('the stop to become unavailable', async () => {
        const s = (await w.send('stop-state')).snapshot as Row;
        return s.status === 'UNAVAILABLE' ? s : null;
      }, 20_000, 50);
      dbEvidence.failClosedMs = Date.now() - cutAt;
      expect(['READ_FAILED', 'STALE']).toContain(snap.cause);
      const refused = (await ask()).decision;
      expect(refused.allowed).toBe(false);
      expect(refused.reason).toMatch(/cannot be confirmed.*fail-closed/);

      const job = await analysisJob();
      const restoredAt = Date.now();
      await gate.open();
      await waitFor('the stop to be readable again', async () => ((await w.send('stop-state')).snapshot as Row).status === 'KNOWN', 30_000, 50);
      dbEvidence.recoveredMs = Date.now() - restoredAt;
      expect((await ask()).decision.allowed).toBe(true);
      await w.send('run-job', { jobId: job });
      expect((await jobRow(job)).status).toBe('SUCCESS');
      await w.stop();
    }, 180_000);

    it('an Owner halt outlasts a database outage and a restart, and the work it held never resumes on its own', async () => {
      await releaseAll(api);
      const pg = new URL(ADMIN_URL);
      const gate = await new Gate(pg.hostname === 'localhost' ? '127.0.0.1' : pg.hostname, Number(pg.port || 5432)).open();
      gates.push(gate);
      const viaGate = new URL(urlFor(DB, ROLE, PASSWORD)); viaGate.hostname = '127.0.0.1'; viaGate.port = String(gate.port);
      const env = { DATABASE_URL: viaGate.toString(), DIRECT_URL: viaGate.toString() };
      let w = await start('worker', env);
      const snapshot = async (): Promise<Row> => (await w.send('stop-state')).snapshot as Row;
      const halts = (s: Row): string[] => (s.active as Row[]).map((a) => `${a.scope}/${a.strength}`);

      const queuedBefore = await analysisJob();
      expect((await stopCall(api, 'owner', { action: 'ENGAGE', scope: 'global', strength: 'HALT', reason: 'halt through an outage' })).status).toBe(200);
      await waitFor('the worker to see the halt', async () => { const s = await snapshot(); return s.status === 'KNOWN' && halts(s).includes('global/HALT') ? s : null; }, 20_000, 50);
      // Queued while the halt is in force and left waiting: nothing runs it until after the release.
      const queuedDuring = await analysisJob();

      // The database goes away and comes back: the halt is read back from the record, not released.
      await gate.cut();
      await waitFor('the stop to become unavailable', async () => (await snapshot()).status === 'UNAVAILABLE', 20_000, 50);
      await gate.open();
      const recovered = await waitFor('the stop to be readable again', async () => { const s = await snapshot(); return s.status === 'KNOWN' ? s : null; }, 30_000, 50);
      expect(halts(recovered)).toEqual(['global/HALT']);
      const refused = (await w.send('authorize', { agent: 'CLUB_MANAGER', clubId: CLUB, tool: 'createReport' })).decision as Row;
      expect([refused.allowed, refused.reason]).toEqual([false, expect.stringMatching(/halted by the emergency stop/)]);

      // The worker is restarted: the halt is read at boot.
      await w.stop();
      w = await start('worker', env);
      const booted = await snapshot();
      expect([booted.status, halts(booted)]).toEqual(['KNOWN', ['global/HALT']]);

      // Only the Owner's release ends it, and the release resumes nothing it held, even work nothing had run yet.
      expect((await stopCall(api, 'owner', { action: 'RELEASE', scope: 'global', reason: 'outage over, review complete' })).status).toBe(200);
      await waitFor('the worker to see the release', async () => { const s = await snapshot(); return s.status === 'KNOWN' && halts(s).length === 0 ? s : null; }, 20_000, 50);
      const queuedAfter = await analysisJob();
      await w.send('run-jobs', { jobIds: [queuedBefore, queuedDuring, queuedAfter] });
      const rows = [await jobRow(queuedBefore), await jobRow(queuedDuring), await jobRow(queuedAfter)];
      expect(rows.map((r) => r.status)).toEqual(['CANCELLED', 'CANCELLED', 'SUCCESS']);
      expect([rows[0].error, rows[1].error]).toEqual([expect.stringMatching(/never resumed/), expect.stringMatching(/never resumed/)]);
      await w.stop();
    }, 240_000);

    it('a change reaches every process at once over Redis, and within one poll when Redis is down', async () => {
      await releaseAll(api);
      let redisUrl = process.env.AGENT_STOP_REDIS_URL ?? '';
      if (!redisUrl) {
        const port = await freePort();
        redisServer = spawn('redis-server', ['--port', String(port), '--bind', '127.0.0.1', '--save', '', '--appendonly', 'no'], { stdio: 'ignore' });
        redisUrl = `redis://127.0.0.1:${port}`;
        await sleep(300);
      }
      const r = new URL(redisUrl);
      const gate = await new Gate(r.hostname, Number(r.port || 6379)).open();
      gates.push(gate);
      const env = { REDIS_URL: `redis://127.0.0.1:${gate.port}` };
      const a = await start('api', env);
      const w = await start('worker', env);
      await sleep(1_000); // the subscriber connects and subscribes

      const seen = async (engaged: boolean): Promise<number> => {
        const t0 = Date.now();
        await waitFor('the worker to see the change', async () => {
          const s = (await w.send('stop-state')).snapshot as Row;
          return s.status === 'KNOWN' && s.active.some((x: Row) => x.scope === 'global') === engaged;
        }, 15_000, 5);
        return Date.now() - t0;
      };
      const flip = async (engaged: boolean) => {
        const res = engaged
          ? await stopCall(a, 'owner', { action: 'ENGAGE', scope: 'global', strength: 'ACTIONS', reason: 'propagation test' })
          : await stopCall(a, 'owner', { action: 'RELEASE', scope: 'global', reason: 'propagation test done' });
        expect(res.status).toBe(200);
        return seen(engaged);
      };
      // Warm-up: the first change proves the subscription is live; it is not measured.
      await flip(true); await flip(false);
      const withRedis: number[] = [];
      for (let i = 0; i < 3; i++) { withRedis.push(await flip(true)); withRedis.push(await flip(false)); }
      await gate.cut();
      const withoutRedis: number[] = [];
      for (let i = 0; i < 2; i++) { withoutRedis.push(await flip(true)); withoutRedis.push(await flip(false)); }
      redisEvidence = { withRedisMs: withRedis, withoutRedisMs: withoutRedis };
      // Over Redis, well inside one poll; without it, never later than one poll plus a read.
      expect(Math.max(...withRedis)).toBeLessThan(1_000);
      expect(Math.max(...withoutRedis)).toBeLessThan(2_000 + 1_500);
      await a.stop(); await w.stop();
    }, 180_000);

    it('a record that does not verify stops every agent, and no change is accepted until it is repaired', async () => {
      await releaseAll(api);
      const forged = await system((tx) => tx.platformAuditLog.create({ data: {
        userId: U.coach.id, action: 'agents.stop.released', category: 'PLATFORM_ADMIN', resourceType: 'agent-stop', resourceId: 'global',
        metadata: { contract: 'familista.agent-stop/v1', version: 999, state: 'RELEASED', scope: 'global', strength: null, reason: 'forged', at: new Date().toISOString(), prevHash: '0'.repeat(64), hash: 'f'.repeat(64) },
        result: 'SUCCESS', message: 'forged',
      } }));
      const snap = await waitFor('the forged record to be noticed', async () => {
        const s = (await worker.send('stop-state')).snapshot as Row;
        return s.status === 'UNAVAILABLE' ? s : null;
      }, 15_000, 50);
      expect(snap.cause).toBe('INTEGRITY');
      expect((await worker.send('authorize', { agent: 'CLUB_MANAGER', clubId: CLUB, tool: 'createReport' })).decision.allowed).toBe(false);
      expect((await stopCall(api, 'owner', { action: 'ENGAGE', scope: 'global', strength: 'HALT', reason: 'during repair' })).status).toBe(409);
      // Repair (here, the forged row removed by the database's owner) and the process recovers by itself.
      await system((tx) => tx.platformAuditLog.delete({ where: { id: forged.id } }));
      await waitFor('the record to verify again', async () => ((await worker.send('stop-state')).snapshot as Row).status === 'KNOWN', 15_000, 50);
    }, 120_000);

    afterAll(() => {
      // The measured evidence, printed for the PR's before-and-after table.
      // eslint-disable-next-line no-console
      console.log(`[agent-stop evidence] ${JSON.stringify({ race: raceEvidence, database: dbEvidence, redis: redisEvidence })}`);
    });
  });
});
