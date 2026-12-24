// The office's tools: what its agents read of the platform, and nothing else
// ─────────────────────────────────────────────────────────────────────────────
// Thirteen read-only tools from the one tool registry (intelligence/agents.ts), each
// held by the office agent whose work needs it (organisation.ts) and called only
// through the runner, after the emergency stop and authorizeTool allow it. Each
// reader reads something the platform already keeps, through the code that
// already keeps it:
//
//   readModuleCatalogue   SYSTEM_MODULES (platform/system-modules)
//   readCommercialPlans   the active CommercialPlan rows
//   readSecurityPosture   the security manifest CI generates (cyber-defense posture-source)
//   readAgentRuntime      the agent runtime's 24-hour totals (intelligence/agent-runtime)
//   readLoopRuns          platform loop runs of the last 7 days and the decisions waiting
//   readGitHubWork        open pull requests, the files they change, open issues    } delivery.ts, through
//   readCiResults         main's check runs; a failed job's step and its log, classified } egress.ts: anonymous
//   readDeployment        the deploy workflow's last run, production's public health   } GETs to fixed places
//   readWorkItem          one issue or pull request the Owner names (Office M4)          }
//   readCodebaseMap       the Lab's own checkout: files, code owners, tests, gates (codebase.ts, no network)
//   readDispatchResult    the check run the Owner started by hand for a prepared request (Office M4b-1, delivery.ts)
//   readApprovedBrief     one office objective's brief with the Owner's decision on it (Office M5-1, handoff-store.ts)
//   readImplementation    the pull request that carries one hand-off of such a brief (Office M5-1, delivery.ts)
//
// The development tools take an input (ReadInput): the number the Owner named, a
// commit, the paths and CI steps an earlier reading produced, or the prepared
// request a result is read for. The input is part of
// the reading's record and of its digest; a read without one digests as before.
//
// Totals, catalogue entries and control ids only: never a club's rows, a person,
// a job's input or output, an error message or a secret. A reader that cannot read
// says so (available: false, with a fixed reason) rather than answering zero, and
// the result is digested, so a deliverable can cite the exact reading it used and
// Quality Assurance can trace it back to the recorded event.

import type { PrismaClient } from '@prisma/client';
import { digestOf } from '../agents/trace-chain';
import { tool } from '../intelligence/agents';
import { agentRuntimeView } from '../intelligence/agent-runtime';
import { postureEvidence } from '../../cyber-defense/control-plane/posture-source';
import { runAsSystem } from '../../security/db-context';
import { inContextTransaction } from '../../security/rls-client';
import { SYSTEM_MODULES } from '../system-modules';
import {
  CiReading, DeploymentReading, DispatchReading, GitHubWorkReading, ImplementationReading, readCiResults, readDeployment, readDispatchResult,
  readGitHubWork, readImplementation, readWorkItem, SourceGap, WorkItemReading,
} from './delivery';
import { CodebaseMapReading, readCodebaseMap } from './codebase';
import { checkedHandoffRef, type ApprovedBriefReading, type HandoffRef } from './handoff';
import { approvedBrief } from './handoff-store';
import { checkedRequest, type ReproduceRequest } from './reproduce';
import type { EgressGap } from './egress';

export const OFFICE_READ_TOOLS = [
  'readModuleCatalogue', 'readCommercialPlans', 'readSecurityPosture', 'readAgentRuntime', 'readLoopRuns',
  'readGitHubWork', 'readCiResults', 'readDeployment', 'readWorkItem', 'readCodebaseMap', 'readDispatchResult',
  'readApprovedBrief', 'readImplementation',
] as const;
export type OfficeReadTool = typeof OFFICE_READ_TOOLS[number];
export const isOfficeReadTool = (key: string): key is OfficeReadTool => (OFFICE_READ_TOOLS as readonly string[]).includes(key);

/** The window readLoopRuns covers, in days. */
export const LOOP_RUNS_WINDOW_DAYS = 7;
/** At most this many control ids leave readSecurityPosture: the ones that are not PRESENT, ABSENT first. */
export const POSTURE_GAPS_LIMIT = 20;

