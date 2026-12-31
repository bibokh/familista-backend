// What the Owner sees of the office: its organisation everywhere, its work in the Lab only
// ─────────────────────────────────────────────────────────────────────────────
// officeOverview() is read in every environment. Outside the Lab it is the
// organisation, the agents' profiles, the loop and what each capability is
// (implemented, Lab-only, simulated, planned, unavailable), and it does not touch
// the FLEAO L2 tables at all: work is null there, which the room shows as "runs
// in the Lab only", not as an empty office. In the Lab it adds the recorded work:
// the last objectives, the decisions waiting for the Owner, what each agent did
// and what it cost, all read on a named system path from the L2 records.
//
// officeObjective() is one objective in full, Lab only: every task, its inputs and
// its deliverable, the collaboration as the chain of events, the decision, and
// whether the chain still verifies against its hashes.

import type { PrismaClient } from '@prisma/client';
import { currentEnvironment, isLab } from '../environment';
import { verifyChainFrom } from '../agents/trace-chain';
import { runtimeAgentRegistry } from '../agents/catalog';
import { readStopNow, verdictFor } from '../intelligence/emergency-stop';
import { LOOP_RUN_GENESIS, loadLoopRun, type StoredLoopRun } from '../loop-runs/run-store';
import { runAsSystem } from '../../security/db-context';
import { inContextTransaction } from '../../security/rls-client';
import { NotFoundError } from '../../utils/errors';
import { SYSTEM_MODULES } from '../system-modules';
import { OFFICE_CAPABILITIES, OFFICE_CONTRACT, OFFICE_DEPARTMENTS, OFFICE_OPEN_RISKS, officeAgentRegistry } from './organisation';
import { isDevelopment } from './development';
import { FOLLOW_UPS_PER_HANDOFF, handoffRefusal } from './handoff';
import { approvedBrief, detailOf, engineeringIn, FOLLOW_UP_EVENT, handoffsOf, objectiveIn } from './handoff-store';
import { OBJECTIVE_KINDS, OFFICE_LOOP_ID, officeLoop, readsFor, type OfficeStepId } from './loop';
import { assertOfficeLab } from './runner';
import { ENGINEERING_TEAM, roleOf, roleOfAgent, standingOf } from './team';
import { readRecordedWork, type RecordedWork } from './work-store';

/** How many of the latest objectives the overview reads; its figures say they are over these. */
export const OFFICE_WINDOW = 50;

const parse = (s: string | null): unknown => {
  if (!s) return null;
  try { return JSON.parse(s); } catch { return null; }
};
const departmentOf = (agentId: string | null): string | null => OFFICE_DEPARTMENTS.find((d) => d.agentId === agentId)?.id ?? (agentId ? roleOfAgent(agentId)?.department : null) ?? null;

function profiles() {
  const registry = officeAgentRegistry();
  return registry.list().map((a) => ({
    id: a.id, version: a.version, title: a.title, purpose: a.purpose, department: departmentOf(a.id),
    lifecycle: a.lifecycle, autonomy: a.autonomyCeiling, tools: [...a.tools], reads: [...a.data.reads], writes: [...a.data.writes],
    supervisor: a.supervisor, identity: `lab:${a.id}@${a.version}`,
  }));
}

function organisation() {
  const club = runtimeAgentRegistry();
  return OFFICE_DEPARTMENTS.map((d) => ({
    id: d.id, title: d.title, mandate: d.mandate, reportsTo: d.reportsTo, status: d.status, agentId: d.agentId,
    relatedClubAgents: d.relatedClubAgents.map((id) => {
      const a = club.get(id);
      return { id, title: a?.title ?? null, lifecycle: a?.lifecycle ?? null };
    }),
    relatedModules: d.relatedModules.map((key) => {
      const m = SYSTEM_MODULES.find((x) => x.key === key);
      return { key, label: m?.label ?? null, readiness: m?.readiness ?? null };
    }),
  }));
}

/** The nine engineering roles, each with its limits and what the records shown beside it prove (team.ts). */
function engineering(recorded: RecordedWork) {
  return ENGINEERING_TEAM.map((r) => {
    const s = standingOf(r, recorded.records);
    return { role: r.role, title: r.title, agentId: r.agentId, department: r.department, definition: r.definition, writes: [...r.writes], carries: [...r.carries],
      verifiedBy: roleOf(r.verifiedBy).title, status: s.status, evidence: s.evidence };
  });
}

