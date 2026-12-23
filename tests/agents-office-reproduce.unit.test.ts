/**
 * Office M4b-1: a brief prepares check runs, the Owner starts one on GitHub, and the office reads its result.
 *
 * Both halves are pure or read-only, so they are proven here without a database: which command becomes which fixed
 * check and why the others do not; which commit may be named; and how GitHub's record of a run is judged. The answers
 * for runs of office-reproduce.yml are constructed in GitHub's shapes (tests/helpers/office-github.cjs says why); the
 * result line in them is computed by the helper, not by the code under test.
 *
 * The negative controls are the ways a result could be claimed that is not one: a run started from another branch, by
 * another event or by another workflow file; a title or a line edited after the fact; two lines, or none; a check that
 * never ran; and a GitHub that will not answer.
 */
import type { PrismaClient } from '@prisma/client';
import { githubUrl, refusalOf, resetOfficeEgress, useOfficeTransport } from '../src/platform/office/egress';
import { readDispatchResult, readWorkItem, SourceGap, DELIVERY_LIMITS } from '../src/platform/office/delivery';
import {
  askedDigest, checkedRequest, checkFor, commitFor, judge, parseResultLine, PREPARED_LIMIT, prepareRuns, REPRODUCE_CHECKS, requestIdFor,
  SUITES_NOT_RUNNABLE, type ReproduceRequest,
} from '../src/platform/office/reproduce';
import type { Gate } from '../src/platform/office/codebase';
import type { CiReading, WorkItemReading } from '../src/platform/office/delivery';
import { readTool } from '../src/platform/office/tools';
import { inputFor } from '../src/platform/office/development';
import { OFFICE_LOOP_MANIFEST, readsFor, type OfficeStepId } from '../src/platform/office/loop';
import { factsOn, runOperation, withReading, type Objective, type PlatformFacts, type StepOutputs } from '../src/platform/office/operations';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const rec = require('./helpers/office-github.cjs');

jest.mock('../src/config/database', () => ({ prisma: new Proxy({}, { get: () => { throw new Error('no database in this suite'); } }) }));

type Asked = Array<{ url: string; method: string; headers: Record<string, string>; hasBody: boolean }>;
const install = (scenario: Record<string, unknown> = {}): Asked => {
  resetOfficeEgress();
  const t = rec.inProcessTransport(rec.router(scenario));
  useOfficeTransport(t.transport);
  return t.requests;
};
afterEach(() => { useOfficeTransport(null); resetOfficeEgress(); });

const SHA = 'c'.repeat(40);
const REQUEST: ReproduceRequest = { id: 'ofc-0123456789ab', check: 'unit-test', sha: SHA, tests: ['tests/a.unit.test.ts', 'tests/b.unit.test.ts'] };
const gate = (code: string, command: string | null): Gate => ({ code, command, basis: 'RULE' } as unknown as Gate);

// ── before: a command becomes a fixed check, or says why not ─────────────────

