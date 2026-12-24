/**
 * .github/workflows/office-reproduce.yml (Office M4b-1): the one workflow the AI Office's briefs prepare runs for.
 *
 * The workflow's own shell is taken out of the file and executed here, step by step, with stand-ins for npm, npx and
 * GitHub: hostile inputs at the first step, a fork's commit at the second, and checks that lie, stay silent or print
 * GitHub's own workflow commands at the last. What the file says about itself (who may start it, what it may hold) is
 * held by the control office-dispatch-workflow-contained, whose own function is run on the real file and then on files
 * each loosened in one way. Finally the workflow and the platform must agree on every value they exchange.
 */
import { execFileSync, spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import {
  askedDigest, checkedRequest, checkFor, parseResultLine, REPRODUCE_CHECKS, REPRODUCE_CHECK_STEP, REPRODUCE_JOB, REPRODUCE_LINE_TITLE, REPRODUCE_TEST_LIMIT,
  REPRODUCE_WORKFLOW, SUITES_NOT_RUNNABLE, type ReproduceCheck,
} from '../src/platform/office/reproduce';

const ROOT = path.join(__dirname, '..');
const read = (p: string) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const FILE = `.github/workflows/${REPRODUCE_WORKFLOW}`;
const WF = read(FILE);
const CODE = WF.split('\n').filter((l) => !/^\s*#/.test(l)).join('\n');

/** The shell of one step, as the runner would write it to a file: the block after `run: |`, without its indent. */
function script(step: string): string {
  const from = WF.indexOf(`      - name: ${step}\n`);
  expect(from).toBeGreaterThan(0);
  const block = WF.slice(from + 1).split(/\n {6}- /)[0];
  const at = block.indexOf('        run: |\n');
  expect(at).toBeGreaterThan(0);
  return block.slice(at + '        run: |\n'.length).split('\n').map((l) => l.replace(/^ {10}/, '')).join('\n');
}

const SHA = 'c'.repeat(40);
const GOOD = { SHA, CHECK: 'unit-test', TESTS: 'tests/a.unit.test.ts tests/b.unit.test.ts', REQUEST_ID: 'ofc-0123456789ab' };
let tmp: string;
beforeAll(() => { tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'office-reproduce-')); });
afterAll(() => { fs.rmSync(tmp, { recursive: true, force: true }); });

/** GitHub runs a step with `bash -e {file}`; the environment is what the job gives it and nothing of this process's. */
function bash(code: string, env: Record<string, string>, cwd = tmp, bin?: string) {
  const file = path.join(fs.mkdtempSync(path.join(tmp, 's-')), 'step.sh');
  fs.writeFileSync(file, code);
  const r = spawnSync('bash', ['-e', file], { cwd, encoding: 'utf8', timeout: 30_000, env: { PATH: `${bin ? `${bin}:` : ''}${process.env.PATH}`, HOME: tmp, RUNNER_TEMP: tmp, ...env } as unknown as NodeJS.ProcessEnv });
  return { status: r.status, out: `${r.stdout}${r.stderr}` };
}

// ── 1. the inputs ────────────────────────────────────────────────────────────

