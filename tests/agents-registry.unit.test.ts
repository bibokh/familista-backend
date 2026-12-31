/**
 * Global Multi-Agent Foundation, AI-0.1 — the Agent Manifest, the Agent
 * Registry and the AI Agents Operations Room.
 *
 * 1. The catalog: the ten agents the platform runs are described exactly as
 *    the platform already enforces them — egress profile, tools, data class,
 *    the record kinds the read policy declares — and each answers to someone
 *    who can read everything it writes.
 * 2. Every validation rule refuses what it exists to refuse, one at a time,
 *    from a valid synthetic manifest.
 * 3. The registry holds agents for every part of the platform (synthetic LAB
 *    manifests only), refuses duplicates, freezes what it holds and hashes it
 *    the same way in any order.
 * 4. The Operations Room is the platform owner's alone, outside every Club
 *    Workspace, and shows no club, person or record.
 * 5. Isolation: the runtime reads the registry in one place (the agent job
 *    profiles, intelligence/agent-jobs.ts), the Operations Room in the other,
 *    and the registry itself reaches no database, provider, worker or network.
 * 6. The runtime's behaviour for the ten running agents, against the baseline
 *    recorded on main 86c1ca2 (tests/fixtures/agents/runtime-baseline.json):
 *    profiles, identities, the action map, and 500 decisions.
 * 7. The registry is the runtime's single source of agent permissions: a
 *    profile is a RUNNING manifest's tools and the highest class it reads; a
 *    missing, DRAFT, LAB or RETIRED agent's jobs are refused; a registry that
 *    does not validate refuses every job without crashing; no import cycle
 *    runs through the runtime. (The real worker: ai-approval-requester.unit.)
 */

import express from 'express';
import request from 'supertest';
import fs from 'fs';
import path from 'path';

type Row = Record<string, any>;
const OWNER = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

const db: Row = {
  platformAdmin: { findUnique: async ({ where }: Row) => (where.userId === OWNER ? { isActive: true, role: 'PLATFORM_OWNER' } : null) },
};
jest.mock('../src/config/database', () => ({ prisma: db, basePrisma: db }));

let actingAs: Row | null = null;
jest.mock('../src/middleware/auth.middleware', () => ({
  authenticate: (req: Row, res: Row, next: () => void) => {
    if (!actingAs) { res.status(401).json({ success: false, message: 'unauthenticated' }); return; }
    req.user = actingAs;
    next();
  },
  onIdentityForgotten: () => () => undefined,
  sessionStillValid: async () => true,
}));

import { AutonomyLevel } from '../src/platform/intelligence/agents';
import type { AIAgent } from '@prisma/client';
import { AGENT_PROFILES, AGENT_REGISTRY_FAILURE, RUNTIME_AGENTS, deriveRuntimeProfiles, authorizeAgentJob } from '../src/platform/intelligence/agent-jobs';
import { highest } from '../src/platform/intelligence/data-classes';
import { AI_READ_MATRIX, DECLARED_KINDS } from '../src/security/ai-read-policy';
import { AGENT_DOMAINS, AgentManifestError, validateManifest, outputClasses, type AgentLifecycle, type AgentManifest, type ManifestIssueCode } from '../src/platform/agents/manifest';
import { AgentRegistry } from '../src/platform/agents/registry';
import { PLATFORM_AGENT_MANIFESTS, RUNTIME_AGENT_MANIFESTS, DESIGN_AGENT_MANIFESTS, platformAgentRegistry, runtimeAgentRegistry } from '../src/platform/agents/catalog';
import { invariants, operationsRoomAgent, operationsRoomOverview } from '../src/platform/agents/operations-room.service';
import agentsRoomRoutes from '../src/routes/agents-room.routes';
import { SYNTHETIC_LAB_MANIFESTS, validSynthetic } from './fixtures/agents/synthetic-manifests';
import { runtimeSnapshot, RUNNING_AGENTS, JOB_CASES } from './helpers/agent-runtime-baseline';

const ROOT = path.join(__dirname, '..');
const read = (p: string) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const codes = (m: AgentManifest) => validateManifest(m).map((i) => i.code);
const sorted = (xs: readonly string[]) => [...xs].sort();