function loopView() {
  const loop = officeLoop();
  return {
    id: loop.id, version: loop.version, digest: loop.digest, objective: loop.objective, budgets: loop.budgets, gates: loop.gates,
    steps: loop.order.map((id) => {
      const s = loop.steps.find((x) => x.id === id);
      const reads = OBJECTIVE_KINDS.flatMap((k) => readsFor(k, id as OfficeStepId)).filter((t, i, all) => all.indexOf(t) === i);
      return { id, agentId: s?.agent ?? null, department: departmentOf(s?.agent ?? null), tool: s?.tool ?? null,
        operation: s?.operation ?? null, dependsOn: [...(s?.dependsOn ?? [])], reads };
    }),
  };
}

/** Whether the emergency stop would let the office's steps run now: global and loop scopes, read as the runner reads them. */
async function stopView() {
  const state = await readStopNow();
  const executive = officeAgentRegistry().list()[0];
  const v = verdictFor(state, { agentId: `lab:${executive.id}@${executive.version}`, loopId: OFFICE_LOOP_ID }, 'DRAFT');
  return { stopped: v.stopped, reason: v.stopped ? (v.reason ?? null) : null, status: state.status, scope: `loop:${OFFICE_LOOP_ID}` };
}

interface Summary {
  runId: string; key: string; state: string; createdAt: string; endedAt: string | null;
  kind: string; title: string | null; priority: string | null; deadline: string | null; verdict: string | null; recommendation: string | null;
  /** For a hand-off: what its pull request amounted to at the last reading. */
  outcome: string | null;
  steps: number; ending: string | null; approval: { id: string; status: string; expiresAt: string; expired: boolean } | null;
}

async function work(db: PrismaClient) {
  return runAsSystem('office-read-work', () => inContextTransaction(db, async (tx) => {
    const [{ now }] = await tx.$queryRaw<Array<{ now: Date }>>`SELECT now() AS now`;
    const [total, runs] = await Promise.all([
      tx.loopRun.count({ where: { loopId: OFFICE_LOOP_ID } }),
      tx.loopRun.findMany({ where: { loopId: OFFICE_LOOP_ID }, orderBy: { createdAt: 'desc' }, take: OFFICE_WINDOW,
        select: { id: true, runKey: true, state: true, createdAt: true, endedAt: true, usage: true, endingCode: true } }),
    ]);
    const ids = runs.map((r) => r.id);
    const [events, approvals] = ids.length === 0 ? [[], []] : await Promise.all([
      tx.loopRunEvent.findMany({ where: { runId: { in: ids } }, orderBy: [{ runId: 'asc' }, { seq: 'asc' }],
        select: { runId: true, type: true, stepId: true, agentId: true, code: true, detail: true } }),
      tx.platformApprovalRequest.findMany({ where: { loopId: OFFICE_LOOP_ID, loopRunId: { in: ids } }, orderBy: { createdAt: 'desc' },
        select: { id: true, loopRunId: true, status: true, expiresAt: true, decidedAt: true, rejectedReason: true, dossier: true } }),
    ]);

    const perAgent = new Map<string, { completed: number; refused: number; ms: number }>();
    const objectives: Summary[] = runs.map((r) => {
      const mine = events.filter((e) => e.runId === r.id);
      const started = parse(mine.find((e) => e.type === 'run.started')?.detail ?? null) as { objective?: Record<string, unknown> } | null;
      const asked = parse(mine.find((e) => e.type === 'approval.requested')?.detail ?? null) as { verdict?: string; recommendation?: string } | null;
      for (const e of mine) {
        if (!e.agentId || (e.type !== 'step.completed' && e.type !== 'step.refused')) continue;
        const k = perAgent.get(e.agentId) ?? { completed: 0, refused: 0, ms: 0 };
        if (e.type === 'step.completed') { k.completed += 1; k.ms += Number((parse(e.detail) as { ms?: number } | null)?.ms ?? 0) || 0; } else k.refused += 1;
        perAgent.set(e.agentId, k);
      }
      const a = approvals.find((x) => x.loopRunId === r.id) ?? null;
      const o = started?.objective ?? {};
      return {
        runId: r.id, key: r.runKey, state: r.state, createdAt: r.createdAt.toISOString(), endedAt: r.endedAt?.toISOString() ?? null,
        kind: typeof o.kind === 'string' ? o.kind : 'GENERAL',
        title: typeof o.title === 'string' ? o.title : null, priority: typeof o.priority === 'string' ? o.priority : null,
        deadline: typeof o.deadline === 'string' ? o.deadline : null,
        verdict: asked?.verdict ?? null, recommendation: asked?.recommendation ?? null,
        outcome: mine.filter((e) => e.type === FOLLOW_UP_EVENT).pop()?.code ?? null,
        steps: mine.filter((e) => e.type === 'step.completed').length, ending: r.endingCode,
        approval: a ? { id: a.id, status: a.status, expiresAt: a.expiresAt.toISOString(), expired: a.status === 'PENDING' && a.expiresAt <= now } : null,
      };
    });
    const usage = runs.map((r) => (r.usage ?? {}) as Record<string, unknown>);
    const sum = (k: string) => usage.reduce((n, u) => n + (typeof u[k] === 'number' ? (u[k] as number) : 0), 0);
    return {
      now: now.toISOString(), total, window: runs.length,
      objectives,
      queue: objectives.filter((o) => o.approval?.status === 'PENDING').map((o) => ({ ...o })),
      states: objectives.reduce<Record<string, number>>((m, o) => { m[o.state] = (m[o.state] ?? 0) + 1; return m; }, {}),
      performance: officeAgentRegistry().list().filter((a) => officeLoop().steps.some((s) => s.agent === a.id)).map((a) => {
        const k = perAgent.get(a.id) ?? { completed: 0, refused: 0, ms: 0 };
        return { agentId: a.id, department: departmentOf(a.id), completed: k.completed, refused: k.refused,
          avgMs: k.completed ? Math.round((k.ms / k.completed) * 100) / 100 : null };
      }),
      cost: { tokens: sum('tokens'), eur: sum('eur'), wallClockMs: sum('wallClockMs'), steps: sum('attempts') },
    };
  }));
}

