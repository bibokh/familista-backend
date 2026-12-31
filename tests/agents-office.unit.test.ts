/**
 * The AI Agents Office: its organisation, its agents and loop as the registries validate them, the
 * agents' rules, the Lab gate, and the HTTP surface (Owner only; writes refused outside the Lab).
 * The same workflow on real PostgreSQL: tests/agents-office.integration.test.ts.
 */
import { OFFICE_CAPABILITIES, OFFICE_DEPARTMENTS, OFFICE_AGENT_MANIFESTS, officeAgentRegistry } from '../src/platform/office/organisation';
import { OFFICE_LOOP_ID, OFFICE_STEPS, officeLoop } from '../src/platform/office/loop';
import { runOperation, type Objective, type PlatformFacts, type StepOutputs } from '../src/platform/office/operations';
import { assertOfficeLab, officeContextDigest } from '../src/platform/office/runner';
import { runtimeAgentRegistry } from '../src/platform/agents/catalog';
import { SYSTEM_MODULES } from '../src/platform/system-modules';
import { authorizeTool, AutonomyLevel, tool } from '../src/platform/intelligence/agents';
import { signToken } from '../src/security/jwt-tokens';

process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = process.env.DATABASE_URL ?? 'postgresql://u:p@localhost:5432/db';
process.env.DIRECT_URL = process.env.DIRECT_URL ?? process.env.DATABASE_URL;
process.env.JWT_ACCESS_SECRET = process.env.JWT_ACCESS_SECRET ?? 'a'.repeat(48);
process.env.JWT_REFRESH_SECRET = process.env.JWT_REFRESH_SECRET ?? 'b'.repeat(48);

const USERS: Record<string, Record<string, unknown>> = {
  'u-owner': { id: 'u-owner', email: 'owner@familista.test', role: 'SUPER_ADMIN', clubId: null, isActive: true, currentClubId: null, currentTeamId: null, tokenVersion: 0, platformAdmin: { isActive: true, role: 'PLATFORM_OWNER' } },
  'u-club': { id: 'u-club', email: 'admin@club.test', role: 'CLUB_ADMIN', clubId: 'c1', isActive: true, currentClubId: 'c1', currentTeamId: null, tokenVersion: 0, platformAdmin: null },
};
jest.mock('../src/config/database', () => ({
  prisma: new Proxy({}, {
    get: (_t, k: string) => {
      if (k === '$queryRaw' || k === '$executeRaw') return async () => [{ ok: 1 }];
      if (k === '$transaction') return async (fns: unknown) => (Array.isArray(fns) ? [] : (fns as (tx: unknown) => unknown)({}));
      if (k === '$connect' || k === '$disconnect') return async () => {};
      const lookup = async (a?: { where?: { id?: string } }) => USERS[a?.where?.id ?? ''] ?? null;
      if (k === 'user') return { findFirst: lookup, findUnique: lookup, count: async () => 1 };
      return new Proxy({}, { get: (_x, op: string) => async () => (op === 'count' ? 0 : op === 'findFirst' || op === 'findUnique' ? null : []) });
    },
  }),
}));
// eslint-disable-next-line @typescript-eslint/no-var-requires
const request = require('supertest');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { createApp } = require('../src/app');

const FACTS: PlatformFacts = {
  today: '2027-01-10', runId: '',
  modules: SYSTEM_MODULES.map((m) => ({ key: m.key, label: m.label, group: m.group, readiness: m.readiness, backing: m.backing })),
  plans: [{ key: 'club-pro', audience: 'CLUB', name: 'Club Pro', features: ['analytics dashboards'], priced: true }],
  plansReadable: true,
  // Milestone 1's facts: no tool reading recorded (milestone 2's readings: tests/agents-office-tools.unit.test.ts).
  posture: null, runtime: null, loopRuns: null, github: null, ci: null, deployment: null, workItem: null, codebase: null, approvedBrief: null, readings: [],
};
const OBJ: Objective = {
  title: 'Launch the club analytics subscription', description: 'A paid analytics tier for clubs on the platform analytics we run.',
  priority: 'HIGH', deadline: '2027-03-11',
  successCriteria: ['Analytics dashboard covers 5 squad metrics', 'Price the subscription for clubs at 1 monthly fee'], constraints: [],
};
const runAll = (o: Objective, f: PlatformFacts): Required<StepOutputs> => {
  const out: StepOutputs = {};
  for (const s of OFFICE_STEPS) (out as Record<string, unknown>)[s] = runOperation(s, o, f, out);
  return out as Required<StepOutputs>;
};