describe('the first step refuses anything the office would not prepare, before a commit is fetched', () => {
  const step = script('Validate the inputs');
  const ask = (over: Partial<typeof GOOD>) => bash(step, { ...GOOD, ...over });

  it('accepts one good request of each check', () => {
    for (const check of REPRODUCE_CHECKS) {
      const TESTS = check === 'unit-test' ? GOOD.TESTS : check === 'db-test' ? 'tests/rls.integration.test.ts' : '';
      expect([check, ask({ CHECK: check, TESTS }).status]).toEqual([check, 0]);
    }
  });

  const files = (n: number, kind = 'unit') => Array.from({ length: n }, (_, i) => `tests/${i}.${kind}.test.ts`).join(' ');
  const HOSTILE: Array<[string, Partial<typeof GOOD>]> = [
    ['a branch as the commit', { SHA: 'main' }], ['a short commit', { SHA: 'c'.repeat(39) }], ['a commit in capitals', { SHA: 'C'.repeat(40) }],
    ['a commit with a newline', { SHA: `${SHA}\n` }], ['a second line after the commit', { SHA: `${SHA}\nx` }], ['shell in the commit', { SHA: '$(touch pwned)' }],
    ['another request id', { REQUEST_ID: 'ofc-0123' }], ['shell in the request id', { REQUEST_ID: 'ofc-0123456789ab;id' }], ['a workflow command in the request id', { REQUEST_ID: 'ofc-0123456789ab\n::notice::x' }],
    ['a check off the list', { CHECK: 'deploy' }], ['no check', { CHECK: '' }], ['shell as the check', { CHECK: 'typecheck; id' }], ['a pattern as the check', { CHECK: '*' }],
    ['files for a check that takes none', { CHECK: 'typecheck' }], ['no file', { TESTS: '' }], ['nine unit files', { TESTS: files(9) }], ['four database suites', { CHECK: 'db-test', TESTS: files(4, 'integration') }],
    ['an option', { TESTS: '--config=evil.js' }], ['an option after a file', { TESTS: 'tests/a.unit.test.ts --config=evil.js' }], ['a path out of tests/', { TESTS: 'tests/../scripts/x.test.ts' }],
    ['a double slash', { TESTS: 'tests//a.unit.test.ts' }], ['an absolute path', { TESTS: '/etc/a.test.ts' }], ['another folder', { TESTS: 'src/a.test.ts' }], ['a file that is not a test', { TESTS: 'tests/helpers/x.ts' }],
    ['shell in a file name', { TESTS: 'tests/$(id).unit.test.ts' }], ['a semicolon', { TESTS: 'tests/a.unit.test.ts;id' }], ['a glob', { TESTS: 'tests/*.unit.test.ts' }], ['a newline between files', { TESTS: 'tests/a.unit.test.ts\ntests/b.unit.test.ts' }],
    ['two spaces', { TESTS: 'tests/a.unit.test.ts  tests/b.unit.test.ts' }], ['an integration suite as a unit test', { TESTS: 'tests/rls.integration.test.ts' }], ['a unit suite as a database test', { CHECK: 'db-test' }],
  ];
  it.each(HOSTILE)('refuses %s', (_what, over) => {
    const r = ask(over);
    expect(r.status).toBe(1);
    expect(r.out).toMatch(/^::error::/);
    // What was typed is not echoed: a workflow command in an input is never printed.
    expect(r.out).not.toMatch(/::notice/);
    expect(fs.existsSync(path.join(tmp, 'pwned'))).toBe(false);
  });
  it('refuses what the platform refuses, and accepts what it accepts', () => {
    for (const [, over] of HOSTILE) {
      const v = { ...GOOD, ...over };
      expect(checkedRequest({ id: v.REQUEST_ID, check: v.CHECK, sha: v.SHA, tests: v.TESTS === '' ? [] : v.TESTS.split(' ') })).toBeNull();
    }
    expect(checkedRequest({ id: GOOD.REQUEST_ID, check: GOOD.CHECK, sha: GOOD.SHA, tests: GOOD.TESTS.split(' ') })).not.toBeNull();
  });
});

// ── 2. the commit ────────────────────────────────────────────────────────────

describe('the commit must be on a branch of this repository, and the files must be in it', () => {
  const step = script('The commit is on a branch of this repository');
  let repo: string; let onBranch: string; let forkOnly: string;
  const git = (...a: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...a], { cwd: repo, encoding: 'utf8' }).trim();
  beforeAll(() => {
    repo = fs.mkdtempSync(path.join(tmp, 'repo-'));
    git('init', '-q', '-b', 'main');
    fs.mkdirSync(path.join(repo, 'tests'));
    fs.writeFileSync(path.join(repo, 'tests/a.unit.test.ts'), 'x');
    fs.symlinkSync('/etc/hostname', path.join(repo, 'tests/link.unit.test.ts'));
    git('add', '-A'); git('commit', '-qm', 'on a branch');
    onBranch = git('rev-parse', 'HEAD');
    git('update-ref', 'refs/remotes/origin/main', onBranch);
    git('commit', '-q', '--allow-empty', '-m', 'only a fork has this');
    forkOnly = git('rev-parse', 'HEAD');
    git('update-ref', 'refs/remotes/pull/7/head', forkOnly);
  });
  const at = (sha: string, TESTS: string, head = sha) => { git('checkout', '-q', '--detach', head); return bash(step, { SHA: sha, TESTS }, repo); };

  it('passes a commit of a branch, with and without files', () => {
    expect(at(onBranch, 'tests/a.unit.test.ts')).toEqual({ status: 0, out: '' });
    expect(at(onBranch, '')).toEqual({ status: 0, out: '' });
  });
  it('refuses a commit GitHub would fetch from a fork: checked out, but on no branch here', () => {
    const r = at(forkOnly, '');
    expect(r.status).toBe(1);
    expect(r.out).toContain('on no branch of this repository');
  });
  it('refuses another commit than the one asked for, a file that is not there, and a link', () => {
    expect(at(onBranch, '', forkOnly)).toMatchObject({ status: 1, out: expect.stringContaining('another commit was checked out') });
    expect(at(onBranch, 'tests/none.unit.test.ts')).toMatchObject({ status: 1, out: expect.stringContaining('does not exist at this commit') });
    expect(at(onBranch, 'tests/link.unit.test.ts')).toMatchObject({ status: 1, out: expect.stringContaining('does not exist at this commit') });
  });
});