describe('checkFor: a command is matched whole against the fixed checks, never run', () => {
  it.each([
    ['npm run typecheck', { check: 'typecheck', tests: [] }],
    ['npm run  i18n:check ', { check: 'i18n', tests: [] }],
    ['npm run ui-quality:check', { check: 'ui-quality', tests: [] }],
    ['npm run contract:check', { check: 'contract', tests: [] }],
    ['npm run security:discover', { check: 'security', tests: [] }],
    ['npx jest --ci tests/a.unit.test.ts tests/helpers/b.test.cjs', { check: 'unit-test', tests: ['tests/a.unit.test.ts', 'tests/helpers/b.test.cjs'] }],
    ['npx jest --runInBand --ci tests/rls.integration.test.ts', { check: 'db-test', tests: ['tests/rls.integration.test.ts'] }],
    ['npm test', { reason: 'CI_RUNS_IT' }],
    ['PROOF_ONLY=P40 node tools/components/product-design-browser-proof.cjs out', { reason: 'CI_RUNS_IT' }],
    ['npx jest --runInBand --ci tests/agent-emergency-stop.integration.test.ts', { reason: 'NEEDS_REDIS' }],
    ['npx jest --runInBand --ci tests/backup-restore-drill.integration.test.ts', { reason: 'NEEDS_PG_CLIENT' }],
    ['npx jest --runInBand --ci tests/auth.cookie.integration.test.ts', { reason: 'NOT_IN_CI' }],
  ])('%s', (command, expected) => { expect(checkFor(command)).toEqual(expected); });

  it.each([
    'npm run typecheck && curl https://example.invalid',
    'npm run typecheck; rm -rf .',
    'npm run deploy',
    'npm run constructor',
    'npx jest --ci tests/a.unit.test.ts $(id)',
    'npx jest --ci tests/../scripts/x.test.ts',
    'npx jest --ci tests//a.unit.test.ts',
    'npx jest --ci --config=evil.js',
    'npx jest --ci src/a.test.ts',
    'npx jest --ci tests/a.unit.test.ts tests/b.integration.test.ts',
    'npx jest tests/a.unit.test.ts',
    'node -e "1"',
    '',
  ])('is not a fixed check: %j', (command) => { expect(checkFor(command)).toEqual({ reason: 'NOT_A_FIXED_CHECK' }); });
});

describe('checkedRequest: the platform refuses what the workflow would refuse', () => {
  it('takes one well-formed request per check, and hands on nothing it did not check', () => {
    for (const check of REPRODUCE_CHECKS) {
      const tests = check === 'unit-test' ? ['tests/a.unit.test.ts'] : check === 'db-test' ? ['tests/a.integration.test.ts'] : [];
      expect(checkedRequest({ ...REQUEST, check, tests, for: [], extra: 'x' })).toEqual({ id: REQUEST.id, check, sha: SHA, tests });
    }
  });
  it.each([
    ['nothing', null], ['another id', { ...REQUEST, id: 'ofc-0123' }], ['an id with a newline', { ...REQUEST, id: `${REQUEST.id}\n` }],
    ['a short commit', { ...REQUEST, sha: 'c'.repeat(12) }], ['a branch name', { ...REQUEST, sha: 'main' }],
    ['a check off the list', { ...REQUEST, check: 'deploy' }], ['a unit run without files', { ...REQUEST, tests: [] }],
    ['files for a check that takes none', { ...REQUEST, check: 'typecheck' }], ['nine files', { ...REQUEST, tests: Array.from({ length: 9 }, (_, i) => `tests/${i}.unit.test.ts`) }],
    ['an integration suite as a unit test', { ...REQUEST, tests: ['tests/a.integration.test.ts'] }], ['a unit suite as a database test', { ...REQUEST, check: 'db-test' }],
    ['a path out of tests/', { ...REQUEST, tests: ['tests/../package.test.ts'] }], ['a file with a space', { ...REQUEST, tests: ['tests/a b.unit.test.ts'] }],
    ['an option', { ...REQUEST, tests: ['--config=x.test.ts'] }],
  ])('refuses %s', (_what, v) => { expect(checkedRequest(v)).toBeNull(); });
});

