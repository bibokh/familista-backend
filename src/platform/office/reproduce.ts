// Supervised check runs: what the Owner may start on GitHub, and what its result says (Office M4b-1)
// ─────────────────────────────────────────────────────────────────────────────
// Pure rules on both sides of one run of .github/workflows/office-reproduce.yml.
//
//   before   a development brief names commands: how to reproduce a failure, which
//            gates a change must pass. prepareRuns() maps each onto one of the
//            workflow's fixed checks and gives the exact values the Owner enters,
//            or says why that command is not run there. The office starts nothing:
//            it holds no credential that could.
//   after    delivery.ts reads the run GitHub recorded for that request, with
//            anonymous GETs. judge() turns it into one outcome by fixed rules. The
//            judge is GitHub's own conclusion; the office only checks that the run
//            is the one it prepared.
//
// How a run is tied to its request:
//   · request_id is a digest of the objective, the commit, the check and its test
//     files, so it names one prepared run and cannot be reused for another;
//   · the run's title carries the request, the check and the commit as entered;
//   · the workflow publishes one result line after the check, with the commit it
//     really checked out and a digest of all three inputs (askedDigest). A run
//     without exactly one such line is not called passed or failed.
//
// Nothing here reads a network, a clock or a file.

import { createHash } from 'crypto';
import type { CiReading, Part, WorkItemReading } from './delivery';
import type { Gate } from './codebase';

export const REPRODUCE_WORKFLOW = 'office-reproduce.yml' as const;
/** The workflow's fixed checks: the `check` input's options, in the same order (a test compares the two). */
export const REPRODUCE_CHECKS = ['typecheck', 'unit-test', 'db-test', 'i18n', 'ui-quality', 'contract', 'security'] as const;
export type ReproduceCheck = typeof REPRODUCE_CHECKS[number];
/** How many test files each check takes; a check not named here takes none. */
export const REPRODUCE_TEST_LIMIT: Readonly<Partial<Record<ReproduceCheck, number>>> = Object.freeze({ 'unit-test': 8, 'db-test': 3 });
/** The steps and the line the workflow names, which the reader looks for. */
export const REPRODUCE_JOB = 'run one fixed check';
export const REPRODUCE_CHECK_STEP = 'Run the check';
export const REPRODUCE_LINE_TITLE = 'office-reproduce result';
/** At most this many prepared runs in one brief. */
export const PREPARED_LIMIT = 8;

/** What the Owner enters, and what a result is read for. */
export interface ReproduceRequest { id: string; check: ReproduceCheck; sha: string; tests: string[] }
/** What in the brief asked for a run: a failed check, or a gate. */
export interface PreparedFor { kind: 'FAILURE' | 'GATE'; ref: string }
export interface PreparedRun extends ReproduceRequest { for: PreparedFor[] }
export type NotPreparedReason =
  | 'CI_RUNS_IT'          // the whole suite and the browser proofs: CI runs them on every pull request
  | 'NOT_A_FIXED_CHECK'   // no fixed check runs this command
  | 'NEEDS_REDIS' | 'NEEDS_PG_CLIENT'   // the suite needs more than the runner's PostgreSQL
  | 'NOT_IN_CI'           // a suite CI itself does not run
  | 'OVER_LIMIT';
/** Why no commit can be named, so nothing is prepared at all. */
export type NoCommitReason = 'FORK_HEAD' | 'PULL_NOT_OPEN' | 'NO_COMMIT';

export interface PreparedRuns {
  basis: 'READ' | 'NOT_AVAILABLE';
  workflow: typeof REPRODUCE_WORKFLOW;
  /** The commit every run checks: a pull request's head, or main's head as CI's reading answered. */
  sha: string | null;
  shaFrom: 'PULL_HEAD' | 'MAIN_HEAD' | null;
  refused: NoCommitReason | null;
  items: PreparedRun[];
  notPrepared: Array<{ command: string; reason: NotPreparedReason }>;
}

