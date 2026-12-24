// What each office agent does: deterministic rules, written down
// ─────────────────────────────────────────────────────────────────────────────
// Each operation is a pure function of the Owner's objective, what the steps
// before it produced and the platform facts: the date the runner read at the
// start, and what each agent's read-only tools returned (tools.ts), recorded as
// events before the step ran. Nothing here reads a clock, calls a model or
// touches a database, so the same objective and facts give the same results.
// A deliverable cites each reading it used by its event and digest; Quality
// Assurance traces every citation back to the recorded reading.
//
// Results are structured — codes and parameters, never prose — so the office
// draws them in the Owner's language; the only free text is what the Owner typed.
// Every deliverable carries its evidence and its limits, which Quality Assurance
// checks before the Owner sees anything. These are rules, not judgement: the
// office says so wherever it shows them (capability "agent-work", SIMULATED).

import type { ObjectiveKind, OfficeStepId } from './loop';
import type { CiReading, DeploymentReading, GitHubWorkReading, WorkItemReading } from './delivery';
import type { CodebaseMapReading } from './codebase';
import { developmentChecks, developmentEngineering, isDevelopment, subjectFindings, type DevelopmentBrief } from './development';
import { handoffChecks, handoffEngineering, handoffFindings, isHandoff, type ApprovedBriefReading, type Handoff } from './handoff';
import type { LoopRunsReading, ModuleRow, OfficeReadTool, PlanRow, PostureReading, RuntimeReading, ToolReading } from './tools';

export type Priority = 'LOW' | 'NORMAL' | 'HIGH' | 'CRITICAL';

export interface Objective {
  title: string;
  description: string;
  priority: Priority;
  /** YYYY-MM-DD */
  deadline: string;
  successCriteria: string[];
  constraints: string[];
  /** Absent on objectives recorded before milestone 2: those read as GENERAL. */
  kind?: ObjectiveKind;
  /** The issue or pull request a development task is about (Office M4). */
  subject?: number;
  /** The approved objective whose brief a hand-off gives out (Office M5-1). */
  source?: string;
}

/** One recorded reading, as a deliverable cites it. */
export interface Citation { tool: OfficeReadTool; seq: number; digest: string; available: boolean }

export interface PlatformFacts {
  /** YYYY-MM-DD, from the database's clock. */
  today: string;
  /** This objective's run: what the requests of its prepared check runs are bound to. */
  runId: string;
  modules: ModuleRow[];
  plans: PlanRow[];
  plansReadable: boolean;
  posture: PostureReading | null;
  runtime: RuntimeReading | null;
  loopRuns: LoopRunsReading | null;
  /** The delivery, as GitHub and production's public health answered (milestone 3). Untrusted text inside. */
  github: GitHubWorkReading | null;
  ci: CiReading | null;
  deployment: DeploymentReading | null;
  /** A development task's subject on GitHub, and the checkout mapped (milestone 4). Untrusted text inside the first. */
  workItem: WorkItemReading | null;
  codebase: CodebaseMapReading | null;
  /** The approved brief a hand-off gives out, as recorded (milestone 5). */
  approvedBrief: ApprovedBriefReading | null;
  /** Every reading recorded so far in this run, in order. */
  readings: Citation[];
}

/** The facts before any tool has read anything: only the date and the run. */
export function factsOn(today: string, runId = ''): PlatformFacts {
  return { today, runId, modules: [], plans: [], plansReadable: false, posture: null, runtime: null, loopRuns: null, github: null, ci: null, deployment: null, workItem: null, codebase: null, approvedBrief: null, readings: [] };
}

/** The facts with one more recorded reading: what it returned, and where it was recorded (its event's seq). */
export function withReading(f: PlatformFacts, r: ToolReading, seq: number): PlatformFacts {
  const next: PlatformFacts = { ...f, readings: [...f.readings, { tool: r.tool, seq, digest: r.digest, available: r.available }] };
  switch (r.tool) {
    case 'readModuleCatalogue': next.modules = (r.value as ModuleRow[] | null) ?? []; break;
    case 'readCommercialPlans': next.plans = (r.value as PlanRow[] | null) ?? []; next.plansReadable = r.available; break;
    case 'readSecurityPosture': next.posture = r.value as PostureReading | null; break;
    case 'readAgentRuntime': next.runtime = r.value as RuntimeReading | null; break;
    case 'readLoopRuns': next.loopRuns = r.value as LoopRunsReading | null; break;
    case 'readGitHubWork': next.github = r.value as GitHubWorkReading | null; break;
    case 'readCiResults': next.ci = r.value as CiReading | null; break;
    case 'readDeployment': next.deployment = r.value as DeploymentReading | null; break;
    case 'readWorkItem': next.workItem = r.value as WorkItemReading | null; break;
    case 'readCodebaseMap': next.codebase = r.value as CodebaseMapReading | null; break;
    case 'readApprovedBrief': next.approvedBrief = r.value as ApprovedBriefReading | null; break;
    default: break;
  }
  return next;
}