// ── 1. The catalog ──────────────────────────────────────────────────────────
describe('the catalog of the agents the platform runs', () => {
  const registry = runtimeAgentRegistry();

  it('registers every manifest, and describes every running agent exactly once', () => {
    expect(registry.size).toBe(RUNTIME_AGENT_MANIFESTS.length);
    for (const agent of Object.keys(AGENT_PROFILES)) {
      expect([agent, RUNTIME_AGENT_MANIFESTS.filter((m) => m.binding?.legacyAgent === agent).length]).toEqual([agent, 1]);
    }
    for (const m of RUNTIME_AGENT_MANIFESTS) expect([m.id, codes(m)]).toEqual([m.id, []]);
  });

  it('gives each agent its egress profile: the same tools and the same data class', () => {
    for (const m of RUNTIME_AGENT_MANIFESTS) {
      const p = (AGENT_PROFILES as Row)[m.binding!.legacyAgent];
      expect([m.id, sorted(m.tools)]).toEqual([m.id, sorted(p.tools)]);
      expect([m.id, highest(m.data.reads)]).toEqual([m.id, p.dataClass]);
    }
  });

  it('gives each agent exactly the record kinds the read policy declares for it', () => {
    for (const m of RUNTIME_AGENT_MANIFESTS) {
      const declared = Object.entries(DECLARED_KINDS).flatMap(([type, list]) => list.filter((d) => d.agent === m.binding!.legacyAgent).map((d) => `${type}:${d.kind}`));
      expect([m.id, sorted(m.outputs.map((o) => `${o.type}:${o.kind}`))]).toEqual([m.id, sorted(declared)]);
    }
  });

  it('makes each agent answer to a role that can read everything it writes; the medical agent to medical staff', () => {
    for (const m of RUNTIME_AGENT_MANIFESTS) {
      for (const o of m.outputs) for (const c of outputClasses(m, o)) {
        expect([m.id, o.kind, c, (AI_READ_MATRIX as Row)[m.supervisor][c]]).toEqual([m.id, o.kind, c, 'FULL']);
      }
    }
    expect(registry.forLegacyAgent('MEDICAL')).toMatchObject({ supervisor: 'MEDICAL_STAFF', domain: 'MEDICAL' });
    expect(RUNTIME_AGENT_MANIFESTS.filter((m) => m.data.reads.includes('RESTRICTED')).map((m) => m.id)).toEqual(['club.medical']);
  });

  it('holds every invariant against what the platform enforces', () => {
    expect(invariants(registry).filter((i) => !i.holds)).toEqual([]);
    expect(invariants(registry).map((i) => i.id)).toEqual([
      'manifests-valid', 'runtime-agents-described', 'profiles-agree', 'outputs-agree', 'no-protected-tools',
      'ceiling-approve', 'platform-agents-no-personal-data', 'nothing-activated',
    ]);
  });

  it('(control) an invariant fails when the registry drifts from the egress profile', () => {
    const drifted = new AgentRegistry();
    for (const m of RUNTIME_AGENT_MANIFESTS) {
      drifted.register(m.binding?.legacyAgent === 'TACTICAL' ? { ...m, tools: m.tools.filter((t) => t !== 'changeTacticsLive') } : m);
    }
    expect(invariants(drifted).find((i) => i.id === 'profiles-agree')).toMatchObject({ holds: false, detail: expect.stringContaining('club.tactical') });
  });
});

// ── 2. Every rule, one at a time ────────────────────────────────────────────
describe('manifest validation', () => {
  it('(control) the synthetic starting point is valid', () => {
    expect(codes(validSynthetic())).toEqual([]);
  });

  const cases: Array<[ManifestIssueCode, (m: Row) => void]> = [
    ['ID_FORMAT',                    (m) => { m.id = 'Club.Upper'; }],
    ['ID_SCOPE_PREFIX',              (m) => { m.id = 'platform.synthetic-commerce'; }],
    ['VERSION_FORMAT',               (m) => { m.version = '1.0'; }],
    ['TEXT_REQUIRED',                (m) => { m.purpose = '   '; }],
    ['DOMAIN_UNKNOWN',               (m) => { m.domain = 'GAMBLING'; }],
    ['LIFECYCLE_UNKNOWN',            (m) => { m.lifecycle = 'ACTIVE'; }],
    ['LIFECYCLE_RUNNING_UNBOUND',    (m) => { m.lifecycle = 'RUNNING'; }],
    ['AUTONOMY_CEILING',             (m) => { m.autonomyCeiling = AutonomyLevel.PROTECTED; }],
    ['TOOL_UNKNOWN',                 (m) => { m.tools.push('launchRocket'); }],
    ['TOOL_PROTECTED',               (m) => { m.tools.push('deleteClub'); }],
    ['TOOL_ABOVE_CEILING',           (m) => { m.tools.push('sendNotification'); }],
    ['TOOL_DUPLICATE',               (m) => { m.tools.push('getClub'); }],
    ['DATA_CLASS_UNKNOWN',           (m) => { m.data.reads.push('SECRET'); }],
    ['DATA_DOES_NOT_COVER_TOOLS',    (m) => { m.data.reads = ['PUBLIC']; m.tools.push('getPlayers'); }],
    ['DATA_RESTRICTED_OUTSIDE_MEDICAL', (m) => { m.data.reads.push('RESTRICTED'); }],
    ['OUTPUT_UNBOUND',               (m) => { m.outputs.push({ type: 'alert', kind: 'FINANCE_ANOMALY' }); }],
    ['SUPERVISOR_SCOPE',             (m) => { m.supervisor = 'PARENT'; }],
    ['SUPERVISOR_MEDICAL',           (m) => { m.domain = 'MEDICAL'; }],
  ];
  it.each(cases)('refuses %s', (code, breakIt) => {
    const m = validSynthetic() as Row;
    breakIt(m);
    expect(codes(m as AgentManifest)).toContain(code);
  });

  it('refuses a platform agent with personal data, or one that answers to anyone but the Platform Owner', () => {
    const p = JSON.parse(JSON.stringify(SYNTHETIC_LAB_MANIFESTS.find((m) => m.scope === 'PLATFORM'))) as AgentManifest;
    expect(codes({ ...p, data: { reads: ['CONFIDENTIAL'], writes: [] } })).toContain('DATA_PLATFORM_PERSONAL');
    expect(codes({ ...p, supervisor: 'CLUB_ADMIN' })).toContain('SUPERVISOR_SCOPE');
  });

  it('refuses outputs the read policy has not classified, medical outputs without RESTRICTED, and a supervisor who cannot read them', () => {
    const medical = RUNTIME_AGENT_MANIFESTS.find((m) => m.id === 'club.medical')!;
    expect(codes({ ...medical, outputs: [...medical.outputs, { type: 'alert', kind: 'MADE_UP' }] })).toContain('OUTPUT_UNDECLARED');
    expect(codes({ ...medical, data: { ...medical.data, writes: ['INTERNAL'] } })).toContain('OUTPUT_MEDICAL_UNCLEARED');
    const finance = RUNTIME_AGENT_MANIFESTS.find((m) => m.id === 'club.finance')!;
    expect(codes({ ...finance, supervisor: 'HEAD_COACH' })).toContain('SUPERVISOR_CANNOT_READ');
  });

  it('refuses a binding to an agent the platform does not run, and a running agent outside a club', () => {
    const tactical = RUNTIME_AGENT_MANIFESTS.find((m) => m.id === 'club.tactical')!;
    expect(codes({ ...tactical, binding: { legacyAgent: 'SKYNET' as never } })).toContain('BINDING_UNKNOWN');
    expect(codes({ ...tactical, scope: 'PLATFORM', id: 'platform.tactical', supervisor: 'PLATFORM_OWNER' })).toContain('BINDING_SCOPE');
  });
});

