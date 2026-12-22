// The Lab's own checkout, read: what exists, who reviews it, which tests cover it, which gates apply
// ─────────────────────────────────────────────────────────────────────────────
// Office M4's local reading, behind the read-only tool readCodebaseMap. It never
// touches the network or the database. Given the paths an issue names, a pull
// request changes or a failed test points at, it answers from the repository this
// Lab process runs from:
//
//   exists        a stat of the path; its content is never read
//   owner         .github/CODEOWNERS: a path named there explicitly (not only by
//                 the catch-all) waits for its code owner's review
//   tests         tests/**/*.test.* that import the path, or name it, by their source
//   gates         the checks a change to it must pass, each confirmed where it is
//                 written down: a package.json script, a step in ci.yml, or a fixed
//                 rule this file states (a migration waits for its own approval, D2)
//
// Only the repository's own folders are answered for: a path outside them, an
// absolute one, a traversal, a link or an environment file is refused, not read.
// The checkout is this Lab's: a pull request's head can differ, and the reading
// carries the checkout's commit so the brief can say so.

import fs from 'fs';
import path from 'path';

export const CODEBASE_LIMITS = Object.freeze({ paths: 40, testsPerPath: 8, testFiles: 1_500, testBytes: 400_000, walkFiles: 20_000 });

/** The folders a path may be in. Anything else is refused. */
const ROOTS = ['src', 'tests', 'public', 'prisma', 'scripts', 'tools', 'lab', 'docs', '.github'] as const;
/** Plain segments; only the first may be .github, the one folder of the repository's own whose name starts with a dot. */
const SAFE = /^(\.github|[A-Za-z0-9_@+-][A-Za-z0-9_.@+-]*)(\/[A-Za-z0-9_@+-][A-Za-z0-9_.@+-]*)*$/;
const SKIP_DIRS = new Set(['node_modules', 'dist', '.git', 'coverage', 'generated-proof']);

