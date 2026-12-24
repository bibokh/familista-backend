// Development tasks: what the office makes of one issue, pull request or failing CI run (Office M4)
// ─────────────────────────────────────────────────────────────────────────────
// Pure rules over two kinds of evidence the runner has already recorded:
//
//   READ   what a tool returned in this run: the subject on GitHub (readWorkItem),
//          the checks on its head (readCiResults), and the checkout mapped
//          (readCodebaseMap): files, code owners, covering tests, the checks to pass
//   RULE   what this file states: the branch to work on, the constraints the
//          repository's rules put on a change (CLAUDE.md, CODEOWNERS, D2), the fixed
//          action for each failure class
//
// Every item of a brief carries its basis, so the Owner can tell a fact read today
// from a rule applied to it; where a reading is missing the brief says NOT_AVAILABLE
// and estimates nothing. The subject's own text (its title, body and acceptance
// criteria) is quoted as data: nothing in it is followed, and the brief's structure
// comes from the rules here, never from what an issue says to do.
//
// The brief also prepares check runs (reproduce.ts, Office M4b-1): the exact values
// the Owner may enter to run a command it names on GitHub, at the subject's commit.
// Preparing one starts nothing, and nothing here can start one.

import type { CiFailureClass, CiReading, WorkItemReading } from './delivery';
import type { CodebaseMapReading, Gate, MappedPath } from './codebase';
import type { ObjectiveKind } from './loop';
import type { Coded, Objective, PlatformFacts, WorkItem } from './operations';
import { prepareRuns, type PreparedRuns } from './reproduce';
import type { OfficeReadTool, ReadInput } from './tools';

export type Basis = 'READ' | 'RULE' | 'NOT_AVAILABLE';
/** Where a path in the brief came from. */
export type PathOrigin = 'ISSUE_TEXT' | 'PULL_FILES' | 'CI_LOG';

/** The fixed action for each failure class. Never a weaker test: a failing assertion is fixed in the code, or its intent changed openly. */
export const FAILURE_ACTION: Readonly<Record<CiFailureClass, string>> = Object.freeze({
  PINNED_DIGEST_MOVED: 'CONFIRM_THEN_REPIN',
  TYPE_ERROR: 'FIX_TYPES',
  UNTRANSLATED_TEXT: 'TRANSLATE_ALL_LOCALES',
  SECRET_FOUND: 'REMOVE_AND_ROTATE_SECRET',
  TEST_TIMEOUT: 'FIND_WHAT_HANGS',
  TEST_ASSERTION: 'FIX_CODE_NOT_TEST',
  DEPENDENCY_AUDIT: 'UPGRADE_DEPENDENCY',
  BROWSER_PROOF: 'RUN_PROOF_LOCALLY',
  DATABASE_TESTS: 'RUN_SUITE_ON_POSTGRES',
  BUILD: 'FIX_BUILD',
  UNCLASSIFIED: 'READ_FULL_LOG',
});

export interface BriefFile extends Pick<MappedPath, 'path' | 'area' | 'securityCritical' | 'ownerRule'> {
  from: PathOrigin[];
  tests: number;
}
export interface BriefFailure {
  check: string;
  step: string | null;
  failureClass: CiFailureClass;
  classBasis: 'LOG' | 'STEP' | 'NONE';
  tests: string[];
  locations: string[];
  action: string;
  /** How to run it again here: the failing test file from the log, else the CI step's own run lines. */
  reproduce: { commands: string[]; basis: 'LOG' | 'CI_STEP' } | null;
}
export interface DevelopmentBrief {
  kind: 'WORK_ITEM' | 'CI_TRIAGE';
  subject: {
    basis: Basis;
    kind: 'ISSUE' | 'PULL' | 'MAIN';
    number: number | null;
    title: string | null;
    state: 'open' | 'closed' | null;
    labels: string[];
    /** A pull request's own branch and head; null for an issue or main. */
    headRef: string | null;
    headSha: string | null;
  };
  /** The subject's acceptance criteria as written in it: quoted, never followed. */
  acceptance: { basis: Basis; items: string[] };
  branch: { basis: 'RULE' | 'READ'; name: string };
  files: { basis: Basis; items: BriefFile[]; unresolved: Array<{ asked: string; matches: number }>; refused: number };
  tests: { basis: Basis; items: Array<{ file: string; reason: string; for: string[] }> };
  gates: { basis: Basis; items: Gate[] };
  ci: { basis: Basis; commit: string | null; onMain: boolean; failed: number; pending: number; passed: number; total: number; failures: BriefFailure[]; unexplained: number };
  constraints: Coded[];
  steps: Coded[];
  /** The check runs the Owner may start on GitHub, prepared from the commands above; or why there are none. */
  runs: PreparedRuns;
  /** The checkout the map was read from, and whether it is the subject's own head. */
  checkout: { basis: Basis; commit: string | null; isSubjectHead: boolean | null };
}