// ── 3. the check and its line ────────────────────────────────────────────────

describe('the check runs one fixed command and publishes one line', () => {
  const step = script(REPRODUCE_CHECK_STEP);
  let repo: string; let sha: string;
  beforeAll(() => {
    repo = fs.mkdtempSync(path.join(tmp, 'check-'));
    const git = (...a: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...a], { cwd: repo, encoding: 'utf8' }).trim();
    git('init', '-q', '-b', 'main'); git('commit', '-q', '--allow-empty', '-m', 'x');
    sha = git('rev-parse', 'HEAD');
  });
  const totals = (t: string) => `Test Suites: 1 passed, 1 total\nTests:       ${t}\nSnapshots:   0 total\nTime:        1.2 s`;
  /** Run the step with npm and npx replaced: each records how it was called, prints `prints` and exits `code`. */
  function run(check: ReproduceCheck, tests: string[], prints: string, code = 0) {
    const bin = fs.mkdtempSync(path.join(tmp, 'bin-'));
    fs.writeFileSync(path.join(bin, 'out'), `${prints}\n`);
    for (const name of ['npm', 'npx']) {
      fs.writeFileSync(path.join(bin, name), `#!/bin/bash\n{ printf '%s' "${name}"; printf ' [%s]' "$@"; echo; env | grep -E '_DB_(DATABASE_URL|REQUIRED)=' | sort; } >> '${bin}/calls'\ncat '${bin}/out'\nexit ${code}\n`, { mode: 0o755 });
    }
    const r = bash(step, { ...GOOD, CHECK: check, SHA: sha, TESTS: tests.join(' '), SERVICE_DB: 'postgresql://ci@localhost:5432/postgres' }, repo, bin);
    const calls = fs.existsSync(path.join(bin, 'calls')) ? fs.readFileSync(path.join(bin, 'calls'), 'utf8').trim().split('\n') : [];
    const stop = /^::stop-commands::([0-9a-f]{48})$/m.exec(r.out)?.[1] ?? null;
    // What GitHub would act on: the lines outside the stretch where workflow commands are off.
    const live = stop ? r.out.split(`::stop-commands::${stop}`)[0] + r.out.split(`\n::${stop}::\n`).slice(1).join('\n') : r.out;
    const notices = [...live.matchAll(/^::notice title=([^:]*)::(.*)$/gm)].map((m) => ({ title: m[1], line: parseResultLine(m[2]) }));
    return { ...r, calls, stop, notices };
  }

  it.each([
    ['typecheck', [], 'npm [run] [typecheck]'], ['i18n', [], 'npm [run] [i18n:check]'], ['ui-quality', [], 'npm [run] [ui-quality:check]'],
    ['contract', [], 'npm [run] [contract:check]'],
    ['unit-test', ['tests/a.unit.test.ts', 'tests/b.unit.test.ts'], 'npx [jest] [--ci] [tests/a.unit.test.ts] [tests/b.unit.test.ts]'],
    ['db-test', ['tests/rls.integration.test.ts'], 'npx [jest] [--runInBand] [--ci] [tests/rls.integration.test.ts]'],
  ] as Array<[ReproduceCheck, string[], string]>)('%s runs exactly its command, and the platform reads the line it publishes', (check, tests, call) => {
    const ranTests = check !== 'typecheck' && check !== 'i18n' && check !== 'ui-quality';
    const r = run(check, tests, ranTests ? totals('2 skipped, 5 passed, 7 total') : 'done');
    expect(r.status).toBe(0);
    expect(r.calls[0]).toBe(call);
    // The databases are handed to the database suites only, each with the switch that turns a skip into a failure.
    expect(r.calls.slice(1).length).toBe(check === 'db-test' ? 12 : 0);
    expect(r.notices).toEqual([{ title: REPRODUCE_LINE_TITLE, line: { request: GOOD.REQUEST_ID, commit: sha, check, asked: askedDigest({ check, sha, tests }), exit: 0,
      passed: ranTests ? 5 : null, failed: ranTests ? 0 : null, skipped: ranTests ? 2 : null, total: ranTests ? 7 : null, seconds: expect.any(Number) } }]);
  });

  it('a failing check fails the step with the check\'s own code, and the line says so', () => {
    const r = run('unit-test', ['tests/a.unit.test.ts'], totals('1 failed, 5 passed, 6 total'), 3);
    expect(r.status).toBe(3);
    expect(r.notices[0].line).toMatchObject({ exit: 3, passed: 5, failed: 1, total: 6 });
  });
  it.each([
    ['no totals', 'No tests found'], ['every test skipped', totals('7 skipped, 7 total')], ['zero passed', totals('0 passed, 0 total')],
  ])('a green exit that ran no test is a failure: %s', (_what, prints) => {
    const r = run('db-test', ['tests/rls.integration.test.ts'], prints);
    expect(r.status).toBe(1);
    expect(r.notices[0].line).toMatchObject({ exit: 1 });
  });
  it('a check cannot speak for its run: a forged line, and a guess at the token, stay output', () => {
    const forged = `::notice title=${REPRODUCE_LINE_TITLE}::request=${GOOD.REQUEST_ID} commit=${SHA} check=unit-test asked=${'e'.repeat(64)} exit=0 passed=99 failed=0 skipped=0 total=99 seconds=1`;
    const r = run('unit-test', ['tests/a.unit.test.ts'], `${forged}\n::${'0'.repeat(48)}::\n${forged}\n${totals('1 failed, 1 total')}`, 1);
    expect(r.out).toContain('passed=99');
    expect(r.stop).not.toBeNull();
    expect(r.notices).toHaveLength(1);
    expect(r.notices[0].line).toMatchObject({ commit: sha, exit: 1, failed: 1, passed: 0 });
  });
  it('the token that turns the commands on again is new each time', () => {
    expect(run('typecheck', [], 'a').stop).not.toBe(run('typecheck', [], 'a').stop);
  });
  it('an unknown check reaches no command, even past the first step', () => {
    const r = run('nonsense' as ReproduceCheck, [], '');
    expect(r.status).toBe(1);
    expect(r.calls).toEqual([]);
  });

  describe('security: the manifest must come out as committed, its timestamp aside', () => {
    const MANIFEST = 'src/cyber-defense/generated/security-manifest.json';
    const doc = (generatedAt: string, status: string) => JSON.stringify({ generatedAt, controls: [{ id: 'csp', status }] });
    let own: string;
    beforeAll(() => {
      own = fs.mkdtempSync(path.join(tmp, 'sec-'));
      const git = (...a: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...a], { cwd: own, encoding: 'utf8' });
      fs.mkdirSync(path.join(own, path.dirname(MANIFEST)), { recursive: true });
      fs.writeFileSync(path.join(own, MANIFEST), doc('then', 'PRESENT'));
      git('init', '-q', '-b', 'main'); git('add', '-A'); git('commit', '-qm', 'x');
    });
    const regenerate = (next: string) => {
      const bin = fs.mkdtempSync(path.join(tmp, 'bin-'));
      fs.writeFileSync(path.join(bin, 'next'), next);
      fs.writeFileSync(path.join(bin, 'npm'), `#!/bin/bash\ncp '${bin}/next' '${MANIFEST}'\n`, { mode: 0o755 });
      return bash(step, { ...GOOD, CHECK: 'security', TESTS: '', SHA, SERVICE_DB: '' }, own, bin);
    };
    it('passes when only the time differs', () => { expect(regenerate(doc('now', 'PRESENT')).status).toBe(0); });
    it('fails, and names the control, when one changed', () => {
      const r = regenerate(doc('now', 'ABSENT'));
      expect(r.status).toBe(1);
      expect(r.out).toContain('control csp: PRESENT -> ABSENT');
    });
  });
});