export interface ModuleRow { key: string; label: string; group: string; readiness: string; backing: string }
export interface PlanRow { key: string; audience: string; name: string; features: string[]; priced: boolean }
export interface PostureReading {
  generatedAt: string;
  controls: { total: number; present: number; partial: number; absent: number };
  gaps: Array<{ id: string; status: 'PARTIAL' | 'ABSENT' }>;
  tenancy: { idParameters: number; guarded: number; exempt: number; unguarded: number };
  handlers: number;
  publicHandlers: number;
}
export interface RuntimeReading {
  windowHours: number;
  killSwitch: boolean;
  queue: { state: string; pending: number; running: number; stalled: number } | null;
  totals: { queued: number; succeeded: number; failed: number; cancelled: number; inFlight: number; approvalsPending: number } | null;
  failures: Record<string, number> | null;
}
export interface LoopRunsReading {
  windowDays: number;
  runs: number;
  byState: Record<string, number>;
  /** Runs in the window that ended STOPPED, REFUSED, FAILED or BUDGET_EXHAUSTED. */
  endedBadly: number;
  /** Platform decisions waiting for the Owner and not yet expired. */
  pendingDecisions: number;
  /** Platform decisions still PENDING after their expiry. */
  expiredUndecided: number;
  oldestPendingDays: number | null;
}

export interface ReadingValues {
  readModuleCatalogue: ModuleRow[];
  readCommercialPlans: PlanRow[];
  readSecurityPosture: PostureReading;
  readAgentRuntime: RuntimeReading;
  readLoopRuns: LoopRunsReading;
  readGitHubWork: GitHubWorkReading;
  readCiResults: CiReading;
  readDeployment: DeploymentReading;
  readWorkItem: WorkItemReading;
  readCodebaseMap: CodebaseMapReading;
  readDispatchResult: DispatchReading;
  readApprovedBrief: ApprovedBriefReading;
  readImplementation: ImplementationReading;
}

/** What a development tool is asked: the subject the Owner named, a commit, what earlier readings produced, a prepared run, an approved objective, or a hand-off. */
export interface ReadInput { subject?: number; commit?: string; paths?: string[]; steps?: string[]; dispatch?: ReproduceRequest; source?: string; handoff?: HandoffRef }

/** Why a reading is missing: fixed codes, never an error's text. The delivery tools add the egress codes. */
export type ReadingGap = 'NOT_GENERATED' | 'UNREADABLE' | EgressGap;

export interface ToolReading<K extends OfficeReadTool = OfficeReadTool> {
  tool: K;
  /** What was read, named the same way every time. */
  source: string;
  available: boolean;
  reason: ReadingGap | null;
  value: ReadingValues[K] | null;
  /** digestOf({ tool, source, available, value }), with the input when there is one: what a deliverable cites. */
  digest: string;
  /** What the tool was asked, when it takes an input. */
  input?: ReadInput | null;
}

export const TOOL_SOURCE: Record<OfficeReadTool, string> = Object.freeze({
  readModuleCatalogue: 'platform/system-modules',
  readCommercialPlans: 'database:CommercialPlan(active)',
  readSecurityPosture: 'cyber-defense/generated/security-manifest.json',
  readAgentRuntime: 'database:AIAgentJob+AIApprovalRequest(24h)',
  readLoopRuns: `database:LoopRun+PlatformApprovalRequest(${LOOP_RUNS_WINDOW_DAYS}d)`,
  readGitHubWork: 'github:bibokh/familista-backend(open pulls+files, open issues)',
  readCiResults: 'github:bibokh/familista-backend(main check-runs, failed jobs)',
  readDeployment: 'github:deploy.yml(main)+familista-backend.onrender.com/api/health',
  readWorkItem: 'github:bibokh/familista-backend(one issue or pull request)',
  readCodebaseMap: 'lab-checkout(files, CODEOWNERS, tests, package.json, ci.yml)',
  readDispatchResult: 'github:office-reproduce.yml(main, started by hand)',
  readApprovedBrief: 'database:LoopRun+PlatformApprovalRequest(one office objective)',
  readImplementation: 'github:bibokh/familista-backend(one hand-off\'s pull request, files, reviews, main\'s rules)',
});

const BAD_ENDS = new Set(['STOPPED', 'REFUSED', 'FAILED', 'BUDGET_EXHAUSTED']);