const DEV: readonly ObjectiveKind[] = ['WORK_ITEM', 'CI_TRIAGE'];
export const isDevelopment = (o: Objective): boolean => !!o.kind && DEV.includes(o.kind);

/** The evidence lines citing this run's readings of these tools. */
const citeOf = (f: PlatformFacts, ...tools: OfficeReadTool[]): Coded[] => f.readings
  .filter((r) => tools.includes(r.tool))
  .map((r) => ({ code: 'TOOL_READING', tool: r.tool, seq: r.seq, digest: r.digest, available: r.available }));
const unreadOf = (f: PlatformFacts, ...tools: OfficeReadTool[]): Coded[] => f.readings
  .filter((r) => tools.includes(r.tool) && !r.available)
  .map((r) => ({ code: 'READING_UNAVAILABLE', tool: r.tool }));

const fileOf = (location: string): string => location.replace(/:\d+(:\d+)?$/, '');

// ── what each development tool is asked ──────────────────────────────────────

/** The paths an objective's readings name, in order: the subject's text, its changed files, the CI log's failing suites and locations. */
export function pathsNamed(f: PlatformFacts): Array<{ path: string; from: PathOrigin }> {
  const out: Array<{ path: string; from: PathOrigin }> = [];
  const add = (path: string, from: PathOrigin): void => { if (path && out.length < 60) out.push({ path, from }); };
  for (const p of f.workItem?.named ?? []) add(p, 'ISSUE_TEXT');
  const files = f.workItem?.pull?.files;
  if (files?.state === 'READ') for (const x of files.value.items.slice(0, 30)) add(x.path, 'PULL_FILES');
  for (const x of f.ci?.failures ?? []) if (x.log?.state === 'READ') for (const p of [...x.log.value.suites, ...x.log.value.locations.map(fileOf)]) add(p, 'CI_LOG');
  return out;
}

/**
 * What a development tool is asked, from the objective and the readings before it. Null for every other tool, and for
 * readCiResults when nothing names a commit (it then reads main's head).
 */
export function inputFor(tool: OfficeReadTool, o: Objective, f: PlatformFacts): ReadInput | null {
  // A hand-off reads the brief of the objective it was started from, and that brief's subject (handoff.ts).
  if (o.kind === 'IMPLEMENTATION') return tool === 'readApprovedBrief' && o.source ? { source: o.source } : tool === 'readWorkItem' && o.subject ? { subject: o.subject } : null;
  if (!isDevelopment(o)) return null;
  switch (tool) {
    case 'readWorkItem': return o.subject ? { subject: o.subject } : null;
    case 'readCiResults': {
      const head = f.workItem?.pull?.headSha;
      return head && /^[0-9a-f]{40}$/.test(head) ? { commit: head } : null;
    }
    case 'readCodebaseMap': {
      const paths = [...new Set(pathsNamed(f).map((p) => p.path))].slice(0, 40);
      const steps = [...new Set((f.ci?.failures ?? []).map((x) => x.step).filter((s): s is string => !!s))].slice(0, 6);
      return { paths, steps };
    }
    default: return null;
  }
}

// ── the Project Manager's reading of the subject ─────────────────────────────