describe('commitFor: only a commit of this repository, and only a live one', () => {
  const pull = (over: Record<string, unknown>, state = 'open') => ({ state, pull: { merged: false, sameRepository: true, headSha: SHA, ...over } } as unknown as WorkItemReading);
  const main = { branch: 'main', commit: 'd'.repeat(40) } as unknown as CiReading;
  it('an open pull request: its head', () => { expect(commitFor(pull({}), main)).toEqual({ sha: SHA, shaFrom: 'PULL_HEAD', refused: null }); });
  it('an issue, or no subject: main\'s head as CI answered', () => {
    expect(commitFor({ state: 'open', pull: null } as unknown as WorkItemReading, main)).toEqual({ sha: 'd'.repeat(40), shaFrom: 'MAIN_HEAD', refused: null });
    expect(commitFor(null, main).shaFrom).toBe('MAIN_HEAD');
  });
  it.each([
    ['a fork\'s head', pull({ sameRepository: false }), main, 'FORK_HEAD'],
    ['a merged pull request', pull({ merged: true }, 'closed'), main, 'PULL_NOT_OPEN'],
    ['a closed pull request', pull({}, 'closed'), main, 'PULL_NOT_OPEN'],
    ['a head that is not a commit id', pull({ headSha: 'main' }), main, 'NO_COMMIT'],
    ['no CI reading', null, null, 'NO_COMMIT'],
    ['CI read somewhere else than main', null, { branch: null, commit: SHA } as unknown as CiReading, 'NO_COMMIT'],
  ])('names no commit for %s', (_what, w, ci, refused) => { expect(commitFor(w, ci)).toEqual({ sha: null, shaFrom: null, refused }); });
  it('reads whether a head is on a fork from GitHub\'s answer, and takes a missing repository (a deleted fork) for one', async () => {
    install();
    expect((await readWorkItem(189)).pull).toMatchObject({ sameRepository: true });
    for (const repo of [{ full_name: 'someone/familista-backend' }, null]) {
      const item = { number: 7, title: 't', body: '', state: 'open', labels: [], comments: 0, updated_at: '2026-12-23T00:00:00Z', pull_request: { url: 'x' } };
      install({ items: { 7: { ...item, pull: { ...item, draft: false, merged: false, base: { ref: 'main' }, head: { ref: 'x', sha: SHA, repo } } } } });
      expect((await readWorkItem(7)).pull).toMatchObject({ sameRepository: false });
    }
  });
});

describe('prepareRuns: what a brief offers the Owner to start', () => {
  const main = { branch: 'main', commit: SHA } as unknown as CiReading;
  it('puts what a failure needs first, runs one check once however many asked for it, and shares database suites out three to a run', () => {
    const p = prepareRuns('run-1', null, main,
      [{ check: 'CI job', commands: ['npx jest --ci tests/a.unit.test.ts', 'npm run typecheck'] }],
      [gate('TYPECHECK', 'npm run typecheck'), gate('FULL_TESTS', 'npm test'), gate('MANUAL', null),
        gate('DB', ['a', 'b', 'c', 'd'].map((x) => `tests/${x}.integration.test.ts`).reduce((s, f) => `${s} ${f}`, 'npx jest --runInBand --ci'))]);
    expect(p).toMatchObject({ basis: 'READ', sha: SHA, shaFrom: 'MAIN_HEAD', refused: null, workflow: 'office-reproduce.yml' });
    expect(p.items.map((x) => [x.check, x.tests.length, x.for.map((f) => f.ref)])).toEqual([
      ['unit-test', 1, ['CI job']], ['typecheck', 0, ['CI job', 'TYPECHECK']], ['db-test', 3, ['DB']], ['db-test', 1, ['DB']],
    ]);
    expect(p.notPrepared).toEqual([{ command: 'npm test', reason: 'CI_RUNS_IT' }]);
    // Every prepared run is one the workflow and the reader accept, and each has its own id.
    expect(p.items.map((x) => checkedRequest(x)).every(Boolean)).toBe(true);
    expect(new Set(p.items.map((x) => x.id)).size).toBe(4);
  });
  it('says what is over the limit instead of dropping it', () => {
    const p = prepareRuns('run-1', null, main, Array.from({ length: PREPARED_LIMIT + 2 }, (_, i) => ({ check: `c${i}`, commands: [`npx jest --ci tests/${i}.unit.test.ts`] })), []);
    expect(p.items).toHaveLength(PREPARED_LIMIT);
    expect(p.notPrepared).toEqual([8, 9].map((i) => ({ command: `unit-test tests/${i}.unit.test.ts`, reason: 'OVER_LIMIT' })));
    const many = prepareRuns('run-1', null, main, [], [gate('G', `npx jest --ci ${Array.from({ length: 9 }, (_, i) => `tests/${i}.unit.test.ts`).join(' ')}`)]);
    expect(many).toMatchObject({ items: [], notPrepared: [{ reason: 'OVER_LIMIT' }] });
  });
  it('prepares nothing without a commit', () => {
    expect(prepareRuns('run-1', null, null, [], [gate('T', 'npm run typecheck')])).toMatchObject({ basis: 'NOT_AVAILABLE', sha: null, refused: 'NO_COMMIT', items: [], notPrepared: [] });
  });
  it('an id belongs to one objective, commit, check and list of files', () => {
    const base = requestIdFor('run-1', REQUEST);
    expect(base).toMatch(/^ofc-[0-9a-f]{12}$/);
    expect(requestIdFor('run-1', { ...REQUEST })).toBe(base);
    for (const other of [requestIdFor('run-2', REQUEST), requestIdFor('run-1', { ...REQUEST, sha: 'd'.repeat(40) }), requestIdFor('run-1', { ...REQUEST, check: 'db-test' }),
      requestIdFor('run-1', { ...REQUEST, tests: [...REQUEST.tests].reverse() })]) expect(other).not.toBe(base);
  });
  it('every suite it will not run exists, so the list cannot go stale', () => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const fs = require('fs') as typeof import('fs');
    for (const f of Object.keys(SUITES_NOT_RUNNABLE)) expect(fs.existsSync(f)).toBe(true);
  });
});