describe('the organisation', () => {
  it('has the eighteen departments, nine staffed in the Lab, each mapped once', () => {
    expect(OFFICE_DEPARTMENTS).toHaveLength(18);
    expect(new Set(OFFICE_DEPARTMENTS.map((d) => d.id)).size).toBe(18);
    const active = OFFICE_DEPARTMENTS.filter((d) => d.status === 'LAB_ACTIVE');
    expect(active.map((d) => d.id)).toEqual(['executive', 'project-management', 'software-engineering', 'quality-assurance', 'business-development', 'ai-engineering', 'cybersecurity', 'design', 'hardware-iot']);
    expect(active.every((d) => d.agentId)).toBe(true);
    expect(OFFICE_DEPARTMENTS.filter((d) => d.status === 'PLANNED').every((d) => d.agentId === null)).toBe(true);
    const ids = new Set(OFFICE_DEPARTMENTS.map((d) => d.id));
    expect(OFFICE_DEPARTMENTS.every((d) => d.reportsTo === null ? d.id === 'executive' : ids.has(d.reportsTo))).toBe(true);
  });

  it('reuses the club agents and SYSTEM modules it names rather than inventing them', () => {
    const club = runtimeAgentRegistry();
    const keys = new Set(SYSTEM_MODULES.map((m) => m.key));
    for (const d of OFFICE_DEPARTMENTS) {
      expect(d.relatedClubAgents.filter((id) => !club.get(id))).toEqual([]);
      expect(d.relatedModules.filter((k) => !keys.has(k))).toEqual([]);
    }
  });

  it('staffs Lab platform agents the registry validates: Owner-supervised, prepare-only, one draft tool and only read tools besides', () => {
    const reg = officeAgentRegistry();
    expect(reg.list().map((a) => a.id).sort()).toEqual(OFFICE_AGENT_MANIFESTS.map((a) => a.id).sort());
    for (const a of reg.list()) {
      expect(a).toMatchObject({ scope: 'PLATFORM', lifecycle: 'LAB', supervisor: 'PLATFORM_OWNER', autonomyCeiling: AutonomyLevel.PREPARE });
      expect(a.tools[0]).toBe('createReport');
      // Milestone 2: anything else an office agent holds is a registered READ tool (tests/agents-office-tools.unit.test.ts).
      expect(a.tools.slice(1).filter((t) => tool(t)?.effect !== 'READ')).toEqual([]);
      expect(a.data.writes).toEqual(['INTERNAL']);
    }
    // No office agent shares an id with a club agent: the registries stay apart.
    expect(reg.list().filter((a) => runtimeAgentRegistry().get(a.id))).toEqual([]);
  });

  it('states every kind of capability, including what it cannot do', () => {
    expect(new Set(OFFICE_CAPABILITIES.map((c) => c.status))).toEqual(new Set(['IMPLEMENTED', 'LAB_ONLY', 'SIMULATED', 'PLANNED', 'UNAVAILABLE']));
    expect(OFFICE_CAPABILITIES.find((c) => c.key === 'agent-work')?.status).toBe('SIMULATED');
    expect(OFFICE_CAPABILITIES.find((c) => c.key === 'external-actions')?.status).toBe('UNAVAILABLE');
  });
});

describe('the office loop', () => {
  it('registers with a zero-euro budget, no retries and the Owner at the gate', () => {
    const loop = officeLoop();
    expect(loop.id).toBe(OFFICE_LOOP_ID);
    expect([...loop.order]).toEqual([...OFFICE_STEPS]);
    expect(loop.budgets).toMatchObject({ maxIterations: 1, maxRetriesPerStep: 0, maxEur: 0 });
    expect(loop.gates).toEqual([{ step: 'report', approvers: ['PLATFORM_OWNER'] }]);
    expect(loop.objective.evaluator).toBe('HUMAN');
  });

  it('its agents are refused their tool outside the Lab', () => {
    const a = officeAgentRegistry().list()[0];
    const id = { agentId: `lab:${a.id}@${a.version}`, type: a.domain, name: a.title, status: 'ACTIVE', environment: 'LAB',
      scope: { clubId: null }, tools: [...a.tools], autonomy: a.autonomyCeiling, ownerUserId: null } as Parameters<typeof authorizeTool>[0];
    expect(authorizeTool(id, 'createReport', 'LAB', { loopId: OFFICE_LOOP_ID }).allowed).toBe(true);
    expect(authorizeTool(id, 'createReport', 'PRODUCTION', { loopId: OFFICE_LOOP_ID }).allowed).toBe(false);
  });

  it('refuses to write anywhere but the Lab, and its security context is stable', () => {
    expect(() => assertOfficeLab({ FAMILISTA_ENV: 'LAB' } as NodeJS.ProcessEnv)).not.toThrow();
    for (const e of ['PRODUCTION', 'STAGING', 'PREVIEW']) expect(() => assertOfficeLab({ FAMILISTA_ENV: e } as NodeJS.ProcessEnv)).toThrow(/Lab only/);
    expect(() => assertOfficeLab({} as NodeJS.ProcessEnv)).toThrow(/Lab only/);
    expect(officeContextDigest()).toMatch(/^[0-9a-f]{64}$/);
    expect(officeContextDigest()).toBe(officeContextDigest());
  });
});