export type CodeArea = 'MIGRATION' | 'WORKFLOW' | 'AGENT_GOVERNANCE' | 'SECURITY' | 'I18N' | 'UI' | 'TESTS' | 'DOCS' | 'TOOLING' | 'SERVER' | 'CONFIG';
const AREAS: Array<[CodeArea, RegExp]> = [
  ['MIGRATION', /^prisma\/(migrations\/|schema\.prisma$)/],
  ['WORKFLOW', /^\.github\//],
  ['AGENT_GOVERNANCE', /^src\/platform\/(agents|loops|loop-runs|intelligence|office)\//],
  ['SECURITY', /^(src\/(security|cyber-defense|middleware|auth-prod)\/|scripts\/security-discover\.js$)/],
  ['I18N', /^(public\/(i18n\/|.*\/i18n\/)|src\/i18n\/)/],
  ['UI', /^public\//],
  ['TESTS', /^tests\//],
  ['DOCS', /^(docs\/|[^/]+\.md$)/],
  ['TOOLING', /^(scripts|tools|lab)\//],
  ['SERVER', /^src\//],
];
export const areaOf = (p: string): CodeArea => AREAS.find(([, re]) => re.test(p))?.[0] ?? 'CONFIG';

export type GateCode =
  | 'TYPECHECK' | 'UNIT_TESTS' | 'DATABASE_SUITE' | 'I18N_CHECK' | 'UI_QUALITY' | 'BROWSER_PROOF' | 'SECURITY_DISCOVER'
  | 'GENERATOR_CURRENT' | 'LAB_PINS' | 'MIGRATION_APPROVAL' | 'CODE_OWNER_REVIEW' | 'FULL_TEST_SUITE';
/** Where a gate is written down: a package.json script, a ci.yml step, or a rule stated here. */
export type GateBasis = 'PACKAGE_SCRIPT' | 'CI_STEP' | 'RULE';
export interface Gate { code: GateCode; command: string | null; ciStep: string | null; basis: GateBasis; for: string[] }

export type TestReason = 'SELF' | 'IMPORTS' | 'NAMES';
export interface MappedPath {
  /** As the issue, pull request or failure named it. */
  asked: string;
  /** Resolved in the checkout. */
  path: string;
  exists: boolean;
  area: CodeArea;
  /** Named explicitly in .github/CODEOWNERS, not only by its catch-all. */
  securityCritical: boolean;
  ownerRule: string | null;
  tests: Array<{ file: string; reason: TestReason }>;
  testsTruncated: boolean;
}
export interface CodebaseMapReading {
  /** The checkout's commit, from .git; null when it cannot be read. */
  commit: string | null;
  paths: MappedPath[];
  /** Named, but not found in the checkout, or found more than once (a bare file name). */
  unresolved: Array<{ asked: string; matches: number }>;
  /** Not a plain path inside the repository's own folders: never looked at. */
  refused: string[];
  gates: Gate[];
  /** The CI steps a failure named, as ci.yml runs them: each step's run lines, or null where ci.yml has no such step. */
  ciSteps: Array<{ name: string; run: string[] | null }>;
  testsIndexed: number;
  truncated: boolean;
}

// ── the checkout ─────────────────────────────────────────────────────────────

/** The repository this process runs from: three folders up from src/platform/office (or dist/platform/office). */
export const CHECKOUT_ROOT = path.resolve(__dirname, '..', '..', '..');

const readText = (root: string, rel: string, max = 2_000_000): string | null => {
  try {
    const full = path.join(root, rel);
    const st = fs.lstatSync(full);
    if (!st.isFile() || st.size > max) return null;
    return fs.readFileSync(full, 'utf8');
  } catch { return null; }
};

/** HEAD's commit, read from .git (a checkout or a worktree), without running git. */
export function checkoutCommit(root: string = CHECKOUT_ROOT): string | null {
  let gitDir = path.join(root, '.git');
  try {
    if (fs.lstatSync(gitDir).isFile()) {
      const m = /^gitdir:\s*(.+)\s*$/m.exec(fs.readFileSync(gitDir, 'utf8'));
      if (!m) return null;
      gitDir = path.resolve(root, m[1]);
    }
    const head = fs.readFileSync(path.join(gitDir, 'HEAD'), 'utf8').trim();
    if (/^[0-9a-f]{40}$/.test(head)) return head;
    const ref = /^ref:\s*(refs\/[A-Za-z0-9_./-]+)$/.exec(head)?.[1];
    if (!ref || ref.includes('..')) return null;
    const common = (() => { try { return path.resolve(gitDir, fs.readFileSync(path.join(gitDir, 'commondir'), 'utf8').trim()); } catch { return gitDir; } })();
    for (const dir of [gitDir, common]) {
      try { const v = fs.readFileSync(path.join(dir, ref), 'utf8').trim(); if (/^[0-9a-f]{40}$/.test(v)) return v; } catch { /* next */ }
      try {
        const packed = fs.readFileSync(path.join(dir, 'packed-refs'), 'utf8');
        const hit = packed.split('\n').find((l) => l.endsWith(` ${ref}`));
        if (hit && /^[0-9a-f]{40} /.test(hit)) return hit.slice(0, 40);
      } catch { /* next */ }
    }
    return null;
  } catch { return null; }
}

/** A path the map may answer for: relative, plain, inside the repository's own folders, never an environment file. */
export function plainPath(raw: string): string | null {
  const p = raw.trim().replace(/^\.\//, '');
  if (!p || p.length > 200 || !SAFE.test(p)) return null;
  const segs = p.split('/');
  if (segs.some((s) => s === '.' || s === '..' || /^\.env/i.test(s))) return null;
  if (segs.length === 1) return segs[0].startsWith('.') ? null : p;
  return (ROOTS as readonly string[]).includes(segs[0]) ? p : null;
}

interface Index { commit: string | null; files: string[]; byName: Map<string, string[]>; tests: Array<{ file: string; text: string }>; truncated: boolean }
let cached: { root: string; key: string; index: Index } | null = null;

/** Every file under the repository's own folders, by name, and the test sources. Built once per checkout commit. */
function indexOf(root: string): Index {
  const commit = checkoutCommit(root);
  const key = commit ?? 'unknown';
  if (cached && cached.root === root && cached.key === key && commit) return cached.index;
  const files: string[] = [];
  let truncated = false;
  const walk = (rel: string): void => {
    let entries: fs.Dirent[];
    try { entries = fs.readdirSync(path.join(root, rel), { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (files.length >= CODEBASE_LIMITS.walkFiles) { truncated = true; return; }
      const child = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) { if (!SKIP_DIRS.has(e.name)) walk(child); } else if (e.isFile()) files.push(child);
    }
  };
  for (const r of ROOTS) walk(r);
  try {
    for (const e of fs.readdirSync(root, { withFileTypes: true })) if (e.isFile() && !e.name.startsWith('.')) files.push(e.name);
  } catch { /* none */ }
  const byName = new Map<string, string[]>();
  for (const f of files) {
    const n = f.slice(f.lastIndexOf('/') + 1);
    byName.set(n, [...(byName.get(n) ?? []), f]);
  }
  const tests: Index['tests'] = [];
  for (const f of files) {
    if (!/^tests\/.*\.test\.[cm]?[jt]s$/.test(f) || f.includes('/fixtures/')) continue;
    if (tests.length >= CODEBASE_LIMITS.testFiles) { truncated = true; break; }
    const text = readText(root, f, CODEBASE_LIMITS.testBytes);
    if (text !== null) tests.push({ file: f, text });
  }
  const index = { commit, files, byName, tests, truncated };
  cached = { root, key, index };
  return index;
}

const stripExt = (p: string): string => p.replace(/\.(d\.ts|[cm]?[jt]sx?)$/, '').replace(/\/index$/, '');
const SPECIFIER = /(?:\bfrom\s+|\brequire\(\s*|\bjest\.mock\(\s*|\bimport\(\s*)['"]([^'"\n]+)['"]/g;

/** The tests that import a path or name it, in file order. */
function testsFor(p: string, idx: Index): { tests: MappedPath['tests']; truncated: boolean } {
  if (/^tests\/.*\.test\.[cm]?[jt]s$/.test(p)) return { tests: [{ file: p, reason: 'SELF' }], truncated: false };
  const target = stripExt(p);
  const short = p.split('/').slice(1).join('/');
  const nameable = /^(public|scripts|tools|lab|prisma|docs|\.github)\//.test(p) || !/\.[cm]?[jt]s$/.test(p);
  const out: MappedPath['tests'] = [];
  let total = 0;
  for (const t of idx.tests) {
    const dir = path.posix.dirname(t.file);
    let reason: TestReason | null = null;
    for (const m of t.text.matchAll(SPECIFIER)) {
      const spec = m[1];
      if (!spec.startsWith('.')) continue;
      if (stripExt(path.posix.normalize(path.posix.join(dir, spec))) === target) { reason = 'IMPORTS'; break; }
    }
    if (!reason && (t.text.includes(p) || (nameable && short.includes('/') && t.text.includes(short)))) reason = 'NAMES';
    if (!reason) continue;
    total += 1;
    if (out.length < CODEBASE_LIMITS.testsPerPath) out.push({ file: t.file, reason });
  }
  return { tests: out, truncated: total > out.length };
}

interface OwnerRule { pattern: string; test: (p: string) => boolean }
/** The explicit lines of .github/CODEOWNERS; the catch-all (*) says nothing about a path in particular. */
export function codeOwnerRules(text: string | null): OwnerRule[] {
  if (!text) return [];
  return text.split('\n').map((l) => l.replace(/#.*$/, '').trim()).filter(Boolean)
    .map((l) => l.split(/\s+/)[0]).filter((pat) => pat !== '*' && pat !== '/*' && !pat.includes('*'))
    .map((pattern) => {
      const anchored = pattern.startsWith('/');
      const body = pattern.replace(/^\//, '');
      const dir = body.endsWith('/');
      const test = (p: string): boolean => (dir
        ? (anchored ? p.startsWith(body) : p.startsWith(body) || p.includes(`/${body}`))
        : (anchored ? p === body || p.startsWith(`${body}/`) : p === body || p.endsWith(`/${body}`) || p.startsWith(`${body}/`)));
      return { pattern, test };
    });
}

/** Where ci.yml runs a command: the name of the step whose run line contains it. */
export function ciStepFor(ci: string | null, token: string | RegExp): { step: string; run: string } | null {
  return ciStepsFor(ci, token)[0] ?? null;
}

/** Every ci.yml step one of whose run lines (comments aside) contains the token, each once, in file order. */
export function ciStepsFor(ci: string | null, token: string | RegExp): Array<{ step: string; run: string }> {
  if (!ci) return [];
  const found: Array<{ step: string; run: string }> = [];
  let step: string | null = null;
  for (const line of ci.split('\n')) {
    const name = /^\s*-\s*name:\s*(.+?)\s*$/.exec(line);
    if (name) { step = name[1].replace(/^['"]|['"]$/g, ''); continue; }
    const code = line.replace(/^\s*(run:\s*)?/, '').trim();
    if (step && !code.startsWith('#') && (typeof token === 'string' ? code.includes(token) : token.test(code)) && !found.some((f) => f.step === step)) found.push({ step, run: code });
  }
  return found;
}

/**
 * Map the paths an objective names onto the checkout. Bare file names resolve only when exactly one file has that
 * name. Nothing outside the repository's own folders is looked at; nothing a path contains is read.
 */
export function readCodebaseMap(asked: string[], opts: { root?: string; steps?: string[] } = {}): CodebaseMapReading {
  const L = CODEBASE_LIMITS;
  const root = opts.root ?? CHECKOUT_ROOT;
  const idx = indexOf(root);
  const owners = codeOwnerRules(readText(root, '.github/CODEOWNERS'));
  const pkg = (() => { try { return JSON.parse(readText(root, 'package.json') ?? '{}') as { scripts?: Record<string, string> }; } catch { return {}; } })();
  const scripts = pkg.scripts ?? {};
  const ci = readText(root, '.github/workflows/ci.yml');
  const paths: MappedPath[] = [];
  const unresolved: CodebaseMapReading['unresolved'] = [];
  const refused: string[] = [];
  const seen = new Set<string>();
  const wanted = [...new Set(asked)];
  for (const a of wanted.slice(0, L.paths)) {
    const plain = plainPath(a);
    if (!plain) { refused.push(a.slice(0, 200)); continue; }
    let resolved: string | null = plain;
    if (!plain.includes('/')) {
      const rootFile = idx.files.includes(plain) ? [plain] : [];
      const matches = rootFile.length ? rootFile : (idx.byName.get(plain) ?? []);
      if (matches.length !== 1) { unresolved.push({ asked: a, matches: matches.length }); continue; }
      resolved = matches[0];
    }
    if (seen.has(resolved)) continue;
    seen.add(resolved);
    let exists = false;
    try { const st = fs.lstatSync(path.join(root, resolved)); exists = st.isFile() || st.isDirectory(); } catch { exists = false; }
    if (!exists) { unresolved.push({ asked: a, matches: 0 }); continue; }
    const rule = owners.find((o) => o.test(resolved as string)) ?? null;
    const t = testsFor(resolved, idx);
    paths.push({ asked: a, path: resolved, exists, area: areaOf(resolved), securityCritical: !!rule, ownerRule: rule?.pattern ?? null, tests: t.tests, testsTruncated: t.truncated });
  }
  // A package script's own source, for the generator rule: which script writes a generated file.
  const sources: Record<string, string> = {};
  for (const [name, cmd] of Object.entries(scripts)) {
    const file = /^node\s+(scripts\/[A-Za-z0-9_.-]+\.c?js)\b/.exec(cmd)?.[1];
    const text = file ? readText(root, file, 400_000) : null;
    if (text) sources[name] = text;
  }
  const securityDiscover = readText(root, 'scripts/security-discover.js', 2_000_000);
  return {
    commit: idx.commit, paths, unresolved, refused, gates: gatesFor(paths, scripts, ci, { sources, securityDiscover }),
    ciSteps: [...new Set(opts.steps ?? [])].slice(0, 6).map((name) => ({ name: name.slice(0, 120), run: ciRunOf(ci, name) })),
    testsIndexed: idx.tests.length,
    truncated: idx.truncated || wanted.length > L.paths,
  };
}

/** The run lines of the ci.yml step with exactly this name: one line, or the block under `run: |`, comments left out. */
export function ciRunOf(ci: string | null, name: string): string[] | null {
  if (!ci || !name) return null;
  const lines = ci.split('\n');
  const at = lines.findIndex((l) => {
    const m = /^\s*-\s*name:\s*(.+?)\s*$/.exec(l);
    return !!m && m[1].replace(/^['"]|['"]$/g, '') === name;
  });
  if (at < 0) return null;
  const indent = (l: string): number => l.length - l.trimStart().length;
  const stepIndent = indent(lines[at]);
  const out: string[] = [];
  for (let i = at + 1; i < lines.length && out.length < 8; i += 1) {
    const l = lines[i];
    if (l.trim() && indent(l) <= stepIndent) break;
    const run = /^\s*run:\s*(.*)$/.exec(l);
    if (!run) continue;
    if (run[1] && run[1] !== '|' && run[1] !== '>') { out.push(run[1].trim()); break; }
    const blockIndent = indent(l);
    for (let j = i + 1; j < lines.length && out.length < 8; j += 1) {
      const b = lines[j];
      if (b.trim() && indent(b) <= blockIndent) break;
      const code = b.trim();
      if (code && !code.startsWith('#')) out.push(code.slice(0, 240));
    }
    break;
  }
  return out.length ? out : null;
}

/** A script writes a file when a line naming it is an output (OUT, write, dest), not a read. */
const writes = (source: string, base: string): boolean => source.split('\n')
  .some((l) => l.includes(base) && /\b(OUT\w*|out\w*|write\w*|dest\w*)\b/.test(l) && !/\bread\w*\(/.test(l));

/** The checks a change to these paths must pass, each confirmed in package.json or ci.yml, or stated as a rule. */
export function gatesFor(
  paths: MappedPath[], scripts: Record<string, string>, ci: string | null,
  src: { sources?: Record<string, string>; securityDiscover?: string | null } = {},
): Gate[] {
  const gates: Gate[] = [];
  const add = (g: Gate): void => {
    const same = gates.find((x) => x.code === g.code && x.command === g.command);
    if (same) { for (const f of g.for) if (!same.for.includes(f)) same.for.push(f); } else gates.push(g);
  };
  const script = (name: string, code: GateCode, forPaths: string[]): void => {
    if (scripts[name]) add({ code, command: `npm run ${name}`, ciStep: ciStepFor(ci, `npm run ${name}`)?.step ?? null, basis: 'PACKAGE_SCRIPT', for: forPaths });
  };
  const all = paths.map((p) => p.path);
  const ts = paths.filter((p) => /\.[cm]?tsx?$/.test(p.path)).map((p) => p.path);
  if (ts.length) script('typecheck', 'TYPECHECK', ts);
  const unit = paths.flatMap((p) => p.tests.map((t) => t.file)).filter((f, i, a) => a.indexOf(f) === i && !/\.integration\.test\./.test(f));
  if (unit.length) add({ code: 'UNIT_TESTS', command: `npx jest --ci ${unit.slice(0, 8).join(' ')}`, ciStep: null, basis: 'RULE', for: unit.slice(0, 8) });
  for (const f of paths.flatMap((p) => p.tests.map((t) => t.file)).filter((f, i, a) => a.indexOf(f) === i && /\.integration\.test\./.test(f))) {
    const at = ciStepFor(ci, f);
    add(at ? { code: 'DATABASE_SUITE', command: at.run, ciStep: at.step, basis: 'CI_STEP', for: [f] }
      : { code: 'DATABASE_SUITE', command: `npx jest --runInBand --ci ${f}`, ciStep: null, basis: 'RULE', for: [f] });
  }
  const ui = paths.filter((p) => p.area === 'UI' || p.area === 'I18N').map((p) => p.path);
  if (ui.length) {
    script('i18n:check', 'I18N_CHECK', ui);
    script('ui-quality:check', 'UI_QUALITY', ui);
    // The browser proofs are the CI steps that run a browser-proof script under tools/components, whatever each is called.
    for (const proof of ciStepsFor(ci, /\btools\/components\/[a-z0-9-]+-browser-proof\.cjs\b/)) {
      add({ code: 'BROWSER_PROOF', command: proof.run, ciStep: proof.step, basis: 'CI_STEP', for: ui });
    }
  }
  // The security manifest's own discovery names the files it checks: a change to one is re-checked by it.
  const sec = paths.filter((p) => p.area === 'SECURITY' || p.securityCritical || (src.securityDiscover ?? '').includes(p.path)).map((p) => p.path);
  if (sec.length) script('security:discover', 'SECURITY_DISCOVER', sec);
  // A generator and what it writes: a generated file is regenerated by the script that writes it, never edited by
  // hand, and a change to the generator leaves its output to be regenerated and checked.
  const generator = (name: string, forPath: string): void => add({
    code: 'GENERATOR_CURRENT', command: `npm run ${name}`, ciStep: ciStepFor(ci, `npm run ${name}`)?.step ?? null, basis: 'PACKAGE_SCRIPT', for: [forPath],
  });
  for (const p of paths) {
    const base = p.path.slice(p.path.lastIndexOf('/') + 1);
    for (const [name, cmd] of Object.entries(scripts)) {
      if (!/(check|discover|generate|gen|seal)/i.test(name)) continue;
      if (cmd.includes(p.path)) generator(name, p.path);
      else if (/\/generated\//.test(p.path) && writes(src.sources?.[name] ?? '', base)) generator(name, p.path);
    }
  }
  // A registered tool or an office agent moves the Lab's recorded security-context digests (Office M3's lesson).
  const labPinned = paths.filter((p) => /^src\/platform\/(intelligence\/agents\.ts|office\/(organisation|loop|tools)\.ts)$/.test(p.path)).map((p) => p.path);
  if (labPinned.length) add({ code: 'LAB_PINS', command: null, ciStep: null, basis: 'RULE', for: labPinned });
  const migration = paths.filter((p) => p.area === 'MIGRATION').map((p) => p.path);
  if (migration.length) add({ code: 'MIGRATION_APPROVAL', command: null, ciStep: null, basis: 'RULE', for: migration });
  const owned = paths.filter((p) => p.securityCritical).map((p) => p.path);
  if (owned.length) add({ code: 'CODE_OWNER_REVIEW', command: null, ciStep: null, basis: 'RULE', for: owned });
  if (all.length && scripts.test) add({ code: 'FULL_TEST_SUITE', command: 'npm test', ciStep: null, basis: 'PACKAGE_SCRIPT', for: [] });
  return gates;
}