const SHA = /^[0-9a-f]{40}$/;
const REQUEST_ID = /^ofc-[0-9a-f]{12}$/;
/** As the workflow's first step checks each file: plain, under tests/, a test file. */
const TEST_FILE = /^tests\/[A-Za-z0-9._/-]+\.test\.(ts|js|cjs|mjs)$/;
const plainTest = (f: string): boolean => TEST_FILE.test(f) && !f.includes('..') && !f.includes('//');
const isIntegration = (f: string): boolean => /\.integration\.test\./.test(f);

/** Integration suites the workflow's one PostgreSQL cannot serve, and why. Every other suite's variables are set there. */
export const SUITES_NOT_RUNNABLE: Readonly<Record<string, NotPreparedReason>> = Object.freeze({
  'tests/agent-emergency-stop.integration.test.ts': 'NEEDS_REDIS',
  'tests/backup-restore-drill.integration.test.ts': 'NEEDS_PG_CLIENT',
  'tests/auth.cookie.integration.test.ts': 'NOT_IN_CI',
});

const sha256Hex = (s: string): string => createHash('sha256').update(s, 'utf8').digest('hex');

/** The digest of what was asked, as the workflow computes it: check, commit and test files, one per line. */
export const askedDigest = (r: Pick<ReproduceRequest, 'check' | 'sha' | 'tests'>): string => sha256Hex(`${r.check}\n${r.sha}\n${r.tests.join(' ')}`);

/** The id of one prepared run: this objective's, for this commit, check and files. */
export const requestIdFor = (runId: string, r: Pick<ReproduceRequest, 'check' | 'sha' | 'tests'>): string =>
  `ofc-${sha256Hex(`${runId}\n${askedDigest(r)}`).slice(0, 12)}`;

/** A request, checked with the rules the workflow applies to its inputs. Null when it is not one. */
export function checkedRequest(v: unknown): ReproduceRequest | null {
  const o = (v && typeof v === 'object' ? v : {}) as Partial<ReproduceRequest>;
  if (typeof o.id !== 'string' || !REQUEST_ID.test(o.id) || typeof o.sha !== 'string' || !SHA.test(o.sha)) return null;
  if (!(REPRODUCE_CHECKS as readonly unknown[]).includes(o.check)) return null;
  const check = o.check as ReproduceCheck;
  const tests = Array.isArray(o.tests) ? o.tests : [];
  const max = REPRODUCE_TEST_LIMIT[check] ?? 0;
  if (tests.length > max || (max > 0 && tests.length === 0)) return null;
  if (!tests.every((f) => typeof f === 'string' && plainTest(f) && isIntegration(f) === (check === 'db-test'))) return null;
  return { id: o.id, check, sha: o.sha, tests: [...tests] };
}

// ── before: commands onto fixed checks ───────────────────────────────────────

const SCRIPT_CHECK: Readonly<Record<string, ReproduceCheck>> = Object.freeze({
  'npm run typecheck': 'typecheck', 'npm run i18n:check': 'i18n', 'npm run ui-quality:check': 'ui-quality',
  'npm run contract:check': 'contract', 'npm run security:discover': 'security',
});

/** The fixed check a command is, with its test files; or why it is not one. The command is matched whole, never run. */
export function checkFor(command: string): { check: ReproduceCheck; tests: string[] } | { reason: NotPreparedReason } {
  const c = command.trim().replace(/\s+/g, ' ');
  if (Object.prototype.hasOwnProperty.call(SCRIPT_CHECK, c)) return { check: SCRIPT_CHECK[c], tests: [] };
  if (c === 'npm test' || /browser-proof\.cjs\b/.test(c)) return { reason: 'CI_RUNS_IT' };
  const jest = /^npx jest (--runInBand --ci|--ci) (\S+(?: \S+)*)$/.exec(c);
  if (!jest) return { reason: 'NOT_A_FIXED_CHECK' };
  const files = jest[2].split(' ');
  if (!files.every(plainTest)) return { reason: 'NOT_A_FIXED_CHECK' };
  const db = files.filter(isIntegration);
  if (db.length === 0) return { check: 'unit-test', tests: files };
  if (db.length !== files.length) return { reason: 'NOT_A_FIXED_CHECK' };
  const blocked = files.map((f) => SUITES_NOT_RUNNABLE[f]).find(Boolean);
  return blocked ? { reason: blocked } : { check: 'db-test', tests: files };
}