// ── 4. the workflow and the platform say the same ────────────────────────────

describe('the workflow and the platform agree on every value they exchange', () => {
  it('the same checks in the same order, the same limits, and the names the reader looks for', () => {
    expect([...WF.slice(WF.indexOf('        options:'), WF.indexOf('      tests:\n')).matchAll(/^ {10}- (\S+)$/gm)].map((m) => m[1])).toEqual([...REPRODUCE_CHECKS]);
    for (const [check, max] of Object.entries(REPRODUCE_TEST_LIMIT)) expect(CODE).toContain(`${check}) max=${max} ;;`);
    expect(CODE).toContain(`    name: ${REPRODUCE_JOB}\n`);
    expect(CODE).toContain(`      - name: ${REPRODUCE_CHECK_STEP}\n`);
    expect(CODE).toContain('run-name: office-reproduce ${{ inputs.request_id }} ${{ inputs.check }} ${{ inputs.sha }}');
  });

  it('every integration suite either gets its database from the workflow or is one the platform says it cannot run', () => {
    const set = /for suite in ([A-Z_ ]+); do/.exec(WF)![1].split(' ');
    const suites = fs.readdirSync(path.join(ROOT, 'tests')).filter((f) => /\.integration\.test\.(ts|js|cjs|mjs)$/.test(f)).map((f) => `tests/${f}`);
    expect(suites.length).toBeGreaterThan(5);
    const needs = (f: string) => [...new Set([...read(f).matchAll(/process\.env\.([A-Z_]+)_(?:DATABASE_URL|REQUIRED)\b/g)].map((m) => m[1]).filter((v) => v !== 'BACKUP'))];
    const unserved = suites.filter((f) => { const n = needs(f); return n.length === 0 || !n.every((v) => set.includes(v)); });
    expect(unserved.filter((f) => !(f in SUITES_NOT_RUNNABLE))).toEqual([]);
    for (const f of suites) expect('reason' in checkFor(`npx jest --runInBand --ci ${f}`)).toBe(f in SUITES_NOT_RUNNABLE);
  });
});