const kindOf = (o: Objective): ObjectiveKind => o.kind ?? 'GENERAL';
/** Engineering work whatever its criteria say: a development task, or the hand-off of its brief. */
const isEngineeringOnly = (o: Objective): boolean => isDevelopment(o) || isHandoff(o);
const wasRead = (f: PlatformFacts, t: OfficeReadTool): boolean => f.readings.some((r) => r.tool === t);
/** The evidence lines citing this run's readings of these tools, in the order they were recorded. */
const cite = (f: PlatformFacts, ...tools: OfficeReadTool[]): Coded[] => f.readings
  .filter((r) => tools.includes(r.tool))
  .map((r) => ({ code: 'TOOL_READING', tool: r.tool, seq: r.seq, digest: r.digest, available: r.available }));
const unread = (f: PlatformFacts, ...tools: OfficeReadTool[]): Coded[] => f.readings
  .filter((r) => tools.includes(r.tool) && !r.available)
  .map((r) => ({ code: 'READING_UNAVAILABLE', tool: r.tool }));

export interface Coded { code: string; [param: string]: unknown }

export interface PlanResult {
  daysAvailable: number;
  workstreams: Array<{ id: 'engineering' | 'commercial' | 'quality'; department: string; agentId: string; criteria: number[] }>;
  risks: Coded[];
  evidence: Coded[];
  limitations: Coded[];
}
export interface OrganiseResult {
  findings: Coded[];
  tasks: Array<{ id: OfficeStepId; agentId: string; priority: Priority; dependsOn: string[]; criteria: number[] }>;
  schedule: Array<{ id: Milestone; department: string; start: string; due: string; dependsOn: Milestone[] }>;
  criticalPath: Milestone[];
  feasible: boolean;
  daysAvailable: number;
  evidence: Coded[];
  limitations: Coded[];
}
export type Milestone = 'build' | 'validate' | 'verify' | 'decide';
export interface WorkItem { id: string; code: string; milestone: Milestone; criteria: number[]; module?: string; audience?: string; control?: string; check?: string; subject?: number }
export interface EngineeringResult {
  keywords: string[];
  matches: Array<{ key: string; label: string; readiness: string; backing: string; score: number }>;
  findings: Coded[];
  workItems: WorkItem[];
  evidence: Coded[];
  limitations: Coded[];
  /** A development task's implementation brief (milestone 4). */
  brief?: DevelopmentBrief;
  /** An approved brief, written out for a separate session (milestone 5). */
  handoff?: Handoff | null;
}
export interface CommercialResult {
  audiences: string[];
  plans: Array<{ key: string; name: string; audience: string; priced: boolean; matched: string[] }>;
  findings: Coded[];
  workItems: WorkItem[];
  evidence: Coded[];
  limitations: Coded[];
}
export type Verdict = 'PASS' | 'CONDITIONAL' | 'FAIL';
export interface ReviewResult {
  checks: Array<{ code: string; ok: boolean; severity: 'BLOCKING' | 'WARNING'; params?: Record<string, unknown> }>;
  verdict: Verdict;
  blocking: number;
  warnings: number;
  evidence: Coded[];
  limitations: Coded[];
}
export interface ReportResult {
  verdict: Verdict;
  recommendation: 'APPROVE' | 'APPROVE_WITH_CONDITIONS' | 'REVISE';
  followUps: Array<WorkItem & { department: string; priority: Priority; due: string }>;
  conditions: Array<{ code: string; params?: Record<string, unknown> }>;
  deliverables: Array<{ step: OfficeStepId; agentId: string }>;
  /** What the Owner is asked: to approve the plan or, for a hand-off, to close its follow-up. */
  decision: { code: 'APPROVE_PLAN' | 'CLOSE_FOLLOW_UP' };
  evidence: Coded[];
  limitations: Coded[];
}

export interface StepOutputs {
  plan?: PlanResult; organise?: OrganiseResult; engineering?: EngineeringResult;
  commercial?: CommercialResult; review?: ReviewResult; report?: ReportResult;
}

// ── words ────────────────────────────────────────────────────────────────────

const STOP_WORDS = new Set([
  'about', 'after', 'also', 'and', 'been', 'before', 'being', 'both', 'but', 'can', 'could', 'each', 'every', 'for',
  'from', 'have', 'into', 'its', 'least', 'make', 'more', 'most', 'must', 'need', 'only', 'other', 'our', 'over',
  'should', 'such', 'than', 'that', 'the', 'their', 'them', 'then', 'there', 'these', 'they', 'this', 'those', 'through',
  'under', 'until', 'using', 'very', 'want', 'were', 'what', 'when', 'where', 'which', 'while', 'will', 'with', 'within',
  'without', 'would', 'your', 'familista', 'platform',
]);

/** Distinct lowercase words of four letters or more, in first-seen order, stop words left out. Any script. */
export function keywordsOf(...texts: string[]): string[] {
  const out: string[] = [];
  for (const t of texts) {
    for (const w of String(t ?? '').toLowerCase().split(/[^\p{L}\p{N}]+/u)) {
      if ([...w].length >= 4 && !STOP_WORDS.has(w) && !out.includes(w)) out.push(w);
    }
  }
  return out.slice(0, 40);
}

/** Two words match when equal, or when both are five letters or more and share their first five. */
const same = (a: string, b: string): boolean => a === b || (a.length >= 5 && b.length >= 5 && a.slice(0, 5) === b.slice(0, 5));
const overlap = (keys: string[], words: string[]): string[] => keys.filter((k) => words.some((w) => same(k, w)));