// ── a real brief ─────────────────────────────────────────────────────────────

/** One objective through the office's steps with its own run id, as the runner reads (no database). */
async function brief(o: Partial<Objective>, scenario: Record<string, unknown>, runId = 'run-brief') {
  install(scenario);
  const obj: Objective = { title: 'Task', description: '', priority: 'NORMAL', deadline: '2027-01-31', successCriteria: ['It is done'], constraints: [], kind: 'WORK_ITEM', ...o } as Objective;
  let f: PlatformFacts = factsOn('2026-12-23', runId);
  const out: StepOutputs = {};
  let seq = 1;
  for (const step of OFFICE_LOOP_MANIFEST.steps.map((s) => s.id) as OfficeStepId[]) {
    for (const t of readsFor(obj.kind ?? 'GENERAL', step, obj)) { seq += 1; f = withReading(f, await readTool({} as PrismaClient, t, inputFor(t, obj, f)), seq); }
    seq += 1;
    (out as Record<string, unknown>)[step] = runOperation(step, obj, f, out);
  }
  const eng = (out as unknown as { engineering: { brief: { runs: ReturnType<typeof prepareRuns> }; findings: Array<{ code: string }>; limitations: Array<{ code: string }> } }).engineering;
  return { runs: eng.brief.runs, codes: [...eng.findings, ...eng.limitations].map((c) => c.code) };
}

describe('a brief on this repository', () => {
  it('issue #84: every check it names is prepared at main\'s head, or says why not, and the office says who starts them', async () => {
    const { runs, codes } = await brief({ subject: 84 }, {});
    expect(runs).toMatchObject({ basis: 'READ', sha: rec.PASSING, shaFrom: 'MAIN_HEAD' });
    expect(runs.items.length).toBeGreaterThan(1);
    expect(runs.items.every((x) => x.sha === rec.PASSING && x.id === requestIdFor('run-brief', x) && checkedRequest(x) !== null)).toBe(true);
    expect(runs.items.map((x) => x.check)).toEqual(['unit-test', 'security', 'db-test']);
    expect(runs.notPrepared).toContainEqual({ command: 'npm test', reason: 'CI_RUNS_IT' });
    expect(codes).toEqual(expect.arrayContaining(['RUNS_PREPARED', 'RUNS_STARTED_BY_OWNER']));
  });
  it('a pull request whose CI failed: the failed suites come first, at the pull request\'s head', async () => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const load = (f: string) => JSON.parse((require('fs') as typeof import('fs')).readFileSync(`${rec.DIR}/${f}`, 'utf8'));
    const issue = { ...load('issue-221.json'), state: 'open' };
    const { runs } = await brief({ subject: 221 }, { items: { 221: { ...issue, pull: { ...load('pull-221.json'), state: 'open', merged: false } } } });
    expect(runs).toMatchObject({ sha: rec.FAILING, shaFrom: 'PULL_HEAD' });
    expect(runs.items[0].for[0].kind).toBe('FAILURE');
    expect(['unit-test', 'db-test']).toContain(runs.items[0].check);
  });
  it('a merged pull request: nothing is prepared, and the brief says so', async () => {
    const { runs, codes } = await brief({ subject: 221 }, {});
    expect(runs).toMatchObject({ basis: 'NOT_AVAILABLE', refused: 'PULL_NOT_OPEN', items: [] });
    expect(codes).toContain('NO_RUN_PREPARED');
    expect(codes).not.toContain('RUNS_PREPARED');
  });
});

