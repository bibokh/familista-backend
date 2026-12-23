/**
 * FLEAO L2's database layer, on real PostgreSQL (docs/fleao/L2-MIGRATION.md §6).
 *
 * The five reviewed requirements, each refused on the system path, where row-level security gives no help, with a
 * positive control beside every refusal and a negative control that shows the test can see the failure it guards:
 *
 *   1. four tables, row-level security forced from creation;
 *   2. gap-free sequencing under concurrent writers (runs, and the platform chain's head);
 *   3. an event that matches its run, tenant and scope included; an approval that names a platform run only;
 *   4. the Owner's authority enforced by the database, not only the system context;
 *   5. a hash chain over the agent-governance audit entries, the emergency stop's chained after commit.
 *
 * Plus the migration itself (an empty database, re-run twice, rollback and re-apply, no drift from the Prisma schema),
 * the LAB record's round trip to its recorded replay digest, and the stop's post-commit chaining across real
 * processes: an unavailable chain, concurrent stops, a worker killed mid-transaction, and recovery after restart.
 *
 * Runs when PRODUCT_DESIGN_DB_DATABASE_URL names a server it may create roles and databases on; CI requires it.
 */
import path from 'path';
import { createHash, randomBytes } from 'crypto';
import { fork, spawnSync, type ChildProcess } from 'child_process';
import { z } from 'zod';
import { Prisma, PrismaClient } from '@prisma/client';
import { chainHash, verifyChainFrom, type ChainedEvent } from '../src/platform/agents/trace-chain';
import { LoopRegistry } from '../src/platform/loops/registry';
import { labExecutionOperations, type LabOperation } from '../lab/orchestrator/operations';
import { decideLoopApproval, startLoopRun, type AttemptOutcome, type AttemptRequest, type LoopRunRecord, type LoopWorld } from '../lab/orchestrator/loop-execution';
import { agents, clubLoop } from './helpers/loop-fixtures';

const ADMIN_URL = process.env.PRODUCT_DESIGN_DB_DATABASE_URL ?? '';
if (!ADMIN_URL && process.env.PRODUCT_DESIGN_DB_REQUIRED === '1') throw new Error('PRODUCT_DESIGN_DB_DATABASE_URL is required');
const suite = ADMIN_URL ? describe : describe.skip;

type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
type Tx = Prisma.TransactionClient;
const tag = randomBytes(4).toString('hex');
const ROLE = `fam_l2_${tag}`, PASSWORD = `pw_${randomBytes(12).toString('hex')}`, DB = `fam_l2_${tag}`, DB2 = `fam_l2b_${tag}`;
const ROOT = path.join(__dirname, '..');
const MIGRATION = 'prisma/migrations/20261219100000_fleao_l2_loops/migration.sql';
const ROLLBACK = 'scripts/fleao/l2-rollback.sql';
const HARNESS = path.join(__dirname, 'fixtures', 'fleao-l2-process.ts');
const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const LOOP_GENESIS = sha('familista.loop-run/v1');
const CHAIN_GENESIS = sha('familista.platform-audit/v1');
const CLUB = { a: `l2-club-a-${tag}`, b: `l2-club-b-${tag}`, gone: `l2-club-gone-${tag}` };
const U = {
  superAdmin: `l2-sa-${tag}`,          // role SUPER_ADMIN: the Owner by account role
  ownerRow: `l2-owner-${tag}`,         // an active PLATFORM_OWNER row: the Owner by assignment
  adminRow: `l2-padmin-${tag}`,        // an active PLATFORM_ADMIN row: not the Owner
  inactiveOwner: `l2-ex-owner-${tag}`, // an inactive PLATFORM_OWNER row: not the Owner
  clubAdmin: `l2-cadmin-${tag}`,       // a club administrator: not the Owner
  plain: `l2-coach-${tag}`,            // an ordinary user
};
const evidence: Row = {};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const pct = (xs: number[], p: number) => { const s = [...xs].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(p * s.length))]; };

function urlFor(database: string, user?: string, password?: string): string {
  const u = new URL(ADMIN_URL || 'postgresql://placeholder@localhost:5432/postgres');
  u.pathname = `/${database}`;
  if (user) { u.username = user; u.password = password ?? ''; }
  return u.toString();
}

function prismaCli(args: string[], url: string): { status: number | null; out: string } {
  const r = spawnSync('npx', ['prisma', ...args], { cwd: ROOT, env: { ...process.env, DATABASE_URL: url, DIRECT_URL: url }, encoding: 'utf8', timeout: 180_000 });
  return { status: r.status, out: `${r.stdout}\n${r.stderr}` };
}

/** One child process running the real stop and chain worker (tests/fixtures/fleao-l2-process.ts). */
class Proc {
  private seq = 0;
  private readonly waiting = new Map<number, (m: Row) => void>();
  readonly log: string[] = [];
  readonly escalations: Row[] = [];
  private constructor(readonly child: ChildProcess) {}
  static async start(env: NodeJS.ProcessEnv): Promise<Proc> {
    const child = fork(HARNESS, [], { cwd: ROOT, env, execArgv: ['--import', 'tsx'], stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });
    const p = new Proc(child);
    child.stdout?.on('data', (d) => p.log.push(String(d)));
    child.stderr?.on('data', (d) => p.log.push(String(d)));
    child.on('message', (m: Row) => {
      if (m.escalated) p.escalations.push(m.escalated);
      if (typeof m.id === 'number') { p.waiting.get(m.id)?.(m); p.waiting.delete(m.id); }
    });
    const ready: Row = await new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error(`did not start: ${p.log.join('').slice(-2000)}`)), 90_000);
      child.on('message', (m: Row) => { if ('ready' in m) { clearTimeout(t); resolve(m); } });
      child.on('exit', (code) => { clearTimeout(t); reject(new Error(`exited ${code}: ${p.log.join('').slice(-2000)}`)); });
    });
    if (!ready.ready) throw new Error(`failed to start: ${ready.error}`);
    return p;
  }
  send(cmd: string, body: Row = {}, timeoutMs = 60_000): Promise<Row> {
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error(`${cmd} timed out; log: ${this.log.join('').slice(-1500)}`)), timeoutMs);
      this.waiting.set(id, (m) => { clearTimeout(t); m.error ? reject(new Error(String(m.error))) : resolve(m); });
      this.child.send({ id, cmd, ...body });
    });
  }
  async kill(): Promise<void> {
    if (this.child.exitCode !== null || this.child.signalCode !== null) return;
    const gone = new Promise((r) => this.child.once('exit', r));
    this.child.kill('SIGKILL');
    await gone;
  }
}

