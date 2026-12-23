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
 * Milestone 2 (slice A): the agents read the platform through their read-only tools,
 * each reading recorded and cited — the decisions waiting, the module catalogue, the
 * commercial plans, the generated security posture and the agent runtime, compared here
 * with the same records read directly; a release readiness review and an agent health
 * review judged on them (an agent job that really failed fails the review); and every
 * refusal: a tool the agent does not hold, a write tool, outside the Lab, under a HALT.
 *
 * Milestone 3: the delivery tools read GitHub and production's health through a real HTTP
 * server on 127.0.0.1 that answers with what GitHub and production really answered
 * (tests/helpers/office-github.cjs): open pull requests and issues, main's CI (passing, and
 * Office M2's real failure, classified from its real log), the last deploy and production's
 * health. A rate-limited GitHub makes the review FAIL rather than estimate; a HALT, an agent
 * without the tool and a process outside the Lab each make no request at all; and no request
 * carries a credential or leaves the allowlist.
 *
 * Milestone 4b-1: a brief prepares check runs; one's result, read on the Owner's request, joins the same chain. Two
 * readings at once, and a reading during the decision, race on the real guards: the chain holds and the decision closes
 * the objective. The answers for those runs are constructed (tests/helpers/office-github.cjs says why).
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
  let egress: typeof import('../src/platform/office/egress');
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const rec = require('./helpers/office-github.cjs');
  let github: { transport: unknown; requests: Array<{ url: string; method: string; headers: Record<string, string>; hasBody: boolean }>; close: () => Promise<void> };
  let scenario: Record<string, unknown> = { main: 'passing' };
  /** Answer as GitHub did in another situation: the cache and the hourly count start again, as in a new hour. */
  const answerAs = (s: Record<string, unknown>) => { scenario = s; egress.resetOfficeEgress(); github.requests.length = 0; };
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
    egress = require('../src/platform/office/egress');
    github = await rec.startServer((url: string) => rec.router(scenario)(url));
    egress.useOfficeTransport(github.transport as never);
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
    egress?.useOfficeTransport(null);
    await github?.close();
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
    expect(run).toMatchObject({ scope: 'PLATFORM', clubId: null, loopId: 'platform.office-objective', requesterId: U.owner, requesterRole: 'PLATFORM_OWNER', state: 'WAITING_APPROVAL', eventCount: 11 });
    expect(run.usage).toMatchObject({ tokens: 0, eur: 0, attempts: 6 });

    const events = await sys((tx) => tx.loopRunEvent.findMany({ where: { runId: r.runId }, orderBy: { seq: 'asc' } }));
    expect(events.map((e: any) => `${e.type}:${e.stepId ?? ''}:${e.agentId ?? ''}`)).toEqual([
      'run.started::',
      'step.completed:plan:platform.office-executive',
      'tool.read:organise:platform.office-project',
      'step.completed:organise:platform.office-project',
      'tool.read:engineering:platform.office-engineering',
      'step.completed:engineering:platform.office-engineering',
      'tool.read:commercial:platform.office-business',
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
    expect(d.chain).toEqual({ ok: true, brokenAt: null, events: 11 });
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
    expect(d.chain).toEqual({ ok: true, brokenAt: null, events: 12 });
    expect(d.timeline[11]).toMatchObject({ type: 'approval.decided', code: 'APPROVED' });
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

  // ── milestone 2: read-only tools ──────────────────────────────────────────

  const toolReads = (runId: string) => sys((tx) => tx.loopRunEvent.findMany({ where: { runId, type: 'tool.read' }, orderBy: { seq: 'asc' } }))
    .then((rows: any[]) => rows.map((e) => ({ seq: e.seq as number, step: e.stepId as string, agent: e.agentId as string, ...JSON.parse(e.detail) })));
  const checkOf = (d: any, code: string) => (d.tasks.find((t: any) => t.id === 'review').output.checks as any[]).find((c) => c.code === code);

  it('a release readiness review reads the platform through its tools: each reading recorded, equal to the records, cited and traced', async () => {
    answerAs({ main: 'passing' });
    const [{ now }] = await db.$queryRaw<Array<{ now: Date }>>`SELECT now() AS now`;
    const pendingBefore = await sys((tx) => tx.platformApprovalRequest.count({ where: { status: 'PENDING', expiresAt: { gt: now } } }));
    const runsBefore = await sys((tx) => tx.loopRun.count({ where: { scope: 'PLATFORM' } }));
    const r = await runner.startObjective(db, { userId: U.owner }, { ...OBJECTIVE, title: 'Release readiness', kind: 'RELEASE_READINESS' });
    expect(r.state).toBe('WAITING_APPROVAL');

    const reads = await toolReads(r.runId);
    expect(reads.map((x) => `${x.step}:${x.agent}:${x.tool}:${x.available}`)).toEqual([
      'organise:platform.office-project:readLoopRuns:true',
      'organise:platform.office-project:readGitHubWork:true',
      'engineering:platform.office-engineering:readModuleCatalogue:true',
      'engineering:platform.office-engineering:readSecurityPosture:true',
      'engineering:platform.office-engineering:readAgentRuntime:true',
      'engineering:platform.office-engineering:readCiResults:true',
      'engineering:platform.office-engineering:readDeployment:true',
      'commercial:platform.office-business:readCommercialPlans:true',
    ]);
    const by = (t: string) => reads.find((x) => x.tool === t);
    // Each reading equals the same record read directly.
    expect(by('readLoopRuns').value).toMatchObject({ windowDays: 7, runs: runsBefore, pendingDecisions: pendingBefore });
    const loaded = require('../src/cyber-defense/control-plane/posture-source').postureEvidence();
    expect(loaded.state).toBe('READY');
    const absent = loaded.value.controls.filter((c: any) => c.status === 'ABSENT').length;
    expect(by('readSecurityPosture').value.controls).toMatchObject({ total: loaded.value.controls.length, absent });
    expect(by('readSecurityPosture').value.tenancy).toEqual(loaded.value.api.tenancy);
    expect(by('readAgentRuntime').value.totals).toMatchObject({ queued: 0, failed: 0 });
    expect(by('readModuleCatalogue').value).toHaveLength(require('../src/platform/system-modules').SYSTEM_MODULES.length);
    expect(by('readCommercialPlans').value.map((p: any) => p.key)).toEqual([`club-analytics-${tag}`]);

    // Cited by the deliverables with the recorded seq and digest, and traced by Quality Assurance.
    const d: any = await views.officeObjective(db, r.runId);
    const eng = d.tasks.find((t: any) => t.id === 'engineering');
    expect(eng.readings.map((x: any) => [x.seq, x.tool, x.digest])).toEqual(reads.filter((x) => x.step === 'engineering').map((x) => [x.seq, x.tool, x.digest]));
    expect(eng.output.evidence.filter((e: any) => e.code === 'TOOL_READING').map((e: any) => [e.seq, e.digest]))
      .toEqual(reads.filter((x) => x.step === 'engineering').map((x) => [x.seq, x.digest]));
    expect(checkOf(d, 'EVERY_READING_TRACED')).toMatchObject({ ok: true, params: { cited: 8, recorded: 8 } });
    expect(checkOf(d, 'READINGS_AVAILABLE')).toMatchObject({ ok: true });
    // The delivery, as GitHub and production answered: main's CI passed, the last deploy was main's head, production is healthy.
    expect(by('readGitHubWork').source).toMatch(/^github:bibokh\/familista-backend/);
    expect(by('readGitHubWork').value.pulls.map((p: any) => p.number)).toEqual([220, 218, 189]);
    expect(by('readCiResults').value).toMatchObject({ commit: rec.PASSING, summary: { failed: 0, pending: 0, waiting: 1 } });
    expect(by('readDeployment').value).toMatchObject({ deployedIsMainHead: true, health: { state: 'READ', value: { ok: true } }, runningCommit: { state: 'NOT_PUBLISHED' } });
    expect(checkOf(d, 'MAIN_CI_PASSING')).toMatchObject({ ok: true, severity: 'BLOCKING' });
    expect(checkOf(d, 'PRODUCTION_HEALTHY')).toMatchObject({ ok: true, severity: 'BLOCKING' });
    expect(checkOf(d, 'DEPLOYED_IS_MAIN_HEAD')).toMatchObject({ ok: true, severity: 'WARNING' });
    const org = d.tasks.find((t: any) => t.id === 'organise');
    expect(org.output.findings).toEqual(expect.arrayContaining([{ code: 'PULL_REQUEST_NEEDS_OWNER_REVIEW', pr: 189, area: 'WORKFLOW' }]));
    // Every request: GET, no body, no credential, to an allowed place, over real HTTP.
    expect(github.requests.length).toBeGreaterThan(0);
    for (const q of github.requests) {
      expect([q.url, q.method, q.hasBody, Object.keys(q.headers).some((h) => /authorization|cookie/i.test(h))]).toEqual([q.url, 'GET', false, false]);
      expect(egress.refusalOf(q.url)).toBeNull();
    }
    // The verdict is the platform's own: an absent control or an unguarded id fails the review.
    const unguarded = loaded.value.api.tenancy.unguarded;
    expect(checkOf(d, 'NO_ABSENT_SECURITY_CONTROL')).toMatchObject({ ok: absent === 0, severity: 'BLOCKING', params: { absent } });
    expect(checkOf(d, 'TENANCY_GUARDED')).toMatchObject({ ok: unguarded === 0, params: { unguarded } });
    expect(r.verdict === 'FAIL').toBe(absent > 0 || unguarded > 0);
    expect(d.chain).toMatchObject({ ok: true });
    expect(d.usage).toMatchObject({ tokens: 0, eur: 0 });
    evidence.releaseReadiness = { verdict: r.verdict, absent, unguarded, readings: reads.length, readMs: reads.map((x) => x.ms), requests: github.requests.length };
  });

  // ── milestone 3: GitHub, CI and the deployment ────────────────────────────

  it('a failed main CI fails the release review: the failure classified from its real log, the fix proposed, nothing done', async () => {
    answerAs({ main: 'failing' });
    const r = await runner.startObjective(db, { userId: U.owner }, { ...OBJECTIVE, title: 'Release readiness, CI failing', kind: 'RELEASE_READINESS' });
    expect(r.state).toBe('WAITING_APPROVAL');
    expect(r.verdict).toBe('FAIL');
    const d: any = await views.officeObjective(db, r.runId);
    expect(checkOf(d, 'MAIN_CI_PASSING')).toMatchObject({ ok: false, severity: 'BLOCKING', params: { failed: 1, pending: 0 } });
    expect(checkOf(d, 'DEPLOYED_IS_MAIN_HEAD')).toMatchObject({ ok: false, severity: 'WARNING' });
    expect(checkOf(d, 'EVERY_READING_TRACED')).toMatchObject({ ok: true, params: { cited: 8, recorded: 8 } });
    const eng = d.tasks.find((t: any) => t.id === 'engineering');
    expect(eng.output.findings).toEqual(expect.arrayContaining([
      { code: 'CI_FAILURE', check: 'validate (tsc + prisma + boot probe + contracts + tests)', step: 'FLEAO L2 loop runs and governance chain (real PostgreSQL, several processes)', failureClass: 'PINNED_DIGEST_MOVED', basis: 'LOG' },
      { code: 'DEPLOY_BEHIND_MAIN' },
    ]));
    expect(eng.output.workItems.map((w: any) => [w.code, w.check ?? null])).toEqual(expect.arrayContaining([
      ['FIX_FAILING_CHECK', 'validate (tsc + prisma + boot probe + contracts + tests)'], ['DEPLOY_MAIN_HEAD', null],
    ]));
    const ci = (await toolReads(r.runId)).find((x) => x.tool === 'readCiResults');
    expect(ci.value.failures[0].log.value).toMatchObject({ locations: ['tests/fleao-l2-db.integration.test.ts:726', 'tests/fleao-l2-db.integration.test.ts:771'], redactions: 0 });
    // GitHub's log store, reached by the one redirect GitHub answered with; nothing else.
    expect([...new Set(github.requests.map((q) => new URL(q.url).hostname))].sort()).toEqual(['api.github.com', 'familista-backend.onrender.com', rec.LOG_HOST]);
    // The report proposes; the Owner decides; nothing was carried out.
    expect(d.tasks.find((t: any) => t.id === 'report').output.limitations).toEqual([{ code: 'NOTHING_EXECUTED' }]);
    evidence.ciFailing = { verdict: r.verdict, failureClass: ci.value.failures[0].failureClass, requests: github.requests.length };
  });

  // ── milestone 4: development tasks ────────────────────────────────────────

  it('a development brief for issue #84: the subject read by number, the checkout mapped, every input recorded and digested, nothing changed', async () => {
    answerAs({ main: 'passing' });
    const r = await runner.startObjective(db, { userId: U.owner }, { ...OBJECTIVE, title: 'Brief issue 84', kind: 'WORK_ITEM', subject: 84 });
    expect(r.state).toBe('WAITING_APPROVAL');
    const reads = await toolReads(r.runId);
    expect(reads.map((x) => `${x.step}:${x.agent}:${x.tool}:${x.available}`)).toEqual([
      'organise:platform.office-project:readWorkItem:true',
      'engineering:platform.office-engineering:readCiResults:true',
      'engineering:platform.office-engineering:readCodebaseMap:true',
    ]);
    const by = (t: string) => reads.find((x) => x.tool === t);
    // The inputs: the number the Owner gave, nothing for an issue's CI (main's), and the paths the issue names.
    expect(by('readWorkItem').input).toEqual({ subject: 84 });
    expect(by('readCiResults').input).toBeUndefined();
    expect(by('readCodebaseMap').input).toEqual({ paths: ['scripts/infrastructure-discover.js', 'render.yaml', 'src/infra/generated/infrastructure-manifest.json', 'deploy.yml'], steps: [] });
    // A recorded digest covers its input: the same reading under another input would not match.
    const tools = require('../src/platform/office/tools');
    const m = by('readCodebaseMap');
    expect(tools.readingOf('readCodebaseMap', m.value, null, m.input).digest).toBe(m.digest);
    expect(tools.readingOf('readCodebaseMap', m.value, null, { ...m.input, paths: ['src/app.ts'] }).digest).not.toBe(m.digest);
    expect(by('readWorkItem').value).toMatchObject({ number: 84, kind: 'ISSUE', acceptance: expect.any(Array) });
    expect(JSON.stringify(by('readWorkItem').value)).not.toMatch(/"login"|"user"|avatar/);

    const d: any = await views.officeObjective(db, r.runId);
    expect(d.objective).toMatchObject({ kind: 'WORK_ITEM', subject: 84 });
    const eng = d.tasks.find((t: any) => t.id === 'engineering');
    const b = eng.output.brief;
    expect(b.subject).toMatchObject({ basis: 'READ', kind: 'ISSUE', number: 84 });
    expect(b.files.items.map((f: any) => f.path)).toEqual(['scripts/infrastructure-discover.js', 'render.yaml', 'src/infra/generated/infrastructure-manifest.json', '.github/workflows/deploy.yml']);
    expect(b.gates.items.map((g: any) => g.code)).toEqual(expect.arrayContaining(['UNIT_TESTS', 'SECURITY_DISCOVER', 'GENERATOR_CURRENT', 'CODE_OWNER_REVIEW', 'FULL_TEST_SUITE']));
    expect(b.gates.items.map((g: any) => g.code)).not.toContain('TYPECHECK'); // no TypeScript among #84's files
    expect(eng.readings.map((x: any) => [x.seq, x.tool, x.digest])).toEqual(reads.filter((x) => x.step === 'engineering').map((x) => [x.seq, x.tool, x.digest]));
    expect(checkOf(d, 'EVERY_READING_TRACED')).toMatchObject({ ok: true, params: { cited: 3, recorded: 3 } });
    expect(checkOf(d, 'SUBJECT_READ')).toMatchObject({ ok: true, severity: 'BLOCKING' });
    expect(checkOf(d, 'CODEBASE_MAPPED')).toMatchObject({ ok: true, severity: 'BLOCKING' });
    expect(checkOf(d, 'CODE_OWNER_REVIEW_REQUIRED')).toMatchObject({ ok: false, severity: 'WARNING' });
    expect(r.verdict).toBe('CONDITIONAL');
    // Two GETs to GitHub's API for the subject and main's CI; none to anywhere else; no credential, no body.
    expect([...new Set(github.requests.map((q) => new URL(q.url).pathname.replace(/[0-9a-f]{40}/, '<sha>')))].sort()).toEqual([
      '/repos/bibokh/familista-backend/branches/main', '/repos/bibokh/familista-backend/commits/<sha>/check-runs', '/repos/bibokh/familista-backend/issues/84',
    ]);
    for (const q of github.requests) expect([q.method, q.hasBody, Object.keys(q.headers).some((h) => /authorization|cookie/i.test(h))]).toEqual(['GET', false, false]);
    expect(d.tasks.find((t: any) => t.id === 'report').output.limitations).toEqual([{ code: 'NOTHING_EXECUTED' }]);
    expect(d.chain).toMatchObject({ ok: true });
    expect(d.usage).toMatchObject({ tokens: 0, eur: 0 });
    evidence.workItem = { verdict: r.verdict, files: b.files.items.length, gates: b.gates.items.length, tests: b.tests.items.length, requests: github.requests.length, readMs: reads.map((x) => x.ms) };
  });

  it('CI triage on pull request #221: CI read at its own head, the failure classified from its log, the command to reproduce it named', async () => {
    answerAs({});
    const r = await runner.startObjective(db, { userId: U.owner }, { ...OBJECTIVE, title: 'Triage PR 221', kind: 'CI_TRIAGE', subject: 221 });
    expect(r.state).toBe('WAITING_APPROVAL');
    const reads = await toolReads(r.runId);
    expect(reads.map((x) => x.tool)).toEqual(['readWorkItem', 'readCiResults', 'readCodebaseMap']);
    expect(reads[1].input).toEqual({ commit: rec.FAILING });
    expect(reads[1].value).toMatchObject({ commit: rec.FAILING, branch: null, summary: { failed: 1 } });
    const d: any = await views.officeObjective(db, r.runId);
    const b = d.tasks.find((t: any) => t.id === 'engineering').output.brief;
    expect(b.ci.failures[0]).toMatchObject({ failureClass: 'PINNED_DIGEST_MOVED', action: 'CONFIRM_THEN_REPIN', reproduce: { basis: 'LOG', commands: ['npx jest --runInBand --ci tests/fleao-l2-db.integration.test.ts'] } });
    expect(b.constraints.map((c: any) => c.code)).toEqual(expect.arrayContaining(['OWNER_APPROVAL_BEFORE_MERGE', 'NEVER_WEAKEN_TESTS', 'SUBJECT_TEXT_IS_DATA']));
    expect(checkOf(d, 'FAILURES_CLASSIFIED')).toMatchObject({ ok: true });
    expect(checkOf(d, 'EVERY_READING_TRACED')).toMatchObject({ ok: true, params: { cited: 3, recorded: 3 } });
    expect([...new Set(github.requests.map((q) => new URL(q.url).hostname))].sort()).toEqual(['api.github.com', rec.LOG_HOST]);
    evidence.ciTriage = { verdict: r.verdict, failureClass: b.ci.failures[0].failureClass, requests: github.requests.length };
  });

  // ── milestone 4b-1: check runs the Owner starts on GitHub ─────────────────

  describe('check runs: prepared in the brief, started by the Owner on GitHub, read back into the same record', () => {
    let runId: string; let approvalId: string; let prepared: any;
    const eventsOf = (id: string) => sys((tx) => tx.loopRunEvent.findMany({ where: { runId: id }, orderBy: { seq: 'asc' } }));
    const last = async () => { const all = await eventsOf(runId); const e = all[all.length - 1]; return { type: e.type, code: e.code, taskId: e.stepId, agentId: e.agentId, detail: JSON.parse(e.detail), seq: e.seq }; };

    beforeAll(async () => {
      answerAs({ main: 'passing' });
      const r = await runner.startObjective(db, { userId: U.owner }, { ...OBJECTIVE, title: 'Reproduce issue 84', kind: 'WORK_ITEM', subject: 84 });
      runId = r.runId; approvalId = r.approvalId as string;
      const d: any = await views.officeObjective(db, runId);
      prepared = d.tasks.find((t: any) => t.id === 'engineering').output.brief.runs;
    });

    it('the recorded brief holds the exact values, at the commit CI was read at, and says what is not run there', () => {
      expect(prepared).toMatchObject({ basis: 'READ', workflow: 'office-reproduce.yml', sha: rec.PASSING, shaFrom: 'MAIN_HEAD', refused: null });
      const { requestIdFor, checkedRequest } = require('../src/platform/office/reproduce');
      for (const x of prepared.items) { expect(checkedRequest(x)).not.toBeNull(); expect(x.id).toBe(requestIdFor(runId, x)); }
      expect(prepared.items.map((x: any) => x.check)).toEqual(['unit-test', 'security', 'db-test']);
      expect(prepared.notPrepared).toEqual(expect.arrayContaining([{ command: 'npm test', reason: 'CI_RUNS_IT' }]));
      evidence.prepared = prepared.items.map((x: any) => ({ check: x.check, tests: x.tests, for: x.for.map((f: any) => f.ref) }));
    });

    it('a result is read by Quality Assurance on the Owner\'s request, with anonymous GETs, and joins the chain', async () => {
      const [first] = prepared.items;
      const n0 = (await eventsOf(runId)).length;
      answerAs({ dispatched: [rec.dispatched(first)] });
      const got = await runner.readObjectiveResult(db, runId, first.id);
      expect(got).toMatchObject({ status: 'READ', seq: n0 + 1, available: true, outcome: 'PASSED' });
      expect(await last()).toMatchObject({ type: 'tool.read', code: 'readDispatchResult', taskId: 'review', agentId: 'platform.office-quality',
        detail: { askedBy: 'PLATFORM_OWNER', available: true, input: { dispatch: { id: first.id, check: first.check, sha: first.sha, tests: first.tests } }, value: { outcome: 'PASSED', confirmed: true } } });
      expect(github.requests.map((q) => q.method)).toEqual(['GET', 'GET', 'GET']);
      for (const q of github.requests) expect([q.hasBody, Object.keys(q.headers).some((h) => /authorization|cookie/i.test(h)), egress.refusalOf(q.url)]).toEqual([false, false, null]);
      const d: any = await views.officeObjective(db, runId);
      expect(d.state).toBe('WAITING_APPROVAL');
      expect(d.chain).toMatchObject({ ok: true });
      expect(d.tasks.find((t: any) => t.id === 'review').readings.map((x: any) => [x.tool, x.value.outcome])).toEqual([['readDispatchResult', 'PASSED']]);
      // The digest covers which run was asked for: the same result under another request would not match.
      const tools = require('../src/platform/office/tools');
      const { detail } = await last();
      expect(tools.readingOf('readDispatchResult', detail.value, null, detail.input).digest).toBe(detail.digest);
      expect(tools.readingOf('readDispatchResult', detail.value, null, { dispatch: { ...detail.input.dispatch, id: prepared.items[1].id } }).digest).not.toBe(detail.digest);
      evidence.result = { requests: github.requests.length, ms: detail.ms };
    });

    it('a GitHub that refuses is recorded as unavailable, with no outcome', async () => {
      answerAs({ rateLimited: true });
      expect(await runner.readObjectiveResult(db, runId, prepared.items[1].id)).toMatchObject({ status: 'READ', available: false, reason: 'RATE_LIMITED', outcome: null });
      expect((await last()).detail).toMatchObject({ available: false, value: null });
    });

    it('under a HALT the refusal is recorded and GitHub is not asked', async () => {
      answerAs({ dispatched: [rec.dispatched(prepared.items[0])] });
      const scope = 'loop:platform.office-objective';
      await stop.changeStop({ userId: U.owner }, { action: 'ENGAGE', scope, strength: 'HALT', reason: 'office result test' });
      try {
        expect(await runner.readObjectiveResult(db, runId, prepared.items[0].id)).toMatchObject({ status: 'REFUSED', code: 'STOPPED' });
      } finally {
        await stop.changeStop({ userId: U.owner }, { action: 'RELEASE', scope, reason: 'office result test done' });
      }
      expect(github.requests).toEqual([]);
      expect(await last()).toMatchObject({ type: 'tool.refused', code: 'readDispatchResult', detail: { refused: 'STOPPED', askedBy: 'PLATFORM_OWNER', request: prepared.items[0].id } });
    });

    it('only a run this objective prepared can be read: not another id, not another objective\'s, not another loop\'s', async () => {
      answerAs({ dispatched: [rec.dispatched(prepared.items[0])] });
      const before = await sys((tx) => tx.loopRunEvent.count());
      await expect(runner.readObjectiveResult(db, runId, 'ofc-ffffffffffff')).rejects.toThrow(/Prepared check run/);
      await expect(runner.readObjectiveResult(db, approved.runId, prepared.items[0].id)).rejects.toThrow(/Prepared check run/);
      await expect(runner.readObjectiveResult(db, '00000000-0000-4000-8000-000000000000', prepared.items[0].id)).rejects.toThrow(/Office objective/);
      process.env.FAMILISTA_ENV = 'PRODUCTION';
      try { await expect(runner.readObjectiveResult(db, runId, prepared.items[0].id)).rejects.toThrow(/Lab only/); } finally { process.env.FAMILISTA_ENV = 'LAB'; }
      expect(github.requests).toEqual([]);
      expect(await sys((tx) => tx.loopRunEvent.count())).toBe(before);
    });

    it('two readings at once: one is recorded, the other refused, and the chain still verifies', async () => {
      answerAs({ dispatched: [rec.dispatched(prepared.items[0])] });
      const n0 = (await eventsOf(runId)).length;
      const both = await Promise.allSettled([0, 1].map(() => runner.readObjectiveResult(db, runId, prepared.items[0].id)));
      const kept = both.filter((x) => x.status === 'fulfilled').length;
      expect(kept).toBeGreaterThanOrEqual(1);
      for (const x of both) if (x.status === 'rejected') expect(String(x.reason)).toMatch(/changed while the result was being read/);
      expect((await eventsOf(runId)).length).toBe(n0 + kept);
      expect((await views.officeObjective(db, runId) as any).chain).toMatchObject({ ok: true });
    });

    it('a reading that lands while the Owner decides does not leave the objective open: the decision closes it', async () => {
      answerAs({ dispatched: [rec.dispatched(prepared.items[0])] });
      const [decided, read] = await Promise.allSettled([runner.decideObjective(db, { userId: U.owner }, approvalId, 'APPROVED', null), runner.readObjectiveResult(db, runId, prepared.items[0].id)]);
      expect(decided).toMatchObject({ status: 'fulfilled', value: { runState: 'SUCCEEDED' } });
      if (read.status === 'rejected') expect(String(read.reason)).toMatch(/changed while the result was being read|This objective is closed/);
      const d: any = await views.officeObjective(db, runId);
      expect(d.state).toBe('SUCCEEDED');
      expect(d.chain).toMatchObject({ ok: true });
    });

    it('a decided objective takes no further reading, and one takes twelve at most', async () => {
      github.requests.length = 0;
      await expect(runner.readObjectiveResult(db, runId, prepared.items[0].id)).rejects.toThrow(/objective is closed/);
      expect(github.requests).toEqual([]);
      answerAs({ main: 'passing' });
      const r = await runner.startObjective(db, { userId: U.owner }, { ...OBJECTIVE, title: 'Read it often', kind: 'WORK_ITEM', subject: 84 });
      const own: any = ((await views.officeObjective(db, r.runId)) as any).tasks.find((t: any) => t.id === 'engineering').output.brief.runs.items[0];
      answerAs({ dispatched: [] });
      for (let i = 0; i < 12; i += 1) expect(await runner.readObjectiveResult(db, r.runId, own.id)).toMatchObject({ outcome: 'NOT_STARTED' });
      github.requests.length = 0;
      await expect(runner.readObjectiveResult(db, r.runId, own.id)).rejects.toThrow(/12 result readings, the most it takes/);
      expect(github.requests).toEqual([]);
    });
  });

  it('a GitHub that refuses (rate limited) leaves its readings unavailable and the review FAIL: nothing is estimated, nothing retried', async () => {
    answerAs({ rateLimited: true });
    const r = await runner.startObjective(db, { userId: U.owner }, { ...OBJECTIVE, title: 'Release readiness, rate limited', kind: 'RELEASE_READINESS' });
    expect(r.verdict).toBe('FAIL');
    const reads = await toolReads(r.runId);
    expect(reads.filter((x) => !x.available).map((x) => [x.tool, x.reason, x.value])).toEqual([
      ['readGitHubWork', 'RATE_LIMITED', null], ['readCiResults', 'RATE_LIMITED', null],
    ]);
    const d: any = await views.officeObjective(db, r.runId);
    expect(checkOf(d, 'READINGS_AVAILABLE')).toMatchObject({ ok: false, severity: 'BLOCKING', params: { tools: ['readGitHubWork', 'readCiResults'] } });
    expect(checkOf(d, 'MAIN_CI_PASSING')).toMatchObject({ ok: false, params: { failed: null, pending: null } });
    expect(checkOf(d, 'DEPLOYED_IS_MAIN_HEAD')).toMatchObject({ ok: false });
    // Production's health is another source, and is still read; the deploy run is recorded as not read, with why.
    expect(checkOf(d, 'PRODUCTION_HEALTHY')).toMatchObject({ ok: true, params: { status: 200 } });
    const eng = d.tasks.find((t: any) => t.id === 'engineering');
    expect(eng.output.findings).toEqual(expect.arrayContaining([{ code: 'DEPLOY_RUN_UNREAD', reason: 'RATE_LIMITED' }]));
    // GitHub said its limit was reached once, and was not asked again: no retry.
    expect(github.requests.filter((q) => new URL(q.url).hostname === 'api.github.com')).toHaveLength(1);
  });

  it('no request leaves the platform under a HALT, for an agent without the tool, or outside the Lab', async () => {
    answerAs({ main: 'passing' });
    const engineering = runner.identityOf('platform.office-engineering');
    const project = runner.identityOf('platform.office-project');
    const business = runner.identityOf('platform.office-business');
    expect(await runner.readAsAgent(db, business, 'readCiResults')).toEqual({ refused: { code: 'REFUSED', reason: expect.stringMatching(/does not hold "readCiResults"/) } });
    expect(await runner.readAsAgent(db, project, 'readDeployment')).toEqual({ refused: { code: 'REFUSED', reason: expect.stringMatching(/does not hold "readDeployment"/) } });
    process.env.FAMILISTA_ENV = 'PRODUCTION';
    try {
      expect(await runner.readAsAgent(db, engineering, 'readCiResults')).toEqual({ refused: { code: 'REFUSED', reason: expect.stringMatching(/belongs to LAB; this is PRODUCTION/) } });
      expect(await runner.readAsAgent(db, project, 'readGitHubWork')).toMatchObject({ refused: { code: 'REFUSED' } });
    } finally { process.env.FAMILISTA_ENV = 'LAB'; }
    const scope = 'loop:platform.office-objective';
    await stop.changeStop({ userId: U.owner }, { action: 'ENGAGE', scope, strength: 'HALT', reason: 'office delivery test' });
    try {
      expect(await runner.readAsAgent(db, engineering, 'readDeployment')).toEqual({ refused: { code: 'STOPPED', reason: expect.stringMatching(/halted/) } });
    } finally {
      await stop.changeStop({ userId: U.owner }, { action: 'RELEASE', scope, reason: 'office delivery test done' });
    }
    expect(github.requests).toEqual([]);
    // The positive control: the same agent, its own tool, in the Lab, nothing stopped, reads over HTTP.
    expect(await runner.readAsAgent(db, engineering, 'readDeployment')).toMatchObject({ reading: { tool: 'readDeployment', available: true } });
    expect(github.requests.length).toBeGreaterThan(0);
  });

  it('an agent health review passes on a quiet runtime and fails once an agent job has really failed', async () => {
    const quiet = await runner.startObjective(db, { userId: U.owner }, { ...OBJECTIVE, title: 'Agent health, quiet', kind: 'AGENT_HEALTH', successCriteria: ['0 failed agent jobs'] });
    const q: any = await views.officeObjective(db, quiet.runId);
    expect(checkOf(q, 'AGENT_JOBS_NOT_FAILING')).toMatchObject({ ok: true, params: { failed: 0 } });

    await sys((tx) => tx.aIAgentJob.create({ data: { clubId: CLUB, agent: 'TACTICAL', kind: 'TACTICAL.TEST', input: {}, status: 'FAILED', error: 'registry: test', finishedAt: new Date() } }));
    const failing = await runner.startObjective(db, { userId: U.owner }, { ...OBJECTIVE, title: 'Agent health, failing', kind: 'AGENT_HEALTH', successCriteria: ['0 failed agent jobs'] });
    const f: any = await views.officeObjective(db, failing.runId);
    expect(checkOf(f, 'AGENT_JOBS_NOT_FAILING')).toMatchObject({ ok: false, severity: 'BLOCKING', params: { failed: 1 } });
    expect(failing.verdict).toBe('FAIL');
    const eng = f.tasks.find((t: any) => t.id === 'engineering');
    expect(eng.output.workItems.map((w: any) => w.code)).toContain('INVESTIGATE_AGENT_FAILURES');
    // An agent health review reads no security posture: each kind reads what it needs.
    expect(eng.readings.map((x: any) => x.tool)).toEqual(['readModuleCatalogue', 'readAgentRuntime']);
    // The job is a club's: the reading carries totals only, never its club, input or error.
    const raw = JSON.stringify(eng.readings);
    expect(raw).not.toContain(CLUB);
    expect(raw).not.toContain('registry: test');
    evidence.agentHealth = { quiet: quiet.verdict, failing: failing.verdict };
  });

  it('an agent reads only with a tool it holds: never another\'s, never a write tool, never outside the Lab, never under a HALT', async () => {
    const before = await sys((tx) => tx.loopRunEvent.count());
    const business = runner.identityOf('platform.office-business');
    const engineering = runner.identityOf('platform.office-engineering');
    expect(await runner.readAsAgent(db, business, 'readSecurityPosture')).toEqual({ refused: { code: 'REFUSED', reason: expect.stringMatching(/does not hold "readSecurityPosture"/) } });
    expect(await runner.readAsAgent(db, engineering, 'sendNotification')).toEqual({ refused: { code: 'REFUSED', reason: expect.stringMatching(/does not hold "sendNotification"/) } });
    // Listing a write tool on the identity does not make it callable: it needs autonomy the office agents do not have.
    expect(await runner.readAsAgent(db, { ...engineering, tools: [...engineering.tools, 'sendNotification'] }, 'sendNotification'))
      .toEqual({ refused: { code: 'REFUSED', reason: expect.stringMatching(/needs autonomy 3/) } });
    process.env.FAMILISTA_ENV = 'PRODUCTION';
    try {
      expect(await runner.readAsAgent(db, engineering, 'readSecurityPosture')).toEqual({ refused: { code: 'REFUSED', reason: expect.stringMatching(/belongs to LAB; this is PRODUCTION/) } });
    } finally { process.env.FAMILISTA_ENV = 'LAB'; }
    const scope = 'loop:platform.office-objective';
    await stop.changeStop({ userId: U.owner }, { action: 'ENGAGE', scope, strength: 'HALT', reason: 'office tools test' });
    try {
      expect(await runner.readAsAgent(db, engineering, 'readSecurityPosture')).toEqual({ refused: { code: 'STOPPED', reason: expect.stringMatching(/halted/) } });
    } finally {
      await stop.changeStop({ userId: U.owner }, { action: 'RELEASE', scope, reason: 'office tools test done' });
    }
    // The positive control: the same agent, its own tool, in the Lab, with nothing stopped, reads.
    expect(await runner.readAsAgent(db, engineering, 'readSecurityPosture')).toMatchObject({ reading: { tool: 'readSecurityPosture', available: true } });
    // Reading writes nothing.
    expect(await sys((tx) => tx.loopRunEvent.count())).toBe(before);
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