// ── 3. The registry ─────────────────────────────────────────────────────────
describe('the registry', () => {
  it('holds agents for every part of the platform, beside the ones that run (synthetic LAB manifests)', () => {
    const r = new AgentRegistry();
    for (const m of [...RUNTIME_AGENT_MANIFESTS, ...SYNTHETIC_LAB_MANIFESTS]) r.register(m);
    expect(r.size).toBe(RUNTIME_AGENT_MANIFESTS.length + SYNTHETIC_LAB_MANIFESTS.length);
    expect(r.byScope('PLATFORM').map((a) => a.id)).toEqual(['platform.synthetic-registry-auditor']);
    for (const d of ['EDUCATION', 'COMMERCE', 'VISION', 'MEDIA', 'PLATFORM_OPERATIONS'] as const) expect([d, r.byDomain(d).length]).toEqual([d, 1]);
    expect(invariants(r).filter((i) => !i.holds)).toEqual([]);
    expect(r.digest()).not.toBe(runtimeAgentRegistry().digest());
  });

  it('refuses an invalid manifest with every reason, a duplicate id and a second manifest for one running agent', () => {
    const r = new AgentRegistry();
    const bad = { ...validSynthetic(), version: 'x', tools: ['deleteClub'] };
    expect(() => r.register(bad)).toThrow(AgentManifestError);
    try { r.register(bad); } catch (e) { expect((e as AgentManifestError).issues.map((i) => i.code).sort()).toEqual(['TOOL_PROTECTED', 'VERSION_FORMAT']); }
    r.register(validSynthetic());
    expect(() => r.register(validSynthetic())).toThrow(/ID_DUPLICATE/);
    r.register(RUNTIME_AGENT_MANIFESTS[0]);
    expect(() => r.register({ ...RUNTIME_AGENT_MANIFESTS[0], id: 'club.club-manager-two' })).toThrow(/BINDING_DUPLICATE/);
    expect(r.size).toBe(2);
  });

  it('keeps what was reviewed: entries are frozen copies, unaffected by the caller changing its object', () => {
    const r = new AgentRegistry();
    const m = validSynthetic();
    const entry = r.register(m);
    const before = r.digest();
    m.tools.push('getPlayers');
    m.title = 'changed';
    expect(r.get(m.id)!.tools).not.toContain('getPlayers');
    expect(r.digest()).toBe(before);
    expect(Object.isFrozen(entry) && Object.isFrozen(entry.tools) && Object.isFrozen(entry.data.reads)).toBe(true);
    expect(() => { (entry.tools as string[]).push('x'); }).toThrow();
  });

  it('hashes the same manifests to the same digest in any order, and to a different one when any changes', () => {
    const all = [...RUNTIME_AGENT_MANIFESTS, ...SYNTHETIC_LAB_MANIFESTS];
    const a = new AgentRegistry(); all.forEach((m) => a.register(m));
    const b = new AgentRegistry(); [...all].reverse().forEach((m) => b.register(m));
    expect(a.digest()).toBe(b.digest());
    expect(a.digest()).toMatch(/^[0-9a-f]{64}$/);
    const c = new AgentRegistry(); all.forEach((m) => c.register(m.id === 'club.synthetic-vision-analyst' ? { ...m, version: '0.1.1' } : m));
    expect(c.digest()).not.toBe(a.digest());
  });

  it('knows every platform domain', () => {
    expect(AGENT_DOMAINS).toEqual(expect.arrayContaining(['MEDICAL', 'EDUCATION', 'COMMERCE', 'MEDIA', 'VISION', 'PLATFORM_OPERATIONS']));
  });
});

// ── 4. The Operations Room ──────────────────────────────────────────────────
describe('the AI Agents Operations Room', () => {
  const app = () => {
    const a = express();
    a.use('/system/agents', agentsRoomRoutes);
    a.use((err: Row, _req: Row, res: Row, _next: unknown) => res.status(err?.statusCode || 500).json({ success: false, message: err?.message }));
    return a;
  };
  afterEach(() => { actingAs = null; });

  it('is the platform owner\'s: the owner and a SUPER_ADMIN read it, uncached', async () => {
    for (const who of [{ id: OWNER, clubId: null, role: 'CLUB_ADMIN' }, { id: 'u-super', clubId: null, role: 'SUPER_ADMIN' }]) {
      actingAs = who;
      const res = await request(app()).get('/system/agents');
      expect([who.role, res.status]).toEqual([who.role, 200]);
      expect(res.headers['cache-control']).toBe('no-store');
      expect(res.body.data.registry.agents).toBe(RUNTIME_AGENT_MANIFESTS.length);
      expect(res.body.data.activation).toEqual({ newAgentsActive: 0, labRuntime: 'NOT_PRESENT' });
      expect(res.body.data.invariants.every((i: Row) => i.holds)).toBe(true);
    }
  });

  it.each(['CLUB_ADMIN', 'MANAGER', 'HEAD_COACH', 'ASSISTANT_COACH', 'COACH', 'ANALYST', 'MEDICAL_STAFF', 'SCOUT', 'PARENT', 'PLAYER'])(
    'negative: a club %s reaches none of it, however senior inside its club', async (role) => {
      actingAs = { id: `u-${role}`, clubId: 'c-1', role };
      for (const url of ['/system/agents', '/system/agents/club.medical']) {
        const res = await request(app()).get(url);
        expect([url, res.status]).toEqual([url, 403]);
        expect(JSON.stringify(res.body)).not.toMatch(/club\.medical|digest|supervisor/);
      }
    });

  it('negative: an unauthenticated request is refused', async () => {
    expect((await request(app()).get('/system/agents')).status).toBe(401);
  });

  it('shows one agent in full, with who may read what it writes; an unknown id is not found', async () => {
    actingAs = { id: OWNER, clubId: null, role: 'CLUB_ADMIN' };
    const res = await request(app()).get('/system/agents/club.medical');
    expect(res.status).toBe(200);
    expect(res.body.data.agent).toMatchObject({ id: 'club.medical', supervisor: 'MEDICAL_STAFF', lifecycle: 'RUNNING' });
    expect(res.body.data.outputs.find((o: Row) => o.kind === 'INJURY_RISK').readableBy).toEqual(['MEDICAL_STAFF']);
    expect(res.body.data.issues).toEqual([]);
    expect((await request(app()).get('/system/agents/club.nobody')).status).toBe(404);
  });

  it('shows no club, person or record: manifests and computed checks only', () => {
    const body = JSON.stringify(operationsRoomOverview()) + JSON.stringify(operationsRoomAgent('club.tactical'));
    expect(body).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/);
    expect(body).not.toMatch(/clubId|userId|playerId|email/);
  });

  it('is mounted in SYSTEM only, behind the owner guard, and nowhere in a club\'s routes', () => {
    const index = read('src/routes/index.ts');
    expect(index).toContain("router.use('/system/agents', agentsRoomRoutes);");
    expect(index.match(/agentsRoomRoutes/g)).toHaveLength(2);
    expect(read('src/routes/agents-room.routes.ts')).toContain('await assertPlatformOwner(');
    expect(read('src/routes/agents-room.routes.ts')).not.toMatch(/router\.(post|put|patch|delete)\(/);
  });
});