// ── after: GitHub's record, judged ───────────────────────────────────────────

const readFor = async (runs: unknown[], request: ReproduceRequest = REQUEST) => { const asked = install({ dispatched: runs }); return { got: await readDispatchResult(request), asked }; };

describe('readDispatchResult: the run GitHub recorded for one request', () => {
  it('a passed run whose line matches is PASSED and confirmed, in three anonymous GETs and no log', async () => {
    const { got, asked } = await readFor([rec.dispatched(REQUEST)]);
    expect(got).toMatchObject({ outcome: 'PASSED', confirmed: true, runs: 1, windowFull: false, run: { number: 1, sha: SHA, check: 'unit-test' },
      job: { state: 'READ', value: { conclusion: 'success', failedStep: null } }, line: { state: 'READ', value: { state: 'ONE', result: { passed: 12, failed: 0, exit: 0 } } } });
    expect(asked.map((r) => new URL(r.url).pathname.replace('/repos/bibokh/familista-backend', ''))).toEqual([
      '/actions/workflows/office-reproduce.yml/runs', '/actions/runs/51200000001/jobs', '/check-runs/51200001001/annotations']);
    expect(asked.every((r) => r.method === 'GET' && !r.hasBody && !Object.keys(r.headers).some((h) => /auth|cookie/i.test(h)))).toBe(true);
  });
  it('a failed check is FAILED and confirmed, with its counts', async () => {
    const { got } = await readFor([rec.dispatched(REQUEST, { conclusion: 'failure' })]);
    expect(got).toMatchObject({ outcome: 'FAILED', confirmed: true, job: { value: { failedStep: 'Run the check' } }, line: { value: { result: { exit: 1, passed: 11, failed: 1 } } } });
  });
  it('reads the latest of several runs of one request, and says how many there are', async () => {
    const { got } = await readFor([rec.dispatched(REQUEST, { id: 51200000001, conclusion: 'failure' }), rec.dispatched(REQUEST, { id: 51200000009, number: 9 })]);
    expect(got).toMatchObject({ outcome: 'PASSED', runs: 2, run: { number: 9 } });
  });
  it.each([
    ['queued', { status: 'queued', conclusion: null }, 'RUNNING'], ['in progress', { status: 'in_progress', conclusion: null }, 'RUNNING'],
    ['skipped by its guard', { conclusion: 'skipped' }, 'NOT_ALLOWED'], ['cancelled', { conclusion: 'cancelled' }, 'CANCELLED'], ['out of time', { conclusion: 'timed_out' }, 'CANCELLED'],
    ['ended in a way it does not know', { conclusion: 'neutral' }, 'UNCONFIRMED'],
    ['stopped at the inputs', { conclusion: 'failure', failedStep: 'Validate the inputs', line: null }, 'STOPPED_EARLY'],
    ['stopped at the install', { conclusion: 'failure', failedStep: 'Install deps', line: null }, 'STOPPED_EARLY'],
  ])('a run that is %s', async (_what, o, outcome) => {
    const { got, asked } = await readFor([rec.dispatched(REQUEST, o)]);
    expect(got).toMatchObject({ outcome, confirmed: null });
    if (outcome !== 'STOPPED_EARLY') expect(asked).toHaveLength(1);
  });

  // The ways a run could claim to be this one. None of them may read as passed.
  it.each([
    ['started from another branch', { branch: 'claude/copy' }, 'NOT_STARTED'],
    ['started by another event', { event: 'push' }, 'NOT_STARTED'],
    ['of another workflow file', { path: '.github/workflows/copy.yml' }, 'NOT_STARTED'],
    ['with another request in its title', { title: `office-reproduce ofc-ffffffffffff unit-test ${SHA}` }, 'NOT_STARTED'],
    ['with a title that only contains this one', { title: `x office-reproduce ${REQUEST.id} unit-test ${SHA}` }, 'NOT_STARTED'],
    ['of another check', { title: `office-reproduce ${REQUEST.id} typecheck ${SHA}` }, 'MISMATCH'],
    ['at another commit', { title: `office-reproduce ${REQUEST.id} unit-test ${'d'.repeat(40)}` }, 'MISMATCH'],
    ['whose line names another request', { line: { request: 'ofc-ffffffffffff' } }, 'MISMATCH'],
    ['whose line names another commit', { line: { commit: 'd'.repeat(40) } }, 'MISMATCH'],
    ['that ran other test files', { line: { asked: 'e'.repeat(64) } }, 'MISMATCH'],
    ['whose line says it failed', { line: { exit: 1 } }, 'UNCONFIRMED'],
    ['without a line', { line: null }, 'UNCONFIRMED'],
  ])('is not taken for this request: a green run %s', async (_what, o, outcome) => {
    const { got } = await readFor([rec.dispatched(REQUEST, o)]);
    expect(got).toMatchObject({ outcome, confirmed: null });
  });
  it('a second line, a malformed line or a full page of annotations confirms nothing', async () => {
    const line = (message: string) => ({ path: '.github', start_line: 1, end_line: 1, annotation_level: 'notice', title: 'office-reproduce result', message, raw_details: null });
    const other = { ...line('noise'), title: '' };
    const good = line(rec.resultLine(REQUEST));
    for (const [annotations, state] of [
      [[good, line(rec.resultLine(REQUEST, { exit: 1, passed: 0, failed: 12 }))], 'SEVERAL'], [[good, good], 'SEVERAL'],
      [[line(`${good.message} extra=1`)], 'MALFORMED'], [[line('all good')], 'MALFORMED'],
      [[good, ...Array.from({ length: DELIVERY_LIMITS.annotations - 1 }, () => other)], 'SEVERAL'],
    ] as const) {
      const { got } = await readFor([rec.dispatched(REQUEST, { annotations })]);
      expect(got).toMatchObject({ outcome: 'UNCONFIRMED', confirmed: null, line: { value: { state, result: null } } });
    }
  });
  it('a line GitHub will not show leaves its conclusion standing, marked not confirmed', async () => {
    for (const conclusion of ['success', 'failure']) {
      const { got } = await readFor([rec.dispatched(REQUEST, { conclusion, annotationsStatus: 403 })]);
      expect(got).toMatchObject({ outcome: conclusion === 'success' ? 'PASSED' : 'FAILED', confirmed: false });
      expect(got.line?.state).not.toBe('READ');
    }
  });
  it('a failed run whose steps cannot be read is not called failed: the check may never have run', async () => {
    const { got } = await readFor([rec.dispatched(REQUEST, { conclusion: 'failure', jobsStatus: 404 })]);
    expect(got).toMatchObject({ outcome: 'UNCONFIRMED', confirmed: null });
  });
  it('a full page of runs says an older one may exist', async () => {
    const { got } = await readFor(Array.from({ length: DELIVERY_LIMITS.dispatchRuns }, (_, i) => rec.dispatched({ ...REQUEST, id: 'ofc-ffffffffffff' }, { id: 51200000001 + i })));
    expect(got).toMatchObject({ outcome: 'NOT_STARTED', runs: 0, windowFull: true });
  });
  it('a GitHub that refuses, limits or answers something else is a gap, never an outcome', async () => {
    for (const [scenario, gap] of [[{ rateLimited: true }, 'RATE_LIMITED'], [{ githubStatus: 404 }, 'REFUSED'], [{ githubStatus: 500 }, 'REFUSED']] as const) {
      install(scenario);
      await expect(readDispatchResult(REQUEST)).rejects.toBeInstanceOf(SourceGap);
      install(scenario);
      const reading = await readTool({} as PrismaClient, 'readDispatchResult', { dispatch: REQUEST });
      expect(reading).toMatchObject({ available: false, value: null });
      expect(reading.reason).toBe(gap);
    }
  });
});