/** Word beginnings that make a success criterion commercial, in the office's three languages. */
const COMMERCIAL_STEMS = [
  'revenue', 'price', 'pricing', 'customer', 'client', 'sales', 'sell', 'market', 'subscri', 'commerc', 'moneti',
  'partner', 'sponsor', 'payment', 'paying', 'paid', 'buyer', 'invest', 'acquisi', 'retention', 'churn', 'conversion',
  'umsatz', 'preis', 'kunde', 'vertrieb', 'markt', 'abonnement', 'einnahme',
  'إيراد', 'سعر', 'أسعار', 'عميل', 'عملاء', 'مبيعات', 'سوق', 'اشتراك',
];
const COMMERCIAL_WORDS = new Set(['plan', 'plans', 'pay', 'tarif', 'خطة']);
const isCommercial = (text: string): boolean => String(text).toLowerCase().split(/[^\p{L}\p{N}]+/u)
  .some((w) => COMMERCIAL_WORDS.has(w) || ([...w].length >= 3 && COMMERCIAL_STEMS.some((s) => w.startsWith(s))));

/** A criterion is measurable when it states a number or a percentage. */
const measurable = (text: string): boolean => /\p{Nd}/u.test(String(text));

const DAY = 86_400_000;
const dateOf = (iso: string): number => Date.parse(`${iso}T00:00:00Z`);
const isoOf = (ms: number): string => new Date(ms).toISOString().slice(0, 10);
const addDays = (iso: string, n: number): string => isoOf(dateOf(iso) + n * DAY);
export const daysBetween = (from: string, to: string): number => Math.round((dateOf(to) - dateOf(from)) / DAY);

// ── Executive Director: the plan ─────────────────────────────────────────────

export function plan(o: Objective, f: PlatformFacts): PlanResult {
  const commercial: number[] = [];
  const engineering: number[] = [];
  o.successCriteria.forEach((c, i) => (isCommercial(c) && !isEngineeringOnly(o) ? commercial : engineering).push(i));
  const daysAvailable = daysBetween(f.today, o.deadline);
  const risks: Coded[] = [];
  if (daysAvailable < 1) risks.push({ code: 'DEADLINE_NOT_IN_FUTURE', days: daysAvailable });
  else if (daysAvailable < 14) risks.push({ code: 'SCHEDULE_TIGHT', days: daysAvailable });
  o.successCriteria.forEach((c, i) => { if (!measurable(c)) risks.push({ code: 'CRITERION_NOT_MEASURABLE', index: i }); });
  o.constraints.forEach((_, i) => risks.push({ code: 'CONSTRAINT', index: i }));
  if (o.priority === 'CRITICAL') risks.push({ code: 'CRITICAL_PRIORITY' });
  return {
    daysAvailable,
    workstreams: [
      { id: 'engineering', department: 'software-engineering', agentId: 'platform.office-engineering', criteria: engineering },
      { id: 'commercial', department: 'business-development', agentId: 'platform.office-business', criteria: commercial },
      { id: 'quality', department: 'quality-assurance', agentId: 'platform.office-quality', criteria: o.successCriteria.map((_, i) => i) },
    ],
    risks,
    evidence: [{ code: 'OBJECTIVE_AS_WRITTEN', criteria: o.successCriteria.length, constraints: o.constraints.length, ...(o.subject ? { subject: o.subject } : {}) }],
    limitations: [{ code: 'RULES_NOT_JUDGEMENT' }],
  };
}

// ── Project Manager: tasks, dependencies, dates ──────────────────────────────