// ── 5. what the file may hold: the control, and what it must catch ───────────

describe('the security manifest\'s control for this workflow (office-dispatch-workflow-contained)', () => {
  const src = read('scripts/security-discover.js');
  const body = src.slice(src.indexOf("const OFFICE_WORKFLOW = "), src.indexOf('// R6: security signals are emailed to the operator'));
  const strip = src.match(/^const stripComments = (.*);$/m)![1];
  const FILES = fs.readdirSync(path.join(ROOT, '.github/workflows')).filter((f) => /\.ya?ml$/.test(f)).map((f) => `.github/workflows/${f}`);
  const SRC = ['src/platform/office/egress.ts', 'src/platform/office/delivery.ts'];
  const run = (over: Record<string, string> = {}, files = FILES): boolean =>
    // eslint-disable-next-line @typescript-eslint/no-implied-eval
    new Function('read', 'srcFiles', 'files', 'checks', `const stripComments = ${strip};\nconst { expressionInScript: hasExpressionInScript, leastPrivilege, actionRefs } = checks;\n${body}\nreturn officeDispatchContained(files);`)(
      (rel: string) => (rel in over ? over[rel] : fs.existsSync(path.join(ROOT, rel)) ? read(rel) : null), SRC, files,
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      require('../scripts/lib/workflow-checks')) as boolean;
  const edit = (from: string, to: string, file = FILE) => {
    const next = read(file).replace(from, to);
    expect(next).not.toBe(read(file));
    return { [file]: next };
  };

  it('is PRESENT on the workflows as written', () => {
    expect(body.length).toBeGreaterThan(400);
    expect(run()).toBe(true);
  });
  it.each([
    ['a second way to start', 'on:\n  workflow_dispatch:\n', 'on:\n  push:\n  workflow_dispatch:\n'],
    ['a schedule', 'on:\n  workflow_dispatch:\n', "on:\n  schedule:\n    - cron: '0 3 * * *'\n  workflow_dispatch:\n"],
    ['anyone with write access', "if: github.triggering_actor == 'bibokh' && github.ref == 'refs/heads/main'", "if: github.ref == 'refs/heads/main'"],
    ['the actor who first started it, not the one re-running it', 'github.triggering_actor ==', 'github.actor =='],
    ['a start from any branch', " && github.ref == 'refs/heads/main'", ''],
    ['a write token', 'permissions:\n  contents: read\n', 'permissions:\n  contents: write\n'],
    ['one more permission', 'permissions:\n  contents: read\n', 'permissions:\n  contents: read\n  actions: write\n'],
    ['a secret', '          SERVICE_DB:', '          HOOK: ${{ secrets.RENDER_DEPLOY_HOOK_URL }}\n          SERVICE_DB:'],
    ['the run\'s token', '          SERVICE_DB:', '          T: ${{ github.token }}\n          SERVICE_DB:'],
    ['an environment', '    timeout-minutes: 20\n', '    timeout-minutes: 20\n    environment: production\n'],
    ['a cache', '          package-manager-cache: false\n', '          package-manager-cache: false\n          cache: npm\n'],
    ['GitHub no longer told to refuse the cache', '    cache-mode: none\n', ''],
    ['a cache it may read', '    cache-mode: none\n', '    cache-mode: read\n'],
    ['an artifact', '      - name: Install deps\n', '      - uses: actions/upload-artifact@0000000000000000000000000000000000000000 # v4.0.0\n      - name: Install deps\n'],
    // Whatever release the file pins: a Dependabot update of the action must not fail here.
    ['an action by its tag', /actions\/setup-node@[0-9a-f]{40}/.exec(WF)![0], 'actions/setup-node@v5'],
    ['a longer run', 'timeout-minutes: 20', 'timeout-minutes: 60'],
    ['a paid runner', 'runs-on: ubuntu-latest', 'runs-on: ubuntu-latest-16-cores'],
    ['an input expanded in the shell', '[[ "$SHA" =~ ^[0-9a-f]{40}$ ]]', '[[ "${{ inputs.sha }}" =~ ^[0-9a-f]{40}$ ]]'],
    ['the commit not checked', '[[ "$SHA" =~ ^[0-9a-f]{40}$ ]]', '[[ -n "$SHA" ]]'],
    ['the branch not checked', 'git for-each-ref --contains "$SHA"', 'git for-each-ref'],
    ['the token left in the working copy', 'persist-credentials: false', 'persist-credentials: true'],
    ['a step before the inputs are checked', '      - name: Validate the inputs\n', '      - name: First\n        run: npm ci\n\n      - name: Validate the inputs\n'],
    ['workflow commands left on', '          echo "::stop-commands::$resume"\n', ''],
    ['a command from an input', '            typecheck)  npm run typecheck ;;', '            typecheck)  eval "$TESTS" ;;'],
    ['a failure that passes', '      - name: Install deps\n', '      - name: Install deps\n        continue-on-error: true\n'],
  ])('turns ABSENT with %s', (_what, from, to) => { expect(run(edit(from, to))).toBe(false); });

  it.each([
    ['backup.yml', '.github/workflows/backup.yml', " || github.triggering_actor == 'bibokh'", " || github.triggering_actor != ''"],
    ['restore-drill.yml, its self-test', '.github/workflows/restore-drill.yml', "    if: github.event_name != 'workflow_dispatch' || github.triggering_actor == 'bibokh'\n", ''],
    ['restore-drill.yml, the drill', '.github/workflows/restore-drill.yml', " && (github.event_name != 'workflow_dispatch' || github.triggering_actor == 'bibokh')", ''],
    ['deploy.yml', '.github/workflows/deploy.yml', "github.event_name == 'workflow_dispatch' && github.triggering_actor == 'bibokh'", "github.event_name == 'workflow_dispatch'"],
  ])('turns ABSENT when anyone could start %s by hand', (_what, file, from, to) => { expect(run(edit(from, to, file))).toBe(false); });

  it('turns ABSENT when a new workflow can be started by hand without the guard, or the platform can start one', () => {
    const extra = '.github/workflows/new.yml';
    expect(run({ [extra]: 'on:\n  workflow_dispatch:\n\njobs:\n  a:\n    runs-on: ubuntu-latest\n' }, [...FILES, extra])).toBe(false);
    expect(run({ [extra]: "on:\n  workflow_dispatch:\n\njobs:\n  a:\n    if: github.triggering_actor == 'bibokh'\n    runs-on: ubuntu-latest\n" }, [...FILES, extra])).toBe(true);
    for (const route of ['/actions/workflows/office-reproduce.yml/dispatches', '/actions/runs/1/rerun', '/actions/runs/1/rerun-failed-jobs']) {
      expect(run({ 'src/platform/office/egress.ts': `const u = '${route}';\n` })).toBe(false);
    }
  });
});
