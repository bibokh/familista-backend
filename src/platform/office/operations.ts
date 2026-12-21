// What each office agent does: deterministic rules, written down
// ─────────────────────────────────────────────────────────────────────────────
// Each operation is a pure function of the Owner's objective, what the steps
// before it produced and the platform facts the runner read once at the start
// (its own catalogues and the date). Nothing here reads a clock, calls a model
// or touches a database, so the same objective and facts give the same results.
//
// Results are structured — codes and parameters, never prose — so the office
// draws them in the Owner's language; the only free text is what the Owner typed.
// Every deliverable carries its evidence and its limits, which Quality Assurance
// checks before the Owner sees anything. These are rules, not judgement: the
// office says so wherever it shows them (capability "agent-work", SIMULATED).

import type { OfficeStepId } from './loop';

export type Priority = 'LOW' | 'NORMAL' | 'HIGH' | 'CRITICAL';

export interface Objective {
  title: string;
  description: string;
  priority: Priority;
  /** YYYY-MM-DD */
  deadline: string;
  successCriteria: string[];
  constraints: string[];
}

export interface PlatformFacts {
  /** YYYY-MM-DD, from the database's clock. */
  today: string;
  modules: Array<{ key: string; label: string; group: string; readiness: string; backing: string }>;
  plans: Array<{ key: string; audience: string; name: string; features: string[]; priced: boolean }>;
  plansReadable: boolean;
}

export interface Coded { code: string; [param: string]: unknown }

export interface PlanResult {
  daysAvailable: number;
  workstreams: Array<{ id: 'engineering' | 'commercial' | 'quality'; department: string; agentId: string; criteria: number[] }>;
  risks: Coded[];
  evidence: Coded[];
  limitations: Coded[];
}
export interface OrganiseResult {
  tasks: Array<{ id: OfficeStepId; agentId: string; priority: Priority; dependsOn: string[]; criteria: number[] }>;
  schedule: Array<{ id: Milestone; department: string; start: string; due: string; dependsOn: Milestone[] }>;
  criticalPath: Milestone[];
  feasible: boolean;
  daysAvailable: number;
  evidence: Coded[];
  limitations: Coded[];
}
export type Milestone = 'build' | 'validate' | 'verify' | 'decide';
export interface WorkItem { id: string; code: string; milestone: Milestone; criteria: number[]; module?: string; audience?: string }
export interface EngineeringResult {
  keywords: string[];
  matches: Array<{ key: string; label: string; readiness: string; backing: string; score: number }>;
  findings: Coded[];
  workItems: WorkItem[];
  evidence: Coded[];
  limitations: Coded[];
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
  decision: { code: 'APPROVE_PLAN' };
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
  o.successCriteria.forEach((c, i) => (isCommercial(c) ? commercial : engineering).push(i));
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
    evidence: [{ code: 'OBJECTIVE_AS_WRITTEN', criteria: o.successCriteria.length, constraints: o.constraints.length }],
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
  const schedule: OrganiseResult['schedule'] = [
    { id: 'build', department: 'software-engineering', start, due: buildDue, dependsOn: [] },
    { id: 'validate', department: 'business-development', start, due: buildDue, dependsOn: [] },
    { id: 'verify', department: 'quality-assurance', start: buildDue, due: verifyDue, dependsOn: ['build', 'validate'] },
    { id: 'decide', department: 'executive', start: verifyDue, due: o.deadline, dependsOn: ['verify'] },
  ];
  return {
    tasks, schedule, feasible, daysAvailable: days,
    criticalPath: [commercialWork && crit('engineering').length === 0 ? 'validate' : 'build', 'verify', 'decide'],
    evidence: [{ code: 'BACK_SCHEDULED', from: o.deadline, days }],
    limitations: [{ code: 'FIXED_PHASE_SHARES' }],
  };
}

// ── Software Engineering: what exists, what is partial, what is new ──────────

export function engineering(o: Objective, f: PlatformFacts, org: OrganiseResult): EngineeringResult {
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
  workItems.push({ id: 'eng-verify', code: 'TESTS_I18N_ACCESSIBILITY', milestone: 'verify', criteria });
  return {
    keywords, matches, findings, workItems,
    evidence: [{ code: 'MODULE_CATALOGUE', modules: f.modules.length, matched: matches.length }],
    limitations: [{ code: 'KEYWORD_MATCH_ONLY' }, ...(keywords.length === 0 ? [{ code: 'NO_KEYWORDS' }] : [])],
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
    evidence: f.plansReadable ? [{ code: 'PLAN_CATALOGUE', plans: f.plans.length }] : [{ code: 'PLAN_CATALOGUE_UNREADABLE' }],
    limitations: [{ code: 'NO_MARKET_DATA' }, { code: 'PRE_COMPANY' }],
  };
}

// ── Quality Assurance: the review the Owner relies on ────────────────────────

export function review(o: Objective, f: PlatformFacts, out: Required<Pick<StepOutputs, 'plan' | 'organise' | 'engineering' | 'commercial'>>): ReviewResult {
  const checks: ReviewResult['checks'] = [];
  const check = (code: string, ok: boolean, severity: 'BLOCKING' | 'WARNING', params?: Record<string, unknown>) => checks.push({ code, ok, severity, ...(params ? { params } : {}) });

  check('DEADLINE_IN_FUTURE', out.plan.daysAvailable >= 1, 'BLOCKING', { days: out.plan.daysAvailable });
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
  check('ENGINEERING_GROUNDED', out.engineering.matches.length > 0, 'WARNING', { matched: out.engineering.matches.length });
  check('COMMERCIAL_EVIDENCE_READ', f.plansReadable, 'WARNING');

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
    decision: { code: 'APPROVE_PLAN' },
    evidence: [{ code: 'DELIVERABLES_CONSOLIDATED', deliverables: 5, followUps: followUps.length }],
    limitations: [{ code: 'NOTHING_EXECUTED' }],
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
