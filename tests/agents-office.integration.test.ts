/**
 * The AI Agents Office, end to end, on real PostgreSQL (FLEAO L2 tables, forced RLS).
 *
 * A scratch database owned by a role without superuser or BYPASSRLS, every migration
 * applied, then the office's own code — no mocks of the run store, the approvals
 * service, the database guards or the emergency stop:
 *
 *   the Owner sets an objective → the Executive Director plans → the Project Manager
 *   organises → Software Engineering and Business Development assess → Quality
 *   Assurance reviews → the Executive Director consolidates → the Owner decides.
 *
 * Also: a non-Owner can neither start nor decide; a decision is final; the durable
 * emergency stop (loop scope, HALT) ends a run STOPPED before any agent works; a club
 * context sees none of it; and outside the Lab nothing is written.
 *
 * Skips without PRODUCT_DESIGN_DB_DATABASE_URL, fails without it when PRODUCT_DESIGN_DB_REQUIRED=1 (CI).
 */
import { randomBytes } from 'crypto';
import { spawnSync } from 'child_process';
import path from 'path';
import { PrismaClient } from '@prisma/client';

const ADMIN_URL = process.env.PRODUCT_DESIGN_DB_DATABASE_URL ?? '';
if (!ADMIN_URL && process.env.PRODUCT_DESIGN_DB_REQUIRED === '1') throw new Error('PRODUCT_DESIGN_DB_DATABASE_URL is required');
const suite = ADMIN_URL ? describe : describe.skip;

/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-var-requires */
const tag = randomBytes(4).toString('hex');
const ROLE = `fam_office_${tag}`, PASSWORD = `pw_${randomBytes(12).toString('hex')}`, DB = `fam_office_${tag}`;
const ROOT = path.join(__dirname, '..');
const CLUB = `office-club-${tag}`;
const U = { owner: `office-owner-${tag}`, clubAdmin: `office-cadmin-${tag}` };
const evidence: Record<string, unknown> = {};

function urlFor(database: string, user?: string, password?: string): string {
  const u = new URL(ADMIN_URL || 'postgresql://placeholder@localhost:5432/postgres');
  u.pathname = `/${database}`;
  if (user) { u.username = user; u.password = password ?? ''; }
  return u.toString();
}

const OBJECTIVE = {
  title: 'Launch the club analytics subscription',
  description: 'Offer clubs a paid analytics tier built on the platform analytics and dashboards we already run.',
  priority: 'HIGH' as const,
  deadline: '', // set from the database's clock in beforeAll
  successCriteria: ['Analytics dashboard covers 5 squad metrics', 'Price the subscription for clubs at a monthly fee', 'Onboard 3 pilot clubs'],
  constraints: ['No paid external services'],
};