suite('FLEAO L2 database layer, on real PostgreSQL', () => {
  let admin: PrismaClient;
  let db: PrismaClient;
  let url: string;
  const procs: Proc[] = [];
  // App modules, loaded after DATABASE_URL names the scratch database.
  let chainMod: typeof import('../src/platform/governance/platform-audit-chain');
  let chainerMod: typeof import('../src/platform/governance/platform-audit-chainer');
  let approvals: typeof import('../src/platform/loop-runs/platform-approvals');
  let runs: typeof import('../src/platform/loop-runs/run-store');
  let ctx: typeof import('../src/security/db-context');
  let access: typeof import('../src/platform/access-levels');

  /** A transaction with exactly these settings, as rls-client would set them; '' everywhere else. */
  const as = <T>(c: { mode?: string; club?: string; actor?: string }, fn: (tx: Tx) => Promise<T>, client: PrismaClient = db): Promise<T> =>
    client.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('familista.rls_mode', ${c.mode ?? ''}, true), set_config('familista.club_id', ${c.club ?? ''}, true), set_config('familista.creator_id', ${''}, true), set_config('familista.actor_id', ${c.actor ?? ''}, true)`;
      return fn(tx);
    }, { maxWait: 20_000, timeout: 60_000 });
  const SYS = { mode: 'system' };
  const exec = (c: { mode?: string; club?: string; actor?: string }, sql: string, ...p: unknown[]) => as(c, (tx) => tx.$executeRawUnsafe(sql, ...p));
  const query = <T = Row>(c: { mode?: string; club?: string; actor?: string }, sql: string, ...p: unknown[]) => as(c, (tx) => tx.$queryRawUnsafe<T[]>(sql, ...p));
  /** Run `fn` in a transaction that is always rolled back: tampering for a negative control leaves nothing behind. */
  const rolledBack = async <T>(fn: (tx: Tx) => Promise<T>): Promise<T> => {
    let out: T | undefined;
    await db.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('familista.rls_mode', 'system', true)`;
      out = await fn(tx);
      throw new Error('__rollback__');
    }, { timeout: 60_000 }).catch((e) => { if ((e as Error).message !== '__rollback__') throw e; });
    return out as T;
  };

  // ── fixtures written straight to the tables, so the database, not a service, is what is tested ──
  let n = 0;
  const id = (p: string) => `${p}-${tag}-${++n}`;
  async function insertRun(c: { mode?: string; club?: string; actor?: string }, o: { scope: 'CLUB' | 'PLATFORM'; clubId: string | null; requesterId?: string; id?: string; state?: string }): Promise<string> {
    const runId = o.id ?? id('run');
    await exec(c, `INSERT INTO "LoopRun" ("id","scope","clubId","loopId","loopVersion","loopDigest","runKey","requesterId","requesterRole","contextDigest","state","usage","cursor","signatures","lastHash")
      VALUES ($1, $2::"LoopRunScope", $3, 'club.l2-test', '1.0.0', $4, $5, $6, 'HEAD_COACH', $7, $8::"LoopRunState", '{}', '{}', '{}', $9)`,
    runId, o.scope, o.clubId, sha('loop'), `key-${n}`, o.requesterId ?? U.plain, sha('ctx'), o.state ?? 'RUNNING', LOOP_GENESIS);
    return runId;
  }
  const link = (seq: number, prev: string, type = 'STEP'): ChainedEvent => {
    const e = { seq, type, taskId: null, agentId: null, code: null, detail: `event ${seq}`, prev };
    return { ...e, hash: chainHash(e) };
  };
  async function insertEvent(c: { mode?: string; club?: string; actor?: string }, runId: string, e: ChainedEvent, scope: 'CLUB' | 'PLATFORM', clubId: string | null): Promise<void> {
    await exec(c, `INSERT INTO "LoopRunEvent" ("runId","seq","scope","clubId","type","detail","prev","hash") VALUES ($1,$2,$3::"LoopRunScope",$4,$5,$6,$7,$8)`,
      runId, e.seq, scope, clubId, e.type, e.detail, e.prev, e.hash);
  }
  async function appendValid(c: { mode?: string; club?: string }, runId: string, scope: 'CLUB' | 'PLATFORM', clubId: string | null): Promise<ChainedEvent> {
    const [r] = await query<{ eventCount: number; lastHash: string }>(c, `SELECT "eventCount","lastHash" FROM "LoopRun" WHERE "id" = $1`, runId);
    const e = link(r.eventCount + 1, r.lastHash);
    await insertEvent(c, runId, e, scope, clubId);
    return e;
  }
  async function insertApproval(o: { requesterId?: string; expiresInMs?: number; loopRunId?: string | null; loopRunScope?: string } = {}): Promise<string> {
    const aid = id('appr');
    await exec(SYS, `INSERT INTO "PlatformApprovalRequest" ("id","kind","agentId","loopRunId","loopRunScope","requesterId","contextDigest","dossier","expiresAt")
      VALUES ($1, 'PLATFORM_CHANGE', 'platform.quality-agent', $2, $3::"LoopRunScope", $4, $5, '{}', now() + ($6 || ' milliseconds')::interval)`,
    aid, o.loopRunId ?? null, o.loopRunScope ?? 'PLATFORM', o.requesterId ?? U.ownerRow, sha('ctx'), String(o.expiresInMs ?? 3_600_000));
    return aid;
  }
  const decide = (actor: string, aid: string, status: string, decidedBy = actor) =>
    exec({ mode: 'system', actor }, `UPDATE "PlatformApprovalRequest" SET "status" = $2::"AIApprovalStatus", "decidedBy" = $3, "decidedAt" = now() WHERE "id" = $1`, aid, status, decidedBy);
  async function insertAudit(action: string, o: { clubId?: string | null; message?: string } = {}): Promise<string> {
    const aid = id('audit');
    await exec(SYS, `INSERT INTO "PlatformAuditLog" ("id","action","category","resourceType","resourceId","result","message","clubId","metadata")
      VALUES ($1, $2, 'PLATFORM_ADMIN', 'agent-stop', 'loop:platform.l2-test', 'SUCCESS', $3, $4, '{"n":1}')`, aid, action, o.message ?? 'test', o.clubId ?? null);
    return aid;
  }
  const chainAll = () => as(SYS, async (tx) => { let total = 0; for (let k; (k = await chainMod.chainPending(tx, 25)) > 0;) total += k; return total; });
  const verify = () => as(SYS, (tx) => chainMod.verifyPlatformChain(tx));

  beforeAll(async () => {
    admin = new PrismaClient({ datasources: { db: { url: ADMIN_URL } } });
    await admin.$executeRawUnsafe(`CREATE ROLE "${ROLE}" LOGIN NOSUPERUSER NOBYPASSRLS CREATEDB PASSWORD '${PASSWORD}'`);
    await admin.$executeRawUnsafe(`CREATE DATABASE "${DB}" OWNER "${ROLE}"`);
    url = urlFor(DB, ROLE, PASSWORD);
    const t0 = Date.now();
    const m = prismaCli(['migrate', 'deploy', '--schema=prisma/schema.prisma'], url);
    if (m.status !== 0) throw new Error(`prisma migrate deploy failed: ${m.out}`);
    evidence.migrateDeployAllMs = Date.now() - t0;
    db = new PrismaClient({ datasources: { db: { url } } });
    process.env.DATABASE_URL = url; process.env.DIRECT_URL = url;
    await as(SYS, async (tx) => {
      for (const c of Object.values(CLUB)) await tx.club.create({ data: { id: c, name: `L2 ${c}`, city: 'Berlin', country: 'Germany' } });
      const roles: Record<string, string> = { superAdmin: 'SUPER_ADMIN', clubAdmin: 'CLUB_ADMIN' };
      for (const [k, uid] of Object.entries(U)) {
        await tx.user.create({ data: { id: uid, clubId: CLUB.a, email: `${uid}@test.invalid`, passwordHash: 'x', firstName: 'L2', lastName: k, role: (roles[k] ?? 'HEAD_COACH') as never } });
      }
      await tx.platformAdmin.create({ data: { userId: U.ownerRow, role: 'PLATFORM_OWNER', isActive: true } });
      await tx.platformAdmin.create({ data: { userId: U.adminRow, role: 'PLATFORM_ADMIN', isActive: true } });
      await tx.platformAdmin.create({ data: { userId: U.inactiveOwner, role: 'PLATFORM_OWNER', isActive: false } });
    });
    /* eslint-disable @typescript-eslint/no-var-requires */
    chainMod = require('../src/platform/governance/platform-audit-chain');
    chainerMod = require('../src/platform/governance/platform-audit-chainer');
    approvals = require('../src/platform/loop-runs/platform-approvals');
    runs = require('../src/platform/loop-runs/run-store');
    ctx = require('../src/security/db-context');
    access = require('../src/platform/access-levels');
    /* eslint-enable @typescript-eslint/no-var-requires */
  }, 240_000);

  afterAll(async () => {
    for (const p of procs) await p.kill().catch(() => undefined);
    await db?.$disconnect();
    try { await (require('../src/config/database').prisma as PrismaClient).$disconnect(); } catch { /* not loaded */ } // eslint-disable-line @typescript-eslint/no-var-requires
    for (const d of [DB, DB2]) await admin?.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${d}" WITH (FORCE)`).catch(() => undefined);
    await admin?.$executeRawUnsafe(`DROP ROLE IF EXISTS "${ROLE}"`).catch(() => undefined);
    await admin?.$disconnect();
    // The measured figures the PR reports, printed once.
    console.log(`FLEAO_L2_EVIDENCE ${JSON.stringify(evidence)}`); // eslint-disable-line no-console
  });

  // ── 0 · the migration ──────────────────────────────────────────────────────
  describe('the migration', () => {
    const catalogue = () => query<{ k: string; n: number }>(SYS, `
      SELECT 'policies' AS k, count(*)::int AS n FROM pg_policy WHERE polrelid::regclass::text IN ('"PlatformApprovalRequest"','"PlatformChainHead"','"LoopRun"','"LoopRunEvent"')
      UNION ALL SELECT 'triggers', count(*)::int FROM pg_trigger WHERE NOT tgisinternal AND tgrelid::regclass::text IN ('"PlatformApprovalRequest"','"PlatformChainHead"','"LoopRun"','"LoopRunEvent"','"PlatformAuditLog"')
      UNION ALL SELECT 'constraints', count(*)::int FROM pg_constraint WHERE conrelid::regclass::text IN ('"PlatformApprovalRequest"','"PlatformChainHead"','"LoopRun"','"LoopRunEvent"','"PlatformAuditLog"')
      UNION ALL SELECT 'indexes', count(*)::int FROM pg_indexes WHERE tablename IN ('PlatformApprovalRequest','PlatformChainHead','LoopRun','LoopRunEvent','PlatformAuditLog')
      ORDER BY 1`);

    it('applies to an empty database with every migration before it, and row-level security is forced on all four tables', async () => {
      const [applied] = await query(SYS, `SELECT "finished_at" IS NOT NULL AS done, "rolled_back_at" IS NULL AS kept FROM "_prisma_migrations" WHERE "migration_name" = '20261219100000_fleao_l2_loops'`);
      expect(applied).toEqual({ done: true, kept: true });
      const rls = await query(SYS, `SELECT relname, relrowsecurity, relforcerowsecurity FROM pg_class WHERE relname IN ('PlatformApprovalRequest','PlatformChainHead','LoopRun','LoopRunEvent') ORDER BY relname`);
      expect(rls).toEqual(['LoopRun', 'LoopRunEvent', 'PlatformApprovalRequest', 'PlatformChainHead'].map((relname) => ({ relname, relrowsecurity: true, relforcerowsecurity: true })));
      const policies = await query(SYS, `SELECT polrelid::regclass::text AS t, polname, polcmd FROM pg_policy WHERE polrelid::regclass::text IN ('"PlatformApprovalRequest"','"PlatformChainHead"','"LoopRun"','"LoopRunEvent"') ORDER BY 1, 2`);
      expect(policies).toEqual([
        { t: '"LoopRun"', polname: 'LoopRun_club_isolation', polcmd: '*' },
        { t: '"LoopRunEvent"', polname: 'LoopRunEvent_club_insert', polcmd: 'a' },
        { t: '"LoopRunEvent"', polname: 'LoopRunEvent_club_read', polcmd: 'r' },
        { t: '"PlatformApprovalRequest"', polname: 'PlatformApprovalRequest_system', polcmd: '*' },
        { t: '"PlatformChainHead"', polname: 'PlatformChainHead_system', polcmd: '*' },
      ]);
    });

    it('re-runs twice in a row without error and without changing the catalogue (idempotent guards)', async () => {
      const before = await catalogue();
      for (let i = 0; i < 2; i++) {
        const r = prismaCli(['db', 'execute', '--file', MIGRATION, '--url', url], url);
        expect([r.status, r.out.includes('Script executed successfully')]).toEqual([0, true]);
      }
      expect(await catalogue()).toEqual(before);
    });

    it('is structurally the Prisma schema: the generated diff names no L2 object', () => {
      const r = prismaCli(['migrate', 'diff', '--from-url', url, '--to-schema-datamodel', 'prisma/schema.prisma', '--script'], url);
      expect(r.status).toBe(0);
      const l2 = r.out.split('\n').filter((l) => /LoopRun|PlatformApproval|PlatformChainHead|chainPosition|previousHash|currentHash|subjectDigest/.test(l));
      expect(l2).toEqual([]);
    });

    it('on a database with existing audit rows: changes none of them; the rollback file removes it all; the migration re-applies', async () => {
      await admin.$executeRawUnsafe(`CREATE DATABASE "${DB2}" OWNER "${ROLE}"`);
      const url2 = urlFor(DB2, ROLE, PASSWORD);
      expect(prismaCli(['migrate', 'deploy', '--schema=prisma/schema.prisma'], url2).status).toBe(0);
      const db2 = new PrismaClient({ datasources: { db: { url: url2 } } });
      try {
        const run = (sql: string) => db2.$executeRawUnsafe(sql);
        const file = (f: string) => prismaCli(['db', 'execute', '--file', f, '--url', url2], url2);
        // Back to the schema before L2, then rows as production has them today.
        expect(file(ROLLBACK).status).toBe(0);
        const gone = await db2.$queryRawUnsafe<Row[]>(`SELECT to_regclass('"LoopRun"')::text AS t, (SELECT count(*)::int FROM information_schema.columns WHERE table_name = 'PlatformAuditLog' AND column_name = 'chainPosition') AS c,
          (SELECT count(*)::int FROM pg_proc WHERE proname IN ('familista_is_platform_owner','familista_rls_actor')) AS f, (SELECT count(*)::int FROM pg_proc WHERE proname = 'familista_audit_refuse') AS kept`);
        expect(gone).toEqual([{ t: null, c: 0, f: 0, kept: 1 }]);
        for (let i = 0; i < 50; i++) {
          await run(`INSERT INTO "PlatformAuditLog" ("id","action","category","result","message","metadata") VALUES ('legacy-${i}', '${i % 2 ? 'agents.stop.engaged' : 'club.created'}', 'PLATFORM_ADMIN', 'SUCCESS', 'legacy ${i}', '{"i":${i}}')`);
        }
        const digest = `SELECT md5(string_agg(concat_ws('|', "id","action","category","result","message","metadata"::text,"createdAt"::text,"clubId","adminId","userId"), ',' ORDER BY "id")) AS d FROM "PlatformAuditLog"`;
        const [before] = await db2.$queryRawUnsafe<Row[]>(digest);
        const t0 = Date.now();
        expect(file(MIGRATION).status).toBe(0);
        evidence.migrationOnExistingRowsMs = Date.now() - t0;
        const [after] = await db2.$queryRawUnsafe<Row[]>(digest);
        expect(after.d).toBe(before.d);
        const [chain] = await db2.$queryRawUnsafe<Row[]>(`SELECT count(*)::int AS n, count("chainPosition")::int AS chained FROM "PlatformAuditLog"`);
        expect(chain).toEqual({ n: 50, chained: 0 });
        // Re-applied in full: the forced tables and the triggers are back.
        const [state] = await db2.$queryRawUnsafe<Row[]>(`SELECT (SELECT relforcerowsecurity FROM pg_class WHERE relname = 'LoopRunEvent') AS forced, (SELECT count(*)::int FROM pg_trigger WHERE tgname = 'LoopRunEvent_append') AS trig`);
        expect(state).toEqual({ forced: true, trig: 1 });
      } finally { await db2.$disconnect(); }
    });
  });

  // ── 2 · gap-free sequencing ────────────────────────────────────────────────
  describe('gap-free sequencing, refused on the system path', () => {
    let runId: string;
    beforeAll(async () => { runId = await insertRun(SYS, { scope: 'CLUB', clubId: CLUB.a }); });

    it('positive control: events 1, 2, 3 append and advance eventCount and lastHash', async () => {
      const e1 = await appendValid(SYS, runId, 'CLUB', CLUB.a);
      await appendValid(SYS, runId, 'CLUB', CLUB.a);
      const e3 = await appendValid(SYS, runId, 'CLUB', CLUB.a);
      const [r] = await query(SYS, `SELECT "eventCount","lastHash" FROM "LoopRun" WHERE "id" = $1`, runId);
      expect([e1.prev, r.eventCount, r.lastHash]).toEqual([LOOP_GENESIS, 3, e3.hash]);
    });

    it('refuses seq = eventCount + 2, a repeated seq, and a prev other than lastHash', async () => {
      const [r] = await query(SYS, `SELECT "eventCount","lastHash" FROM "LoopRun" WHERE "id" = $1`, runId);
      await expect(insertEvent(SYS, runId, link(r.eventCount + 2, r.lastHash), 'CLUB', CLUB.a)).rejects.toThrow(/seq must be 4/);
      await expect(insertEvent(SYS, runId, link(r.eventCount, r.lastHash), 'CLUB', CLUB.a)).rejects.toThrow(/seq must be 4/);
      await expect(insertEvent(SYS, runId, link(r.eventCount + 1, sha('another')), 'CLUB', CLUB.a)).rejects.toThrow(/prev must be the run's lastHash/);
    });

    it('refuses a direct UPDATE of eventCount or lastHash: only an appended event moves them', async () => {
      await expect(exec(SYS, `UPDATE "LoopRun" SET "eventCount" = 10 WHERE "id" = $1`, runId)).rejects.toThrow(/move only when an event is appended/);
      await expect(exec(SYS, `UPDATE "LoopRun" SET "lastHash" = $2 WHERE "id" = $1`, runId, sha('x'))).rejects.toThrow(/move only when an event is appended/);
    });

    it('refuses an event on a run in a terminal state', async () => {
      const done = await insertRun(SYS, { scope: 'CLUB', clubId: CLUB.a });
      await appendValid(SYS, done, 'CLUB', CLUB.a);
      await exec(SYS, `UPDATE "LoopRun" SET "state" = 'SUCCEEDED', "endedAt" = now() WHERE "id" = $1`, done);
      await expect(appendValid(SYS, done, 'CLUB', CLUB.a)).rejects.toThrow(/terminal state \(SUCCEEDED\)/);
    });

    it('20 concurrent writers append to one run: exactly 1 … 20, count = eventCount, and the chain verifies', async () => {
      const race = await insertRun(SYS, { scope: 'CLUB', clubId: CLUB.a });
      let refusals = 0;
      const t0 = Date.now();
      await Promise.all(Array.from({ length: 20 }, async () => {
        for (let attempt = 1; ; attempt++) {
          try { await appendValid(SYS, race, 'CLUB', CLUB.a); return; } catch (err) {
            if (!/seq must be|prev must be|duplicate key|Unique constraint/.test((err as Error).message) || attempt > 60) throw err;
            refusals += 1;
          }
        }
      }));
      evidence.concurrentRunAppend = { writers: 20, wallMs: Date.now() - t0, refusedThenRetried: refusals };
      const rows = await query<{ seq: number } & ChainedEvent>(SYS, `SELECT "seq","type","stepId" AS "taskId","agentId","code","detail","prev","hash" FROM "LoopRunEvent" WHERE "runId" = $1 ORDER BY "seq"`, race);
      const [r] = await query(SYS, `SELECT "eventCount" FROM "LoopRun" WHERE "id" = $1`, race);
      expect(rows.map((x) => x.seq)).toEqual(Array.from({ length: 20 }, (_, i) => i + 1));
      expect(r.eventCount).toBe(20);
      expect(verifyChainFrom(rows, LOOP_GENESIS)).toEqual({ ok: true, brokenAt: null });
    });

    it('negative control: with the trigger disabled, events 1, 2, 4 are accepted, and both the gap query and the verifier see 3 missing', async () => {
      const seen = await rolledBack(async (tx) => {
        await tx.$executeRawUnsafe(`ALTER TABLE "LoopRunEvent" DISABLE TRIGGER "LoopRunEvent_append"`);
        const gap = id('gap-run');
        await tx.$executeRawUnsafe(`INSERT INTO "LoopRun" ("id","scope","clubId","loopId","loopVersion","loopDigest","runKey","requesterId","requesterRole","contextDigest","state","usage","cursor","signatures","lastHash")
          VALUES ($1,'CLUB',$2,'club.l2-test','1.0.0',$3,$4,$5,'HEAD_COACH',$3,'RUNNING','{}','{}','{}',$6)`, gap, CLUB.a, sha('loop'), `gap-${tag}`, U.plain, LOOP_GENESIS);
        const e1 = link(1, LOOP_GENESIS), e2 = link(2, e1.hash), e3 = link(3, e2.hash), e4 = link(4, e3.hash);
        for (const e of [e1, e2, e4]) {
          await tx.$executeRawUnsafe(`INSERT INTO "LoopRunEvent" ("runId","seq","scope","clubId","type","detail","prev","hash") VALUES ($1,$2,'CLUB',$3,$4,$5,$6,$7)`, gap, e.seq, CLUB.a, e.type, e.detail, e.prev, e.hash);
        }
        const missing = await tx.$queryRawUnsafe<Row[]>(`SELECT s::int AS seq FROM generate_series(1, (SELECT max("seq") FROM "LoopRunEvent" WHERE "runId" = $1)) s EXCEPT SELECT "seq" FROM "LoopRunEvent" WHERE "runId" = $1`, gap);
        return { missing, verified: verifyChainFrom([e1, e2, e4], LOOP_GENESIS) };
      });
      expect(seen).toEqual({ missing: [{ seq: 3 }], verified: { ok: false, brokenAt: 3 } });
    });

    describe('the same rules on the platform chain head', () => {
      it('refuses a position other than the head\'s next, a previous hash other than its last, and any direct write to the head', async () => {
        // Fixtures use actions the stop's own record never folds (L1 reads engaged and released only, and fails
        // closed on anything it cannot verify): a fake engaged row would stop every agent in this database.
        await insertAudit('agents.stop.refused');
        await chainAll();
        const [h] = await query(SYS, `SELECT "nextPosition"::int AS next, "lastHash" FROM "PlatformChainHead"`);
        const pending = await insertAudit('platform.approval.requested');
        const set = (pos: number, prev: string) => exec(SYS, `UPDATE "PlatformAuditLog" SET "chainPosition" = $2, "previousHash" = $3, "currentHash" = $4, "subjectDigest" = $5 WHERE "id" = $1`, pending, pos, prev, sha('h'), sha('s'));
        await expect(set(h.next + 1, h.lastHash)).rejects.toThrow(new RegExp(`chainPosition must be ${h.next}`));
        await expect(set(h.next, sha('wrong'))).rejects.toThrow(/previousHash must be the head's lastHash/);
        await expect(exec(SYS, `UPDATE "PlatformChainHead" SET "nextPosition" = "nextPosition" + 5`)).rejects.toThrow(/moves only when an entry is chained/);
        await expect(exec(SYS, `DELETE FROM "PlatformChainHead"`)).rejects.toThrow(/moves only when an entry is chained/);
        await expect(exec(SYS, `TRUNCATE "PlatformChainHead"`)).rejects.toThrow(/append-only/);
        await expect(exec(SYS, `INSERT INTO "PlatformAuditLog" ("id","action","category","result","chainPosition","previousHash","currentHash","subjectDigest") VALUES ($1,'agents.stop.engaged','PLATFORM_ADMIN','SUCCESS',99,$2,$2,$2)`, id('direct'), sha('x')))
          .rejects.toThrow(/written unchained and chained afterwards/);
        await chainAll();
        expect((await verify()).ok).toBe(true);
      });

      it('20 concurrent chainers over 20 pending entries: one gapless chain, each entry once; head contention measured', async () => {
        for (let i = 0; i < 20; i++) await insertAudit('agents.stop.refused');
        const times: number[] = [];
        let retried = 0;
        await Promise.all(Array.from({ length: 20 }, async () => {
          for (let attempt = 1; ; attempt++) {
            const t0 = Date.now();
            try { await as(SYS, (tx) => chainMod.chainPending(tx, 1)); times.push(Date.now() - t0); return; } catch (err) {
              if (attempt > 10) throw err;
              retried += 1;
            }
          }
        }));
        evidence.headContention = { chainers: 20, p50Ms: pct(times, 0.5), p95Ms: pct(times, 0.95), maxMs: Math.max(...times), retried };
        await chainAll();
        const v = await verify();
        const [{ pending }] = await query(SYS, `SELECT count(*)::int AS pending FROM "PlatformAuditLog" WHERE "chainPosition" IS NULL AND "action" LIKE 'agents.stop.%'`);
        const dup = await query(SYS, `SELECT "chainPosition" FROM "PlatformAuditLog" WHERE "chainPosition" IS NOT NULL GROUP BY 1 HAVING count(*) > 1`);
        expect([v.ok, v.headMatches, pending, dup]).toEqual([true, true, 0, []]);
        expect(pct(times, 0.95)).toBeLessThan(2_000); // the budget the PR states is 250 ms; this bound only catches a hang
      });

      it('negative control: with the chain trigger disabled, positions 1 … k, k+2 are accepted and the verifier reports k+1', async () => {
        const seen = await rolledBack(async (tx) => {
          await tx.$executeRawUnsafe(`ALTER TABLE "PlatformAuditLog" DISABLE TRIGGER "PlatformAuditLog_chain_guard"`);
          const [h] = await tx.$queryRawUnsafe<Row[]>(`SELECT "nextPosition"::int AS next, "lastHash" FROM "PlatformChainHead"`);
          const skip = id('skip');
          await tx.$executeRawUnsafe(`INSERT INTO "PlatformAuditLog" ("id","action","category","result","createdAt") VALUES ($1,'agents.stop.refused','PLATFORM_ADMIN','SUCCESS', now())`, skip);
          const row = (await tx.platformAuditLog.findUnique({ where: { id: skip } }))!;
          const subject = chainMod.subjectDigestOf(row);
          const hash = chainHash(chainMod.linkOf(row as never, h.next + 1, h.lastHash, subject));
          await tx.$executeRawUnsafe(`UPDATE "PlatformAuditLog" SET "chainPosition" = $2, "previousHash" = $3, "currentHash" = $4, "subjectDigest" = $5 WHERE "id" = $1`, skip, h.next + 1, h.lastHash, hash, subject);
          return { next: h.next, v: await chainMod.verifyPlatformChain(tx) };
        });
        expect(seen.v.ok).toBe(false);
        expect(seen.v.brokenAt).toBe(seen.next);
      });
    });
  });

  // ── 3 · the event matches its run ──────────────────────────────────────────
  describe('an event matches its run, tenant and scope included', () => {
    let clubRun: string, platformRun: string;
    beforeAll(async () => {
      clubRun = await insertRun(SYS, { scope: 'CLUB', clubId: CLUB.a });
      platformRun = await insertRun({ mode: 'system', actor: U.superAdmin }, { scope: 'PLATFORM', clubId: null, requesterId: U.superAdmin });
    });
    const next = async (runId: string) => {
      const [r] = await query(SYS, `SELECT "eventCount","lastHash" FROM "LoopRun" WHERE "id" = $1`, runId);
      return link(r.eventCount + 1, r.lastHash);
    };

    it('positive control: a club event on its club\'s run, a platform event on a platform run', async () => {
      await insertEvent(SYS, clubRun, await next(clubRun), 'CLUB', CLUB.a);
      await insertEvent(SYS, platformRun, await next(platformRun), 'PLATFORM', null);
    });

    it('refuses a platform event on a club run, and a club event on a platform run (foreign key on run and scope)', async () => {
      await expect(insertEvent(SYS, clubRun, await next(clubRun), 'PLATFORM', null)).rejects.toThrow(/LoopRunEvent_runId_scope_fkey|foreign key/);
      await expect(insertEvent(SYS, platformRun, await next(platformRun), 'CLUB', CLUB.a)).rejects.toThrow(/LoopRunEvent_runId_scope_fkey|LoopRunEvent_runId_clubId_fkey|foreign key/);
    });

    it('refuses club B\'s event on club A\'s run on the system path: the foreign key, not row-level security', async () => {
      await expect(insertEvent(SYS, clubRun, await next(clubRun), 'CLUB', CLUB.b)).rejects.toThrow(/LoopRunEvent_runId_clubId_fkey|foreign key/);
    });

    it('refuses an event or a run whose scope and club disagree (the CHECK on both tables)', async () => {
      await expect(insertEvent(SYS, clubRun, await next(clubRun), 'CLUB', null)).rejects.toThrow(/LoopRunEvent_scope_club_check|check constraint/);
      await expect(insertEvent(SYS, platformRun, await next(platformRun), 'PLATFORM', CLUB.a)).rejects.toThrow(/LoopRunEvent_scope_club_check|check constraint/);
      await expect(insertRun(SYS, { scope: 'CLUB', clubId: null })).rejects.toThrow(/LoopRun_scope_club_check|check constraint/);
    });

    it('refuses a change to any identity column of a run', async () => {
      for (const [col, val] of [['scope', `'PLATFORM'`], ['clubId', `'${CLUB.b}'`], ['loopId', `'club.other'`], ['requesterId', `'someone'`], ['runKey', `'other-key'`], ['contextDigest', `'${sha('c')}'`]]) {
        await expect(exec(SYS, `UPDATE "LoopRun" SET "${col}" = ${val} WHERE "id" = $1`, clubRun)).rejects.toThrow(/identity never changes/);
      }
    });

    it('refuses a platform approval that names a club run (foreign key with the platform scope, and its CHECK)', async () => {
      await expect(insertApproval({ loopRunId: clubRun })).rejects.toThrow(/PlatformApprovalRequest_loopRunId_loopRunScope_fkey|foreign key/);
      await expect(insertApproval({ loopRunId: clubRun, loopRunScope: 'CLUB' })).rejects.toThrow(/PlatformApprovalRequest_platform_run_check|check constraint/);
      await insertApproval({ loopRunId: platformRun }); // positive control
    });
  });

  // ── 4 · the Owner's authority, in the database ─────────────────────────────
  describe('Owner authorization, enforced by the database in addition to the system context', () => {
    it('familista_is_platform_owner and isPlatformOwnerUser give the same answer for every case in one table', async () => {
      const cases: Array<[string, string, boolean]> = [
        ['SUPER_ADMIN user', U.superAdmin, true], ['active owner row', U.ownerRow, true], ['inactive owner row', U.inactiveOwner, false],
        ['platform admin row', U.adminRow, false], ['club administrator', U.clubAdmin, false], ['ordinary user', U.plain, false],
        ['no such user', `nobody-${tag}`, false], ['no user', '', false],
      ];
      for (const [label, uid, expected] of cases) {
        const [{ owner }] = await query(SYS, `SELECT public.familista_is_platform_owner($1) AS owner`, uid);
        expect([label, owner, await access.isPlatformOwnerUser(uid)]).toEqual([label, expected, expected]);
      }
    });

    it('a request is inserted PENDING with no decision, on the database\'s clock', async () => {
      await expect(exec(SYS, `INSERT INTO "PlatformApprovalRequest" ("id","kind","agentId","requesterId","contextDigest","dossier","expiresAt","status") VALUES ($1,'BUDGET','a',$2,'c','{}', now() + interval '1 hour','APPROVED')`, id('x'), U.ownerRow))
        .rejects.toThrow(/inserted PENDING/);
      await expect(exec(SYS, `INSERT INTO "PlatformApprovalRequest" ("id","kind","agentId","requesterId","contextDigest","dossier","expiresAt","createdAt") VALUES ($1,'BUDGET','a',$2,'c','{}', now() + interval '10 days', now() + interval '9 days 12 hours')`, id('x'), U.ownerRow))
        .rejects.toThrow(/PlatformApprovalRequest_expiry_check|check constraint/); // a client's createdAt does not move the 24-hour bound
    });

    it('refuses a decision with no actor (a worker on the system path), and by a platform admin, an inactive owner or a club administrator', async () => {
      const aid = await insertApproval();
      await expect(exec(SYS, `UPDATE "PlatformApprovalRequest" SET "status" = 'APPROVED', "decidedBy" = $2, "decidedAt" = now() WHERE "id" = $1`, aid, U.superAdmin))
        .rejects.toThrow(/by the Owner in person/);
      for (const who of [U.adminRow, U.inactiveOwner, U.clubAdmin, U.plain]) {
        await expect(decide(who, aid, 'APPROVED')).rejects.toThrow(/only the platform Owner decides/);
      }
      const [row] = await query(SYS, `SELECT "status" FROM "PlatformApprovalRequest" WHERE "id" = $1`, aid);
      expect(row.status).toBe('PENDING');
    });

    it('refuses an actor that differs from decidedBy, and the Owner deciding their own request (trigger, and the CHECK beneath it)', async () => {
      const aid = await insertApproval({ requesterId: U.ownerRow });
      await expect(decide(U.superAdmin, aid, 'APPROVED', U.ownerRow)).rejects.toThrow(/by the Owner in person/);
      await expect(decide(U.ownerRow, aid, 'APPROVED')).rejects.toThrow(/cannot decide their own request/);
      // Negative control with the trigger bypassed: the CHECK still refuses self-approval.
      await expect(rolledBack(async (tx) => {
        await tx.$executeRawUnsafe(`ALTER TABLE "PlatformApprovalRequest" DISABLE TRIGGER "PlatformApprovalRequest_guard"`);
        await tx.$executeRawUnsafe(`UPDATE "PlatformApprovalRequest" SET "status" = 'APPROVED', "decidedBy" = $2, "decidedAt" = now() WHERE "id" = $1`, aid, U.ownerRow);
      })).rejects.toThrow(/PlatformApprovalRequest_not_self_check|check constraint/);
    });

    it('refuses a decision after the expiry, and EXPIRED before it; allows EXPIRED after it, with no decider', async () => {
      const early = await insertApproval();
      await expect(exec(SYS, `UPDATE "PlatformApprovalRequest" SET "status" = 'EXPIRED' WHERE "id" = $1`, early)).rejects.toThrow(/expires only once its expiry has passed/);
      const late = await insertApproval({ expiresInMs: 300 });
      await sleep(600);
      await expect(decide(U.superAdmin, late, 'APPROVED')).rejects.toThrow(/expired before it was decided/);
      await exec(SYS, `UPDATE "PlatformApprovalRequest" SET "status" = 'EXPIRED' WHERE "id" = $1`, late);
    });

    it('allows only the four transitions, never a change of the request itself, and never a deletion', async () => {
      const aid = await insertApproval();
      await expect(exec(SYS, `UPDATE "PlatformApprovalRequest" SET "status" = 'EXECUTED' WHERE "id" = $1`, aid)).rejects.toThrow(/PENDING to EXECUTED is not an allowed change/);
      await expect(exec(SYS, `UPDATE "PlatformApprovalRequest" SET "dossier" = '{"x":1}' WHERE "id" = $1`, aid)).rejects.toThrow(/only the status and the decision/);
      // Positive control: the Owner approves; then it is executed, once.
      await decide(U.superAdmin, aid, 'APPROVED');
      const [ok] = await query(SYS, `SELECT "status","decidedBy","decidedAt" IS NOT NULL AS at FROM "PlatformApprovalRequest" WHERE "id" = $1`, aid);
      expect(ok).toEqual({ status: 'APPROVED', decidedBy: U.superAdmin, at: true });
      await exec(SYS, `UPDATE "PlatformApprovalRequest" SET "status" = 'EXECUTED' WHERE "id" = $1`, aid);
      await expect(exec(SYS, `UPDATE "PlatformApprovalRequest" SET "status" = 'PENDING', "decidedBy" = NULL, "decidedAt" = NULL WHERE "id" = $1`, aid)).rejects.toThrow(/not an allowed change/);
      const rej = await insertApproval();
      await decide(U.superAdmin, rej, 'REJECTED');
      await expect(decide(U.superAdmin, rej, 'APPROVED')).rejects.toThrow(/REJECTED to APPROVED is not an allowed change/);
      await expect(exec(SYS, `DELETE FROM "PlatformApprovalRequest" WHERE "id" = $1`, aid)).rejects.toThrow(/never deleted/);
      await expect(exec(SYS, `TRUNCATE "PlatformApprovalRequest" CASCADE`)).rejects.toThrow(/append-only/);
    });

    it('a PLATFORM run starts only with the Owner as actor and requester', async () => {
      await expect(insertRun(SYS, { scope: 'PLATFORM', clubId: null, requesterId: U.superAdmin })).rejects.toThrow(/started only by the Owner/);
      await expect(insertRun({ mode: 'system', actor: U.adminRow }, { scope: 'PLATFORM', clubId: null, requesterId: U.adminRow })).rejects.toThrow(/started only by the Owner/);
      await expect(insertRun({ mode: 'system', actor: U.superAdmin }, { scope: 'PLATFORM', clubId: null, requesterId: U.ownerRow })).rejects.toThrow(/started only by the Owner/);
      await insertRun({ mode: 'system', actor: U.ownerRow }, { scope: 'PLATFORM', clubId: null, requesterId: U.ownerRow }); // positive control
    });

    it('the service: the Owner decides; the requester, another context, an expired request and a non-Owner are each refused and recorded', async () => {
      const request = (ttlMs?: number) => ctx.runAsSystem('platform-approval-test', () => approvals.requestPlatformApproval(db, {
        kind: 'LOOP_PROMOTION', agentId: 'platform.quality-agent', requesterId: U.ownerRow, contextDigest: sha('ctx-1'), dossier: { what: 'promote' }, ttlMs,
      }));
      await expect(approvals.requestPlatformApproval(db, { kind: 'BUDGET', agentId: 'a', requesterId: U.ownerRow, contextDigest: 'c', dossier: {} }))
        .rejects.toThrow(/named system path only/); // no context: fails closed
      const a = await request();
      expect(await approvals.decidePlatformApproval(db, { userId: U.ownerRow }, { id: a.id, decision: 'APPROVED', contextNow: sha('ctx-1') }))
        .toEqual({ status: 'REFUSED', id: a.id, code: 'SELF_APPROVAL' });
      expect(await approvals.decidePlatformApproval(db, { userId: U.superAdmin }, { id: a.id, decision: 'APPROVED', contextNow: sha('ctx-2') }))
        .toEqual({ status: 'REFUSED', id: a.id, code: 'APPROVAL_CONTEXT_CHANGED' });
      await expect(approvals.decidePlatformApproval(db, { userId: U.clubAdmin }, { id: a.id, decision: 'APPROVED', contextNow: sha('ctx-1') }))
        .rejects.toThrow(/Only the platform Owner/);
      expect(await approvals.decidePlatformApproval(db, { userId: U.superAdmin }, { id: a.id, decision: 'APPROVED', contextNow: sha('ctx-1') }))
        .toEqual({ status: 'DECIDED', id: a.id, decision: 'APPROVED' });
      expect(await ctx.runAsSystem('platform-approval-test', () => approvals.markPlatformApprovalExecuted(db, a.id))).toBe(true);
      const late = await request(300);
      await sleep(600);
      expect(await approvals.decidePlatformApproval(db, { userId: U.superAdmin }, { id: late.id, decision: 'APPROVED', contextNow: sha('ctx-1') }))
        .toEqual({ status: 'REFUSED', id: late.id, code: 'APPROVAL_EXPIRED' });
      const trail = await query(SYS, `SELECT "action","result","message","userId" FROM "PlatformAuditLog" WHERE "resourceType" = 'platform-approval' AND "resourceId" IN ($1, $2) ORDER BY "createdAt", "id"`, a.id, late.id);
      expect(trail.map((t) => `${t.action}:${t.message}`)).toEqual([
        'platform.approval.requested:LOOP_PROMOTION for platform.quality-agent', 'platform.approval.refused:SELF_APPROVAL',
        'platform.approval.refused:APPROVAL_CONTEXT_CHANGED', 'platform.approval.refused:NOT_OWNER', 'platform.approval.decided:APPROVED',
        'platform.approval.executed:EXECUTED', 'platform.approval.requested:LOOP_PROMOTION for platform.quality-agent', 'platform.approval.expired:APPROVAL_EXPIRED',
      ]);
      expect(trail.find((t) => t.message === 'NOT_OWNER')?.userId).toBe(U.clubAdmin);
      // Chained in the same transaction as each write: nothing of theirs is pending, and the chain verifies.
      const [{ pending }] = await query(SYS, `SELECT count(*)::int AS pending FROM "PlatformAuditLog" WHERE "resourceType" = 'platform-approval' AND "chainPosition" IS NULL`);
      expect([pending, (await verify()).ok]).toEqual([0, true]);
    });
  });

  // ── 1 · tenant isolation (AC9) ─────────────────────────────────────────────
  describe('AC9 · tenant isolation, with the system path as the control', () => {
    let runA: string, runB: string;
    beforeAll(async () => {
      runA = await insertRun({ mode: 'club', club: CLUB.a }, { scope: 'CLUB', clubId: CLUB.a });
      runB = await insertRun({ mode: 'club', club: CLUB.b }, { scope: 'CLUB', clubId: CLUB.b });
      await appendValid({ mode: 'club', club: CLUB.a }, runA, 'CLUB', CLUB.a);
      await appendValid({ mode: 'club', club: CLUB.b }, runB, 'CLUB', CLUB.b);
    });
    const counts = (c: { mode?: string; club?: string }) => query(c, `SELECT
      (SELECT count(*)::int FROM "LoopRun" WHERE "id" = $1) AS "runA", (SELECT count(*)::int FROM "LoopRun" WHERE "id" = $2) AS "runB",
      (SELECT count(*)::int FROM "LoopRunEvent" WHERE "runId" = $2) AS "eventsB", (SELECT count(*)::int FROM "LoopRun" WHERE "scope" = 'PLATFORM') AS "platformRuns",
      (SELECT count(*)::int FROM "PlatformApprovalRequest") AS approvals, (SELECT count(*)::int FROM "PlatformChainHead") AS head`, runA, runB);

    it('club A sees its own run only: no club B run or event, no platform run, approval or chain head', async () => {
      expect((await counts({ mode: 'club', club: CLUB.a }))[0]).toEqual({ runA: 1, runB: 0, eventsB: 0, platformRuns: 0, approvals: 0, head: 0 });
    });

    it('club A cannot write club B\'s run, append to it, or insert a run for club B; no context sees and writes nothing', async () => {
      expect(await exec({ mode: 'club', club: CLUB.a }, `UPDATE "LoopRun" SET "endingCode" = 'X' WHERE "id" = $1`, runB)).toBe(0);
      await expect(appendValid({ mode: 'club', club: CLUB.a }, runB, 'CLUB', CLUB.b)).rejects.toThrow();
      await expect(insertRun({ mode: 'club', club: CLUB.a }, { scope: 'CLUB', clubId: CLUB.b })).rejects.toThrow(/row-level security/);
      await expect(exec({ mode: 'club', club: CLUB.a }, `INSERT INTO "PlatformApprovalRequest" ("id","kind","agentId","requesterId","contextDigest","dossier","expiresAt") VALUES ($1,'BUDGET','a','r','c','{}', now() + interval '1 hour')`, id('x')))
        .rejects.toThrow(/row-level security/);
      expect((await counts({}))[0]).toEqual({ runA: 0, runB: 0, eventsB: 0, platformRuns: 0, approvals: 0, head: 0 });
      await expect(insertRun({}, { scope: 'CLUB', clubId: CLUB.a })).rejects.toThrow(/row-level security/);
    });

    it('control: the same rows exist on the system path', async () => {
      const [c] = await counts(SYS);
      expect([c.runA, c.runB, c.eventsB, c.platformRuns > 0, c.approvals > 0, c.head]).toEqual([1, 1, 1, true, true, 1]);
    });

    it('UPDATE and DELETE on events reach no row on the club path or the system path; with row-level security lifted, the trigger refuses them', async () => {
      // Append-only twice over. First, no UPDATE or DELETE policy exists, so on every path the statement reaches no row.
      for (const c of [{ mode: 'club', club: CLUB.a }, SYS]) {
        expect(await exec(c, `UPDATE "LoopRunEvent" SET "detail" = 'x' WHERE "runId" = $1`, runA)).toBe(0);
        expect(await exec(c, `DELETE FROM "LoopRunEvent" WHERE "runId" = $1`, runA)).toBe(0);
      }
      // Second, with the policies out of the way (the table owner without FORCE, as a superuser or a mistaken
      // migration would be), the trigger refuses on its own.
      for (const sql of [`UPDATE "LoopRunEvent" SET "detail" = 'x' WHERE "runId" = $1`, `DELETE FROM "LoopRunEvent" WHERE "runId" = $1`]) {
        await expect(rolledBack(async (tx) => {
          await tx.$executeRawUnsafe(`ALTER TABLE "LoopRunEvent" NO FORCE ROW LEVEL SECURITY`);
          await tx.$executeRawUnsafe(sql, runA);
        })).rejects.toThrow(/append-only/);
      }
      await expect(exec(SYS, `TRUNCATE "LoopRunEvent"`)).rejects.toThrow(/append-only/);
      await expect(exec(SYS, `DELETE FROM "LoopRun" WHERE "id" = $1`, runA)).rejects.toThrow(/never deleted/);
      const [{ n: left }] = await query(SYS, `SELECT count(*)::int AS n FROM "LoopRunEvent" WHERE "runId" = $1`, runA);
      expect(left).toBe(1);
    });
  });

  // ── 5 · the chain's integrity ──────────────────────────────────────────────
  describe('the governance chain detects what it is for', () => {
    beforeAll(async () => {
      for (const a of ['agents.stop.refused', 'loop.run.started', 'platform.approval.requested']) await insertAudit(a);
      await chainAll();
    });

    it('append, then verify', async () => {
      const v = await verify();
      expect([v.ok, v.headMatches, v.brokenAt, v.entries > 20]).toEqual([true, true, null, true]);
    });

    it('a chained entry is never edited or deleted (positive control: an unchained entry still is, as before)', async () => {
      const [c] = await query(SYS, `SELECT "id" FROM "PlatformAuditLog" WHERE "chainPosition" IS NOT NULL ORDER BY "chainPosition" LIMIT 1`);
      await expect(exec(SYS, `UPDATE "PlatformAuditLog" SET "message" = 'edited' WHERE "id" = $1`, c.id)).rejects.toThrow(/never edited/);
      await expect(exec(SYS, `UPDATE "PlatformAuditLog" SET "chainPosition" = 999999 WHERE "id" = $1`, c.id)).rejects.toThrow(/never edited/);
      await expect(exec(SYS, `DELETE FROM "PlatformAuditLog" WHERE "id" = $1`, c.id)).rejects.toThrow(/never deleted/);
      const other = id('other');
      await exec(SYS, `INSERT INTO "PlatformAuditLog" ("id","action","category","result") VALUES ($1,'club.created','PLATFORM_ADMIN','SUCCESS')`, other);
      expect(await exec(SYS, `UPDATE "PlatformAuditLog" SET "message" = 'fine' WHERE "id" = $1`, other)).toBe(1);
      expect(await exec(SYS, `DELETE FROM "PlatformAuditLog" WHERE "id" = $1`, other)).toBe(1);
    });

    it('negative controls, with the trigger bypassed: an edited column, a deleted row and two swapped positions each break verification there', async () => {
      const rows = await query<{ id: string; pos: number }>(SYS, `SELECT "id", "chainPosition"::int AS pos FROM "PlatformAuditLog" WHERE "chainPosition" IS NOT NULL ORDER BY "chainPosition"`);
      const mid = rows[Math.floor(rows.length / 2)];
      const tamper = (sql: string, ...p: unknown[]) => rolledBack(async (tx) => {
        await tx.$executeRawUnsafe(`ALTER TABLE "PlatformAuditLog" DISABLE TRIGGER "PlatformAuditLog_chain_guard"`);
        await tx.$executeRawUnsafe(sql, ...p);
        return chainMod.verifyPlatformChain(tx);
      });
      expect((await tamper(`UPDATE "PlatformAuditLog" SET "message" = 'rewritten' WHERE "id" = $1`, mid.id)).brokenAt).toBe(mid.pos);
      expect((await tamper(`UPDATE "PlatformAuditLog" SET "metadata" = '{"n":2}' WHERE "id" = $1`, mid.id)).brokenAt).toBe(mid.pos);
      expect((await tamper(`DELETE FROM "PlatformAuditLog" WHERE "id" = $1`, mid.id)).brokenAt).toBe(mid.pos);
      const next = rows[rows.indexOf(mid) + 1];
      // A swap in two steps (the unique index forbids a transient duplicate): positions exchanged, content kept.
      const sw = await rolledBack(async (tx) => {
        await tx.$executeRawUnsafe(`ALTER TABLE "PlatformAuditLog" DISABLE TRIGGER "PlatformAuditLog_chain_guard"`);
        await tx.$executeRawUnsafe(`ALTER TABLE "PlatformAuditLog" DROP CONSTRAINT "PlatformAuditLog_chain_check"`);
        await tx.$executeRawUnsafe(`UPDATE "PlatformAuditLog" SET "chainPosition" = -1 WHERE "id" = $1`, mid.id);
        await tx.$executeRawUnsafe(`UPDATE "PlatformAuditLog" SET "chainPosition" = $2 WHERE "id" = $1`, next.id, mid.pos);
        await tx.$executeRawUnsafe(`UPDATE "PlatformAuditLog" SET "chainPosition" = $2 WHERE "id" = $1`, mid.id, next.pos);
        return chainMod.verifyPlatformChain(tx);
      });
      expect(sw.brokenAt).toBe(mid.pos);
      // And removing the newest entries, which leaves a valid prefix, is caught by the head.
      const tail = rows[rows.length - 1];
      const cut = await tamper(`DELETE FROM "PlatformAuditLog" WHERE "id" = $1`, tail.id);
      expect([cut.ok, cut.headMatches]).toEqual([false, false]);
    });

    it('deleting a club whose id a chained entry holds: the reference is nulled and verification still passes', async () => {
      await insertAudit('loop.run.ended', { clubId: CLUB.gone });
      await chainAll();
      await as(SYS, (tx) => tx.club.delete({ where: { id: CLUB.gone } }));
      const [row] = await query(SYS, `SELECT "clubId", "chainPosition"::int AS pos FROM "PlatformAuditLog" WHERE "message" = 'test' AND "chainPosition" = (SELECT max("chainPosition") FROM "PlatformAuditLog")`);
      const v = await verify();
      expect([row.clubId, v.ok, v.nulledReferences.includes(row.pos)]).toEqual([null, true, true]);
    });
  });

  // ── the run store: the LAB record round-trips ──────────────────────────────
  describe('persisted runs replay to the LAB\'s own digest', () => {
    /** The matchday run of tests/loop-execution.unit.test.ts AC7, built with the same registries and world. It moves
     *  with that one: the Lab security context digests the tool registry (prepared again for Office M2 slice A,
     *  and again for Office M3's three delivery tools). */
    const RECORDED = '857e2bb543c1cef612136369c0e2b7b85ef59585eda6b47a2059dbbe2a8ed1f9';
    const qualityReport: LabOperation = {
      key: 'platform.quality-report@1', title: 'A quality report for the Owner', tool: 'createReport', domain: null, output: 'INTERNAL',
      input: z.object({}).strict(), result: z.object({}).strict(), consumes: [], run: () => ({}),
    };
    const matchday = (): LoopRunRecord => {
      const table: Record<string, Array<Partial<AttemptOutcome> & { fail?: string }>> = { session: [{ fail: 'E_TIMEOUT' }, {}] };
      const world: LoopWorld = {
        attempt(req: AttemptRequest) {
          const row = table[req.stepId]?.[req.attempt - 1] ?? table[req.stepId]?.[table[req.stepId].length - 1] ?? {};
          const base = { tokens: row.tokens ?? 100, eur: row.eur ?? 0, elapsedMs: row.elapsedMs ?? 1_000 };
          return row.fail ? { ok: false, signature: row.fail, ...base } : { ok: true, ...base };
        },
        evaluate: () => true,
      };
      const loops = new LoopRegistry(agents());
      loops.register(clubLoop());
      const operations = labExecutionOperations();
      operations.register(qualityReport);
      const deps = { loops, operations, world, environment: 'LAB' as const };
      const started = startLoopRun({ loopId: 'club.matchday-brief', key: 'run-1', requester: { userId: 'lab-user-head-coach', role: 'HEAD_COACH' }, clubId: 'lab-club-north' }, deps);
      return decideLoopApproval(started.record!, { by: { userId: 'lab-user-north-admin', role: 'CLUB_ADMIN', clubId: 'lab-club-north' }, decision: 'APPROVED', waitedMs: 90_000 }, deps).record!;
    };
    const digest = (r: unknown) => sha(JSON.stringify(r));

    it('a LoopRunRecord persists in its club\'s context and reloads to the identical, recorded replay digest; writing it again appends nothing', async () => {
      const record = matchday();
      expect(digest(record)).toBe(RECORDED);
      const first = await ctx.runInClubContext('lab-club-north', 'lab-user-head-coach', () => runs.persistLoopRun(db, record as never));
      expect(first).toEqual({ created: true, appended: record.events.length, state: 'SUCCEEDED' });
      const again = await ctx.runInClubContext('lab-club-north', null, () => runs.persistLoopRun(db, record as never));
      expect(again).toEqual({ created: false, appended: 0, state: 'SUCCEEDED' });
      const loaded = await ctx.runInClubContext('lab-club-north', null, () => runs.loadLoopRun(db, record.runId));
      expect(digest(loaded)).toBe(RECORDED);
      expect(await ctx.runInClubContext(CLUB.b, null, () => runs.loadLoopRun(db, record.runId))).toBeNull(); // another club sees nothing
      // Chained after the commit, as the stop's are: a club's context cannot reach the system-only head.
      const pendingFirst = await query(SYS, `SELECT count(*)::int AS n FROM "PlatformAuditLog" WHERE "resourceId" = $1 AND "chainPosition" IS NULL`, record.runId);
      expect(pendingFirst).toEqual([{ n: 2 }]);
      await chainAll();
      const audit = await query(SYS, `SELECT "action", "chainPosition" IS NOT NULL AS chained FROM "PlatformAuditLog" WHERE "resourceId" = $1 ORDER BY "createdAt"`, record.runId);
      expect(audit).toEqual([{ action: 'loop.run.started', chained: true }, { action: 'loop.run.ended', chained: true }]);
    });

    it('every terminal state round-trips, a platform run included; a record that does not extend the stored chain is refused', async () => {
      const states = ['SUCCEEDED', 'REJECTED', 'EXPIRED', 'BUDGET_EXHAUSTED', 'REPEATED_FAILURE', 'ITERATION_LIMIT', 'STOPPED', 'CONTEXT_CHANGED', 'REFUSED'];
      for (const [i, state] of states.entries()) {
        const platform = i === 0;
        const e1 = link(1, LOOP_GENESIS, 'RUN_REQUESTED');
        const e2 = { ...link(2, e1.hash, 'RUN_ENDED'), code: state };
        const ended = { ...e2, hash: chainHash({ seq: 2, type: 'RUN_ENDED', taskId: null, agentId: null, code: state, detail: e2.detail, prev: e1.hash }) };
        const rec = {
          contract: 'familista.loop-run/v1' as const, runId: id('term'), loop: { id: 'club.l2-test', version: '1.0.0', digest: sha('loop') },
          scope: platform ? { kind: 'PLATFORM' as const } : { kind: 'CLUB' as const, clubId: CLUB.a },
          requester: { userId: platform ? U.superAdmin : U.plain, role: platform ? 'SUPER_ADMIN' : 'HEAD_COACH' }, key: `term-${i}-${tag}`.toLowerCase(),
          context: sha('ctx'), state, ending: { code: `${state}_CODE`, level: state === 'BUDGET_EXHAUSTED' ? 'HARD' : null, message: `ended ${state}` },
          usage: { iterations: 1, attempts: 2, tokens: 300, eur: 0.25, wallClockMs: 1234 }, cursor: { iteration: 1, index: 2, attempt: 0, approved: true },
          signatures: ['E_TIMEOUT'], pending: null, events: [e1, ended],
        };
        const write = () => runs.persistLoopRun(db, rec);
        if (platform) {
          await expect(ctx.runAsSystem('loop-run-test', write)).rejects.toThrow(/started only by the Owner/);
          await ctx.runAsOwner('loop-run-test', { userId: U.superAdmin }, write);
        } else await ctx.runInClubContext(CLUB.a, null, write);
        const back = await ctx.runAsSystem('loop-run-test', () => runs.loadLoopRun(db, rec.runId));
        expect([state, digest(back)]).toEqual([state, digest(rec)]);
      }
      // A terminal run is final, and a CHECK keeps endedAt with the terminal states.
      const [t] = await query(SYS, `SELECT "id" FROM "LoopRun" WHERE "state" = 'REFUSED' LIMIT 1`);
      await expect(exec(SYS, `UPDATE "LoopRun" SET "state" = 'RUNNING', "endedAt" = NULL WHERE "id" = $1`, t.id)).rejects.toThrow(/terminal state \(REFUSED\) is final/);
      const live = await insertRun(SYS, { scope: 'CLUB', clubId: CLUB.a });
      await expect(exec(SYS, `UPDATE "LoopRun" SET "state" = 'SUCCEEDED' WHERE "id" = $1`, live)).rejects.toThrow(/LoopRun_ended_check|check constraint/);
      await expect(insertRun(SYS, { scope: 'CLUB', clubId: CLUB.a, state: 'SUCCEEDED' })).rejects.toThrow(/starts RUNNING or WAITING_APPROVAL/);
      const diverging = { ...matchday(), runId: (await query(SYS, `SELECT "id" FROM "LoopRun" WHERE "clubId" = 'lab-club-north' LIMIT 1`))[0].id };
      diverging.events = diverging.events.map((e, k) => (k === 0 ? { ...e, hash: sha('forged') } : e));
      await expect(ctx.runInClubContext('lab-club-north', null, () => runs.persistLoopRun(db, diverging as never))).rejects.toThrow(/does not extend the stored chain/);
    });
  });

  // ── the emergency stop's post-commit chaining, across real processes ───────
  describe('the emergency stop is chained after commit, never in its way', () => {
    const env = (timings: Row) => ({
      ...process.env, DATABASE_URL: url, DIRECT_URL: url, DB_RLS_CONTEXT: 'on', NODE_ENV: 'test', REDIS_URL: '', ANTHROPIC_API_KEY: '',
      LOG_LEVEL: 'error', FLEAO_AUDIT_CHAIN: 'on', FLEAO_L2_CHAIN_TIMINGS: JSON.stringify(timings),
    });
    const fast = { intervalMs: 400, lockTimeoutMs: 250, backoffMs: 40, maxAttempts: 3, escalateAfterMs: 60_000 };
    const start = async (timings: Row = fast) => { const p = await Proc.start(env(timings)); procs.push(p); return p; };
    const stopEntries = () => query<{ id: string; pos: number | null }>(SYS, `SELECT "id", "chainPosition"::int AS pos FROM "PlatformAuditLog" WHERE "action" LIKE 'agents.stop.%' ORDER BY "createdAt", "id"`);
    const pendingStops = async () => (await stopEntries()).filter((e) => e.pos === null).length;
    async function waitUntil(what: string, fn: () => Promise<boolean>, ms = 20_000): Promise<void> {
      const until = Date.now() + ms;
      while (!(await fn())) { if (Date.now() > until) throw new Error(`timed out: ${what}`); await sleep(50); }
    }
    /** Hold the chain head's row lock from outside, as a stuck chainer or a long migration would: the chain is unavailable. */
    async function holdHead(): Promise<() => Promise<void>> {
      // The head exists once anything has been chained; make sure of it, whatever ran before.
      if ((await query(SYS, `SELECT 1 FROM "PlatformChainHead"`)).length === 0) { await insertAudit('agents.stop.refused'); await chainAll(); }
      const holder = new PrismaClient({ datasources: { db: { url } } });
      let release!: () => void;
      const released = new Promise<void>((r) => { release = r; });
      let locked!: () => void;
      const isLocked = new Promise<void>((r) => { locked = r; });
      const done = holder.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT set_config('familista.rls_mode', 'system', true)`;
        await tx.$queryRaw`SELECT 1 FROM "PlatformChainHead" WHERE "id" = 'platform' FOR UPDATE`;
        locked();
        await released;
      }, { timeout: 120_000, maxWait: 10_000 });
      await isLocked;
      return async () => { release(); await done; await holder.$disconnect(); };
    }

    it('with the chain unavailable, the stop engages at once and is enforced; the worker retries within its bound, escalates once, then recovers', async () => {
      const p = await start();
      await waitUntil('the startup sweep', async () => (await p.send('chain-status')).status.state === 'IDLE');
      const release = await holdHead();
      try {
      const t0 = Date.now();
      const engaged = await p.send('change', { userId: U.superAdmin, change: { action: 'ENGAGE', scope: 'loop:platform.l2-unavailable', strength: 'ACTIONS', reason: 'L2 test: chain unavailable' } });
      evidence.stopEngageWithChainUnavailableMs = Date.now() - t0;
      expect([engaged.changed, engaged.active]).toEqual([true, ['loop:platform.l2-unavailable']]);
      expect(engaged.ms).toBeLessThan(5_000);
      const [entry] = (await stopEntries()).slice(-1);
      expect(entry.pos).toBeNull(); // committed, atomically with the stop's state, and not yet chained
      // The bounded retries give up (FAILING), which escalates once; the next interval is the next attempt.
      await waitUntil('the escalation', async () => p.escalations.length > 0);
      const failing = (await p.send('chain-status')).status;
      expect([failing.consecutiveFailures >= fast.maxAttempts, /lock timeout|could not obtain lock|canceling statement/.test(failing.lastError), failing.escalated]).toEqual([true, true, true]);
      expect(p.escalations).toEqual([expect.objectContaining({ reason: 'RETRIES_EXHAUSTED', pending: 1 })]);
      await sleep(1_500); // several more intervals while unavailable: still one escalation
      expect(p.escalations).toHaveLength(1);
      } finally { await release(); }
      await waitUntil('recovery at the next interval', async () => (await pendingStops()) === 0);
      await waitUntil('the status to clear', async () => { const s = (await p.send('chain-status')).status; return s.state === 'IDLE' && s.pending === 0 && !s.escalated; });
      expect(p.escalations).toHaveLength(1); // once per episode
      expect((await verify()).ok).toBe(true);
      await p.send('change', { userId: U.superAdmin, change: { action: 'RELEASE', scope: 'loop:platform.l2-unavailable', reason: 'L2 test: done' } });
      await waitUntil('the release chained', async () => (await pendingStops()) === 0);
      await p.kill();
    });

    it('concurrent stops from two processes: every entry chained exactly once, in one gapless chain', async () => {
      const [p1, p2] = [await start(), await start()];
      const t0 = Date.now();
      await Promise.all([p1, p2].map((p, k) => (async () => {
        for (let i = 0; i < 5; i++) {
          const scope = `loop:platform.l2-concurrent-${k}-${i}`;
          await p.send('change', { userId: U.superAdmin, change: { action: 'ENGAGE', scope, strength: 'ACTIONS', reason: `L2 concurrent ${k}/${i}` } });
          await p.send('change', { userId: U.superAdmin, change: { action: 'RELEASE', scope, reason: `L2 concurrent ${k}/${i} released` } });
        }
      })()));
      evidence.concurrentStops = { processes: 2, changes: 20, wallMs: Date.now() - t0 };
      await waitUntil('every stop entry chained', async () => (await pendingStops()) === 0);
      const entries = await stopEntries();
      const positions = entries.map((e) => e.pos!);
      expect(new Set(positions).size).toBe(positions.length);
      const v = await verify();
      expect([v.ok, v.headMatches]).toEqual([true, true]);
      for (const p of [p1, p2]) await p.kill();
    });

    it('a worker killed in the middle of its chaining transaction leaves the stop engaged and its entry pending; the restarted process chains it', async () => {
      // A long lock wait, so the kill lands while the chaining transaction is open and waiting on the head.
      const crashing = await start({ ...fast, lockTimeoutMs: 60_000, intervalMs: 60_000 });
      await waitUntil('the startup sweep', async () => (await crashing.send('chain-status')).status.state === 'IDLE');
      const release = await holdHead();
      try {
      const engaged = await crashing.send('change', { userId: U.superAdmin, change: { action: 'ENGAGE', scope: 'loop:platform.l2-crash', strength: 'HALT', reason: 'L2 test: crash' } });
      expect(engaged.changed).toBe(true);
      await waitUntil('the chainer to be waiting on the head', async () => (await crashing.send('chain-status')).status.state === 'CHAINING');
      await crashing.kill();
      } finally { await release(); }
      const [entry] = (await stopEntries()).slice(-1);
      expect(entry.pos).toBeNull(); // the killed transaction was rolled back: nothing half-chained
      const [{ stopped }] = await query(SYS, `SELECT count(*)::int AS stopped FROM "PlatformAuditLog" WHERE "id" = $1 AND "action" = 'agents.stop.engaged'`, entry.id);
      expect(stopped).toBe(1); // the stop itself committed before the crash
      const t0 = Date.now();
      const restarted = await start();
      await waitUntil('the restarted process to chain what the crash left', async () => (await pendingStops()) === 0);
      evidence.recoveryAfterCrashMs = Date.now() - t0;
      expect((await verify()).ok).toBe(true);
      await restarted.send('change', { userId: U.superAdmin, change: { action: 'RELEASE', scope: 'loop:platform.l2-crash', reason: 'L2 test: recovered' } });
      await waitUntil('the release chained', async () => (await pendingStops()) === 0);
      await restarted.kill();
    });

    it('idempotent and duplicate-free: three chainers sweep the same 30 pending entries concurrently; a second sweep chains nothing', async () => {
      for (let i = 0; i < 30; i++) await insertAudit('agents.stop.refused');
      const chainers = [1, 2, 3].map(() => new chainerMod.PlatformAuditChainer({ db, enabled: true, batch: 7, backoffMs: 10, maxAttempts: 10 }));
      await Promise.all(chainers.map((c) => c.sweep()));
      const total = chainers.reduce((s, c) => s + c.status().chainedTotal, 0);
      expect([total, await pendingStops()]).toEqual([30, 0]);
      await Promise.all(chainers.map((c) => c.sweep()));
      expect(chainers.reduce((s, c) => s + c.status().chainedTotal, 0)).toBe(30);
      const v = await verify();
      expect([v.ok, v.headMatches]).toEqual([true, true]);
    });

    it('a database the worker cannot reach: bounded retries, one escalation, and the status says so; off by default', async () => {
      const unreachable = new PrismaClient({ datasources: { db: { url: urlFor(DB, ROLE, PASSWORD).replace(/:\d+\//, ':1/') } } });
      const raised: Row[] = [];
      const c = new chainerMod.PlatformAuditChainer({ db: unreachable, enabled: true, maxAttempts: 3, backoffMs: 10, escalate: (e) => raised.push(e) });
      const t0 = Date.now();
      await c.sweep();
      await c.sweep();
      const s = c.status();
      expect([s.state, s.consecutiveFailures, s.pending, s.escalated, raised.length, raised[0]?.reason]).toEqual(['FAILING', 6, null, true, 1, 'RETRIES_EXHAUSTED']);
      evidence.unreachableTwoSweepsMs = Date.now() - t0;
      await unreachable.$disconnect();
      const saved = process.env.FLEAO_AUDIT_CHAIN;
      delete process.env.FLEAO_AUDIT_CHAIN;
      try {
        const off = new chainerMod.PlatformAuditChainer({ db });
        await insertAudit('agents.stop.refused');
        off.kick();
        await off.sweep();
        expect([off.status().state, off.status().enabled, await pendingStops()]).toEqual(['DISABLED', false, 1]);
      } finally { if (saved !== undefined) process.env.FLEAO_AUDIT_CHAIN = saved; }
      await chainAll();
    });
  });

  // ── last: the Stage 3 control, which switches enforcement off for this database ──
  describe('AC9 control · with the Stage 3 rollback file applied, club mode sees the rows', () => {
    it('the policies, not the queries, hide club B\'s run and the platform rows', async () => {
      const r = prismaCli(['db', 'execute', '--file', 'scripts/rls/rls-enforcement-off.sql', '--url', url], url);
      expect(r.status).toBe(0);
      const fresh = new PrismaClient({ datasources: { db: { url } } }); // fresh connections stop enforcing
      try {
        const [c] = await as({ mode: 'club', club: CLUB.a }, (tx) => tx.$queryRawUnsafe<Row[]>(`SELECT (SELECT count(*)::int FROM "LoopRun" WHERE "clubId" = $1) AS b, (SELECT count(*)::int FROM "PlatformApprovalRequest") AS approvals`, CLUB.b), fresh);
        expect([c.b > 0, c.approvals > 0]).toEqual([true, true]);
      } finally { await fresh.$disconnect(); }
    });
  });
});