/** A reading as the record keeps it: what was read, whether it could be, and its digest. */
export function readingOf<K extends OfficeReadTool>(key: K, value: ReadingValues[K] | null, reason: ReadingGap | null = null, input: ReadInput | null = null): ToolReading<K> {
  const available = value !== null;
  const source = TOOL_SOURCE[key];
  const digest = digestOf(input ? { tool: key, source, available, value, input } : { tool: key, source, available, value });
  return { tool: key, source, available, reason: available ? null : (reason ?? 'UNREADABLE'), value, digest, ...(input ? { input } : {}) };
}

/** The input a development tool is given, checked: a positive number, a 40-hex commit, bounded lists of strings. */
export function checkedInput(input: ReadInput | null | undefined): ReadInput | null {
  if (!input) return null;
  const out: ReadInput = {};
  if (input.subject !== undefined) {
    if (!Number.isSafeInteger(input.subject) || input.subject < 1 || input.subject > 9_999_999) throw new Error('The subject is not an issue or pull request number');
    out.subject = input.subject;
  }
  if (input.commit !== undefined) {
    if (!/^[0-9a-f]{40}$/.test(input.commit)) throw new Error('The commit is not a full commit id');
    out.commit = input.commit;
  }
  const strings = (v: unknown, max: number): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').map((x) => x.slice(0, 200)).slice(0, max) : []);
  if (input.paths !== undefined) out.paths = strings(input.paths, 40);
  if (input.steps !== undefined) out.steps = strings(input.steps, 6);
  if (input.dispatch !== undefined) {
    const request = checkedRequest(input.dispatch);
    if (!request) throw new Error('The prepared run is not one the workflow would take');
    out.dispatch = request;
  }
  if (input.source !== undefined) {
    if (!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(input.source)) throw new Error('The source is not an objective id');
    out.source = input.source;
  }
  if (input.handoff !== undefined) {
    const ref = checkedHandoffRef(input.handoff);
    if (!ref) throw new Error('The hand-off is not one the office wrote');
    out.handoff = ref;
  }
  return Object.keys(out).length ? out : null;
}

async function modules(): Promise<ModuleRow[]> {
  return SYSTEM_MODULES.map((m) => ({ key: m.key, label: m.label, group: m.group, readiness: m.readiness, backing: m.backing }));
}

async function plans(db: PrismaClient): Promise<PlanRow[]> {
  return runAsSystem('office-tool-commercial-plans', async () => {
    const rows = await db.commercialPlan.findMany({
      where: { active: true }, orderBy: [{ audience: 'asc' }, { sortOrder: 'asc' }, { name: 'asc' }], take: 200,
      select: { key: true, audience: true, name: true, features: true, priceMinor: true },
    });
    return rows.map((p) => ({ key: p.key, audience: String(p.audience), name: p.name, features: [...p.features], priced: (p.priceMinor ?? 0) > 0 }));
  });
}

function posture(): PostureReading | ReadingGap {
  const loaded = postureEvidence();
  if (loaded.state !== 'READY') return 'NOT_GENERATED';
  const p = loaded.value;
  const count = (s: string) => p.controls.filter((c) => c.status === s).length;
  const gaps = p.controls
    .filter((c) => c.status !== 'PRESENT')
    .sort((a, b) => (a.status === b.status ? (a.id < b.id ? -1 : 1) : a.status === 'ABSENT' ? -1 : 1))
    .slice(0, POSTURE_GAPS_LIMIT)
    .map((c) => ({ id: c.id, status: c.status as 'PARTIAL' | 'ABSENT' }));
  return {
    generatedAt: p.generatedAt,
    controls: { total: p.controls.length, present: count('PRESENT'), partial: count('PARTIAL'), absent: count('ABSENT') },
    gaps,
    tenancy: { ...p.api.tenancy },
    handlers: p.api.handlers, publicHandlers: p.api.publicHandlers,
  };
}

async function runtime(): Promise<RuntimeReading | ReadingGap> {
  const v = await runAsSystem('office-tool-agent-runtime', () => agentRuntimeView());
  if (v.unavailable || !v.totals || !v.queue) return 'UNREADABLE';
  const { queued, succeeded, failed, cancelled, inFlight, approvalsPending, failures } = v.totals;
  return {
    windowHours: v.windowHours, killSwitch: v.killSwitch.engaged,
    queue: { state: v.queue.state, pending: v.queue.pending, running: v.queue.running, stalled: v.queue.stalled },
    totals: { queued, succeeded, failed, cancelled, inFlight, approvalsPending },
    failures: { ...failures },
  };
}

