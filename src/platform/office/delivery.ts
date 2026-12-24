// The office's delivery readings: GitHub's open work, main's CI and the deployment
// ─────────────────────────────────────────────────────────────────────────────
// Six readers behind six read-only tools (tools.ts), reached only through
// egress.ts: anonymous GETs to a fixed list of places, within a request budget.
//
//   readGitHubWork   open pull requests (and the files each changes) and open issues
//   readCiResults    the check runs on main's head; for a failed job, the step that
//                    failed and what its log says, classified by fixed rules
//   readDeployment   the deploy workflow's last run on main, production's public
//                    health, and the commit production runs where it publishes one;
//                    each part read on its own, so a GitHub limit hides no health
//   readWorkItem     one issue or pull request the Owner names (Office M4): its
//                    state, labels, the text of its body as lines, the paths it
//                    names and its acceptance criteria; for a pull request, its head
//                    and the files it changes
//   readDispatchResult  the run of office-reproduce.yml the Owner started for one
//                    prepared request (Office M4b-1): its conclusion, the step that
//                    failed and the one line it published, judged by reproduce.ts.
//                    No log is read for it
//   readImplementation  the pull request that carries one hand-off (Office M5-1): found
//                    by the hand-off's own branch or its marker line, with its head,
//                    its changed files, its reviews and the rules main asks of it.
//                    Its description is searched for the marker and not kept
//
// What GitHub and production send is untrusted. Each reader keeps only the fields
// it names, bounds every list and string, strips control and direction-override
// characters, masks anything shaped like a secret or an e-mail address, and drops
// people: no login, author, e-mail or avatar leaves this file, and no body but the
// one work item the Owner named, kept as bounded, cleaned lines of text. Nothing read
// is followed as an instruction, here or anywhere after it. Where a source cannot
// be read the reading says which and why, with a fixed code; nothing is estimated.

import { scrubString } from '../../utils/log-redaction';
import { EgressBudget, EgressGap, getJson, getLogLines, githubUrl, HEALTH_URL, OFFICE_REPOSITORY } from './egress';
import { HANDOFF_BASE, HANDOFF_BRANCH, markerIn, type HandoffRef, type MarkerState } from './handoff';
import {
  judge, parseResultLine, REPRODUCE_JOB, REPRODUCE_LINE_TITLE, REPRODUCE_WORKFLOW,
  type DispatchOutcome, type LineReading, type RecordedJob, type RecordedRun, type ReproduceRequest, type ResultLine,
} from './reproduce';

export const DELIVERY_LIMITS = Object.freeze({
  pulls: 10, issues: 10, pullsWithFiles: 5, filesPerPull: 100, labels: 8, checks: 50, failuresExplained: 2,
  title: 200, name: 120, path: 200, excerptLines: 24, excerptLineChars: 240, tests: 5, locations: 5, suites: 5,
  bodyChars: 20_000, bodyLines: 60, bodyLineChars: 240, named: 20, acceptance: 10,
  dispatchRuns: 30, annotations: 50,
  handoffPulls: 5, recentPulls: 10, reviews: 100, requiredChecks: 20,
});

/** A part of a reading that could not be read, and why. */
export type PartGap = EgressGap;
export type Part<T> = { state: 'READ'; value: T } | { state: PartGap };