export function organise(o: Objective, f: PlatformFacts, p: PlanResult): OrganiseResult {
  const crit = (id: string) => p.workstreams.find((w) => w.id === id)?.criteria ?? [];
  const tasks: OrganiseResult['tasks'] = [
    { id: 'engineering', agentId: 'platform.office-engineering', priority: o.priority, dependsOn: ['organise'], criteria: crit('engineering') },
    { id: 'commercial', agentId: 'platform.office-business', priority: o.priority, dependsOn: ['organise'], criteria: crit('commercial') },
    { id: 'review', agentId: 'platform.office-quality', priority: o.priority, dependsOn: ['engineering', 'commercial'], criteria: crit('quality') },
    { id: 'report', agentId: 'platform.office-executive', priority: o.priority, dependsOn: ['review'], criteria: [] },
  ];
  // The follow-up work the Owner approves is scheduled back from the deadline: build and validate in parallel,
  // then verify, then decide. Each phase gets at least a day; a window shorter than three days is not feasible.
  const days = p.daysAvailable;
  const feasible = days >= 3;
  const window = Math.max(days, 0);
  const build = feasible ? Math.max(1, Math.floor(window * 0.6)) : 0;
  const verify = feasible ? Math.max(1, Math.floor(window * 0.25)) : 0;
  const start = f.today;
  const buildDue = feasible ? addDays(start, build) : o.deadline;
  const verifyDue = feasible ? addDays(buildDue, verify) : o.deadline;
  const commercialWork = crit('commercial').length > 0;
  // What already waits on the Owner, from the Project Manager's own reading of the platform's loop runs.
  const lr = f.loopRuns;
  const findings: Coded[] = unread(f, 'readLoopRuns');
  if (lr) {
    findings.push(lr.pendingDecisions ? { code: 'DECISIONS_WAITING', count: lr.pendingDecisions, days: lr.oldestPendingDays ?? 0 } : { code: 'NO_DECISION_WAITING' });
    if (lr.expiredUndecided) findings.push({ code: 'DECISIONS_EXPIRED', count: lr.expiredUndecided });
    if (lr.endedBadly) findings.push({ code: 'RUNS_ENDED_BADLY', count: lr.endedBadly, days: lr.windowDays });
  }
  // The open work on GitHub, for a release review: what is waiting, and which changes wait for the Owner's own review.
  findings.push(...unread(f, 'readGitHubWork'));
  const gh = f.github;
  if (gh) {
    findings.push({ code: 'OPEN_PULL_REQUESTS', count: gh.pulls.length, drafts: gh.pulls.filter((p) => p.draft).length, ...(gh.morePulls ? { more: true } : {}) });
    findings.push({ code: 'OPEN_ISSUES', count: gh.issues.length, ...(gh.moreIssues ? { more: true } : {}) });
    for (const p of gh.pulls) {
      if (p.files?.state !== 'READ') continue;
      for (const area of p.files.value.areas) if (findings.length < 24) findings.push({ code: 'PULL_REQUEST_NEEDS_OWNER_REVIEW', pr: p.number, area });
    }
  }
  // A development task's subject, as the Project Manager read it.
  const dev = isDevelopment(o) ? subjectFindings(o, f) : isHandoff(o) ? handoffFindings(o, f) : null;
  if (dev) findings.push(...dev.findings);
  const schedule: OrganiseResult['schedule'] = [
    { id: 'build', department: 'software-engineering', start, due: buildDue, dependsOn: [] },
    { id: 'validate', department: 'business-development', start, due: buildDue, dependsOn: [] },
    { id: 'verify', department: 'quality-assurance', start: buildDue, due: verifyDue, dependsOn: ['build', 'validate'] },
    { id: 'decide', department: 'executive', start: verifyDue, due: o.deadline, dependsOn: ['verify'] },
  ];
  return {
    findings, tasks, schedule, feasible, daysAvailable: days,
    criticalPath: [commercialWork && crit('engineering').length === 0 ? 'validate' : 'build', 'verify', 'decide'],
    evidence: [{ code: 'BACK_SCHEDULED', from: o.deadline, days }, ...cite(f, 'readLoopRuns', 'readGitHubWork'), ...(dev?.evidence ?? [])],
    limitations: [{ code: 'FIXED_PHASE_SHARES' }, ...(gh ? [{ code: 'GITHUB_FIRST_PAGE_ONLY', pulls: gh.pageSize.pulls, issues: gh.pageSize.issues }] : []), ...(dev?.limitations ?? [])],
  };
}

// ── Software Engineering: what exists, what is partial, what is new ──────────