suite('AI Agents Office on real PostgreSQL', () => {
  let admin: PrismaClient;
  let db: PrismaClient;
  let runner: typeof import('../src/platform/office/runner');
  let views: typeof import('../src/platform/office/views');
  let stop: typeof import('../src/platform/intelligence/emergency-stop');
  let ctx: typeof import('../src/security/db-context');
  let rls: typeof import('../src/security/rls-client');
  let chain: typeof import('../src/platform/agents/trace-chain');
  const env = { ...process.env };

  // Rows read back for the assertions: Prisma's client is required untyped here (after the scratch database exists).
  const sys = (fn: (tx: any) => Promise<any>): Promise<any> => ctx.runAsSystem('office-test', () => rls.inContextTransaction(db, fn));

  beforeAll(async () => {
    admin = new PrismaClient({ datasources: { db: { url: ADMIN_URL } } });
    await admin.$executeRawUnsafe(`CREATE ROLE "${ROLE}" LOGIN NOSUPERUSER NOBYPASSRLS CREATEDB PASSWORD '${PASSWORD}'`);
    await admin.$executeRawUnsafe(`CREATE DATABASE "${DB}" OWNER "${ROLE}"`);
    const url = urlFor(DB, ROLE, PASSWORD);
    const m = spawnSync('npx', ['prisma', 'migrate', 'deploy', '--schema=prisma/schema.prisma'],
      { cwd: ROOT, env: { ...process.env, DATABASE_URL: url, DIRECT_URL: url }, encoding: 'utf8', timeout: 180_000 });
    if (m.status !== 0) throw new Error(`prisma migrate deploy failed: ${m.stdout}\n${m.stderr}`);
    process.env.DATABASE_URL = url; process.env.DIRECT_URL = url;
    process.env.FAMILISTA_ENV = 'LAB';
    db = new PrismaClient({ datasources: { db: { url } } });
    ctx = require('../src/security/db-context');
    rls = require('../src/security/rls-client');
    chain = require('../src/platform/agents/trace-chain');
    stop = require('../src/platform/intelligence/emergency-stop');
    runner = require('../src/platform/office/runner');
    views = require('../src/platform/office/views');
    await sys(async (tx) => {
      await tx.club.create({ data: { id: CLUB, name: `Office ${tag}`, city: 'Berlin', country: 'Germany' } });
      await tx.user.create({ data: { id: U.owner, clubId: CLUB, email: `${U.owner}@test.invalid`, passwordHash: 'x', firstName: 'Office', lastName: 'Owner', role: 'HEAD_COACH' } });
      await tx.user.create({ data: { id: U.clubAdmin, clubId: CLUB, email: `${U.clubAdmin}@test.invalid`, passwordHash: 'x', firstName: 'Office', lastName: 'Admin', role: 'CLUB_ADMIN' } });
      await tx.platformAdmin.create({ data: { userId: U.owner, role: 'PLATFORM_OWNER', isActive: true } });
      await tx.commercialPlan.create({ data: { key: `club-analytics-${tag}`, audience: 'CLUB', name: 'Club Analytics', features: ['analytics dashboards', 'squad metrics'], active: true, createdById: U.owner } });
    });
    const [{ d }] = await db.$queryRaw<Array<{ d: string }>>`SELECT to_char(now() + interval '60 days', 'YYYY-MM-DD') AS d`;
    OBJECTIVE.deadline = d;
  }, 240_000);

  afterAll(async () => {
    try { stop?.stopEmergencyStopSync(); } catch { /* not started */ }
    process.env = env;
    await db?.$disconnect();
    try { await (require('../src/config/database').prisma as PrismaClient).$disconnect(); } catch { /* not loaded */ }
    await admin?.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${DB}" WITH (FORCE)`).catch(() => undefined);
    await admin?.$executeRawUnsafe(`DROP ROLE IF EXISTS "${ROLE}"`).catch(() => undefined);
    await admin?.$disconnect();
    console.log(`AGENTS_OFFICE_EVIDENCE ${JSON.stringify(evidence)}`); // eslint-disable-line no-console
  });

  let approved: { runId: string; approvalId: string };

  it('runs an objective through all five agents to the Owner\'s gate, recorded and chained', async () => {
    const t0 = Date.now();
    const r = await runner.startObjective(db, { userId: U.owner }, OBJECTIVE);
    evidence.startMs = Date.now() - t0;
    expect(r.state).toBe('WAITING_APPROVAL');
    expect(r.approvalId).toEqual(expect.any(String));
    approved = { runId: r.runId, approvalId: r.approvalId as string };

    const run = await sys((tx) => tx.loopRun.findUnique({ where: { id: r.runId } }));
    expect(run).toMatchObject({ scope: 'PLATFORM', clubId: null, loopId: 'platform.office-objective', requesterId: U.owner, requesterRole: 'PLATFORM_OWNER', state: 'WAITING_APPROVAL', eventCount: 8 });
    expect(run.usage).toMatchObject({ tokens: 0, eur: 0, attempts: 6 });

    const events = await sys((tx) => tx.loopRunEvent.findMany({ where: { runId: r.runId }, orderBy: { seq: 'asc' } }));
    expect(events.map((e: any) => `${e.type}:${e.stepId ?? ''}:${e.agentId ?? ''}`)).toEqual([
      'run.started::',
      'step.completed:plan:platform.office-executive',
      'step.completed:organise:platform.office-project',
      'step.completed:engineering:platform.office-engineering',
      'step.completed:commercial:platform.office-business',
      'step.completed:review:platform.office-quality',
      'step.completed:report:platform.office-executive',
      'approval.requested:report:platform.office-executive',
    ]);
    const chained = events.map((e: any) => ({ seq: e.seq, type: e.type, taskId: e.stepId, agentId: e.agentId, code: e.code, detail: e.detail, prev: e.prev, hash: e.hash }));
    expect(chain.verifyChainFrom(chained, chain.sha256('familista.loop-run/v1'))).toEqual({ ok: true, brokenAt: null });

    const appr = await sys((tx) => tx.platformApprovalRequest.findUnique({ where: { id: r.approvalId } }));
    expect(appr).toMatchObject({ status: 'PENDING', requesterId: 'platform.office-executive', loopId: 'platform.office-objective', loopRunId: r.runId, decidedBy: null });
    expect(appr.expiresAt.getTime() - appr.createdAt.getTime()).toBeLessThanOrEqual(86_400_000);
  });

  it('shows the work in the Lab: the decision waiting, each agent\'s figures, zero cost', async () => {
    const o = await views.officeOverview(db);
    expect(o.lab).toBe(true);
    expect(o.work?.queue.map((q) => q.runId)).toEqual([approved.runId]);
    expect(o.work?.performance.find((p) => p.agentId === 'platform.office-executive')).toMatchObject({ completed: 2, refused: 0 });
    expect(o.work?.cost).toMatchObject({ tokens: 0, eur: 0, steps: 6 });
    const d = await views.officeObjective(db, approved.runId);
    expect(d.chain).toEqual({ ok: true, brokenAt: null, events: 8 });
    expect(d.tasks.map((t) => t.status)).toEqual(['COMPLETED', 'COMPLETED', 'COMPLETED', 'COMPLETED', 'COMPLETED', 'AWAITING_DECISION']);
    const report = d.tasks[5].output as { verdict: string; followUps: unknown[] };
    expect(['PASS', 'CONDITIONAL', 'FAIL']).toContain(report.verdict);
    expect(report.followUps.length).toBeGreaterThan(0);
    evidence.verdict = report.verdict;
  });

  it('refuses a non-Owner: they can neither start an objective nor decide one', async () => {
    const before = await sys((tx) => tx.loopRun.count());
    await expect(runner.startObjective(db, { userId: U.clubAdmin }, OBJECTIVE)).rejects.toThrow(/Only the platform Owner/);
    expect(await sys((tx) => tx.loopRun.count())).toBe(before);
    await expect(runner.decideObjective(db, { userId: U.clubAdmin }, approved.approvalId, 'APPROVED', null)).rejects.toThrow(/Only the platform Owner/);
    const appr = await sys((tx) => tx.platformApprovalRequest.findUnique({ where: { id: approved.approvalId } }));
    expect(appr.status).toBe('PENDING');
  });

  it('a club context sees none of the office\'s runs or decisions', async () => {
    const seen = await ctx.runInClubContext(CLUB, U.clubAdmin, () => rls.inContextTransaction(db, async (tx: any) => ({
      runs: await tx.loopRun.count(), events: await tx.loopRunEvent.count(), approvals: await tx.platformApprovalRequest.count(),
    })));
    expect(seen).toEqual({ runs: 0, events: 0, approvals: 0 });
  });

  it('the Owner approves: the run closes SUCCEEDED, chained, and the decision is final', async () => {
    const t0 = Date.now();
    const r = await runner.decideObjective(db, { userId: U.owner }, approved.approvalId, 'APPROVED', null);
    evidence.decideMs = Date.now() - t0;
    expect(r).toEqual({ decision: { status: 'DECIDED', id: approved.approvalId, decision: 'APPROVED' }, runState: 'SUCCEEDED' });
    const d = await views.officeObjective(db, approved.runId);
    expect(d.state).toBe('SUCCEEDED');
    expect(d.chain).toEqual({ ok: true, brokenAt: null, events: 9 });
    expect(d.timeline[8]).toMatchObject({ type: 'approval.decided', code: 'APPROVED' });
    expect(d.approval).toMatchObject({ status: 'APPROVED' });

    const again = await runner.decideObjective(db, { userId: U.owner }, approved.approvalId, 'REJECTED', 'changed my mind');
    expect(again).toEqual({ decision: { status: 'REFUSED', id: approved.approvalId, code: 'NOT_PENDING' }, runState: null });
    expect((await views.officeObjective(db, approved.runId)).state).toBe('SUCCEEDED');

    const audit = await sys((tx) => tx.platformAuditLog.findMany({ where: { OR: [{ resourceId: approved.runId }, { resourceId: approved.approvalId }] }, select: { action: true } }));
    expect(audit.map((a: any) => a.action).sort()).toEqual(expect.arrayContaining(['loop.run.started', 'loop.run.ended']));
    expect(audit.length).toBeGreaterThanOrEqual(4);
  });

  it('the Owner rejects with a reason: the run closes REJECTED', async () => {
    const r = await runner.startObjective(db, { userId: U.owner }, { ...OBJECTIVE, title: 'Second objective' });
    const done = await runner.decideObjective(db, { userId: U.owner }, r.approvalId as string, 'REJECTED', 'Not before the pilot');
    expect(done.runState).toBe('REJECTED');
    const d = await views.officeObjective(db, r.runId);
    expect(d.ending).toMatchObject({ code: 'REJECTED' });
    expect(d.approval).toMatchObject({ status: 'REJECTED', rejectedReason: 'Not before the pilot' });
  });

  it('the durable emergency stop (loop scope, HALT) ends a run STOPPED before any agent works, and release lets it run', async () => {
    await stop.startEmergencyStop();
    const scope = 'loop:platform.office-objective';
    await stop.changeStop({ userId: U.owner }, { action: 'ENGAGE', scope, strength: 'HALT', reason: 'office integration test' });
    const halted = await runner.startObjective(db, { userId: U.owner }, { ...OBJECTIVE, title: 'Stopped objective' });
    expect(halted).toMatchObject({ state: 'STOPPED', approvalId: null });
    const d = await views.officeObjective(db, halted.runId);
    expect(d.timeline.map((e) => `${e.type}:${e.code}`)).toEqual(['run.started:OBJECTIVE', 'step.refused:STOPPED']);
    expect(d.tasks.map((t) => t.status)).toEqual(['STOPPED', 'NOT_RUN', 'NOT_RUN', 'NOT_RUN', 'NOT_RUN', 'NOT_RUN']);
    expect((await views.officeOverview(db)).stop).toMatchObject({ stopped: true });

    await stop.changeStop({ userId: U.owner }, { action: 'RELEASE', scope, reason: 'office integration test done' });
    const resumed = await runner.startObjective(db, { userId: U.owner }, { ...OBJECTIVE, title: 'After release' });
    expect(resumed.state).toBe('WAITING_APPROVAL');
  });

  it('outside the Lab it writes nothing and reads no L2 record', async () => {
    const before = await sys((tx) => tx.loopRun.count());
    process.env.FAMILISTA_ENV = 'PRODUCTION';
    try {
      await expect(runner.startObjective(db, { userId: U.owner }, OBJECTIVE)).rejects.toThrow(/Lab only/);
      await expect(views.officeObjective(db, approved.runId)).rejects.toThrow(/Lab only/);
      const o = await views.officeOverview(db);
      expect(o).toMatchObject({ lab: false, environment: 'PRODUCTION', work: null });
    } finally {
      process.env.FAMILISTA_ENV = 'LAB';
    }
    expect(await sys((tx) => tx.loopRun.count())).toBe(before);
  });
});