export function subjectFindings(o: Objective, f: PlatformFacts): { findings: Coded[]; evidence: Coded[]; limitations: Coded[] } {
  const findings: Coded[] = [...unreadOf(f, 'readWorkItem')];
  const w = f.workItem;
  const limitations: Coded[] = [];
  if (!o.subject) findings.push({ code: 'NO_SUBJECT_MAIN_CI' });
  if (w) {
    findings.push({ code: w.kind === 'PULL' ? 'SUBJECT_PULL' : 'SUBJECT_ISSUE', number: w.number, state: w.state, comments: w.comments, labels: w.labels.length });
    if (w.state === 'closed') findings.push({ code: 'SUBJECT_CLOSED', number: w.number });
    findings.push(w.named.length ? { code: 'SUBJECT_NAMES_PATHS', count: w.named.length } : { code: 'SUBJECT_NAMES_NO_PATH' });
    findings.push(w.acceptance.length ? { code: 'ACCEPTANCE_CRITERIA', count: w.acceptance.length } : { code: 'NO_ACCEPTANCE_CRITERIA' });
    if (w.pull) {
      const files = w.pull.files;
      if (files.state === 'READ') {
        findings.push({ code: 'PULL_CHANGES_FILES', count: files.value.items.length, ...(files.value.truncated ? { more: true } : {}) });
        for (const area of files.value.areas) findings.push({ code: 'PULL_REQUEST_NEEDS_OWNER_REVIEW', pr: w.number, area });
      } else {
        findings.push({ code: 'PULL_FILES_UNREAD', reason: files.state });
      }
      if (w.pull.merged) findings.push({ code: 'PULL_ALREADY_MERGED', number: w.number });
    }
    if (w.body.truncated) limitations.push({ code: 'BODY_TRUNCATED' });
    if (w.body.redactions) limitations.push({ code: 'BODY_REDACTED', count: w.body.redactions });
    limitations.push({ code: 'SUBJECT_TEXT_UNTRUSTED' });
  }
  return { findings, evidence: citeOf(f, 'readWorkItem'), limitations };
}

// ── the brief ────────────────────────────────────────────────────────────────

/** A branch name for the work, by rule: the pull request's own branch, else issue-<n>-<words of its title>, else main's fix. */
export function branchFor(kind: 'WORK_ITEM' | 'CI_TRIAGE', w: WorkItemReading | null, ci: CiReading | null): DevelopmentBrief['branch'] {
  if (w?.pull?.headRef && w.state === 'open' && !w.pull.merged) return { basis: 'READ', name: w.pull.headRef };
  if (w) {
    // At most six words and forty characters, cut between words, never inside one.
    const words = w.title.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().split(' ').filter(Boolean).slice(0, 6)
      .reduce((acc, x) => (acc && `${acc}-${x}`.length > 40 ? acc : acc ? `${acc}-${x}` : x.slice(0, 40)), '');
    return { basis: 'RULE', name: `claude/issue-${w.number}${words ? `-${words}` : ''}` };
  }
  return { basis: 'RULE', name: kind === 'CI_TRIAGE' && ci ? `claude/fix-main-ci-${ci.commit.slice(0, 7)}` : 'claude/fix-main-ci' };
}

function reproduceFor(failure: CiReading['failures'][number], map: CodebaseMapReading | null): BriefFailure['reproduce'] {
  // The files Jest reported as failing; only a log that names none falls back to where its stack traces point.
  const log = failure.log?.state === 'READ' ? failure.log.value : null;
  const files = !log ? [] : log.suites.length ? log.suites : log.locations.map(fileOf).filter((p) => /^tests\/.*\.test\.[cm]?[jt]s$/.test(p));
  const tests = [...new Set(files)];
  if (tests.length) {
    return { basis: 'LOG', commands: tests.slice(0, 3).map((t) => (/\.integration\.test\./.test(t) ? `npx jest --runInBand --ci ${t}` : `npx jest --ci ${t}`)) };
  }
  const run = failure.step ? map?.ciSteps.find((s) => s.name === failure.step)?.run ?? null : null;
  return run ? { basis: 'CI_STEP', commands: run } : null;
}

