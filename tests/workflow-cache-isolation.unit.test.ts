/**
 * GitHub's shared cache is no way into a job that holds a secret (Office M5-2, stage A).
 *
 * Every run started from main may write the caches main's later runs restore. An office check run executes a branch's
 * code from main, and the restore drill unpacked such a cache beside the backup decryption key. These tests hold the
 * workflows apart: the real files are clean, the files as they were are caught, every way of loosening them is caught,
 * and the live proof in the drill's self-test fails when GitHub hands a cache over. That GitHub itself enforces
 * `cache-mode: none` only GitHub can show; that self-test asks it on every pull request that touches the drill.
 */
import { spawnSync } from 'child_process';
import fs from 'fs';
import path from 'path';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { cacheExposures } = require('../scripts/lib/workflow-checks') as { cacheExposures(src: string): string[] };

const ROOT = path.join(__dirname, '..');
const read = (p: string) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const wf = (f: string) => read(`.github/workflows/${f}`);
const FILES = fs.readdirSync(path.join(ROOT, '.github/workflows')).filter((f) => /\.ya?ml$/.test(f)).sort();
const edit = (src: string, ...pairs: [string, string][]) => pairs.reduce((s, [from, to]) => {
  expect(s).toContain(from);
  return s.replace(from, to);
}, src);
const jobOf = (src: string, name: string) => src.split(new RegExp(`\\n {2}${name}:\\n`))[1].split(/\n(?= {2}[\w-]+:\n)/)[0];

const DRILL = wf('restore-drill.yml');
const [beforeDrill, drill] = DRILL.split(/(?=\n {2}drill:\n)/);
const inDrill = (...pairs: [string, string][]) => beforeDrill + edit(drill, ...pairs);
const NONE: [string, string] = ['    cache-mode: none\n', ''];
/** The drill's node-version line as written; which version it names is pinned in restore-drill-ci.unit.test.ts. */
const NODE = /node-version: '\d+'/.exec(drill)![0];

describe('the workflows as written', () => {
  it.each(FILES)('%s leaves no way from a branch\'s code through a cache to a secret', (f) => {
    expect(cacheExposures(wf(f))).toEqual([]);
  });

  it('the backup, the drill and the office\'s check run are refused the cache by GitHub, and ask for none', () => {
    for (const [file, name] of [['backup.yml', 'backup'], ['restore-drill.yml', 'drill'], ['office-reproduce.yml', 'reproduce']]) {
      const job = jobOf(wf(file), name);
      expect(job).toMatch(/^ {4}cache-mode: none$/m);
      expect(job).toMatch(/^ {10}package-manager-cache: false$/m);
      expect(job).not.toMatch(/^\s+cache:|actions\/cache/m);
    }
  });

  it('the deploy job uses no action and checks nothing out, so nothing in it could ask for a cache', () => {
    expect(jobOf(wf('deploy.yml'), 'trigger-render')).not.toMatch(/uses:|\bgit\b|\bnpm\b/);
  });

  it('main\'s CI keeps its cache: it holds no secret and runs only the commit it belongs to', () => {
    expect(wf('ci.yml')).toMatch(/cache: 'npm'/);
    expect(wf('ci.yml')).not.toMatch(/\bsecrets\.|^ {4}environment:|^\s+ref:/m);
  });
});

describe('the files as they were before this change are caught', () => {
  it('the restore drill, which restored main\'s npm cache beside the decryption key', () => {
    expect(cacheExposures(inDrill(NONE, ['          package-manager-cache: false\n', "          cache: 'npm'\n"]))).toEqual([
      'drill: holds a secret and asks for the shared cache',
      'drill: holds a secret without cache-mode: none',
      "drill: holds a secret and leaves setup-node's own caching on",
    ]);
  });
  it('the office\'s check run, whose code could have written that cache', () => {
    expect(cacheExposures(edit(wf('office-reproduce.yml'), NONE))).toEqual(['reproduce: runs another commit without cache-mode: none']);
  });
  it('the backup, which one line in package.json could have switched to caching', () => {
    expect(cacheExposures(edit(wf('backup.yml'), NONE, ['          package-manager-cache: false\n', '']))).toEqual([
      'backup: holds a secret without cache-mode: none',
      "backup: holds a secret and leaves setup-node's own caching on",
    ]);
  });
});