export function engineering(o: Objective, f: PlatformFacts, org: OrganiseResult): EngineeringResult {
  // A development task: the implementation brief, from the subject, its CI and the checkout mapped (development.ts).
  if (isDevelopment(o)) {
    const d = developmentEngineering(o, f, org.tasks.find((t) => t.id === 'engineering')?.criteria ?? []);
    return { keywords: [], matches: [], findings: d.findings, workItems: d.workItems, evidence: d.evidence, limitations: d.limitations, brief: d.brief };
  }
  // A hand-off: the approved brief written out for a separate session (handoff.ts).
  if (isHandoff(o)) return { keywords: [], matches: [], ...handoffEngineering(o, f, org.tasks.find((t) => t.id === 'engineering')?.criteria ?? []) };
  const keywords = keywordsOf(o.title, o.description, ...o.successCriteria);
  const matches = f.modules
    .map((m) => ({ ...m, hits: overlap(keywords, keywordsOf(m.key.replace(/-/g, ' '), m.label, m.backing)) }))
    .filter((m) => m.hits.length > 0)
    .sort((a, b) => b.hits.length - a.hits.length || (a.key < b.key ? -1 : 1))
    .slice(0, 5)
    .map((m) => ({ key: m.key, label: m.label, readiness: m.readiness, backing: m.backing, score: m.hits.length }));
  const criteria = org.tasks.find((t) => t.id === 'engineering')?.criteria ?? [];
  const findings: Coded[] = [];
  const workItems: WorkItem[] = [];
  for (const m of matches) {
    if (m.readiness === 'LIVE') {
      findings.push({ code: 'BUILDS_ON_LIVE', module: m.key });
      workItems.push({ id: `eng-extend-${m.key}`, code: 'EXTEND_MODULE', module: m.key, milestone: 'build', criteria });
    } else {
      findings.push({ code: 'MODULE_GAP', module: m.key, readiness: m.readiness });
      workItems.push({ id: `eng-complete-${m.key}`, code: 'COMPLETE_MODULE', module: m.key, milestone: 'build', criteria });
    }
  }
  if (matches.length === 0) {
    findings.push({ code: 'NO_MODULE_MATCHED' });
    workItems.push({ id: 'eng-specify', code: 'SPECIFY_NEW_MODULE', milestone: 'build', criteria });
  }
  const kind = kindOf(o);
  const limitations: Coded[] = [{ code: 'KEYWORD_MATCH_ONLY' }, ...(keywords.length === 0 ? [{ code: 'NO_KEYWORDS' }] : [])];
  findings.push(...unread(f, 'readModuleCatalogue', 'readSecurityPosture', 'readAgentRuntime'));

  // The security posture, as CI generated it: every control's status and whether each id parameter is guarded.
  const p = f.posture;
  if (p) {
    findings.push({ code: 'SECURITY_CONTROLS', present: p.controls.present, total: p.controls.total, partial: p.controls.partial, absent: p.controls.absent });
    for (const g of p.gaps.slice(0, 5)) findings.push({ code: g.status === 'ABSENT' ? 'SECURITY_CONTROL_ABSENT' : 'SECURITY_CONTROL_PARTIAL', control: g.id });
    findings.push(p.tenancy.unguarded ? { code: 'TENANCY_UNGUARDED', count: p.tenancy.unguarded } : { code: 'TENANCY_ALL_GUARDED', guarded: p.tenancy.guarded, exempt: p.tenancy.exempt });
    if (kind === 'RELEASE_READINESS') {
      for (const g of p.gaps.slice(0, 5)) {
        workItems.push({ id: `eng-control-${g.id}`, code: g.status === 'ABSENT' ? 'CLOSE_SECURITY_GAP' : 'COMPLETE_SECURITY_CONTROL', control: g.id, milestone: 'build', criteria });
      }
      if (p.tenancy.unguarded) workItems.push({ id: 'eng-guard-tenancy', code: 'GUARD_TENANCY', milestone: 'build', criteria });
    }
    limitations.push({ code: 'POSTURE_AS_GENERATED' });
  }

  // The agent runtime: what the platform's agents did in the last 24 hours, in totals.
  const rt = f.runtime;
  if (rt && rt.totals && rt.queue) {
    findings.push({ code: 'AGENT_JOBS', queued: rt.totals.queued, succeeded: rt.totals.succeeded, failed: rt.totals.failed, hours: rt.windowHours });
    if (rt.queue.stalled) findings.push({ code: 'AGENT_JOBS_STALLED', stalled: rt.queue.stalled });
    if (rt.killSwitch) findings.push({ code: 'KILL_SWITCH_ENGAGED' });
    if (kind !== 'GENERAL' && rt.totals.failed) workItems.push({ id: 'eng-agent-failures', code: 'INVESTIGATE_AGENT_FAILURES', milestone: 'build', criteria });
    if (kind !== 'GENERAL' && rt.queue.stalled) workItems.push({ id: 'eng-agent-stalled', code: 'CLEAR_STALLED_JOBS', milestone: 'build', criteria });
    limitations.push({ code: 'RUNTIME_TOTALS_ONLY' });
  }

  // Main's CI, as GitHub reports its check runs; for a failed job, its step and what its log shows.
  findings.push(...unread(f, 'readCiResults', 'readDeployment'));
  const ci = f.ci;
  if (ci) {
    findings.push({ code: 'MAIN_CI', passed: ci.summary.passed, total: ci.summary.total, failed: ci.summary.failed, pending: ci.summary.pending, commit: ci.commit.slice(0, 12) });
    if (ci.summary.waiting) findings.push({ code: 'CHECKS_WAITING_APPROVAL', count: ci.summary.waiting });
    ci.failures.forEach((x, i) => {
      findings.push({ code: 'CI_FAILURE', check: x.check, step: x.step, failureClass: x.failureClass, basis: x.basis });
      workItems.push({ id: `eng-ci-${i + 1}`, code: 'FIX_FAILING_CHECK', check: x.check, milestone: 'build', criteria });
    });
    if (ci.unexplained) findings.push({ code: 'CI_FAILURES_NOT_EXPLAINED', count: ci.unexplained });
    limitations.push({ code: 'CI_MAIN_HEAD_ONLY' });
    if (ci.failures.length) limitations.push({ code: 'LOG_EXCERPT_ONLY' });
  }
  // The deployment: the deploy workflow's last run on main, and production's public health.
  const dp = f.deployment;
  if (dp) {
    const run = dp.lastRun.state === 'READ' ? dp.lastRun.value : null;
    if (dp.lastRun.state !== 'READ') findings.push({ code: 'DEPLOY_RUN_UNREAD', reason: dp.lastRun.state });
    else if (!run) findings.push({ code: 'NO_DEPLOY_RUN' });
    else findings.push({ code: 'LAST_DEPLOY', status: run.status, conclusion: run.conclusion, commit: run.commit.slice(0, 12) });
    if (dp.deployedIsMainHead === false) {
      findings.push({ code: 'DEPLOY_BEHIND_MAIN' });
      if (run?.status === 'completed') workItems.push({ id: 'eng-deploy-main', code: 'DEPLOY_MAIN_HEAD', milestone: 'build', criteria });
    }
    if (dp.health.state === 'READ') {
      findings.push(dp.health.value.ok ? { code: 'PRODUCTION_HEALTH_OK', status: dp.health.value.status, ms: dp.health.value.ms } : { code: 'PRODUCTION_HEALTH_BAD', status: dp.health.value.status });
      if (!dp.health.value.ok) workItems.push({ id: 'eng-health', code: 'RESTORE_PRODUCTION_HEALTH', milestone: 'build', criteria });
    } else {
      findings.push({ code: 'PRODUCTION_HEALTH_UNREAD', reason: dp.health.state });
    }
    findings.push(dp.runningCommit.state === 'READ' ? { code: 'RUNNING_COMMIT', commit: dp.runningCommit.value.slice(0, 12) } : { code: 'RUNNING_COMMIT_NOT_PUBLISHED' });
    limitations.push({ code: 'DEPLOY_HOOK_ONLY' });
  }

  workItems.push({ id: 'eng-verify', code: 'TESTS_I18N_ACCESSIBILITY', milestone: 'verify', criteria });
  return {
    keywords, matches, findings, workItems,
    evidence: [{ code: 'MODULE_CATALOGUE', modules: f.modules.length, matched: matches.length },
      ...cite(f, 'readModuleCatalogue', 'readSecurityPosture', 'readAgentRuntime', 'readCiResults', 'readDeployment')],
    limitations,
  };
}