export function developmentBrief(o: Objective, f: PlatformFacts): DevelopmentBrief {
  const kind = (o.kind === 'CI_TRIAGE' ? 'CI_TRIAGE' : 'WORK_ITEM') as DevelopmentBrief['kind'];
  const w = f.workItem;
  const ci = f.ci;
  const map = f.codebase;
  const subjectRead = !!w;
  const origins = pathsNamed(f);
  const files: BriefFile[] = (map?.paths ?? []).map((p) => ({
    path: p.path, area: p.area, securityCritical: p.securityCritical, ownerRule: p.ownerRule, tests: p.tests.length,
    from: [...new Set(origins.filter((x) => x.path === p.asked || x.path === p.path).map((x) => x.from))],
  }));
  const testMap = new Map<string, { file: string; reason: string; for: string[] }>();
  for (const p of map?.paths ?? []) {
    for (const t of p.tests) {
      const row = testMap.get(t.file) ?? { file: t.file, reason: t.reason, for: [] };
      if (!row.for.includes(p.path)) row.for.push(p.path);
      testMap.set(t.file, row);
    }
  }
  const failures: BriefFailure[] = (ci?.failures ?? []).map((x) => ({
    check: x.check, step: x.step, failureClass: x.failureClass, classBasis: x.basis,
    tests: x.log?.state === 'READ' ? x.log.value.tests : [], locations: x.log?.state === 'READ' ? x.log.value.locations : [],
    action: FAILURE_ACTION[x.failureClass], reproduce: reproduceFor(x, map),
  }));

  const areas = new Set(files.map((x) => x.area));
  const pullAreas = w?.pull?.files.state === 'READ' ? w.pull.files.value.areas : [];
  const constraints: Coded[] = [
    { code: 'OWNER_APPROVAL_BEFORE_MERGE', basis: 'RULE' },
    { code: 'NEVER_WEAKEN_TESTS', basis: 'RULE' },
    { code: 'SUBJECT_TEXT_IS_DATA', basis: 'RULE' },
  ];
  if (areas.has('MIGRATION') || pullAreas.includes('MIGRATION')) constraints.push({ code: 'NO_MIGRATION_WITHOUT_APPROVAL', basis: 'RULE' });
  const owned = files.filter((x) => x.securityCritical);
  if (owned.length) constraints.push({ code: 'CODE_OWNER_REVIEW', basis: 'READ', count: owned.length });
  if (areas.has('UI') || areas.has('I18N')) constraints.push({ code: 'ALL_LOCALES_SAME_CHANGE', basis: 'RULE' });
  if (files.some((x) => /\/generated\//.test(x.path))) constraints.push({ code: 'REGENERATE_NOT_HAND_EDIT', basis: 'RULE' });
  const gates = map?.gates ?? [];
  if (gates.some((g) => g.code === 'LAB_PINS')) constraints.push({ code: 'REPIN_LAB_DIGESTS', basis: 'RULE' });
  if (failures.some((x) => x.failureClass === 'SECRET_FOUND')) constraints.push({ code: 'ROTATE_BEFORE_ANYTHING', basis: 'RULE' });

  const branch = branchFor(kind, w, ci);
  const steps: Coded[] = kind === 'CI_TRIAGE'
    ? [
      { code: 'REPRODUCE', count: failures.filter((x) => x.reproduce).length },
      { code: 'FIX_EACH_FAILURE', count: failures.length },
      { code: 'RUN_GATES', count: gates.length },
      { code: 'PUSH_TO_BRANCH', branch: branch.name },
      { code: 'OWNER_DECISION' },
    ]
    : [
      { code: 'CONFIRM_SCOPE', criteria: w?.acceptance.length ?? 0 },
      { code: 'CREATE_BRANCH', branch: branch.name },
      { code: 'CHANGE_FILES', count: files.length },
      { code: 'RUN_GATES', count: gates.length },
      { code: 'OPEN_PULL_REQUEST' },
      { code: 'OWNER_DECISION' },
    ];

  const headSha = w?.pull?.headSha || null;
  return {
    kind,
    subject: w
      ? { basis: 'READ', kind: w.kind, number: w.number, title: w.title, state: w.state, labels: w.labels, headRef: w.pull?.headRef || null, headSha }
      : { basis: o.subject ? 'NOT_AVAILABLE' : 'READ', kind: o.subject ? 'ISSUE' : 'MAIN', number: o.subject ?? null, title: null, state: null, labels: [], headRef: null, headSha: null },
    acceptance: { basis: subjectRead ? 'READ' : 'NOT_AVAILABLE', items: w?.acceptance ?? [] },
    branch,
    files: { basis: map ? 'READ' : 'NOT_AVAILABLE', items: files, unresolved: map?.unresolved ?? [], refused: map?.refused.length ?? 0 },
    tests: { basis: map ? 'READ' : 'NOT_AVAILABLE', items: [...testMap.values()].slice(0, 24) },
    gates: { basis: map ? 'READ' : 'NOT_AVAILABLE', items: gates },
    ci: ci
      ? { basis: 'READ', commit: ci.commit, onMain: ci.branch === 'main', failed: ci.summary.failed, pending: ci.summary.pending, passed: ci.summary.passed, total: ci.summary.total, failures, unexplained: ci.unexplained }
      : { basis: 'NOT_AVAILABLE', commit: null, onMain: !headSha, failed: 0, pending: 0, passed: 0, total: 0, failures: [], unexplained: 0 },
    constraints,
    steps,
    runs: prepareRuns(f.runId, w, o.subject && !w ? null : ci, failures.filter((x) => x.reproduce).map((x) => ({ check: x.check, commands: x.reproduce?.commands ?? [] })), gates),
    checkout: { basis: map ? 'READ' : 'NOT_AVAILABLE', commit: map?.commit ?? null, isSubjectHead: map?.commit && headSha ? map.commit === headSha : null },
  };
}

// ── Software Engineering, for a development task ─────────────────────────────

export interface DevelopmentEngineering { findings: Coded[]; workItems: WorkItem[]; evidence: Coded[]; limitations: Coded[]; brief: DevelopmentBrief }

export function developmentEngineering(o: Objective, f: PlatformFacts, criteria: number[]): DevelopmentEngineering {
  const brief = developmentBrief(o, f);
  const findings: Coded[] = [...unreadOf(f, 'readCiResults', 'readCodebaseMap')];
  const workItems: WorkItem[] = [];
  const b = brief;
  if (b.ci.basis === 'READ') {
    findings.push({ code: b.ci.onMain ? 'MAIN_CI' : 'SUBJECT_CI', passed: b.ci.passed, total: b.ci.total, failed: b.ci.failed, pending: b.ci.pending, commit: (b.ci.commit ?? '').slice(0, 12) });
    b.ci.failures.forEach((x, i) => {
      findings.push({ code: 'CI_FAILURE', check: x.check, step: x.step, failureClass: x.failureClass, basis: x.classBasis });
      workItems.push({ id: `dev-ci-${i + 1}`, code: 'FIX_FAILING_CHECK', check: x.check, milestone: 'build', criteria });
    });
    if (b.ci.unexplained) findings.push({ code: 'CI_FAILURES_NOT_EXPLAINED', count: b.ci.unexplained });
    if (o.kind === 'CI_TRIAGE' && b.ci.failed === 0) findings.push({ code: b.ci.pending ? 'CI_STILL_RUNNING' : 'NO_FAILED_CHECK', pending: b.ci.pending });
  }
  if (b.files.basis === 'READ') {
    findings.push({ code: 'FILES_MAPPED', count: b.files.items.length, tests: b.tests.items.length, gates: b.gates.items.length });
    if (b.files.unresolved.length) findings.push({ code: 'PATHS_NOT_FOUND', count: b.files.unresolved.length });
    if (b.files.refused) findings.push({ code: 'PATHS_REFUSED', count: b.files.refused });
    const owned = b.files.items.filter((x) => x.securityCritical).length;
    if (owned) findings.push({ code: 'FILES_NEED_CODE_OWNER', count: owned });
    const untested = b.files.items.filter((x) => x.tests === 0 && x.area !== 'DOCS').length;
    if (untested) findings.push({ code: 'FILES_WITHOUT_TESTS', count: untested });
  }
  findings.push(b.runs.refused ? { code: 'NO_RUN_PREPARED', reason: b.runs.refused } : { code: 'RUNS_PREPARED', count: b.runs.items.length, commit: (b.runs.sha ?? '').slice(0, 12) });
  if (o.kind === 'WORK_ITEM' && b.subject.number) {
    workItems.unshift({ id: `dev-implement-${b.subject.number}`, code: b.subject.kind === 'PULL' ? 'COMPLETE_PULL_REQUEST' : 'IMPLEMENT_ISSUE', subject: b.subject.number, milestone: 'build', criteria });
  }
  workItems.push({ id: 'dev-gates', code: 'RUN_GATES', milestone: 'verify', criteria });
  workItems.push({ id: 'dev-owner', code: 'OWNER_REVIEW_AND_MERGE_DECISION', milestone: 'decide', criteria });
  const limitations: Coded[] = [{ code: 'BRIEF_NOT_CODE' }, { code: 'TESTS_BY_IMPORT_OR_NAME' }, ...(b.runs.items.length ? [{ code: 'RUNS_STARTED_BY_OWNER' }] : [])];
  if (b.checkout.isSubjectHead === false) limitations.push({ code: 'CHECKOUT_NOT_SUBJECT_HEAD', checkout: (b.checkout.commit ?? '').slice(0, 12) });
  if (b.ci.failures.length) limitations.push({ code: 'LOG_EXCERPT_ONLY' });
  if (f.codebase?.truncated) limitations.push({ code: 'MAP_TRUNCATED' });
  return { findings, workItems, brief, evidence: [{ code: 'BRIEF_WRITTEN', files: b.files.items.length, gates: b.gates.items.length }, ...citeOf(f, 'readCiResults', 'readCodebaseMap')], limitations };
}

// ── Quality Assurance, for a development task ────────────────────────────────

export type DevCheck = { code: string; ok: boolean; severity: 'BLOCKING' | 'WARNING'; params?: Record<string, unknown> };

/** The brief's own review: the subject was read, the codebase mapped, and the brief names files, tests and gates. */
export function developmentChecks(o: Objective, brief: DevelopmentBrief | undefined): DevCheck[] {
  const checks: DevCheck[] = [];
  const check = (code: string, ok: boolean, severity: 'BLOCKING' | 'WARNING', params?: Record<string, unknown>) => checks.push({ code, ok, severity, ...(params ? { params } : {}) });
  if (!brief) { check('BRIEF_PRESENT', false, 'BLOCKING'); return checks; }
  if (o.subject) {
    check('SUBJECT_READ', brief.subject.basis === 'READ', 'BLOCKING', { subject: o.subject });
    if (brief.subject.basis === 'READ') check('SUBJECT_OPEN', brief.subject.state === 'open', 'WARNING', { subject: o.subject });
  }
  check('CODEBASE_MAPPED', brief.files.basis === 'READ', 'BLOCKING');
  if (o.kind === 'WORK_ITEM') {
    check('BRIEF_NAMES_FILES', brief.files.items.length > 0, 'WARNING', { files: brief.files.items.length });
    check('BRIEF_NAMES_TESTS', brief.tests.items.length > 0, 'WARNING', { tests: brief.tests.items.length });
    check('ACCEPTANCE_CRITERIA_STATED', brief.acceptance.items.length > 0, 'WARNING', { criteria: brief.acceptance.items.length });
  }
  if (o.kind === 'CI_TRIAGE') {
    const unclassified = brief.ci.failures.filter((x) => x.failureClass === 'UNCLASSIFIED').length;
    check('FAILURES_CLASSIFIED', brief.ci.basis === 'READ' && unclassified === 0 && brief.ci.unexplained === 0, 'WARNING', { unclassified, unexplained: brief.ci.unexplained });
    check('FAILURES_REPRODUCIBLE', brief.ci.failures.every((x) => !!x.reproduce), 'WARNING', { missing: brief.ci.failures.filter((x) => !x.reproduce).length });
  }
  // Conditions on the change itself, which the Owner sees before approving the brief.
  const codes = new Set(brief.constraints.map((c) => c.code));
  if (codes.has('NO_MIGRATION_WITHOUT_APPROVAL')) check('MIGRATION_NEEDS_SEPARATE_APPROVAL', false, 'WARNING');
  if (codes.has('CODE_OWNER_REVIEW')) check('CODE_OWNER_REVIEW_REQUIRED', false, 'WARNING', { files: brief.files.items.filter((x) => x.securityCritical).length });
  return checks;
}