// ── 5. Isolation ────────────────────────────────────────────────────────────
describe('isolation', () => {
  const MODULE = 'src/platform/agents';
  const files = fs.readdirSync(path.join(ROOT, MODULE)).filter((f) => f.endsWith('.ts')).map((f) => `${MODULE}/${f}`);

  it('the registry reaches no database, provider, worker or network', () => {
    for (const f of files) {
      const src = read(f);
      const imports = [...src.matchAll(/from '([^']+)'/g)].map((m) => m[1]);
      expect([f, imports.filter((i) => /config\/database|lib\/prisma|gateway|provider|anthropic|workers\/|axios|^https?$|^net$|child_process/.test(i))]).toEqual([f, []]);
      expect([f, /new PrismaClient|\bfetch\(|https?\.request\(/.test(src)]).toEqual([f, false]);
    }
  });

  it('the registry is read in five places only: the agent job profiles the worker enforces, the Operations Room, the Neural Digital Twin\'s composer, the Loop Registry, and the AI Agents Office', () => {
    const users: string[] = [];
    const walk = (dir: string) => {
      for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
        const p = `${dir}/${e.name}`;
        if (e.isDirectory()) walk(p);
        else if (p.endsWith('.ts') && !p.startsWith(MODULE)) {
          const specs = [...read(p).matchAll(/from '(\.{1,2}\/[^']+)'/g)].map((m) => path.join(path.dirname(p), m[1]));
          if (specs.some((s) => s.startsWith(`${MODULE}/`))) users.push(p);
        }
      }
    };
    walk('src');
    // The twin's composer reads the catalog at build time to describe each agent (its manifest, its tools) in the
    // architecture graph; like the Operations Room it runs nothing and holds no registry of its own.
    // FLEAO L2: the governance chain and the run store hash with the trace's own rule (trace-chain, and the registry's
    // canonical form); they import nothing else of the agents module (pinned below with the Loop Registry's files).
    expect(users.sort()).toEqual(['src/platform/governance/platform-audit-chain.ts', 'src/platform/intelligence/agent-jobs.ts',
      'src/platform/loop-runs/run-store.ts', 'src/platform/loops/manifest.ts', 'src/platform/loops/registry.ts',
      'src/platform/neural-twin/compose.ts', 'src/platform/office/handoff-store.ts', 'src/platform/office/loop.ts', 'src/platform/office/organisation.ts', 'src/platform/office/runner.ts', 'src/platform/office/tools.ts', 'src/platform/office/views.ts', 'src/platform/office/work.ts',
      'src/routes/agents-room.routes.ts']);
    // Office M1: the AI Agents Office builds a registry of its own five Lab manifests (never the catalog's), hashes its
    // runs with the trace's rule, and reads the catalog only to name the club agents a department relates to. It never
    // reaches the agent-job runtime: its steps are authorised by the platform's authorizeTool, Lab identities only.
    expect([...read('src/platform/office/organisation.ts').matchAll(/from '(\.\.\/agents\/[^']+)'/g)].map((m) => m[1]).sort()).toEqual(['../agents/manifest', '../agents/registry']);
    expect([...read('src/platform/office/runner.ts').matchAll(/from '(\.\.\/agents\/[^']+)'/g)].map((m) => m[1])).toEqual(['../agents/trace-chain']);
    expect([...read('src/platform/office/views.ts').matchAll(/from '(\.\.\/agents\/[^']+)'/g)].map((m) => m[1]).sort()).toEqual(['../agents/catalog', '../agents/trace-chain']);
    // Office M2: its read-only tools digest each reading with the trace's rule, and nothing else of the agents module.
    expect([...read('src/platform/office/tools.ts').matchAll(/from '(\.\.\/agents\/[^']+)'/g)].map((m) => m[1])).toEqual(['../agents/trace-chain']);
    // Recorded work: a record is chained and checked with the trace's rule, and nothing else of the agents module. The
    // server only reads records: what writes one, and starts a command, is the Lab's recorder.
    expect([...read('src/platform/office/work.ts').matchAll(/from '(\.\.\/agents\/[^']+)'/g)].map((m) => m[1])).toEqual(['../agents/trace-chain']);
    expect([...read('src/platform/office/team.ts').matchAll(/^import .* from '([^']+)'/gm)].map((m) => m[0])).toEqual(["import type { WorkSummary } from './work'"]);
    for (const f of ['src/platform/office/work.ts', 'src/platform/office/work-store.ts', 'src/platform/office/team.ts']) {
      expect([f, /child_process|writeFile|\bfetch\(|authorizeAgentJob|platformAgentRegistry|\/lab\//.test(read(f))]).toEqual([f, false]);
    }
    // Office M3: the delivery readers and their way out import nothing of the agents module at all.
    for (const f of ['src/platform/office/delivery.ts', 'src/platform/office/egress.ts']) {
      expect([f, /from '\.\.\/agents\//.test(read(f))]).toEqual([f, false]);
    }
    // Office M5-1: the office's context is digested, and an approved brief's record checked, with the trace's rule; the
    // hand-off's own rules import nothing of the agents module.
    for (const f of ['src/platform/office/loop.ts', 'src/platform/office/handoff-store.ts']) {
      expect([f, [...read(f).matchAll(/from '(\.\.\/agents\/[^']+)'/g)].map((m) => m[1])]).toEqual([f, ['../agents/trace-chain']]);
    }
    expect(read('src/platform/office/handoff.ts')).not.toMatch(/from '\.\.\/agents\//);
    for (const f of ['src/platform/office/organisation.ts', 'src/platform/office/runner.ts', 'src/platform/office/tools.ts', 'src/platform/office/views.ts',
      'src/platform/office/loop.ts', 'src/platform/office/handoff-store.ts', 'src/platform/office/handoff.ts']) {
      expect([f, /authorizeAgentJob|platformAgentRegistry/.test(read(f))]).toEqual([f, false]);
    }
    // The Loop Registry (FLEAO L2) validates a loop's steps against an Agent Registry its caller passes in. It never
    // builds one from the catalog, so it cannot widen what runs, and it imports nothing that runs an agent.
    for (const f of ['src/platform/loops/manifest.ts', 'src/platform/loops/registry.ts', 'src/platform/loop-runs/run-store.ts', 'src/platform/governance/platform-audit-chain.ts']) {
      const from = [...read(f).matchAll(/from '(\.\.\/agents\/[^']+)'/g)].map((m) => m[1]);
      expect([f, from.filter((x) => !['../agents/manifest', '../agents/registry', '../agents/trace-chain'].includes(x))]).toEqual([f, []]);
      expect([f, /platformAgentRegistry|runtimeAgentRegistry|authorizeAgentJob|agents\/catalog/.test(read(f))]).toEqual([f, false]);
    }
    expect([...read('src/platform/neural-twin/compose.ts').matchAll(/from '(\.\.\/agents\/[^']+)'/g)].map((m) => m[1])).toEqual(['../agents/catalog']);
    expect(read('src/platform/neural-twin/compose.ts')).not.toMatch(/platformAgentRegistry|authorizeAgentJob|AgentRegistry/);
    // The runtime takes the catalog's registry and nothing else from the module.
    expect([...read('src/platform/intelligence/agent-jobs.ts').matchAll(/from '(\.\.\/agents\/[^']+)'/g)].map((m) => m[1]).sort()).toEqual(['../agents/catalog', '../agents/registry']);
  });
});

// ── 6. The runtime's behaviour, against the recorded baseline ──────────────
// tests/fixtures/agents/runtime-baseline.json was recorded on main 86c1ca2,
// from the hand-written egress profiles, before any runtime change: each
// agent's profile and identity, and authorizeAgentJob's decision for 25 shapes
// of job (analysis, every action by kind and by flag, a job with no club) with
// the kill switch released and engaged — 500 decisions. However the profiles
// are produced, every one of those answers must stay the same.
describe('the running agents, against the recorded baseline', () => {
  const BASELINE = JSON.parse(read('tests/fixtures/agents/runtime-baseline.json'));
  const now = runtimeSnapshot();

  it('covers ten agents, 25 shapes of job and both states of the kill switch: 500 decisions', () => {
    expect(BASELINE.runtimeAgents).toEqual(RUNNING_AGENTS);
    for (const state of ['killSwitchReleased', 'killSwitchEngaged']) {
      for (const agent of RUNNING_AGENTS) expect(Object.keys(BASELINE.decisions[state][agent])).toEqual(JOB_CASES.map((c) => c.label));
    }
  });

  it('lists the same running agents, in the same order', () => {
    expect(now.runtimeAgents).toEqual(BASELINE.runtimeAgents);
  });

  it('gives every agent the same tools, in the same order, and the same data class', () => {
    expect(now.profiles).toEqual(BASELINE.profiles);
    for (const agent of RUNNING_AGENTS) expect([agent, Object.keys(now.profiles[agent])]).toEqual([agent, ['tools', 'dataClass']]);
  });

  it('maps every action to the same tool', () => {
    expect(now.actionTools).toEqual(BASELINE.actionTools);
  });

  it('runs every job as the same identity', () => {
    expect(now.identities).toEqual(BASELINE.identities);
  });

  it('reaches the same decision, with the same reason, for every job, with the kill switch released and engaged', () => {
    for (const state of ['killSwitchReleased', 'killSwitchEngaged'] as const) {
      for (const agent of RUNNING_AGENTS) {
        for (const c of JOB_CASES) {
          expect([state, agent, c.label, now.decisions[state][agent][c.label]]).toEqual([state, agent, c.label, BASELINE.decisions[state][agent][c.label]]);
        }
      }
    }
  });
});

// ── 7. The registry is the runtime's source of agent permissions ──────────
const registryOf = (manifests: readonly AgentManifest[]) => {
  const r = new AgentRegistry();
  for (const m of manifests) r.register(m);
  return r;
};
const withLifecycle = (agent: AIAgent, lifecycle: AgentLifecycle) =>
  RUNTIME_AGENT_MANIFESTS.map((m) => (m.binding?.legacyAgent === agent ? { ...m, lifecycle } : m));
const job = (agent: string, kind = 'MATCH_REVIEW', input: Row = {}) => ({ agent: agent as AIAgent, kind, input, clubId: 'club-1' });

// ── 7a. derivation ───────────────────────────────────────────────────────────
describe('runtime profiles come from the registry', () => {
  it('the platform registry gives all ten runtime agents a profile, refuses none and has no failure', () => {
    const rt = deriveRuntimeProfiles(runtimeAgentRegistry);
    expect(Object.keys(rt.profiles)).toEqual(RUNTIME_AGENTS);
    expect(rt.refused).toEqual({});
    expect(rt.registryFailure).toBeNull();
    expect(AGENT_REGISTRY_FAILURE).toBeNull();
    expect(rt.profiles).toEqual(AGENT_PROFILES);
  });

  it('each profile is exactly its manifest: the same tools in the same order, and the highest class it reads', () => {
    for (const agent of RUNTIME_AGENTS) {
      const m = runtimeAgentRegistry().forLegacyAgent(agent)!;
      expect([agent, AGENT_PROFILES[agent]!.tools]).toEqual([agent, m.tools]);
      const order = ['PUBLIC', 'INTERNAL', 'CONFIDENTIAL', 'RESTRICTED'];
      const top = [...m.data.reads].sort((a, b) => order.indexOf(b) - order.indexOf(a))[0];
      expect([agent, AGENT_PROFILES[agent]!.dataClass]).toEqual([agent, top]);
    }
  });

  it('the runtime profiles cannot be changed at run time', () => {
    'use strict';
    expect(Object.isFrozen(AGENT_PROFILES)).toBe(true);
    for (const agent of RUNTIME_AGENTS) {
      expect(Object.isFrozen(AGENT_PROFILES[agent])).toBe(true);
      expect(Object.isFrozen(AGENT_PROFILES[agent]!.tools)).toBe(true);
    }
    expect(() => { (AGENT_PROFILES.COMMS!.tools as string[]).push('initiatePayment'); }).toThrow(TypeError);
    expect(AGENT_PROFILES.COMMS!.tools).not.toContain('initiatePayment');
  });

  it('removing a tool from a manifest removes it from the runtime, and adding one adds it', () => {
    const fewer = RUNTIME_AGENT_MANIFESTS.map((m) => (m.binding?.legacyAgent === 'TACTICAL' ? { ...m, tools: m.tools.filter((t) => t !== 'changeTacticsLive') } : m));
    expect(deriveRuntimeProfiles(() => registryOf(fewer)).profiles.TACTICAL!.tools).not.toContain('changeTacticsLive');
    const more = RUNTIME_AGENT_MANIFESTS.map((m) => (m.binding?.legacyAgent === 'TRAINING' ? { ...m, tools: [...m.tools, 'sendNotification'] } : m));
    expect(deriveRuntimeProfiles(() => registryOf(more)).profiles.TRAINING!.tools).toContain('sendNotification');
  });

  it.each(['DRAFT', 'LAB', 'RETIRED'] as const)('a %s manifest bound to a runtime agent gives it no profile', (lifecycle) => {
    const manifests = withLifecycle('TACTICAL', lifecycle);
    expect(validateManifest(manifests.find((m) => m.binding?.legacyAgent === 'TACTICAL')!)).toEqual([]);
    const rt = deriveRuntimeProfiles(() => registryOf(manifests));
    expect(rt.profiles.TACTICAL).toBeUndefined();
    expect(rt.refused.TACTICAL).toEqual({ code: 'NOT_RUNNING', reason: `The agent club.tactical is ${lifecycle} in the agent registry; only a RUNNING agent runs` });
    expect(Object.keys(rt.profiles)).toEqual(RUNTIME_AGENTS.filter((a) => a !== 'TACTICAL'));
    for (const a of RUNTIME_AGENTS.filter((x) => x !== 'TACTICAL')) expect(rt.profiles[a]).toEqual(AGENT_PROFILES[a]);
  });

  it('a runtime agent with no manifest gets no profile', () => {
    const rt = deriveRuntimeProfiles(() => registryOf(RUNTIME_AGENT_MANIFESTS.filter((m) => m.binding?.legacyAgent !== 'COMMS')));
    expect(rt.profiles.COMMS).toBeUndefined();
    expect(rt.refused.COMMS).toEqual({ code: 'NOT_REGISTERED', reason: 'The agent COMMS has no manifest in the agent registry' });
  });

  it('LAB and DRAFT agents beside the running ones (synthetic manifests) add no runtime profile', () => {
    const rt = deriveRuntimeProfiles(() => registryOf([...RUNTIME_AGENT_MANIFESTS, ...SYNTHETIC_LAB_MANIFESTS]));
    expect(SYNTHETIC_LAB_MANIFESTS.every((m) => m.lifecycle !== 'RUNNING' && !m.binding)).toBe(true);
    expect(rt.profiles).toEqual(AGENT_PROFILES);
    expect(rt.refused).toEqual({});
  });

  it('a registry that cannot be built refuses every runtime agent, and deriving never throws', () => {
    const rt = deriveRuntimeProfiles(() => { throw new AgentManifestError('club.tactical', [{ code: 'TOOL_PROTECTED', message: 'protected' }]); });
    expect(rt.profiles).toEqual({});
    expect(Object.keys(rt.refused)).toEqual(RUNTIME_AGENTS);
    for (const a of RUNTIME_AGENTS) expect(rt.refused[a]).toEqual({ code: 'REGISTRY_INVALID', reason: 'The agent registry did not validate, so no agent runs' });
    expect(rt.registryFailure).toBe('Agent manifest "club.tactical" is not valid: TOOL_PROTECTED');
  });

  it('(control) a registry that refuses a manifest is what the catalog would hit: register() throws, deriving does not', () => {
    const bad = RUNTIME_AGENT_MANIFESTS.map((m) => (m.binding?.legacyAgent === 'COMMS' ? { ...m, tools: [...m.tools, 'deleteData'] } : m));
    expect(() => registryOf(bad)).toThrow(AgentManifestError);
    expect(deriveRuntimeProfiles(() => registryOf(bad)).registryFailure).toMatch(/club\.comms.*TOOL_PROTECTED/);
  });
});

// ── 7b. enforcement and failing closed, through the module the worker imports
/** agent-jobs.ts, loaded fresh against a catalog whose registry is the one given (or throws). */
function runtimeWith(registry: () => AgentRegistry) {
  const errors: Row[] = [];
  let mod: typeof import('../src/platform/intelligence/agent-jobs') | undefined;
  jest.isolateModules(() => {
    jest.doMock('../src/config/database', () => ({ prisma: {}, basePrisma: {} }));
    jest.doMock('../src/utils/logger', () => ({ logger: { error: (msg: string, meta: Row) => errors.push({ msg, meta }), warn: () => undefined, info: () => undefined, debug: () => undefined } }));
    jest.doMock('../src/platform/agents/catalog', () => ({ ...jest.requireActual('../src/platform/agents/catalog'), runtimeAgentRegistry: registry }));
    mod = require('../src/platform/intelligence/agent-jobs');
  });
  return { mod: mod!, errors };
}

describe('jobs for an agent that may not run are refused', () => {
  it.each(['DRAFT', 'LAB', 'RETIRED'] as const)('every job of a %s agent is refused before the tool registry is asked, with the reason recorded', (lifecycle) => {
    const reg = registryOf(withLifecycle('MEDICAL', lifecycle));
    const { mod, errors } = runtimeWith(() => reg);
    for (const [kind, input] of [['FATIGUE_SCAN', {}], ['MEDICAL_RECOMMENDATION_RTP', {}], ['ANALYSIS', { requiresApproval: true, approvalKind: 'OTHER' }]] as const) {
      expect(mod.authorizeAgentJob(job('MEDICAL', kind, input))).toMatchObject({
        allowed: false, requiresApproval: false, registry: 'NOT_RUNNING',
        reason: `The agent club.medical is ${lifecycle} in the agent registry; only a RUNNING agent runs`,
        dataClass: 'RESTRICTED',
      });
    }
    expect(mod.agentIdentity('MEDICAL', 'club-1')).toMatchObject({ status: 'RETIRED', tools: [] });
    // The other nine are untouched: the same decisions as the runtime the worker uses.
    for (const a of RUNTIME_AGENTS.filter((x) => x !== 'MEDICAL')) {
      for (const kind of ['MATCH_REVIEW', 'MASS_MESSAGE_PARENTS', 'PAYOUT_BONUS', 'DATA_PURGE']) {
        expect([a, kind, mod.authorizeAgentJob(job(a, kind))]).toEqual([a, kind, authorizeAgentJob(job(a, kind))]);
      }
    }
    expect(errors).toEqual([]);
  });

  it('a job for an agent with no manifest is refused, and so is one for an agent the platform does not know', () => {
    const { mod } = runtimeWith(() => registryOf(RUNTIME_AGENT_MANIFESTS.filter((m) => m.binding?.legacyAgent !== 'COMMS')));
    expect(mod.authorizeAgentJob(job('COMMS', 'WEEKLY_DIGEST'))).toMatchObject({ allowed: false, registry: 'NOT_REGISTERED', reason: 'The agent COMMS has no manifest in the agent registry', dataClass: 'RESTRICTED' });
    expect(authorizeAgentJob(job('NOT_AN_AGENT'))).toMatchObject({ allowed: false, registry: 'NOT_REGISTERED', reason: 'The agent NOT_AN_AGENT has no manifest in the agent registry', dataClass: 'RESTRICTED' });
  });

  it('a job with no club is still refused for that first, whatever the agent', () => {
    const { mod } = runtimeWith(() => registryOf(withLifecycle('TACTICAL', 'RETIRED')));
    expect(mod.authorizeAgentJob({ ...job('TACTICAL'), clubId: '' })).toEqual(expect.objectContaining({ allowed: false, reason: 'An agent job must belong to a club' }));
    expect(mod.authorizeAgentJob({ ...job('TACTICAL'), clubId: '' }).registry).toBeUndefined();
  });

  it('a registry that does not validate refuses every job of every agent, loads without throwing and logs once', () => {
    const { mod, errors } = runtimeWith(() => { throw new AgentManifestError('club.comms', [{ code: 'TOOL_PROTECTED', message: 'protected' }]); });
    expect(mod.AGENT_REGISTRY_FAILURE).toBe('Agent manifest "club.comms" is not valid: TOOL_PROTECTED');
    expect(mod.AGENT_PROFILES).toEqual({});
    for (const a of RUNTIME_AGENTS) {
      for (const kind of ['MATCH_REVIEW', 'WEEKLY_DIGEST', 'MASS_MESSAGE_PARENTS', 'DATA_PURGE']) {
        expect(mod.authorizeAgentJob(job(a, kind))).toMatchObject({ allowed: false, requiresApproval: false, registry: 'REGISTRY_INVALID', reason: 'The agent registry did not validate, so no agent runs', dataClass: 'RESTRICTED' });
      }
      expect(mod.agentIdentity(a, 'club-1')).toMatchObject({ status: 'RETIRED', tools: [] });
    }
    expect(errors).toEqual([{ msg: '[agents] the agent registry did not validate; every agent job will be refused', meta: { error: 'Agent manifest "club.comms" is not valid: TOOL_PROTECTED' } }]);
  });

  it('(control) the same loader with the platform registry runs every agent as before', () => {
    const { mod, errors } = runtimeWith(runtimeAgentRegistry);
    expect(mod.AGENT_PROFILES).toEqual(AGENT_PROFILES);
    expect(mod.authorizeAgentJob(job('COMMS', 'WEEKLY_DIGEST'))).toMatchObject({ allowed: true });
    expect(mod.authorizeAgentJob(job('COMMS', 'WEEKLY_DIGEST')).registry).toBeUndefined();
    expect(errors).toEqual([]);
  });
});

// ── 7c. structure ───────────────────────────────────────────────────────────
describe('structure', () => {
  /** The files a file imports by relative path, resolved under a root. */
  const importsOf = (root: string, file: string): string[] => {
    const src = fs.readFileSync(path.join(root, file), 'utf8');
    const specs = [...src.matchAll(/(?:from|require\()\s*'(\.{1,2}\/[^']+)'/g)].map((m) => m[1]);
    return specs.map((spec) => {
      const base = path.join(path.dirname(file), spec);
      return [`${base}.ts`, path.join(base, 'index.ts')].find((c) => fs.existsSync(path.join(root, c))) ?? null;
    }).filter((p): p is string => p !== null);
  };
  /** Every file reachable from the given ones. */
  const closure = (start: string[], root = ROOT): Set<string> => {
    const seen = new Set<string>();
    const stack = [...start];
    while (stack.length) {
      const f = stack.pop()!;
      if (seen.has(f)) continue;
      seen.add(f);
      stack.push(...importsOf(root, f));
    }
    return seen;
  };
  /** Whether a file is reachable again from what it imports: an import cycle through it. */
  const cyclesThrough = (file: string, root = ROOT) => closure(importsOf(root, file), root).has(file);
  const RUNTIME = 'src/platform/intelligence/agent-jobs.ts';

  it('no import cycle runs through the runtime: nothing it imports leads back to it', () => {
    const direct = importsOf(ROOT, RUNTIME);
    expect(direct).toEqual(expect.arrayContaining(['src/platform/agents/catalog.ts', 'src/platform/agents/registry.ts']));
    expect(closure(direct).size).toBeGreaterThan(5);
    expect(cyclesThrough(RUNTIME)).toBe(false);
  });

  it('the registry, its manifests and the catalog import nothing that runs an agent', () => {
    const reachable = [...closure(['src/platform/agents/catalog.ts'])];
    expect(reachable.filter((f) => f === RUNTIME || f.startsWith('src/workers/') || /gateway|provider|config\/database/.test(f))).toEqual([]);
  });

  it('(control) the walk follows imports into the runtime, and finds a cycle where one exists', () => {
    expect(closure(['src/platform/agents/operations-room.service.ts']).has(RUNTIME)).toBe(true);
    const dir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'fam-cycle-'));
    try {
      fs.mkdirSync(path.join(dir, 'a'));
      fs.writeFileSync(path.join(dir, 'a', 'jobs.ts'), "import { reg } from '../b/catalog';\nexport const x = reg;\n");
      fs.mkdirSync(path.join(dir, 'b'));
      fs.writeFileSync(path.join(dir, 'b', 'catalog.ts'), "import { x } from '../a/jobs';\nexport const reg = 1; void x;\n");
      expect(cyclesThrough('a/jobs.ts', dir)).toBe(true);
      fs.writeFileSync(path.join(dir, 'b', 'catalog.ts'), 'export const reg = 1;\n');
      expect(cyclesThrough('a/jobs.ts', dir)).toBe(false);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

// ── 6b. The Design Studio's six, beside the recorded ten ─────────────────────
describe('the Design Studio\'s agents: registered beside the ten, read and report only', () => {
  it('are six RUNNING manifests in the DESIGN domain, bound to their runtime agents, outside the registry the LAB evidence is bound to', () => {
    expect(DESIGN_AGENT_MANIFESTS.map((m) => m.binding?.legacyAgent)).toEqual(['DESIGN_INTELLIGENCE', 'DESIGN_BRAND', 'DESIGN_QUALITY', 'DESIGN_MATERIALS', 'DESIGN_PRICING', 'DESIGN_ANALYTICS']);
    for (const m of DESIGN_AGENT_MANIFESTS) expect([m.id, m.domain, m.lifecycle, m.scope, m.supervisor, m.tools, m.outputs]).toEqual([m.id, 'DESIGN', 'RUNNING', 'CLUB', 'CLUB_ADMIN', ['getClub', 'createReport'], []]);
    expect(platformAgentRegistry().size).toBe(PLATFORM_AGENT_MANIFESTS.length);
    expect(runtimeAgentRegistry().size).toBe(PLATFORM_AGENT_MANIFESTS.length + DESIGN_AGENT_MANIFESTS.length);
    for (const m of DESIGN_AGENT_MANIFESTS) expect(platformAgentRegistry().get(m.id)).toBeFalsy();
  });

  it('may analyse and never act: every action a job could ask for is refused, whatever its approval', () => {
    for (const m of DESIGN_AGENT_MANIFESTS) {
      const agent = m.binding!.legacyAgent;
      expect([agent, AGENT_PROFILES[agent]]).toEqual([agent, { tools: ['getClub', 'createReport'], dataClass: 'INTERNAL' }]);
      expect(authorizeAgentJob(job(agent, 'DESIGN.QUALITY', { projectId: 'p' })).allowed).toBe(true);
      for (const kind of ['PAYMENT_CAPTURE', 'MASS_MESSAGE_PARENTS', 'DELETE_ALL', 'APPROVE_TRANSFER_X']) {
        const d = authorizeAgentJob(job(agent, kind));
        expect([agent, kind, d.allowed]).toEqual([agent, kind, false]);
      }
    }
  });
});