// ── Business Development: who it serves, what is recorded, what is missing ───

const AUDIENCES: Array<[string, string[]]> = [
  ['CLUBS', ['club', 'clubs', 'verein', 'نادي', 'أندية']],
  ['ACADEMIES', ['academ', 'akadem', 'أكاديمي']],
  ['FEDERATIONS', ['federat', 'league', 'verband', 'اتحاد']],
  ['COACHES', ['coach', 'trainer', 'مدرب']],
  ['PLAYERS', ['player', 'athlet', 'spieler', 'لاعب']],
  ['PARENTS', ['parent', 'eltern', 'family', 'أولياء']],
  ['SCOUTS', ['scout', 'recruit', 'كشاف']],
  ['CREATORS', ['creator', 'design', 'merch', 'kit', 'apparel']],
  ['EDUCATION', ['course', 'universit', 'student', 'learn', 'educat', 'certif', 'تعليم']],
];

export function commercial(o: Objective, f: PlatformFacts, org: OrganiseResult): CommercialResult {
  // A development brief and its hand-off are not commercial work: Business Development says so and reads nothing.
  if (isEngineeringOnly(o)) {
    return { audiences: [], plans: [], findings: [{ code: 'NOT_COMMERCIAL_WORK' }], workItems: [],
      evidence: [{ code: 'KIND_NOT_COMMERCIAL', kind: kindOf(o) }], limitations: [{ code: 'NOT_COMMERCIAL_WORK' }] };
  }
  const words = keywordsOf(o.title, o.description, ...o.successCriteria, ...o.constraints);
  const lower = `${o.title} ${o.description}`.toLowerCase();
  let audiences = AUDIENCES.filter(([, stems]) => stems.some((s) => words.some((w) => w.startsWith(s)) || lower.includes(s))).map(([a]) => a);
  const inferred = audiences.length === 0;
  if (inferred) audiences = ['CLUBS'];
  const plans = f.plans
    .map((p) => ({ key: p.key, name: p.name, audience: p.audience, priced: p.priced, matched: overlap(words, keywordsOf(p.name, ...p.features)) }))
    .filter((p) => p.matched.length > 0)
    .slice(0, 5);
  const criteria = org.tasks.find((t) => t.id === 'commercial')?.criteria ?? [];
  const findings: Coded[] = [];
  if (inferred) findings.push({ code: 'AUDIENCE_ASSUMED', audience: 'CLUBS' });
  if (!f.plansReadable) findings.push({ code: 'PLANS_UNREADABLE' });
  else if (f.plans.length === 0) findings.push({ code: 'NO_PLAN_RECORDED' });
  else {
    findings.push({ code: 'PLANS_RECORDED', plans: f.plans.length, priced: f.plans.filter((p) => p.priced).length });
    if (!f.plans.some((p) => p.priced)) findings.push({ code: 'NO_PRICED_PLAN' });
    findings.push(plans.length ? { code: 'RELATED_PLANS', plans: plans.length } : { code: 'NO_RELATED_PLAN' });
  }
  const workItems: WorkItem[] = audiences.slice(0, 3).map((a) => ({ id: `biz-interview-${a.toLowerCase()}`, code: 'INTERVIEW_AUDIENCE', audience: a, milestone: 'validate' as const, criteria }));
  workItems.push(plans.length
    ? { id: 'biz-fit-plan', code: 'FIT_TO_PLAN', milestone: 'validate', criteria }
    : { id: 'biz-define-offer', code: 'DEFINE_OFFER', milestone: 'validate', criteria });
  return {
    audiences, plans, findings, workItems,
    evidence: [f.plansReadable ? { code: 'PLAN_CATALOGUE', plans: f.plans.length } : { code: 'PLAN_CATALOGUE_UNREADABLE' }, ...cite(f, 'readCommercialPlans')],
    limitations: [{ code: 'NO_MARKET_DATA' }, { code: 'PRE_COMPANY' }],
  };
}