/** The office, for the Owner. Outside the Lab, `work` is null and no L2 record is read. */
export async function officeOverview(db: PrismaClient) {
  const lab = isLab();
  const loop = officeLoop();
  const recorded = readRecordedWork();
  return {
    contract: OFFICE_CONTRACT, environment: currentEnvironment(), lab,
    preCompany: true,
    agentsDigest: officeAgentRegistry().digest(), loopDigest: loop.digest,
    capabilities: OFFICE_CAPABILITIES.map((c) => ({ ...c })),
    risks: OFFICE_OPEN_RISKS.map((r) => ({ ...r })),
    departments: organisation(),
    agents: profiles(),
    loop: loopView(),
    stop: await stopView(),
    work: lab ? await work(db) : null,
    engineering: engineering(recorded),
    recorded,
  };
}

/**
 * What an objective has to do with a hand-off. For one that wrote a brief: whether the brief may be handed off now, or
 * why not, and the hand-offs already made. For a hand-off: the text for the session and every follow-up recorded.
 */
async function handoffView(db: PrismaClient, run: StoredLoopRun) {
  const objective = objectiveIn(run.events);
  if (!objective) return null;
  if (isDevelopment(objective)) {
    const source = await approvedBrief(db, run.runId);
    const runs = await handoffsOf(db, run.runId);
    return { role: 'SOURCE' as const, refused: source ? handoffRefusal(source, runs) : 'NOT_A_BRIEF' as const, runs };
  }
  const handoff = engineeringIn(run.events)?.output.handoff ?? null;
  if (objective.kind !== 'IMPLEMENTATION') return null;
  return {
    role: 'HANDOFF' as const, handoff, limit: FOLLOW_UPS_PER_HANDOFF, reads: run.events.filter((e) => e.code === 'readImplementation').length,
    followUps: run.events.filter((e) => e.type === FOLLOW_UP_EVENT).map((e) => ({ seq: e.seq, ...(detailOf(e).followUp as Record<string, unknown>) })),
  };
}