/** The commit the runs check, or why there is none: an open, same-repository pull request's head; else main's. */
export function commitFor(w: WorkItemReading | null, ci: CiReading | null): Pick<PreparedRuns, 'sha' | 'shaFrom' | 'refused'> {
  if (w?.pull) {
    if (w.state !== 'open' || w.pull.merged) return { sha: null, shaFrom: null, refused: 'PULL_NOT_OPEN' };
    if (!w.pull.sameRepository) return { sha: null, shaFrom: null, refused: 'FORK_HEAD' };
    return SHA.test(w.pull.headSha) ? { sha: w.pull.headSha, shaFrom: 'PULL_HEAD', refused: null } : { sha: null, shaFrom: null, refused: 'NO_COMMIT' };
  }
  if (ci?.branch === 'main' && SHA.test(ci.commit)) return { sha: ci.commit, shaFrom: 'MAIN_HEAD', refused: null };
  return { sha: null, shaFrom: null, refused: 'NO_COMMIT' };
}

/** The runs a brief prepares: its failures' reproduce commands first, then its gates, each fixed check once. */
export function prepareRuns(
  runId: string, w: WorkItemReading | null, ci: CiReading | null,
  failures: Array<{ check: string; commands: string[] }>, gates: Gate[],
): PreparedRuns {
  const commit = commitFor(w, ci);
  const none = { workflow: REPRODUCE_WORKFLOW, ...commit, items: [], notPrepared: [] };
  if (!commit.sha) return { basis: 'NOT_AVAILABLE', ...none };
  const sha = commit.sha;
  const found: Array<{ check: ReproduceCheck; tests: string[]; for: PreparedFor[] }> = [];
  const notPrepared: PreparedRuns['notPrepared'] = [];
  const db: Array<{ file: string; for: PreparedFor }> = [];
  const skip = (command: string, reason: NotPreparedReason): void => {
    if (!notPrepared.some((x) => x.command === command)) notPrepared.push({ command, reason });
  };
  const take = (command: string, why: PreparedFor): void => {
    const c = checkFor(command);
    if ('reason' in c) { skip(command, c.reason); return; }
    if (c.check === 'db-test') {
      // Suites are gathered and shared out below, so that three of them take one run and not three.
      for (const file of c.tests) if (!db.some((x) => x.file === file)) db.push({ file, for: why });
      return;
    }
    const max = REPRODUCE_TEST_LIMIT[c.check] ?? 0;
    if (c.tests.length > max) { skip(command, 'OVER_LIMIT'); return; }
    const same = found.find((x) => x.check === c.check && x.tests.join(' ') === c.tests.join(' '));
    if (same) { if (!same.for.some((f) => f.kind === why.kind && f.ref === why.ref)) same.for.push(why); } else found.push({ ...c, for: [why] });
  };
  for (const f of failures) for (const command of f.commands) take(command, { kind: 'FAILURE', ref: f.check });
  for (const g of gates) if (g.command) take(g.command, { kind: 'GATE', ref: g.code });
  const per = REPRODUCE_TEST_LIMIT['db-test'] ?? 1;
  for (let i = 0; i < db.length; i += per) {
    const batch = db.slice(i, i + per);
    const why = batch.map((x) => x.for).filter((f, n, all) => all.findIndex((y) => y.kind === f.kind && y.ref === f.ref) === n);
    found.push({ check: 'db-test', tests: batch.map((x) => x.file), for: why });
  }
  // What a failure needs comes first, whatever its kind.
  const urgent = (x: { for: PreparedFor[] }): number => (x.for.some((f) => f.kind === 'FAILURE') ? 0 : 1);
  const ordered = found.map((x, i) => ({ x, i })).sort((a, b) => urgent(a.x) - urgent(b.x) || a.i - b.i).map(({ x }) => x);
  for (const x of ordered.slice(PREPARED_LIMIT)) skip(`${x.check}${x.tests.length ? ` ${x.tests.join(' ')}` : ''}`, 'OVER_LIMIT');
  return {
    basis: 'READ', ...none, notPrepared,
    items: ordered.slice(0, PREPARED_LIMIT).map((x) => ({ id: requestIdFor(runId, { ...x, sha }), check: x.check, sha, tests: x.tests, for: x.for })),
  };
}