// ── Quality Assurance: the review the Owner relies on ────────────────────────

export function review(o: Objective, f: PlatformFacts, out: Required<Pick<StepOutputs, 'plan' | 'organise' | 'engineering' | 'commercial'>>): ReviewResult {
  const checks: ReviewResult['checks'] = [];
  const check = (code: string, ok: boolean, severity: 'BLOCKING' | 'WARNING', params?: Record<string, unknown>) => checks.push({ code, ok, severity, ...(params ? { params } : {}) });

  // A hand-off takes the deadline of the brief the Owner approved: passed since, it is a condition and not a reason to refuse.
  check('DEADLINE_IN_FUTURE', out.plan.daysAvailable >= 1, isHandoff(o) ? 'WARNING' : 'BLOCKING', { days: out.plan.daysAvailable });
  const owned = new Set(out.organise.tasks.flatMap((t) => t.criteria));
  const unowned = o.successCriteria.map((_, i) => i).filter((i) => !owned.has(i));
  check('EVERY_CRITERION_HAS_A_TASK', unowned.length === 0, 'BLOCKING', { missing: unowned });
  const ids = new Set<string>(['plan', 'organise', ...out.organise.tasks.map((t) => t.id)]);
  const dangling = out.organise.tasks.filter((t) => t.dependsOn.some((d) => !ids.has(d))).map((t) => t.id);
  check('DEPENDENCIES_RESOLVE', dangling.length === 0, 'BLOCKING', { tasks: dangling });
  const late = out.organise.schedule.filter((s) => s.due > o.deadline).map((s) => s.id);
  check('SCHEDULE_WITHIN_DEADLINE', late.length === 0 && out.organise.feasible, 'WARNING', { late, feasible: out.organise.feasible });
  for (const [step, d] of [['engineering', out.engineering], ['commercial', out.commercial]] as const) {
    check('DELIVERABLE_HAS_EVIDENCE_AND_LIMITS', d.evidence.length > 0 && d.limitations.length > 0, 'BLOCKING', { step });
  }
  const worked = new Set([...out.engineering.workItems, ...out.commercial.workItems].flatMap((w) => w.criteria));
  const idle = o.successCriteria.map((_, i) => i).filter((i) => !worked.has(i));
  check('EVERY_CRITERION_HAS_WORK', idle.length === 0, 'WARNING', { missing: idle });
  const vague = o.successCriteria.map((c, i) => (measurable(c) ? -1 : i)).filter((i) => i >= 0);
  check('CRITERIA_MEASURABLE', vague.length === 0, 'WARNING', { criteria: vague });
  const kind = kindOf(o);
  // A review assesses the platform as it is, so matching it to a module is not expected of it.
  if (kind === 'GENERAL') check('ENGINEERING_GROUNDED', out.engineering.matches.length > 0, 'WARNING', { matched: out.engineering.matches.length });
  if (!isEngineeringOnly(o)) check('COMMERCIAL_EVIDENCE_READ', f.plansReadable, 'WARNING');

  // Provenance: every reading a deliverable cites is a recorded reading of this run with the same digest, and every
  // recorded reading is cited. A figure that cannot be traced to its record is not evidence.
  const cited = [out.plan, out.organise, out.engineering, out.commercial].flatMap((d) => d.evidence.filter((e) => e.code === 'TOOL_READING'));
  const untraced = cited.filter((c) => !f.readings.some((r) => r.seq === c.seq && r.tool === c.tool && r.digest === c.digest)).map((c) => Number(c.seq));
  const uncited = f.readings.filter((r) => !cited.some((c) => c.seq === r.seq)).map((r) => r.seq);
  check('EVERY_READING_TRACED', untraced.length === 0 && uncited.length === 0, 'BLOCKING', { cited: cited.length, recorded: f.readings.length, untraced, uncited });

  // The two reviews judge the platform by what the tools read: no reading, no verdict. A hand-off rests on the approved
  // brief alone; whether its subject could be read once more is a condition of its own (handoffChecks).
  if (kind !== 'GENERAL') {
    const missing = f.readings.filter((r) => !r.available && (!isHandoff(o) || r.tool === 'readApprovedBrief')).map((r) => r.tool);
    check('READINGS_AVAILABLE', missing.length === 0, 'BLOCKING', { tools: missing });
  }
  const p = f.posture;
  const rt = f.runtime && f.runtime.totals && f.runtime.queue ? f.runtime : null;
  const failed = rt?.totals?.failed ?? null;
  if (kind === 'RELEASE_READINESS') {
    check('NO_ABSENT_SECURITY_CONTROL', !!p && p.controls.absent === 0, 'BLOCKING', { absent: p?.controls.absent ?? null });
    check('NO_PARTIAL_SECURITY_CONTROL', !!p && p.controls.partial === 0, 'WARNING', { partial: p?.controls.partial ?? null });
    check('TENANCY_GUARDED', !!p && p.tenancy.unguarded === 0, 'BLOCKING', { unguarded: p?.tenancy.unguarded ?? null });
    check('AGENT_JOBS_NOT_FAILING', failed === 0, 'WARNING', { failed });
    // The delivery: main's CI passes, production answers healthy, and the last deploy was for main's head.
    const ci = f.ci;
    const dp = f.deployment;
    // A check held for an approval (the restore drill's) is reported, not counted as a result either way.
    check('MAIN_CI_PASSING', !!ci && ci.summary.failed === 0 && ci.summary.pending === 0 && ci.summary.passed > 0, 'BLOCKING',
      { failed: ci?.summary.failed ?? null, pending: ci?.summary.pending ?? null });
    check('PRODUCTION_HEALTHY', !!dp && dp.health.state === 'READ' && dp.health.value.ok, 'BLOCKING',
      { status: dp && dp.health.state === 'READ' ? dp.health.value.status : null });
    check('DEPLOYED_IS_MAIN_HEAD', dp?.deployedIsMainHead === true, 'WARNING');
  }
  if (isDevelopment(o)) for (const c of developmentChecks(o, out.engineering.brief)) checks.push(c);
  if (isHandoff(o)) for (const c of handoffChecks(o, f, out.engineering.handoff)) checks.push(c);
  if (kind === 'AGENT_HEALTH') {
    const lr = f.loopRuns;
    check('AGENT_JOBS_NOT_FAILING', failed === 0, 'BLOCKING', { failed });
    check('AGENT_QUEUE_NOT_STALLED', !!rt && rt.queue?.stalled === 0, 'BLOCKING', { stalled: rt?.queue?.stalled ?? null });
    check('KILL_SWITCH_RELEASED', !!rt && !rt.killSwitch, 'WARNING');
    check('LOOP_RUNS_ENDED_CLEANLY', !!lr && lr.endedBadly === 0, 'WARNING', { count: lr?.endedBadly ?? null, days: lr?.windowDays ?? null });
  }

  const blocking = checks.filter((c) => !c.ok && c.severity === 'BLOCKING').length;
  const warnings = checks.filter((c) => !c.ok && c.severity === 'WARNING').length;
  return {
    checks, blocking, warnings,
    verdict: blocking > 0 ? 'FAIL' : warnings > 0 ? 'CONDITIONAL' : 'PASS',
    evidence: [{ code: 'CHECKS_RUN', checks: checks.length }],
    limitations: [{ code: 'STRUCTURE_NOT_TRUTH' }],
  };
}