async function loopRuns(db: PrismaClient): Promise<LoopRunsReading> {
  return runAsSystem('office-tool-loop-runs', () => inContextTransaction(db, async (tx) => {
    const [{ now }] = await tx.$queryRaw<Array<{ now: Date }>>`SELECT now() AS now`;
    const since = new Date(now.getTime() - LOOP_RUNS_WINDOW_DAYS * 86_400_000);
    const [states, pending, expired, oldest] = await Promise.all([
      tx.loopRun.groupBy({ by: ['state'], where: { scope: 'PLATFORM', createdAt: { gte: since } }, _count: { _all: true } }),
      tx.platformApprovalRequest.count({ where: { status: 'PENDING', expiresAt: { gt: now } } }),
      tx.platformApprovalRequest.count({ where: { status: 'PENDING', expiresAt: { lte: now } } }),
      tx.platformApprovalRequest.findFirst({ where: { status: 'PENDING', expiresAt: { gt: now } }, orderBy: { createdAt: 'asc' }, select: { createdAt: true } }),
    ]);
    const byState: Record<string, number> = {};
    for (const s of states) byState[String(s.state)] = s._count._all;
    const runs = Object.values(byState).reduce((n, c) => n + c, 0);
    return {
      windowDays: LOOP_RUNS_WINDOW_DAYS, runs, byState,
      endedBadly: Object.entries(byState).filter(([s]) => BAD_ENDS.has(s)).reduce((n, [, c]) => n + c, 0),
      pendingDecisions: pending, expiredUndecided: expired,
      oldestPendingDays: oldest ? Math.floor((now.getTime() - oldest.createdAt.getTime()) / 86_400_000) : null,
    };
  }));
}

/**
 * One read. Only the office read tools, and only while the registry still declares each READ: a key that is
 * not one of them is an error here, whatever authorised it. A reader that fails is recorded as unavailable.
 */
export async function readTool(db: PrismaClient, key: string, rawInput: ReadInput | null = null): Promise<ToolReading> {
  if (!isOfficeReadTool(key) || tool(key)?.effect !== 'READ') throw new Error(`"${key}" is not an office read tool`);
  const input = checkedInput(rawInput);
  try {
    switch (key) {
      case 'readModuleCatalogue': return readingOf(key, await modules());
      case 'readCommercialPlans': return readingOf(key, await plans(db));
      case 'readSecurityPosture': { const p = posture(); return typeof p === 'string' ? readingOf(key, null, p) : readingOf(key, p); }
      case 'readAgentRuntime': { const r = await runtime(); return typeof r === 'string' ? readingOf(key, null, r) : readingOf(key, r); }
      case 'readLoopRuns': return readingOf(key, await loopRuns(db));
      case 'readGitHubWork': return readingOf(key, await readGitHubWork());
      case 'readCiResults': return readingOf(key, await readCiResults(undefined, input?.commit ? { commit: input.commit } : {}), null, input);
      case 'readDeployment': return readingOf(key, await readDeployment());
      case 'readWorkItem': {
        if (!input?.subject) return readingOf(key, null, 'MALFORMED', input);
        return readingOf(key, await readWorkItem(input.subject), null, input);
      }
      case 'readCodebaseMap': return readingOf(key, readCodebaseMap(input?.paths ?? [], { steps: input?.steps ?? [] }), null, input);
      case 'readDispatchResult': {
        if (!input?.dispatch) return readingOf(key, null, 'MALFORMED', input);
        return readingOf(key, await readDispatchResult(input.dispatch), null, input);
      }
      case 'readApprovedBrief': {
        const source = input?.source;
        if (!source) return readingOf(key, null, 'MALFORMED', input);
        return readingOf(key, await runAsSystem('office-tool-approved-brief', () => approvedBrief(db, source)), null, input);
      }
      case 'readImplementation': {
        if (!input?.handoff) return readingOf(key, null, 'MALFORMED', input);
        return readingOf(key, await readImplementation(input.handoff), null, input);
      }
      default: throw new Error(`No reader for "${String(key)}"`);
    }
  } catch (e) {
    return readingOf(key, null, e instanceof SourceGap ? e.gap : 'UNREADABLE', input);
  }
}