/** Paths whose change waits for the Owner: a migration (D2), the CI and deploy workflows, the agents' governance. */
export type PathArea = 'MIGRATION' | 'WORKFLOW' | 'AGENT_GOVERNANCE';
const AREAS: Array<[PathArea, RegExp]> = [
  ['MIGRATION', /^prisma\/(migrations\/|schema\.prisma$)/],
  ['WORKFLOW', /^\.github\//],
  ['AGENT_GOVERNANCE', /^src\/platform\/(agents|loops)\//],
];
export const areasOf = (paths: string[]): PathArea[] => AREAS.filter(([, re]) => paths.some((p) => re.test(p))).map(([a]) => a);

export interface ChangedFile { path: string; status: string; additions: number; deletions: number }
export interface PullRow {
  number: number; title: string; draft: boolean; baseRef: string; headSha: string; labels: string[]; updatedAt: string;
  files: Part<{ items: ChangedFile[]; truncated: boolean; areas: PathArea[] }> | null;
}
export interface IssueRow { number: number; title: string; labels: string[]; updatedAt: string; comments: number }
export interface GitHubWorkReading {
  repository: string;
  pulls: PullRow[];
  issues: IssueRow[];
  /** The page sizes read: at most this many pull requests and issues, the most recently updated. */
  pageSize: { pulls: number; issues: number };
  /** True when the list was cut at its limit: more open items may exist. */
  morePulls: boolean;
  moreIssues: boolean;
  requests: number;
}

export type CheckConclusion = 'success' | 'failure' | 'neutral' | 'cancelled' | 'skipped' | 'timed_out' | 'action_required' | 'stale' | 'startup_failure' | null;
/** A check's status as GitHub reports it; `waiting` is a job held at an environment's approval gate. */
export type CheckStatus = 'completed' | 'in_progress' | 'queued' | 'waiting' | 'requested' | 'pending';
export interface CheckRow { name: string; status: CheckStatus; conclusion: CheckConclusion; app: string }
export type CiFailureClass =
  | 'PINNED_DIGEST_MOVED' | 'TYPE_ERROR' | 'UNTRANSLATED_TEXT' | 'SECRET_FOUND' | 'TEST_TIMEOUT' | 'TEST_ASSERTION'
  | 'DEPENDENCY_AUDIT' | 'BROWSER_PROOF' | 'DATABASE_TESTS' | 'BUILD' | 'UNCLASSIFIED';
export interface LogScan { lines: number; bytes: number; truncated: boolean; excerpt: string[]; tests: string[]; /** The test files Jest itself reported as FAIL. */ suites: string[]; locations: string[]; redactions: number; signals: CiFailureClass[] }
export interface CiFailure {
  check: string;
  job: number | null;
  step: string | null;
  failureClass: CiFailureClass;
  /** What the class rests on: the log, the failed step's name, or nothing that could be read. */
  basis: 'LOG' | 'STEP' | 'NONE';
  log: Part<LogScan> | null;
}
export interface CiReading {
  /** main for main's head; null for a commit the Owner's objective named (a pull request's head). */
  branch: 'main' | null;
  commit: string;
  checks: CheckRow[];
  /** pending: queued or running. waiting: held for an approval (the restore drill's, say), which is not a result. */
  summary: { total: number; passed: number; failed: number; pending: number; waiting: number; skipped: number };
  failures: CiFailure[];
  /** Failed checks not explained, beyond the limit. */
  unexplained: number;
  requests: number;
}
/** One issue or pull request, as GitHub answered for the number the Owner named. Untrusted text inside. */
export interface WorkItemReading {
  number: number;
  kind: 'ISSUE' | 'PULL';
  state: 'open' | 'closed';
  title: string;
  labels: string[];
  updatedAt: string;
  comments: number;
  /** The body as text, line by line: each line cleaned, masked and bounded. Never markup, never an instruction. */
  body: { lines: string[]; truncated: boolean; redactions: number };
  /** File paths and file names the body names, in the order it names them; readCodebaseMap checks them in the checkout. */
  named: string[];
  /** The items under the body's "Done when" or "Acceptance criteria" heading, as written. */
  acceptance: string[];
  /** For a pull request: its head, its base and what it changes. sameRepository: its head is on a branch here, not on a fork. */
  pull: { draft: boolean; merged: boolean; sameRepository: boolean; baseRef: string; headRef: string; headSha: string; files: Part<{ items: ChangedFile[]; truncated: boolean; areas: PathArea[] }> } | null;
  requests: number;
}
/** One prepared run, as GitHub recorded it, and what that amounts to. */
export interface DispatchReading {
  request: ReproduceRequest;
  outcome: DispatchOutcome;
  /** For a check that passed or failed: whether the run's own line confirms the commit and the test files. */
  confirmed: boolean | null;
  run: RecordedRun | null;
  /** How many runs carry this request; the latest is read. */
  runs: number;
  /** The page of runs was full: a run older than those may exist. */
  windowFull: boolean;
  job: Part<RecordedJob> | null;
  line: Part<{ state: LineReading['state']; result: ResultLine | null }> | null;
  requests: number;
}
/** Who did something on GitHub, as its relation to this repository and nothing else: no login, name or avatar is kept. */
export type Actor = 'OWNER' | 'COLLABORATOR' | 'APP' | 'OTHER';
/** The pull request that carries one hand-off, as GitHub answers for it. Untrusted text inside. */
export interface ImplementationReading {
  handoff: string;
  /** How it was found: on the hand-off's own branch, or by the marker line on another; null when none carries it. */
  found: 'BRANCH' | 'MARKER' | null;
  /** How many pull requests carry it; the latest is read. */
  several: number;
  pull: {
    number: number; title: string; state: 'open' | 'closed'; draft: boolean; merged: boolean;
    baseRef: string; headRef: string; headSha: string; commits: number;
    /** GitHub's own answer; null while it has not worked it out. */
    conflicts: boolean | null;
    openedBy: Actor; marker: MarkerState; updatedAt: string; mergedAt: string | null;
    changed: Part<{ items: ChangedFile[]; truncated: boolean; areas: PathArea[] }>;
  } | null;
  /** Each reviewer's latest decision, without who they are: comments and dismissed reviews are not decisions. */
  reviews: Part<{ items: Array<{ state: 'APPROVED' | 'CHANGES_REQUESTED'; commit: string; by: Actor; at: string }>; comments: number; truncated: boolean }> | null;
  /** What main's branch rules ask of a pull request. */
  rules: Part<{ checks: string[]; approvals: number; codeOwners: boolean }> | null;
  requests: number;
}
export interface DeployRun { status: string; conclusion: string | null; commit: string; event: string; startedAt: string | null; updatedAt: string }
export interface DeploymentReading {
  workflow: 'deploy.yml';
  /** READ with null when the workflow has never run on main. */
  lastRun: Part<DeployRun | null>;
  mainCommit: Part<string>;
  /** The last deploy run was for main's head: true or false when both are known, null otherwise. */
  deployedIsMainHead: boolean | null;
  health: Part<{ status: number; ok: boolean; env: string | null; uptimeSec: number | null; ms: number }>;
  /** Production publishes no commit on its public health endpoint today; NOT_PUBLISHED says so. */
  runningCommit: { state: 'READ'; value: string } | { state: 'NOT_PUBLISHED' };
  requests: number;
}

// ── cleaning what comes back ─────────────────────────────────────────────────

const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g;
const EXTRA_SECRETS: Array<[RegExp, string]> = [
  [/\b(gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/g, '[REDACTED_TOKEN]'],
  [/\b(AKIA|ASIA)[A-Z0-9]{16}\b/g, '[REDACTED_KEY]'],
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(-----END [A-Z ]*PRIVATE KEY-----|$)/g, '[REDACTED_PRIVATE_KEY]'],
  [/\bhttps?:\/\/[^\s/@:]+:[^\s/@]+@/gi, 'https://[REDACTED]@'],
  [/\b(password|passwd|secret|token|api[_-]?key|client[_-]?secret)(\s*[=:]\s*)("[^"]*"|'[^']*'|\S+)/gi, '$1$2[REDACTED]'],
  [/([?&](sig|signature|token|code)=)[^&\s]+/gi, '$1[REDACTED]'],
];

/** Mask secrets and e-mail addresses (the platform's own log redaction, and the shapes a CI log adds). */
export function redactText(s: string): { text: string; redactions: number } {
  let text = s;
  let redactions = 0;
  for (const [re, rep] of EXTRA_SECRETS) {
    const found = text.match(re)?.length ?? 0;
    if (found) { redactions += found; text = text.replace(re, rep); }
  }
  const scrubbed = scrubString(text);
  if (scrubbed !== text) redactions += 1;
  return { text: scrubbed, redactions };
}

/** Untrusted text as the office keeps it: one line, no control or direction characters, masked, bounded. */
export function clean(v: unknown, max: number): string {
  const s = typeof v === 'string' ? v : '';
  const flat = s.replace(/[\r\n\t]+/g, ' ').replace(CONTROL, '').replace(/\s{2,}/g, ' ').trim();
  const { text } = redactText(flat);
  return [...text].length > max ? `${[...text].slice(0, max - 1).join('')}…` : text;
}
const int = (v: unknown): number => (Number.isSafeInteger(v) && (v as number) >= 0 ? (v as number) : 0);
const sha = (v: unknown): string | null => (typeof v === 'string' && /^[0-9a-f]{40}$/.test(v) ? v : null);
const iso = (v: unknown): string | null => (typeof v === 'string' && /^\d{4}-\d\d-\d\dT[\d:.]+Z$/.test(v) ? v : null);
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const labelsOf = (v: unknown): string[] => arr(v).map((l) => clean(obj(l).name, 50)).filter(Boolean).slice(0, DELIVERY_LIMITS.labels);
const FILE_STATUS = new Set(['added', 'removed', 'modified', 'renamed', 'copied', 'changed', 'unchanged']);
const CONCLUSIONS = new Set(['success', 'failure', 'neutral', 'cancelled', 'skipped', 'timed_out', 'action_required', 'stale', 'startup_failure']);
const FAILED = new Set(['failure', 'timed_out', 'startup_failure', 'cancelled', 'action_required']);
const STATUSES = new Set<CheckStatus>(['completed', 'in_progress', 'queued', 'waiting', 'requested', 'pending']);

/** A thrown reader is a fixed code: the caller records it, nothing is guessed. */
export class SourceGap extends Error {
  constructor(readonly gap: EgressGap) { super(gap); }
}
async function must(url: string, budget: EgressBudget): Promise<unknown> {
  const got = await getJson(url, budget);
  if (!got.ok) throw new SourceGap(got.gap);
  return got.value;
}
/** One part of a reading. `shape` answers undefined for an answer that is not what GitHub documents. */
async function part<T>(url: string, budget: EgressBudget, shape: (v: unknown) => T | undefined): Promise<Part<T>> {
  const got = await getJson(url, budget);
  if (!got.ok) return { state: got.gap };
  const v = shape(got.value);
  return v === undefined ? { state: 'MALFORMED' } : { state: 'READ', value: v };
}

/** The files a pull request changes: path, status and line counts, at most one page. */
function filesOf(n: number, budget: EgressBudget): Promise<Part<{ items: ChangedFile[]; truncated: boolean; areas: PathArea[] }>> {
  const L = DELIVERY_LIMITS;
  return part(githubUrl(`/pulls/${n}/files`, { per_page: L.filesPerPull }), budget, (v) => {
    if (!Array.isArray(v)) return undefined;
    const items = v.slice(0, L.filesPerPull).map((f) => {
      const o = obj(f);
      const status = typeof o.status === 'string' && FILE_STATUS.has(o.status) ? o.status : 'changed';
      return { path: clean(o.filename, L.path), status, additions: int(o.additions), deletions: int(o.deletions) };
    }).filter((f) => f.path);
    return { items, truncated: v.length >= L.filesPerPull, areas: areasOf(items.map((f) => f.path)) };
  });
}

// ── readGitHubWork ───────────────────────────────────────────────────────────

export async function readGitHubWork(budget = new EgressBudget()): Promise<GitHubWorkReading> {
  const L = DELIVERY_LIMITS;
  const rawPulls = arr(await must(githubUrl('/pulls', { state: 'open', sort: 'updated', direction: 'desc', per_page: L.pulls }), budget));
  const rawIssues = arr(await must(githubUrl('/issues', { state: 'open', sort: 'updated', direction: 'desc', per_page: L.issues * 2 }), budget));
  const pulls: PullRow[] = rawPulls.slice(0, L.pulls).map((p) => {
    const o = obj(p);
    return {
      number: int(o.number), title: clean(o.title, L.title), draft: o.draft === true,
      baseRef: clean(obj(o.base).ref, 100), headSha: sha(obj(o.head).sha) ?? '', labels: labelsOf(o.labels),
      updatedAt: iso(o.updated_at) ?? '', files: null,
    };
  }).filter((p) => p.number > 0);
  for (const p of pulls.slice(0, L.pullsWithFiles)) p.files = await filesOf(p.number, budget);
  // The issues endpoint lists pull requests too; an issue here is one that is not.
  const onlyIssues = rawIssues.filter((i) => !obj(i).pull_request);
  const issues: IssueRow[] = onlyIssues.slice(0, L.issues).map((i) => {
    const o = obj(i);
    return { number: int(o.number), title: clean(o.title, L.title), labels: labelsOf(o.labels), updatedAt: iso(o.updated_at) ?? '', comments: int(o.comments) };
  }).filter((i) => i.number > 0);
  return {
    repository: OFFICE_REPOSITORY, pulls, issues, pageSize: { pulls: L.pulls, issues: L.issues },
    morePulls: rawPulls.length >= L.pulls, moreIssues: onlyIssues.length > L.issues || rawIssues.length >= L.issues * 2,
    requests: budget.used,
  };
}

// ── readCiResults ────────────────────────────────────────────────────────────

/** What a failed step's name says about the failure, when its log cannot. Fixed, in this order. */
const STEP_CLASSES: Array<[RegExp, CiFailureClass]> = [
  [/gitleaks|secret/i, 'SECRET_FOUND'],
  [/typecheck|\btsc\b/i, 'TYPE_ERROR'],
  [/i18n|locali[sz]/i, 'UNTRANSLATED_TEXT'],
  [/npm audit|\baudit\b/i, 'DEPENDENCY_AUDIT'],
  [/browser|design proof|playwright|\baxe\b/i, 'BROWSER_PROOF'],
  [/postgres/i, 'DATABASE_TESTS'],
  [/\bbuild\b/i, 'BUILD'],
  [/\btest/i, 'TEST_ASSERTION'],
];
export const classOfStep = (step: string | null): CiFailureClass | null => (step ? STEP_CLASSES.find(([re]) => re.test(step))?.[1] ?? null : null);

/** What a log line shows, by fixed patterns. The most specific class a log shows wins. */
const LOG_ORDER: CiFailureClass[] = ['PINNED_DIGEST_MOVED', 'TYPE_ERROR', 'UNTRANSLATED_TEXT', 'SECRET_FOUND', 'TEST_TIMEOUT', 'TEST_ASSERTION'];
const ANSI = /\u001b\[[0-9;]*[A-Za-z]/g;
const STAMP = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z\s?/;
const MARKER = /##\[error\]|✕|\bExpected\b:|\bReceived\b:|●\s.+›|error TS\d{4}|Tests:\s+\d+ failed|leaks found|still read as English|Exceeded timeout/;

/** Scan a log as it streams: bounded excerpt, failing tests, file locations and the classes it shows. */
export function logScanner(): { line: (raw: string) => void; result: (bytes: number, truncated: boolean) => LogScan } {
  const L = DELIVERY_LIMITS;
  const excerpt: string[] = [];
  const tests: string[] = [];
  const suites: string[] = [];
  // A passing suite prints stack traces too, from what it logs: no place in its output, or in its file, is where a job failed.
  const places: string[] = [];
  const passed = new Set<string>();
  let inPassing = false;
  const signals = new Set<CiFailureClass>();
  let lines = 0;
  let redactions = 0;
  let expectedHashAt = -10;
  const keep = (s: string) => {
    if (excerpt.length >= L.excerptLines) return;
    const r = redactText(s);
    redactions += r.redactions;
    const t = clean(r.text, L.excerptLineChars);
    if (t) excerpt.push(t);
  };
  return {
    line(raw: string) {
      lines += 1;
      const s = raw.replace(ANSI, '').replace(STAMP, '').replace(CONTROL, '').trimEnd();
      if (/^\s*Expected:\s*"[0-9a-f]{64}"\s*$/.test(s)) expectedHashAt = lines;
      if (/^\s*Received:\s*"[0-9a-f]{64}"\s*$/.test(s) && lines - expectedHashAt <= 3) signals.add('PINNED_DIGEST_MOVED');
      if (/error TS\d{4}:/.test(s)) signals.add('TYPE_ERROR');
      if (/still read as English|localization problem/i.test(s)) signals.add('UNTRANSLATED_TEXT');
      if (/leaks found:\s*[1-9]/i.test(s)) signals.add('SECRET_FOUND');
      if (/Exceeded timeout of \d+ ?ms/.test(s)) signals.add('TEST_TIMEOUT');
      const verdict = /^(FAIL|PASS)\s+(tests\/[A-Za-z0-9._\/-]{1,160}\.test\.[cm]?[jt]s)(?:\s+\([\d.]+ m?s\))?$/.exec(s);
      if (verdict) inPassing = verdict[1] === 'PASS';
      else if (/^(?:Test Suites:|Summary of all failing tests|##\[)/.test(s)) inPassing = false;
      if (verdict?.[1] === 'PASS' && passed.size < 2_000) passed.add(verdict[2]);
      if (verdict?.[1] === 'FAIL' && suites.length < L.suites && !suites.includes(verdict[2])) suites.push(verdict[2]);
      const t = /^\s*●\s+(.+›.+)$/.exec(s);
      if (t) {
        signals.add('TEST_ASSERTION');
        const title = clean(t[1], 200);
        if (tests.length < L.tests && !tests.includes(title)) tests.push(title);
      }
      for (const m of s.matchAll(/\(((?:tests|src|lab|tools|scripts)\/[A-Za-z0-9._\/-]{1,160}:\d{1,6}):\d{1,5}\)/g)) {
        if (!inPassing && places.length < 500 && !places.includes(m[1])) places.push(m[1]);
      }
      if (MARKER.test(s)) keep(s.trim());
    },
    result(bytes: number, truncated: boolean): LogScan {
      const failedHere = (p: string): boolean => { const file = p.replace(/:\d+$/, ''); return suites.includes(file) || !passed.has(file); };
      const locations = places.filter(failedHere).slice(0, L.locations);
      return { lines, bytes, truncated, excerpt, tests, suites, locations, redactions, signals: LOG_ORDER.filter((c) => signals.has(c)) };
    },
  };
}

/** The class a failure gets: the most specific the log shows, else what the failed step's name says, else none. */
export function classify(step: string | null, log: LogScan | null): Pick<CiFailure, 'failureClass' | 'basis'> {
  if (log && log.signals.length) return { failureClass: log.signals[0], basis: 'LOG' };
  const byStep = classOfStep(step);
  return byStep ? { failureClass: byStep, basis: 'STEP' } : { failureClass: 'UNCLASSIFIED', basis: 'NONE' };
}

const jobOf = (detailsUrl: unknown, id: unknown): number | null => {
  // An Actions check run's id is its job's id; its details URL names the same job.
  const m = typeof detailsUrl === 'string' ? /\/actions\/runs\/\d+\/job\/(\d{1,16})$/.exec(detailsUrl) : null;
  const n = m ? Number(m[1]) : Number(id);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
};

/** The check runs on main's head or, when the objective names one, on that commit (a pull request's head). */
export async function readCiResults(budget = new EgressBudget(), opts: { commit?: string } = {}): Promise<CiReading> {
  const L = DELIVERY_LIMITS;
  const named = opts.commit === undefined ? null : sha(opts.commit);
  if (opts.commit !== undefined && !named) throw new SourceGap('MALFORMED');
  const commit = named ?? sha(obj(obj(await must(githubUrl('/branches/main'), budget)).commit).sha);
  if (!commit) throw new SourceGap('MALFORMED');
  const raw = arr(obj(await must(githubUrl(`/commits/${commit}/check-runs`, { per_page: L.checks, filter: 'latest' }), budget)).check_runs);
  const rows = raw.slice(0, L.checks).map((c) => {
    const o = obj(c);
    const conclusion = typeof o.conclusion === 'string' && CONCLUSIONS.has(o.conclusion) ? (o.conclusion as CheckConclusion) : null;
    return {
      row: { name: clean(o.name, L.name), status: STATUSES.has(o.status as CheckStatus) ? (o.status as CheckStatus) : 'pending', conclusion, app: clean(obj(o.app).slug, 60) } as CheckRow,
      job: obj(o.app).slug === 'github-actions' ? jobOf(o.details_url, o.id) : null,
    };
  }).sort((a, b) => (a.row.name < b.row.name ? -1 : a.row.name > b.row.name ? 1 : 0));
  const checks = rows.map((r) => r.row);
  const failedRows = rows.filter((r) => r.row.status === 'completed' && r.row.conclusion !== null && FAILED.has(r.row.conclusion));
  const failures: CiFailure[] = [];
  for (const f of failedRows.slice(0, L.failuresExplained)) {
    let step: string | null = null;
    let log: Part<LogScan> | null = null;
    if (f.job) {
      const job = await part(githubUrl(`/actions/jobs/${f.job}`), budget, (v) => {
        const steps = arr(obj(v).steps);
        if (!Array.isArray(obj(v).steps)) return undefined;
        const failed = steps.map(obj).find((s) => s.conclusion === 'failure');
        return failed ? clean(failed.name, L.name) : '';
      });
      if (job.state === 'READ') step = job.value || null;
      const scan = logScanner();
      const got = await getLogLines(githubUrl(`/actions/jobs/${f.job}/logs`), budget, scan.line);
      log = got.ok ? { state: 'READ', value: scan.result(got.value.bytes, got.value.truncated) } : { state: got.gap };
    }
    failures.push({ check: f.row.name, job: f.job, step, ...classify(step, log && log.state === 'READ' ? log.value : null), log });
  }
  const count = (p: (c: CheckRow) => boolean) => checks.filter(p).length;
  return {
    branch: named ? null : 'main', commit, checks,
    summary: {
      total: checks.length,
      passed: count((c) => c.status === 'completed' && c.conclusion === 'success'),
      failed: failedRows.length,
      pending: count((c) => c.status !== 'completed' && c.status !== 'waiting'),
      waiting: count((c) => c.status === 'waiting'),
      skipped: count((c) => c.status === 'completed' && (c.conclusion === 'skipped' || c.conclusion === 'neutral')),
    },
    failures, unexplained: Math.max(0, failedRows.length - failures.length), requests: budget.used,
  };
}

// ── readDeployment ───────────────────────────────────────────────────────────

export async function readDeployment(budget = new EgressBudget()): Promise<DeploymentReading> {
  const lastRun = await part<DeployRun | null>(githubUrl('/actions/workflows/deploy.yml/runs', { branch: 'main', per_page: 1 }), budget, (v) => {
    if (!Array.isArray(obj(v).workflow_runs)) return undefined;
    const runs = arr(obj(v).workflow_runs);
    const r = runs.length ? obj(runs[0]) : null;
    if (!r) return null;
    const commit = sha(r.head_sha);
    return commit ? {
      status: clean(r.status, 30), conclusion: typeof r.conclusion === 'string' && CONCLUSIONS.has(r.conclusion) ? r.conclusion : null,
      commit, event: clean(r.event, 30), startedAt: iso(r.run_started_at), updatedAt: iso(r.updated_at) ?? '',
    } : null;
  });
  const mainCommit = await part(githubUrl('/branches/main'), budget, (v) => sha(obj(obj(v).commit).sha) ?? undefined);
  const started = Date.now();
  const got = await getJson(HEALTH_URL, budget);
  const ms = Date.now() - started;
  let health: DeploymentReading['health'];
  let runningCommit: DeploymentReading['runningCommit'] = { state: 'NOT_PUBLISHED' };
  if (!got.ok) health = { state: got.gap };
  else {
    const b = obj(got.value);
    health = { state: 'READ', value: {
      status: got.status, ok: b.status === 'ok', env: typeof b.env === 'string' ? clean(b.env, 20) : null,
      uptimeSec: typeof b.uptimeSec === 'number' && Number.isFinite(b.uptimeSec) && b.uptimeSec >= 0 ? Math.floor(b.uptimeSec) : null,
      ms: got.cached ? 0 : ms,
    } };
    const c = typeof b.commit === 'string' && /^[0-9a-f]{7,40}$/.test(b.commit) ? b.commit : null;
    if (c) runningCommit = { state: 'READ', value: c };
  }
  // Nothing at all could be read: the reading is unavailable, with the first reason.
  if (lastRun.state !== 'READ' && mainCommit.state !== 'READ' && health.state !== 'READ') throw new SourceGap(lastRun.state);
  const run = lastRun.state === 'READ' ? lastRun.value : null;
  return {
    workflow: 'deploy.yml', lastRun, mainCommit,
    deployedIsMainHead: run && mainCommit.state === 'READ' ? run.commit === mainCommit.value : null,
    health, runningCommit, requests: budget.used,
  };
}

// ── readWorkItem (Office M4) ─────────────────────────────────────────────────

/** Paths under the repository's own folders, and bare file names with a known extension. Checked in the checkout later. */
const NAMED = /(?:^|[\s`'"(\[])((?:\.github|src|tests|public|prisma|scripts|tools|lab|docs)\/[A-Za-z0-9_.\-/]*[A-Za-z0-9_-]\.[A-Za-z0-9]{1,8}|[A-Za-z0-9_-][A-Za-z0-9_.-]{0,80}\.(?:ya?ml|json|md|js|cjs|mjs|ts|prisma|css|sql))(?=$|[\s`'")\],.:;!?])/g;
const ACCEPTANCE = /^#{1,6}\s*(done when|acceptance criteria|acceptance|definition of done)\b/i;
const BULLET = /^\s*(?:[-*+]|\d{1,2}[.)])\s+(?:\[[ xX]\]\s+)?/;

/**
 * The body as the office keeps it: lines, each cleaned and masked, with blank runs collapsed. `lines` is what is shown,
 * each line and their number bounded; `text` is the same cleaned lines uncut, within the body's character limit, which
 * is what the paths and acceptance items are read from, so a long line hides no path.
 */
function bodyOf(raw: unknown): { lines: string[]; truncated: boolean; redactions: number; text: string[] } {
  const L = DELIVERY_LIMITS;
  const full = typeof raw === 'string' ? raw : '';
  const src = full.slice(0, L.bodyChars).replace(/\r\n?/g, '\n').split('\n');
  const text: string[] = [];
  let redactions = 0;
  for (const line of src) {
    const flat = line.replace(/\t/g, '  ').replace(CONTROL, '').replace(/\s+$/, '');
    const r = redactText(flat);
    redactions += r.redactions;
    if (r.text.trim() === '' && (text.length === 0 || text[text.length - 1] === '')) continue;
    text.push(r.text.trim() === '' ? '' : r.text);
  }
  while (text.length && text[text.length - 1] === '') text.pop();
  const cut = (s: string): string => ([...s].length > L.bodyLineChars ? `${[...s].slice(0, L.bodyLineChars - 1).join('')}…` : s);
  const lines = text.slice(0, L.bodyLines).map(cut);
  const truncated = full.length > L.bodyChars || text.length > L.bodyLines || text.some((s) => [...s].length > L.bodyLineChars);
  return { lines, truncated, redactions, text };
}

/** The paths a body names, de-duplicated, in order. */
export function namedPaths(lines: string[]): string[] {
  const out: string[] = [];
  for (const line of lines) {
    for (const m of line.matchAll(NAMED)) {
      const p = m[1].replace(/\.+$/, '');
      if (!p.includes('..') && !out.includes(p) && out.length < DELIVERY_LIMITS.named) out.push(p);
    }
  }
  return out;
}

/** The items under the first "Done when" or "Acceptance criteria" heading, until the next heading. */
export function acceptanceOf(lines: string[]): string[] {
  const at = lines.findIndex((l) => ACCEPTANCE.test(l.trim()));
  if (at < 0) return [];
  const out: string[] = [];
  for (const l of lines.slice(at + 1)) {
    if (/^#{1,6}\s/.test(l.trim())) break;
    if (BULLET.test(l) && out.length < DELIVERY_LIMITS.acceptance) out.push(clean(l.replace(BULLET, ''), DELIVERY_LIMITS.bodyLineChars));
  }
  return out.filter(Boolean);
}

/** One issue or pull request, by number. GitHub's issue endpoint answers for both; a pull request adds its head and files. */
export async function readWorkItem(subject: number, budget = new EgressBudget()): Promise<WorkItemReading> {
  const L = DELIVERY_LIMITS;
  if (!Number.isSafeInteger(subject) || subject < 1 || subject > 9_999_999) throw new SourceGap('MALFORMED');
  const o = obj(await must(githubUrl(`/issues/${subject}`), budget));
  if (int(o.number) !== subject) throw new SourceGap('MALFORMED');
  const body = bodyOf(o.body);
  const isPull = !!o.pull_request;
  let pull: WorkItemReading['pull'] = null;
  if (isPull) {
    const p = obj(await must(githubUrl(`/pulls/${subject}`), budget));
    pull = {
      draft: p.draft === true, merged: p.merged === true, sameRepository: obj(obj(p.head).repo).full_name === OFFICE_REPOSITORY, baseRef: clean(obj(p.base).ref, 100), headRef: clean(obj(p.head).ref, 100),
      headSha: sha(obj(p.head).sha) ?? '',
      files: await filesOf(subject, budget),
    };
  }
  return {
    number: subject, kind: isPull ? 'PULL' : 'ISSUE', state: o.state === 'closed' ? 'closed' : 'open',
    title: clean(o.title, L.title), labels: labelsOf(o.labels), updatedAt: iso(o.updated_at) ?? '', comments: int(o.comments),
    body: { lines: body.lines, truncated: body.truncated, redactions: body.redactions },
    named: namedPaths(body.text), acceptance: acceptanceOf(body.text), pull, requests: budget.used,
  };
}

// ── readDispatchResult (Office M4b-1) ────────────────────────────────────────

/** The title office-reproduce.yml gives a run: the request, the check and the commit, as they were entered. */
const DISPATCH_TITLE = /^office-reproduce (ofc-[0-9a-f]{12}) (\S{1,40}) (\S{1,80})$/;

/**
 * The run GitHub recorded for one prepared request, judged. Only runs of that one workflow, started by hand, from main,
 * are looked at: a copy of the workflow on another branch could say anything. A run whose title carries the request but
 * another check or commit is a mismatch, never this request's result.
 */
export async function readDispatchResult(request: ReproduceRequest, budget = new EgressBudget()): Promise<DispatchReading> {
  const L = DELIVERY_LIMITS;
  const got = obj(await must(githubUrl(`/actions/workflows/${REPRODUCE_WORKFLOW}/runs`, { branch: 'main', event: 'workflow_dispatch', per_page: L.dispatchRuns }), budget));
  if (!Array.isArray(got.workflow_runs)) throw new SourceGap('MALFORMED');
  const listed = arr(got.workflow_runs).slice(0, L.dispatchRuns).map(obj);
  const mine: RecordedRun[] = [];
  for (const r of listed) {
    const title = typeof r.display_title === 'string' ? DISPATCH_TITLE.exec(r.display_title) : null;
    if (!title || title[1] !== request.id || r.event !== 'workflow_dispatch' || r.head_branch !== 'main') continue;
    if (r.path !== `.github/workflows/${REPRODUCE_WORKFLOW}` || int(r.id) === 0) continue;
    mine.push({
      id: int(r.id), number: int(r.run_number), attempt: int(r.run_attempt), status: clean(r.status, 30),
      conclusion: typeof r.conclusion === 'string' && CONCLUSIONS.has(r.conclusion) ? r.conclusion : null,
      startedAt: iso(r.run_started_at), updatedAt: iso(r.updated_at) ?? '', check: clean(title[2], 40), sha: clean(title[3], 80),
    });
  }
  mine.sort((a, b) => b.id - a.id);
  const run = mine[0] ?? null;
  let job: DispatchReading['job'] = null;
  let line: DispatchReading['line'] = null;
  if (run && run.status === 'completed' && (run.conclusion === 'success' || run.conclusion === 'failure')) {
    job = await part<RecordedJob>(githubUrl(`/actions/runs/${run.id}/jobs`, { filter: 'latest', per_page: 5 }), budget, (v) => {
      const j = arr(obj(v).jobs).map(obj).find((x) => x.name === REPRODUCE_JOB);
      if (!j || int(j.id) === 0 || !Array.isArray(j.steps)) return undefined;
      const failed = arr(j.steps).map(obj).find((s) => s.conclusion === 'failure');
      return { id: int(j.id), conclusion: typeof j.conclusion === 'string' && CONCLUSIONS.has(j.conclusion) ? j.conclusion : null, failedStep: failed ? clean(failed.name, L.name) : null };
    });
    if (job.state === 'READ') {
      line = await part(githubUrl(`/check-runs/${job.value.id}/annotations`, { per_page: L.annotations }), budget, (v) => {
        if (!Array.isArray(v)) return undefined;
        const lines = v.map(obj).filter((a) => a.title === REPRODUCE_LINE_TITLE);
        // A full page may hide a second line, so it is not one line.
        if (lines.length > 1 || v.length >= L.annotations) return { state: 'SEVERAL' as const, result: null };
        if (!lines.length) return { state: 'NONE' as const, result: null };
        const result = typeof lines[0].message === 'string' ? parseResultLine(lines[0].message) : null;
        return result ? { state: 'ONE' as const, result } : { state: 'MALFORMED' as const, result: null };
      });
    } else {
      line = { state: job.state };
    }
  }
  const verdict = judge(request, run, job, line?.state === 'READ'
    ? { state: 'READ', value: line.value.state === 'ONE' && line.value.result ? { state: 'ONE', line: line.value.result } : { state: line.value.state === 'ONE' ? 'MALFORMED' : line.value.state } }
    : line);
  return { request, ...verdict, run, runs: mine.length, windowFull: listed.length >= L.dispatchRuns, job, line, requests: budget.used };
}

// ── readImplementation (Office M5-1) ─────────────────────────────────────────

const actorOf = (association: unknown, user: unknown): Actor => (obj(user).type === 'Bot' ? 'APP'
  : association === 'OWNER' ? 'OWNER' : association === 'COLLABORATOR' || association === 'MEMBER' ? 'COLLABORATOR' : 'OTHER');

/**
 * The pull request that carries this hand-off. It is asked for by the hand-off's own branch; only when none answers are
 * the latest pull requests searched for the marker line, and there only on branches of this repository: anyone can copy
 * a marker into a pull request from a fork.
 */
export async function readImplementation(ref: HandoffRef, budget = new EgressBudget()): Promise<ImplementationReading> {
  const L = DELIVERY_LIMITS;
  if (!HANDOFF_BRANCH.test(ref.branch)) throw new SourceGap('MALFORMED');
  const here = (p: Record<string, unknown>): boolean => obj(obj(p.head).repo).full_name === OFFICE_REPOSITORY && int(p.number) > 0;
  const latest = (rows: unknown): Array<Record<string, unknown>> => {
    if (!Array.isArray(rows)) throw new SourceGap('MALFORMED');
    return rows.map(obj).filter(here).sort((a, b) => int(b.number) - int(a.number));
  };
  const onBranch = latest(await must(githubUrl('/pulls', { state: 'all', head: `${OFFICE_REPOSITORY.split('/')[0]}:${ref.branch}`, per_page: L.handoffPulls }), budget))
    .filter((p) => obj(p.head).ref === ref.branch);
  const carrying = onBranch.length ? onBranch
    : latest(await must(githubUrl('/pulls', { state: 'all', sort: 'created', direction: 'desc', per_page: L.recentPulls }), budget)).filter((p) => markerIn(p.body, ref) === 'PRESENT');
  const none = { handoff: ref.id, found: null, several: 0, pull: null, reviews: null, rules: null };
  if (!carrying.length) return { ...none, requests: budget.used };

  const number = int(carrying[0].number);
  // The list leaves out whether it conflicts and how many commits it has; the pull request itself says.
  const p = obj(await must(githubUrl(`/pulls/${number}`), budget));
  const headSha = sha(obj(p.head).sha);
  if (int(p.number) !== number || !headSha) throw new SourceGap('MALFORMED');
  const changed = await filesOf(number, budget);
  const reviews = await part(githubUrl(`/pulls/${number}/reviews`, { per_page: L.reviews }), budget, (v) => {
    if (!Array.isArray(v)) return undefined;
    // One decision per reviewer, the latest: GitHub lists reviews oldest first. The reviewer's id only groups them here.
    const last = new Map<number, { state: 'APPROVED' | 'CHANGES_REQUESTED'; commit: string; by: Actor; at: string }>();
    let comments = 0;
    for (const r of v.map(obj)) {
      const who = int(obj(r.user).id);
      if (r.state === 'COMMENTED') comments += 1;
      if (r.state === 'DISMISSED') last.delete(who);
      if ((r.state !== 'APPROVED' && r.state !== 'CHANGES_REQUESTED') || who === 0) continue;
      last.set(who, { state: r.state, commit: sha(r.commit_id) ?? '', by: actorOf(r.author_association, r.user), at: iso(r.submitted_at) ?? '' });
    }
    return { items: [...last.values()], comments, truncated: v.length >= L.reviews };
  });
  const rules = await part(githubUrl(`/rules/branches/${HANDOFF_BASE}`), budget, (v) => {
    if (!Array.isArray(v)) return undefined;
    const all = v.map(obj);
    const of = (type: string) => all.filter((r) => r.type === type).map((r) => obj(r.parameters));
    const checks = of('required_status_checks').flatMap((x) => arr(x.required_status_checks)).map((c) => clean(obj(c).context, L.name)).filter(Boolean);
    const reviewsAsked = of('pull_request');
    return {
      checks: [...new Set(checks)].slice(0, L.requiredChecks), approvals: Math.max(0, ...reviewsAsked.map((x) => int(x.required_approving_review_count))),
      codeOwners: reviewsAsked.some((x) => x.require_code_owner_review === true),
    };
  });
  return {
    handoff: ref.id, found: onBranch.length ? 'BRANCH' : 'MARKER', several: carrying.length,
    pull: {
      number, title: clean(p.title, L.title), state: p.state === 'closed' ? 'closed' : 'open', draft: p.draft === true, merged: p.merged === true,
      baseRef: clean(obj(p.base).ref, 100), headRef: clean(obj(p.head).ref, 100), headSha, commits: int(p.commits),
      conflicts: typeof p.mergeable === 'boolean' ? !p.mergeable : null, openedBy: actorOf(p.author_association, p.user), marker: markerIn(p.body, ref),
      updatedAt: iso(p.updated_at) ?? '', mergedAt: iso(p.merged_at), changed,
    },
    reviews, rules, requests: budget.used,
  };
}