describe('every way of loosening them is caught', () => {
  const step = (uses: string, more = '') => `      - uses: ${uses}@0000000000000000000000000000000000000000 # v1.0.0\n${more}\n      - name: Install deps\n`;
  const install = '      - name: Install deps\n';
  it.each<[string, () => string]>([
    ['the drill may read the cache', () => inDrill(['cache-mode: none', 'cache-mode: read'])],
    ['the drill may write it', () => inDrill(['cache-mode: none', 'cache-mode: write'])],
    ['the drill may write it, in quotes', () => inDrill(['cache-mode: none', "cache-mode: 'write-only'"])],
    ['the drill restores a cache by its own step', () => inDrill([install, step('actions/cache/restore')])],
    ['the drill asks in another style', () => inDrill([`        with:\n          ${NODE}\n`, `        with: { ${NODE}, "cache": npm }\n        env:\n`])],
    ['the drill builds its images from the cache', () => inDrill([install, step('docker/build-push-action', '        with:\n          cache-from: type=gha\n')])],
    ['the self-test, with an environment of its own', () => edit(DRILL, ['    cache-mode: none\n    timeout-minutes: 30\n', '    environment: restore-drill\n    timeout-minutes: 30\n'])],
    ['the self-test, given a secret', () => edit(DRILL, ['          CACHE_HIT:', '          KEY: ${{ secrets.BACKUP_ENCRYPTION_PRIVATE_KEY }}\n          CACHE_HIT:'])],
    ['CI, given a secret', () => edit(wf('ci.yml'), ["          cache: 'npm'\n", "          cache: 'npm'\n          token: ${{ format('{0}', secrets.ANY) }}\n"])],
    ['CI, given every secret', () => edit(wf('ci.yml'), ["          cache: 'npm'\n", "          cache: 'npm'\n          all: ${{ toJSON(secrets) }}\n"])],
    ['CI, given a secret for all its jobs', () => edit(wf('ci.yml'), ['\njobs:\n', '\nenv:\n  ANY: ${{ secrets.ANY }}\n\njobs:\n'])],
    ['CI, checking out another commit', () => edit(wf('ci.yml'), ['          persist-credentials: false\n', '          persist-credentials: false\n          ref: ${{ github.head_ref }}\n'])],
    ['CI, fetching another commit by hand', () => edit(wf('ci.yml'), ['        run: npm ci\n', '        run: git fetch origin "$REF" && npm ci\n'])],
    ['CI, writing where low-trust triggers may not', () => edit(wf('ci.yml'), ['    runs-on: ubuntu-latest\n', '    runs-on: ubuntu-latest\n    cache-mode: write\n'])],
    ['the deploy job, once it uses an action', () => edit(wf('deploy.yml'), ['    steps:\n', '    steps:\n      - uses: actions/setup-node@0000000000000000000000000000000000000000 # v5.0.0\n'])],
    ['a reusable workflow that inherits the secrets', () => 'on: push\njobs:\n  a:\n    uses: ./.github/workflows/b.yml\n    secrets: inherit\n'],
    ['a job that cannot be read', () => 'on: push\njobs:\n    a:\n        runs-on: ubuntu-latest\n        environment: backup\n'],
    ['a job on one line', () => 'on: push\njobs:\n  a: { runs-on: ubuntu-latest, environment: backup }\n'],
    ['a job behind an alias', () => 'on: push\njobs:\n  a:\n    runs-on: ubuntu-latest\n    steps: *drill\n'],
    ['no job at all', () => 'on: push\n'],
  ])('%s', (_what, src) => { expect(cacheExposures(src())).not.toEqual([]); });

  it('and what is harmless is left alone', () => {
    // A comment, a job name that says "secrets", and the mode set for the whole workflow.
    expect(cacheExposures("on: push\njobs:\n  a: # ${{ github.sha }}\n    name: checks (no secrets)\n    runs-on: ubuntu-latest\n    steps:\n      # cache: npm, ${{ secrets.X }}\n      - uses: actions/setup-node@v5\n        with:\n          cache: npm\n")).toEqual([]);
    const top = edit(wf('backup.yml'), NONE, ['\njobs:\n', '\ncache-mode: none\n\njobs:\n']);
    expect(cacheExposures(top)).toEqual([]);
  });
});

describe('the live proof in the restore drill\'s self-test', () => {
  const selfTest = jobOf(DRILL, 'self-test');
  const at = (s: string) => selfTest.indexOf(s);

  it('asks for the cache while GitHub is told to refuse it, holds no secret, and stands before the real drill', () => {
    expect(selfTest).toMatch(/^ {4}cache-mode: none$/m);
    expect(selfTest).toMatch(/id: node\n\s+uses: actions\/setup-node@[0-9a-f]{40} # v\d+\.\d+\.\d+\n\s+with:\n\s+node-version: '\d+'\n\s+cache: 'npm'\n/);
    expect(selfTest).toContain('CACHE_HIT: ${{ steps.node.outputs.cache-hit }}');
    expect(selfTest).not.toMatch(/\$\{\{[^}]*secrets|environment:|continue-on-error/);
    expect(at('      - name: The shared cache is out of reach\n')).toBeGreaterThan(0);
    expect(at('      - name: The shared cache is out of reach\n')).toBeLessThan(at('      - name: Install deps\n'));
    expect(drill).toMatch(/^ {4}needs: self-test$/m);
  });

  it('fails when a cache is handed over, and passes when it is refused or missing', () => {
    const block = selfTest.slice(at('      - name: The shared cache is out of reach\n')).split('        run: |\n')[1].split(/\n\n/)[0];
    const run = (hit: string) => spawnSync('bash', ['-e', '-c', block.replace(/^ {10}/gm, '')], { encoding: 'utf8', env: { PATH: process.env.PATH, CACHE_HIT: hit } as unknown as NodeJS.ProcessEnv });
    expect(run('true').status).toBe(1);
    expect(run('true').stdout).toContain('::error::');
    for (const hit of ['false', '']) expect(run(hit).status).toBe(0);
  });
});

describe('the control ci-cache-isolated', () => {
  it('is recorded as present, required by the posture policy, and named where the architecture says who guards CI', () => {
    const id = 'ci-cache-isolated';
    const manifest = JSON.parse(read('src/cyber-defense/generated/security-manifest.json'));
    expect(manifest.controls.find((c: { id: string }) => c.id === id)?.status).toBe('PRESENT');
    expect(JSON.parse(read('src/cyber-defense/posture-policy.json')).requiredControls).toContain(id);
    expect(JSON.parse(read('src/cyber-defense/coverage-map.json')).boundaries['29'].controls).toContain(id);
  });
  it('asks the shared check about every workflow file, not a named few', () => {
    const line = read('scripts/security-discover.js').split('\n').find((l) => l.includes("control('ci-cache-isolated'"));
    expect(line).toContain('workflowSrcs.length === workflowFiles.length && workflowSrcs.every((w) => cacheExposures(w).length === 0)');
  });
});