describe('judge and the line, on their own', () => {
  it('a line is read whole or not at all', () => {
    const good = rec.resultLine(REQUEST) as string;
    expect(parseResultLine(good)).toMatchObject({ request: REQUEST.id, commit: SHA, asked: askedDigest(REQUEST), exit: 0, total: 12 });
    expect(parseResultLine(rec.resultLine(REQUEST, { passed: '-', failed: '-', skipped: '-', total: '-' }))).toMatchObject({ passed: null, failed: null, skipped: null, total: null });
    for (const bad of ['', good.replace('exit=0', 'exit='), good.replace('exit=0', 'exit=0000'), good.replace('passed=12', 'passed=-1'), `${good}\n${good}`, good.replace(' check=', '\ncheck=')]) expect(parseResultLine(bad)).toBeNull();
  });
  it('the digest is the one sha256sum gives for the workflow\'s three lines', () => {
    // printf '%s\n%s\n%s' unit-test cccc… 'tests/a.unit.test.ts tests/b.unit.test.ts' | sha256sum
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const out = (require('child_process') as typeof import('child_process')).execFileSync('bash', ['-c', 'printf "%s\\n%s\\n%s" "$1" "$2" "$3" | sha256sum | cut -c1-64', '_', REQUEST.check, REQUEST.sha, REQUEST.tests.join(' ')], { encoding: 'utf8' });
    expect(askedDigest(REQUEST)).toBe(out.trim());
  });
  it('a success is never PASSED without its line or a stated gap', () => {
    const run = { id: 1, number: 1, attempt: 1, status: 'completed', conclusion: 'success', startedAt: null, updatedAt: '', check: REQUEST.check, sha: SHA };
    expect(judge(REQUEST, run, null, { state: 'READ', value: { state: 'NONE' } })).toEqual({ outcome: 'UNCONFIRMED', confirmed: null });
    expect(judge(REQUEST, null, null, null)).toEqual({ outcome: 'NOT_STARTED', confirmed: null });
  });
});