describe('what the agents do', () => {
  it('is deterministic: the same objective and facts give the same deliverables', () => {
    expect(JSON.stringify(runAll(OBJ, FACTS))).toBe(JSON.stringify(runAll(OBJ, FACTS)));
  });

  it('carries evidence and limits on every deliverable, and grounds engineering in real modules', () => {
    const out = runAll(OBJ, FACTS);
    for (const s of ['plan', 'organise', 'engineering', 'commercial', 'review'] as const) {
      expect(out[s].evidence.length).toBeGreaterThan(0);
      expect(out[s].limitations.length).toBeGreaterThan(0);
    }
    const keys = new Set(SYSTEM_MODULES.map((m) => m.key));
    expect(out.engineering.matches.length).toBeGreaterThan(0);
    expect(out.engineering.matches.every((m) => keys.has(m.key))).toBe(true);
    expect(out.commercial.plans.map((p) => p.key)).toContain('club-pro');
    expect(out.report.verdict).toBe(out.review.verdict);
  });

  it('fails a plan whose deadline has passed, and recommends revising it', () => {
    const out = runAll({ ...OBJ, deadline: '2027-01-01' }, FACTS);
    expect(out.review.checks.find((c) => c.code === 'DEADLINE_IN_FUTURE')).toMatchObject({ ok: false, severity: 'BLOCKING' });
    expect(out.review.verdict).toBe('FAIL');
    expect(out.report.recommendation).toBe('REVISE');
  });

  it('flags unmeasurable criteria and says when no plan or no plan data exists, instead of inventing one', () => {
    const vague = runAll({ ...OBJ, successCriteria: ['Make clubs happier with analytics'] }, { ...FACTS, plans: [] });
    expect(vague.review.checks.find((c) => c.code === 'CRITERIA_MEASURABLE')?.ok).toBe(false);
    expect(vague.commercial.findings.map((f) => f.code)).toContain('NO_PLAN_RECORDED');
    const unread = runAll(OBJ, { ...FACTS, plans: [], plansReadable: false });
    expect(unread.commercial.findings.map((f) => f.code)).toContain('PLANS_UNREADABLE');
  });
});

describe('the office over HTTP', () => {
  const app = createApp();
  const token = (sub: string, role: string) => `Bearer ${signToken('access', { sub, role }, { expiresIn: '10m' })}`;
  const owner = token('u-owner', 'SUPER_ADMIN');
  const body = { title: 'An objective', priority: 'NORMAL', deadline: '2027-03-01', successCriteria: ['Ship 1 thing'] };

  it('is the Owner\'s alone', async () => {
    expect((await request(app).get('/api/v1/system/agents/office')).status).toBe(401);
    expect((await request(app).get('/api/v1/system/agents/office').set('Authorization', token('u-club', 'CLUB_ADMIN'))).status).toBe(403);
    expect((await request(app).post('/api/v1/system/agents/office/objectives').set('Authorization', token('u-club', 'CLUB_ADMIN')).send(body)).status).toBe(403);
    const res = await request(app).get('/api/v1/system/agents/office').set('Authorization', owner);
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.body.data).toMatchObject({ lab: false, work: null, preCompany: true });
    expect(res.body.data.departments).toHaveLength(18);
  });

  it('validates what the Owner sends, then refuses to run it outside the Lab', async () => {
    const post = (path: string, b: unknown) => request(app).post(`/api/v1/system/agents/office${path}`).set('Authorization', owner).send(b);
    expect((await post('/objectives', { ...body, successCriteria: [] })).status).toBe(400);
    expect((await post('/objectives', { ...body, deadline: '01/03/2027' })).status).toBe(400);
    expect((await post('/objectives', { ...body, extra: true })).status).toBe(400);
    // Office M4: a development brief names its issue or pull request; a review never does.
    const noSubject = await post('/objectives', { ...body, kind: 'WORK_ITEM' });
    expect([noSubject.status, JSON.stringify(noSubject.body)]).toEqual([400, expect.stringMatching(/issue or pull request number/)]);
    expect((await post('/objectives', { ...body, kind: 'RELEASE_READINESS', subject: 84 })).status).toBe(400);
    expect((await post('/objectives', { ...body, kind: 'WORK_ITEM', subject: '84; DROP TABLE' })).status).toBe(400);
    expect((await post('/objectives', { ...body, kind: 'WORK_ITEM', subject: 84 })).status).toBe(409);
    expect((await post('/objectives', { ...body, kind: 'CI_TRIAGE' })).status).toBe(409);
    expect((await post('/objectives', body)).status).toBe(409);
    expect((await post('/decisions/not-an-id', { decision: 'APPROVED' })).status).toBe(400);
    expect((await post('/decisions/00000000-0000-4000-8000-000000000000', { decision: 'REJECTED' })).status).toBe(400);
    expect((await post('/decisions/00000000-0000-4000-8000-000000000000', { decision: 'APPROVED' })).status).toBe(409);
    expect((await request(app).get('/api/v1/system/agents/office/objectives/00000000-0000-4000-8000-000000000000').set('Authorization', owner)).status).toBe(409);
  });
});