// ── Executive Director: the consolidated report and the decision ─────────────

export function consolidate(o: Objective, out: Required<Pick<StepOutputs, 'plan' | 'organise' | 'engineering' | 'commercial' | 'review'>>): ReportResult {
  const due = (m: Milestone) => out.organise.schedule.find((s) => s.id === m)?.due ?? o.deadline;
  const dept = (m: Milestone) => out.organise.schedule.find((s) => s.id === m)?.department ?? 'executive';
  const followUps = [...out.engineering.workItems, ...out.commercial.workItems]
    .map((w) => ({ ...w, department: dept(w.milestone), priority: o.priority, due: due(w.milestone) }));
  const conditions = out.review.checks.filter((c) => !c.ok).map((c) => ({ code: c.code, ...(c.params ? { params: c.params } : {}) }));
  const verdict = out.review.verdict;
  return {
    verdict,
    recommendation: verdict === 'PASS' ? 'APPROVE' : verdict === 'CONDITIONAL' ? 'APPROVE_WITH_CONDITIONS' : 'REVISE',
    followUps, conditions,
    deliverables: [
      { step: 'plan', agentId: 'platform.office-executive' }, { step: 'organise', agentId: 'platform.office-project' },
      { step: 'engineering', agentId: 'platform.office-engineering' }, { step: 'commercial', agentId: 'platform.office-business' },
      { step: 'review', agentId: 'platform.office-quality' },
    ],
    decision: { code: isHandoff(o) ? 'CLOSE_FOLLOW_UP' : 'APPROVE_PLAN' },
    evidence: [{ code: 'DELIVERABLES_CONSOLIDATED', deliverables: 5, followUps: followUps.length }],
    limitations: [{ code: isHandoff(o) ? 'HANDOFF_NOT_SENT' : 'NOTHING_EXECUTED' }],
  };
}

/** Run one step's operation on what came before it. */
export function runOperation(step: OfficeStepId, o: Objective, f: PlatformFacts, out: StepOutputs): unknown {
  switch (step) {
    case 'plan': return plan(o, f);
    case 'organise': return organise(o, f, need(out.plan, 'plan'));
    case 'engineering': return engineering(o, f, need(out.organise, 'organise'));
    case 'commercial': return commercial(o, f, need(out.organise, 'organise'));
    case 'review': return review(o, f, { plan: need(out.plan, 'plan'), organise: need(out.organise, 'organise'),
      engineering: need(out.engineering, 'engineering'), commercial: need(out.commercial, 'commercial') });
    case 'report': return consolidate(o, { plan: need(out.plan, 'plan'), organise: need(out.organise, 'organise'),
      engineering: need(out.engineering, 'engineering'), commercial: need(out.commercial, 'commercial'), review: need(out.review, 'review') });
    default: throw new Error(`No office operation for step "${String(step)}"`);
  }
}

function need<T>(v: T | undefined, step: string): T {
  if (v === undefined) throw new Error(`The office step "${step}" has not run`);
  return v;
}