describe('the egress: three more routes to read, none to act', () => {
  it('allows the three routes with their own parameters', () => {
    for (const u of [githubUrl('/actions/workflows/office-reproduce.yml/runs', { branch: 'main', event: 'workflow_dispatch', per_page: 30 }), githubUrl('/actions/runs/51200000001/jobs', { filter: 'latest', per_page: 5 }),
      githubUrl('/check-runs/51200001001/annotations', { per_page: 50 })]) expect(refusalOf(u, {})).toBeNull();
  });
  it.each([
    ['starting a run', githubUrl('/actions/workflows/office-reproduce.yml/dispatches')], ['repeating one', githubUrl('/actions/runs/51200000001/rerun')],
    ['repeating its failed jobs', githubUrl('/actions/runs/51200000001/rerun-failed-jobs')], ['cancelling one', githubUrl('/actions/runs/51200000001/cancel')],
    ['approving one', githubUrl('/actions/runs/51200000001/approve')], ['its logs as an archive', githubUrl('/actions/runs/51200000001/logs')], ['its artifacts', githubUrl('/actions/runs/51200000001/artifacts')],
    ['another workflow\'s runs', githubUrl('/actions/workflows/backup.yml/runs')], ['a parameter it does not name', githubUrl('/actions/workflows/office-reproduce.yml/runs', { actor: 'x' })],
    ['a run number that is not one', githubUrl('/actions/runs/0/jobs')], ['a path under the annotations', githubUrl('/check-runs/1/annotations/2')],
  ])('refuses %s', (_what, url) => { expect(refusalOf(url, {})).not.toBeNull(); });
});
