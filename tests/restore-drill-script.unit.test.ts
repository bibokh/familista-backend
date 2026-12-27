/**
 * tests/restore-drill-script.unit.test.ts
 *
 * Cyber Defense, Step 10 — the Windows restore drill (scripts/restore-drill.ps1).
 *
 * The failure it exists for: pasted drill steps fed their own next lines into
 * hidden prompts, so BACKUP_S3_SECRET_ACCESS_KEY was never set — and
 * `docker run -e NAME` passes nothing, silently, for a variable that is not set,
 * so the drill only said "BACKUP_S3_SECRET_ACCESS_KEY is required". The script
 * is run as one command, validates each hidden input, and hands secrets to the
 * container through a temporary --env-file checked by name first.
 *
 * The second finding it encodes: production backups come from pg_dump 18,
 * which only pg_restore 18 reads, and which a PostgreSQL 16 server rejects
 * (`SET transaction_timeout`). The drill restores into PostgreSQL 18.
 *
 * Driven end to end (pwsh 7, Docker, an S3-compatible server, a pg_dump 18
 * backup of a PostgreSQL 16 source) when this was written; pinned here.
 */

import { spawnSync } from 'child_process';
import { createHash } from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';

const ROOT = path.join(__dirname, '..');
const PS1 = fs.readFileSync(path.join(ROOT, 'scripts/restore-drill.ps1'), 'utf8');
const DOCKERFILE = fs.readFileSync(path.join(ROOT, 'scripts/restore-drill/Dockerfile'), 'utf8');
const code = PS1.split('\n').filter((l) => !/^\s*#/.test(l)).join('\n');

/** The two credential patterns, as the script declares them (.NET and JS agree on these). */
function pattern(name: string): RegExp {
  const m = new RegExp(`Read-Secret '${name}' '([^']+)'`).exec(PS1);
  if (!m) throw new Error(`no pattern for ${name}`);
  return new RegExp(m[1]);
}

describe('scripts/restore-drill.ps1', () => {
  it('is plain ASCII, so Windows PowerShell 5.1 reads it the same way (no BOM needed)', () => {
    expect(/[^\x00-\x7F]/.test(PS1)).toBe(false);
  });

  it('asks for credentials only at hidden prompts', () => {
    const prompts = [...code.matchAll(/Read-Host\b[^\n]*/g)].map((m) => m[0]);
    expect(prompts.length).toBeGreaterThan(0);
    for (const p of prompts) expect(p).toMatch(/-AsSecureString/);
    expect(code).toMatch(/ZeroFreeBSTR/);
  });

  it('refuses a pasted line of script as a credential, and accepts real-shaped keys', () => {
    const id = pattern('BACKUP_S3_ACCESS_KEY_ID');
    const secret = pattern('BACKUP_S3_SECRET_ACCESS_KEY');
    for (const bad of ["Set-SecretEnv 'BACKUP_S3_SECRET_ACCESS_KEY'", '$env:BACKUP_S3_BUCKET = "x"', '', 'a b', '"quoted"']) {
      expect(id.test(bad)).toBe(false);
      expect(secret.test(bad)).toBe(false);
    }
    // Shapes of B2 credentials (25-character key id, 31-character key), built at runtime.
    expect(id.test('0'.repeat(12) + 'a1b2c3d4e5f60')).toBe(true);
    expect(secret.test('K' + 'x'.repeat(29) + 'A')).toBe(true);
  });

  it('never moves a secret through a command line or a pass-through variable', () => {
    expect(code).not.toMatch(/'-e',\s*'BACKUP_S3/);
    expect(code).not.toMatch(/-e\s+BACKUP_S3/);
    expect(code).toMatch(/'--env-file', \$KeysFile, '--env-file', \$envFile/);
    expect(code).toMatch(/"BACKUP_S3_SECRET_ACCESS_KEY=\$secretKey"/);
  });

  it('checks every setting the drill requires, by name, before it runs', () => {
    for (const n of ['DRILL_CONFIRM_ISOLATED', 'DRILL_DATABASE_URL', 'BACKUP_ENCRYPTION_PRIVATE_KEY', 'BACKUP_SIGNING_PUBLIC_KEY',
      'BACKUP_S3_BUCKET', 'BACKUP_S3_ACCESS_KEY_ID', 'BACKUP_S3_SECRET_ACCESS_KEY', 'BACKUP_S3_REGION', 'BACKUP_S3_ENDPOINT']) {
      expect(code).toContain(`'${n}'`);
    }
    expect(code).toMatch(/if \(\$present -notcontains \$n\) \{ Fail "\$n is not set" \}/);
  });

  it('keeps the temporary env file private and deletes it whatever happens', () => {
    expect(code).toMatch(/icacls \$tmp \/inheritance:r \/grant:r/);
    expect(code).toMatch(/finally \{\n\s+if \(\$tmp -and \(Test-Path -LiteralPath \$tmp\)\) \{ Remove-Item -LiteralPath \$tmp -Recurse -Force \}/);
    expect(code).toMatch(/Remove-Item Env:BACKUP_S3_ACCESS_KEY_ID, Env:BACKUP_S3_SECRET_ACCESS_KEY/);
  });

  it('restores only into a throwaway PostgreSQL 18 container, never a production URL', () => {
    expect(code).toMatch(/'run', '-d', '--name', \$target,[^\n]*'postgres:18-bookworm'/);
    expect(code).not.toMatch(/'-p'|--publish/);
    expect(code).toMatch(/'--network', "container:\$target"/);
    expect(code).not.toMatch(/\bDATABASE_URL\b(?!.*DRILL)|DIRECT_URL|BACKUP_DATABASE_URL/);
    expect(code).toMatch(/Invoke-Quiet 'docker' @\('rm', '-f', '-v', \$target\)/);
  });

  it('runs the repository\'s own drill and passes only when the database agrees with it', () => {
    expect(code).toMatch(/'node', '\/app\/dist\/scripts\/backup\.js', 'drill', \$Object/);
    expect(code).toMatch(/'-v', "\$\{repo\}:\/app:ro"/);
    for (const check of ['drill ok', 'schema head matches the backup', 'tables restored']) expect(code).toContain(`'${check}'`);
    expect(code).toMatch(/\$checks\["\$t rows match"\]/);
    expect(code).toMatch(/STEP 10 RESTORE DRILL: /);
  });

  it('takes exactly one of -Latest or -Object, and checks a named key the same way as a found one', () => {
    expect(code).toMatch(/\[string\] \$Object,\n\s+\[switch\] \$Latest,/);
    expect(code).not.toMatch(/Mandatory/);
    expect(code).toMatch(/if \(\[bool\]\$Object -eq \[bool\]\$Latest\) \{ Fail /);
    expect(code).toMatch(/if \(-not \(Test-BackupKey \$Object\)\) \{ Fail 'the object must be/);
  });

  it('-Latest lists with the Read Only B2 settings only: no offline key, no database URL', () => {
    const m = /\$listArgs = @\(([^)]*)\)/.exec(code);
    expect(m).not.toBeNull();
    const args = m![1];
    expect(args).toContain("'--env-file', $storeFile");
    expect(args).not.toMatch(/KeysFile|envFile|--network/);
    expect(args).toMatch(/'node', '\/app\/dist\/scripts\/backup\.js', 'latest'/);
    // store.env is written from the B2 lines alone, then deleted as soon as the listing ends.
    expect(code).toMatch(/WriteAllText\(\$storeFile, \(\(\$storeLines -join/);
    expect(code).toMatch(/Remove-Item -LiteralPath \$storeFile -Force/);
    const storeBlock = /\$storeLines = @\(([\s\S]*?)\n\s+\)/.exec(code)![1];
    expect(storeBlock).not.toMatch(/DRILL_|PRIVATE_KEY/);
  });

  it('-Latest restores only a .fbk the listing returned, never a manifest, and stops on a failed listing', () => {
    const fn = /function Test-BackupKey[\s\S]*?\n\}/.exec(code)![0];
    expect(fn).toContain("-cmatch '^[A-Za-z0-9._\\-/]+\\.fbk$'");
    expect(fn).toContain("-not $Key.EndsWith('.manifest.json')");
    expect(code).toMatch(/if \(\$listExit -ne 0 -or -not \(Prop \$found 'ok'\)\) \{ Fail "could not find a backup to restore/);
    expect(code).toMatch(/\$Object = "\$\(Prop \$found 'objectKey'\)"\n\s+if \(-not \(Test-BackupKey \$Object\)\) \{ Fail /);
  });

  it('masks the entered credentials in anything it prints from a container', () => {
    expect(code).toMatch(/function Hide-Secrets[\s\S]{0,160}\$accessKeyId, \$secretKey[\s\S]{0,80}Replace\(\$s, '\*\*\*'\)/);
    expect(code).toMatch(/\$listOutput = @\(& docker @listArgs 2>&1 \| ForEach-Object \{ Hide-Secrets "\$_" \}\)/);
    expect(code).toMatch(/\$output = @\(& docker @dockerArgs 2>&1 \| ForEach-Object \{ Hide-Secrets "\$_" \}\)/);
  });

  it('keeps native stderr from ending Windows PowerShell 5.1 early', () => {
    expect(code).toMatch(/function Invoke-Quiet[\s\S]{0,200}\$ErrorActionPreference = 'Continue'/);
  });
});

describe('scripts/restore-drill/Dockerfile', () => {
  it('is pg_restore 18 from the official postgres image plus Node 24, nothing from a package repository', () => {
    const lines = DOCKERFILE.split('\n').filter((l) => l && !l.startsWith('#'));
    expect(lines.map((l) => l.replace(/@sha256:[0-9a-f]{64}/, ''))).toEqual([
      'FROM node:24-bookworm AS node',
      'FROM postgres:18-bookworm',
      'COPY --from=node /usr/local/bin/node /usr/local/bin/node',
      'USER postgres',
    ]);
  });

  it('pins both bases to an immutable digest, so a moved tag cannot change what the drill runs', () => {
    const froms = DOCKERFILE.split('\n').filter((l) => l.startsWith('FROM '));
    expect(froms).toHaveLength(2);
    for (const l of froms) expect(l).toMatch(/^FROM (node:24|postgres:18)-bookworm@sha256:[0-9a-f]{64}( AS node)?$/);
  });
});

// ── the runner image: when it is built, and which one runs ───────────────────────────────────────────────────────────
//
// Three rules pull against each other: an image an older Dockerfile left under the default tag is never run; an image
// built from today's Dockerfile runs without a registry (this script is for real recoveries); and an image the caller
// names is the caller's, never built over. They are checked twice: on the structure of the script, everywhere, and by
// running the whole script against a recording `docker`, wherever PowerShell 7 is installed.

const LABEL = 'familista.restore-drill.dockerfile-sha256';
const TODAY = createHash('sha256').update(DOCKERFILE).digest('hex');

/** The conditions a line stands under, outermost first, by matching braces; quotes and comments are not code. */
function conditionsOf(src: string, needle: string): string[] {
  const at = src.indexOf(needle);
  if (at < 0 || src.indexOf(needle, at + 1) >= 0) throw new Error(`"${needle}" must be there exactly once`);
  const plain = src.replace(/'[^'\n]*'|"[^"\n]*"|#[^\n]*/g, (m) => ' '.repeat(m.length));
  const open: number[] = [];
  for (let i = 0; i < at; i++) { if (plain[i] === '{') open.push(i); else if (plain[i] === '}') open.pop(); }
  return open.map((i) => src.slice(src.lastIndexOf('\n', i) + 1, i).trim());
}
/** Step 3 as statements, so a condition, an early return or another command added anywhere in it shows. */
const step3 = (src: string) => /# -- 3 - [^\n]*\n([\s\S]*?)\n\s*# -- 4 - /.exec(src)![1].split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));

describe('scripts/restore-drill.ps1: the structure of the image step', () => {
  const BUILD = '& docker build ';

  it('builds under one condition only: the image is not usable', () => {
    expect(conditionsOf(PS1, BUILD)).toEqual(['try', 'if (-not $usable)']);
    // Usable is decided once: the caller's image by being there, the default one by today's Dockerfile.
    expect(step3(PS1).filter((l) => /\$usable\s*=/.test(l))).toEqual(['$usable = if ($ownImage) { [bool]$found } else { $found -eq $dockerfileSha }']);
    expect(step3(PS1).filter((l) => /\$ownImage\s*=/.test(l))).toEqual(["$ownImage = $PSBoundParameters.ContainsKey('Image')"]);
    expect(step3(PS1).join('\n')).not.toMatch(/\b(return|exit|break|continue)\b/);
  });

  it('labels what it builds with the Dockerfile it built from, under the tag it then runs, and stops when the build fails', () => {
    const [build, ...more] = step3(PS1).filter((l) => l.includes(BUILD));
    expect(more).toEqual([]);
    expect(build).toContain(`& docker build -q --label "${LABEL}=$dockerfileSha" -t $Image (Join-Path $PSScriptRoot 'restore-drill') 2>&1`);
    expect(conditionsOf(PS1, 'Fail "could not build ')).toEqual(['try', 'if (-not $usable)', 'if ($buildExit -ne 0)']);
  });

  it('and a condition wrapped around the build, or an early way out, is seen', () => {
    const wrapped = PS1.replace(/(\n)([^\n]*& docker build [^\n]*)/, "$1    if (-not (docker images -q $Image)) {\n$2\n    }");
    expect(conditionsOf(wrapped, BUILD)).toEqual(['try', 'if (-not $usable)', 'if (-not (docker images -q $Image))']);
    const around = PS1.replace('  if (-not $usable) {', '  if ($Latest) {\n  if (-not $usable) {');
    expect(conditionsOf(around, BUILD)).toEqual(['try', 'if ($Latest)', 'if (-not $usable)']);
  });
});

const HAS_PWSH = spawnSync('pwsh', ['-NoProfile', '-Command', 'exit 0'], { env: { ...process.env, DOTNET_SYSTEM_GLOBALIZATION_INVARIANT: '1' } }).status === 0;
(HAS_PWSH ? describe : describe.skip)('scripts/restore-drill.ps1: the image step, really run (PowerShell 7, a recording docker)', () => {
  let dir: string;
  beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drill-ps1-')); });
  afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

  /** Runs the script up to its listing, which this `docker` ends. `images` maps a name to its label ('' = none). */
  function drill(images: Record<string, string>, args: string[] = [], buildFails = false) {
    fs.writeFileSync(path.join(dir, 'images.json'), JSON.stringify(images));
    fs.writeFileSync(path.join(dir, 'keys.env'), 'BACKUP_ENCRYPTION_PRIVATE_KEY=x\nBACKUP_SIGNING_PUBLIC_KEY=x\n');
    fs.writeFileSync(path.join(dir, 'docker'), `#!${process.execPath}
const fs = require('fs'); const a = process.argv.slice(2);
if (a[0] === 'version') { console.log('29'); process.exit(0); }
fs.appendFileSync(${JSON.stringify(path.join(dir, 'calls'))}, JSON.stringify(a) + '\\n');
if (a[0] === 'image' && a[1] === 'inspect') {
  const images = JSON.parse(fs.readFileSync(${JSON.stringify(path.join(dir, 'images.json'))}, 'utf8')); const name = a[a.length - 1];
  if (!(name in images)) { console.error('No such image'); process.exit(1); }
  console.log(a.includes('{{.Id}}') ? 'sha256:1' : a.includes('{{index .Config.Labels \`${LABEL}\`}}') ? images[name] : 'unknown format'); process.exit(0);
}
if (a[0] === 'build') { if (${buildFails}) { console.error('ERROR: registry unreachable'); process.exit(1); } console.log('sha256:2'); process.exit(0); }
if (a[0] === 'run') { console.log('{"ok":false,"error":"the listing ends here"}'); process.exit(1); }
process.exit(9);
`, { mode: 0o755 });
    const r = spawnSync('pwsh', ['-NoProfile', '-NonInteractive', '-File', path.join(ROOT, 'scripts/restore-drill.ps1'), '-Latest', '-KeysFile', path.join(dir, 'keys.env'), ...args], {
      encoding: 'utf8', env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, DOTNET_SYSTEM_GLOBALIZATION_INVARIANT: '1',
        BACKUP_S3_ACCESS_KEY_ID: '0'.repeat(25), BACKUP_S3_SECRET_ACCESS_KEY: 'x'.repeat(31) } });
    const calls = fs.readFileSync(path.join(dir, 'calls'), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as string[]);
    const build = calls.filter((c) => c[0] === 'build');
    const run = calls.filter((c) => c[0] === 'run').map((c) => c[c.indexOf('node') - 1]);
    const other = calls.filter((c) => !['build', 'run'].includes(c[0]) && !(c[0] === 'image' && c[1] === 'inspect'));
    return { build, run, other, out: `${r.stdout}${r.stderr}` };
  }
  const DEFAULT = /\[string\] \$Image = '([^']+)'/.exec(PS1)![1];
  const OWN = 'mine@sha256:' + 'a'.repeat(64);

  it.each<[string, Record<string, string>]>([
    ['no image yet', {}],
    ['an image an older Dockerfile left', { [DEFAULT]: 'b'.repeat(64) }],
    ['an image from before the label', { [DEFAULT]: '' }],
  ])('%s: built from today\'s Dockerfile, labelled with its SHA-256, and run', (_what, images) => {
    const r = drill(images);
    expect(r.build).toEqual([['build', '-q', '--label', `${LABEL}=${TODAY}`, '-t', DEFAULT, path.join(ROOT, 'scripts/restore-drill')]]);
    expect(r.run).toEqual([DEFAULT]);
  });

  it('an image built from today\'s Dockerfile runs without a build, so without a registry', () => {
    const r = drill({ [DEFAULT]: TODAY });
    expect([r.build, r.run, r.other]).toEqual([[], [DEFAULT], []]);
  });

  it.each([['by tag', 'mine:1'], ['by digest', OWN], ['under the default name', DEFAULT]])('the caller\'s own image, named %s, runs as it is: not built over, not tagged', (_how, name) => {
    const r = drill({ [name]: '' }, ['-Image', name]);
    expect([r.build, r.run, r.other]).toEqual([[], [name], []]);
  });

  it('a build that fails stops the drill with Docker\'s reason; the older image is not run', () => {
    const r = drill({ [DEFAULT]: 'b'.repeat(64) }, [], true);
    expect(r.build).toHaveLength(1);
    expect(r.run).toEqual([]);
    expect(r.out.replace(/\x1b\[[0-9;]*m/g, '').replace(/\s*\n\s*\|?\s*/g, ' ')).toMatch(/could not build \S+: ERROR: registry unreachable/);
  });
});