/** One objective in full. Lab only. */
export async function officeObjective(db: PrismaClient, runId: string) {
  assertOfficeLab();
  return runAsSystem('office-read-objective', async () => {
    const run = await loadLoopRun(db, runId);
    if (!run || run.loop.id !== OFFICE_LOOP_ID) throw new NotFoundError('Office objective');
    const extra = await inContextTransaction(db, async (tx) => Promise.all([
      tx.loopRunEvent.findMany({ where: { runId }, orderBy: { seq: 'asc' }, select: { seq: true, at: true } }),
      tx.platformApprovalRequest.findFirst({ where: { loopRunId: runId, loopId: OFFICE_LOOP_ID }, orderBy: { createdAt: 'desc' },
        select: { id: true, status: true, requesterId: true, decidedAt: true, rejectedReason: true, expiresAt: true, createdAt: true, dossier: true } }),
      tx.loopRun.findUnique({ where: { id: runId }, select: { createdAt: true, endedAt: true } }),
      tx.$queryRaw<Array<{ now: Date }>>`SELECT now() AS now`,
    ]));
    const [times, approval, row, [{ now }]] = extra;
    const at = new Map(times.map((t) => [t.seq, t.at.toISOString()]));
    const chain = verifyChainFrom(run.events, LOOP_RUN_GENESIS);
    const started = parse(run.events.find((e) => e.type === 'run.started')?.detail ?? null) as { objective?: unknown; facts?: unknown } | null;
    const loop = officeLoop();
    const tasks = loop.order.map((id) => {
      const step = loop.steps.find((s) => s.id === id);
      const e = run.events.find((x) => x.taskId === id && (x.type === 'step.completed' || x.type === 'step.refused'));
      const d = parse(e?.detail ?? null) as { output?: unknown; ms?: number; inputs?: string[]; reason?: string } | null;
      const waiting = id === 'report' && run.pending?.stepId === 'report';
      // What the agent read for this task, as recorded: each reading's tool, source, digest and figures.
      const readings = run.events.filter((x) => x.taskId === id && x.type === 'tool.read').map((x) => {
        const r = parse(x.detail) as { tool?: string; source?: string; available?: boolean; reason?: string | null; digest?: string; value?: unknown; input?: unknown; ms?: number } | null;
        return { seq: x.seq, at: at.get(x.seq) ?? null, tool: r?.tool ?? x.code ?? null, source: r?.source ?? null, available: r?.available === true,
          reason: r?.reason ?? null, digest: r?.digest ?? null, value: r?.value ?? null, input: r?.input ?? null, ms: typeof r?.ms === 'number' ? r.ms : null };
      });
      return {
        id, agentId: step?.agent ?? null, department: departmentOf(step?.agent ?? null), operation: step?.operation ?? null,
        dependsOn: [...(step?.dependsOn ?? [])],
        status: !e ? 'NOT_RUN' : e.type === 'step.refused' ? (e.code ?? 'REFUSED') : waiting ? 'AWAITING_DECISION' : 'COMPLETED',
        output: d?.output ?? null, ms: typeof d?.ms === 'number' ? d.ms : null, reason: d?.reason ?? null,
        seq: e?.seq ?? null, at: e ? at.get(e.seq) ?? null : null, readings,
      };
    });
    return {
      runId: run.runId, key: run.key, state: run.state, ending: run.ending,
      createdAt: row?.createdAt.toISOString() ?? null, endedAt: row?.endedAt?.toISOString() ?? null,
      loop: run.loop, context: run.context, usage: run.usage,
      objective: started?.objective ?? null, facts: started?.facts ?? null,
      tasks,
      handoff: await handoffView(db, run),
      timeline: run.events.map((e) => ({ seq: e.seq, type: e.type, taskId: e.taskId, agentId: e.agentId,
        department: departmentOf(e.agentId), code: e.code, at: at.get(e.seq) ?? null, hash: e.hash })),
      chain: { ok: chain.ok, brokenAt: chain.brokenAt, events: run.events.length },
      approval: approval ? {
        id: approval.id, status: approval.status, requesterId: approval.requesterId, createdAt: approval.createdAt.toISOString(),
        expiresAt: approval.expiresAt.toISOString(), decidedAt: approval.decidedAt?.toISOString() ?? null,
        rejectedReason: approval.rejectedReason, dossier: approval.dossier, expired: approval.status === 'PENDING' && approval.expiresAt <= now,
      } : null,
    };
  });
}