// ── after: what GitHub recorded, judged ──────────────────────────────────────

/** The line the workflow publishes once the check has ended. A dash is a check that runs no test. */
export interface ResultLine {
  request: string; commit: string; check: string; asked: string; exit: number;
  passed: number | null; failed: number | null; skipped: number | null; total: number | null; seconds: number;
}
const LINE = /^request=(ofc-[0-9a-f]{12}) commit=([0-9a-f]{40}) check=([a-z0-9-]{1,20}) asked=([0-9a-f]{64}) exit=(\d{1,3}) passed=(\d{1,7}|-) failed=(\d{1,7}|-) skipped=(\d{1,7}|-) total=(\d{1,7}|-) seconds=(\d{1,6})$/;

export function parseResultLine(message: string): ResultLine | null {
  const m = LINE.exec(message.trim());
  if (!m) return null;
  const n = (s: string): number | null => (s === '-' ? null : Number(s));
  return { request: m[1], commit: m[2], check: m[3], asked: m[4], exit: Number(m[5]), passed: n(m[6]), failed: n(m[7]), skipped: n(m[8]), total: n(m[9]), seconds: Number(m[10]) };
}

/** What the published lines amount to: exactly one, well formed; or why the run is not confirmed by it. */
export type LineReading = { state: 'ONE'; line: ResultLine } | { state: 'NONE' | 'SEVERAL' | 'MALFORMED' };

export type DispatchOutcome =
  | 'NOT_STARTED'    // no run carries this request
  | 'RUNNING'        // queued or running
  | 'PASSED' | 'FAILED'   // the check itself, as GitHub concluded it
  | 'STOPPED_EARLY'  // another step failed: the check never ran
  | 'NOT_ALLOWED'    // the guard skipped it: not started by the Owner, or not from main
  | 'CANCELLED'      // cancelled, or out of time: not a result
  | 'MISMATCH'       // the values entered are not the ones prepared
  | 'UNCONFIRMED';   // it ended, but nothing ties what it did to this request

export interface RecordedRun {
  id: number; number: number; attempt: number;
  status: string; conclusion: string | null; startedAt: string | null; updatedAt: string;
  /** The check and commit in its title, as entered. */
  check: string; sha: string;
}
export interface RecordedJob { id: number; conclusion: string | null; failedStep: string | null }

export interface Judgement {
  outcome: DispatchOutcome;
  /** For PASSED and FAILED: whether the run's own line confirms the commit and the test files, or could not be read. */
  confirmed: boolean | null;
}

export function judge(req: ReproduceRequest, run: RecordedRun | null, job: Part<RecordedJob> | null, line: Part<LineReading> | null): Judgement {
  const is = (outcome: DispatchOutcome, confirmed: boolean | null = null): Judgement => ({ outcome, confirmed });
  if (!run) return is('NOT_STARTED');
  if (run.check !== req.check || run.sha !== req.sha) return is('MISMATCH');
  if (run.status !== 'completed') return is('RUNNING');
  if (run.conclusion === 'skipped') return is('NOT_ALLOWED');
  if (run.conclusion === 'cancelled' || run.conclusion === 'timed_out') return is('CANCELLED');
  if (run.conclusion !== 'success' && run.conclusion !== 'failure') return is('UNCONFIRMED');
  const passed = run.conclusion === 'success';
  if (!passed) {
    if (job?.state !== 'READ') return is('UNCONFIRMED');
    if (job.value.failedStep !== REPRODUCE_CHECK_STEP) return is('STOPPED_EARLY');
  }
  // GitHub refused or limited the line: its conclusion still stands, and the reading says the rest is not confirmed.
  if (!line || line.state !== 'READ') return is(passed ? 'PASSED' : 'FAILED', false);
  if (line.value.state !== 'ONE') return is('UNCONFIRMED');
  const l = line.value.line;
  if (l.request !== req.id || l.commit !== req.sha || l.check !== req.check || l.asked !== askedDigest(req)) return is('MISMATCH');
  if ((l.exit === 0) !== passed) return is('UNCONFIRMED');
  return is(passed ? 'PASSED' : 'FAILED', true);
}
