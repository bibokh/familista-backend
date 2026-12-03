#!/usr/bin/env node
/**
 * Familista UI quality audit — the static half of the familista-ui-quality standard
 * (.claude/skills/familista-ui-quality). It reads source only and measures what can be measured without a browser:
 *
 *   nativeDialogs   window.alert / confirm / prompt calls in the interface's own code (public/**, client/src/**).
 *                   Comments and string literals are skipped, so "alert(s)" in a sentence is not a call, and a
 *                   member call such as shell.confirm(…) is the module's own panel, not the browser's.
 *   reducedMotion   hand-authored stylesheets that animate with literal durations but have no
 *                   prefers-reduced-motion rule of their own (the Design Core duration tokens already go to 0ms,
 *                   so a stylesheet that animates only with those is covered).
 *   outlineNone     `outline: none` / `outline: 0` declarations, which remove a focus ring unless replaced.
 *   inlineHandlers  onclick="…" / oninput / onchange / onsubmit attributes in the markup the app writes. Production's
 *                   CSP (script-src 'self') refuses every one, so the control does nothing; markup uses data-call="fn"
 *                   (app.js, W14) instead. It stays at 0.
 *   inlineStyleAttrs  style="…" attributes in the markup the app writes (public/**.js and .html, not vendored or built
 *                   code). Production's CSP (style-src 'self') blocks every one and logs a violation; app.js rescues them
 *                   through the CSSOM. Markup carries data-fs="…" instead, applied the same way without a violation. When
 *                   this reaches 0 the raw-attribute rescue goes and style-src-attr is enforced (ROADMAP W11).
 *
 * The browser half (axe, overflow, screenshots at 1440 and 390, English and Arabic) is P32
 * (tools/components/ui-quality-audit-proof.cjs).
 *
 *   node scripts/ui-quality-audit.js            print the report as JSON
 *   node scripts/ui-quality-audit.js --check    fail if any figure is above scripts/ui-quality-baseline.json
 *   node scripts/ui-quality-audit.js --write    rewrite the baseline (only ever to a lower figure: a review sees it)
 */
'use strict';
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const BASELINE = path.join(ROOT, 'scripts', 'ui-quality-baseline.json');

/** Files under a directory, recursively, skipping build output, vendored code and dependencies. */
function walk(dir, ext, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    const rel = path.relative(ROOT, p).split(path.sep).join('/');
    if (e.isDirectory()) {
      if (/(^|\/)(node_modules|vendor|i18n)$/.test(rel) || rel === 'public/app') continue; // public/app: the client build output
      walk(p, ext, out);
    } else if (ext.test(e.name) && !/\.min\./.test(e.name)) out.push(rel);
  }
  return out;
}

/**
 * A native dialog call, found in the syntax tree (TypeScript's parser reads both the plain JavaScript and the client's
 * TSX): alert(…), confirm(…) or prompt(…) called bare, or on window. A member call such as shell.confirm(…) is the
 * module's own panel, and a comment or a sentence in a string is not code, so neither is counted.
 */
function dialogCallsIn(file, text) {
  const ts = require('typescript');
  const kind = /\.tsx$/.test(file) ? ts.ScriptKind.TSX : /\.ts$/.test(file) ? ts.ScriptKind.TS : ts.ScriptKind.JS;
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, false, kind);
  const NAMES = new Set(['alert', 'confirm', 'prompt']);
  const lines = [];
  const visit = (node) => {
    if (ts.isCallExpression(node)) {
      const e = node.expression;
      const bare = ts.isIdentifier(e) && NAMES.has(e.text);
      const onWindow = ts.isPropertyAccessExpression(e) && NAMES.has(e.name.text) && ts.isIdentifier(e.expression) && e.expression.text === 'window';
      if (bare || onWindow) lines.push(sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return lines;
}

function nativeDialogs() {
  const files = [...walk(path.join(ROOT, 'public'), /\.js$/), ...walk(path.join(ROOT, 'client', 'src'), /\.(tsx?|jsx?)$/)];
  const byFile = {};
  let total = 0;
  for (const f of files) {
    const lines = dialogCallsIn(f, fs.readFileSync(path.join(ROOT, f), 'utf8'));
    if (lines.length) { byFile[f] = lines; total += lines.length; }
  }
  return { total, byFile };
}

function reducedMotion() {
  const files = walk(path.join(ROOT, 'public'), /\.css$/).filter((f) => f !== 'public/tokens/familista-tokens.css');
  const animated = [];
  const missing = [];
  for (const f of files) {
    const css = fs.readFileSync(path.join(ROOT, f), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    // a transition or animation declaration that carries a literal time (".2s", "150ms"), as opposed to a token
    // a zero ("visibility 0s linear …", the usual delayed-visibility pattern) is not motion
    const literal = /(?:^|[;{\s])(?:transition|animation)(?:-duration)?\s*:[^;{}]*?(?<![\w.-])(?:0*\.\d*[1-9]\d*|[1-9]\d*(?:\.\d+)?)m?s\b/m.test(css);
    if (!literal) continue;
    animated.push(f);
    if (!/prefers-reduced-motion/.test(css)) missing.push(f);
  }
  return { animated: animated.length, missingCount: missing.length, missing };
}

function outlineNone() {
  const files = walk(path.join(ROOT, 'public'), /\.css$/);
  const byFile = {};
  let total = 0;
  for (const f of files) {
    const css = fs.readFileSync(path.join(ROOT, f), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    const n = (css.match(/outline\s*:\s*(none|0)\s*(!important)?\s*[;}]/g) || []).length;
    if (n) { byFile[f] = n; total += n; }
  }
  return { total, byFile };
}

function inlineStyleAttrs() {
  const files = walk(path.join(ROOT, 'public'), /\.(js|html)$/).filter((f) => !/^public\/(vendor|app)\//.test(f.split(path.sep).join('/')));
  const byFile = {};
  let total = 0;
  for (const f of files) {
    const n = (fs.readFileSync(path.join(ROOT, f), 'utf8').match(/\bstyle="/g) || []).length;
    if (n) { byFile[f] = n; total += n; }
  }
  return { total, byFile };
}

function inlineHandlers() {
  const files = walk(path.join(ROOT, 'public'), /\.(js|html)$/).filter((f) => !/^public\/(vendor|app)\//.test(f.split(path.sep).join('/')));
  const byFile = {};
  let total = 0;
  for (const f of files) {
    const n = (fs.readFileSync(path.join(ROOT, f), 'utf8').match(/\bon(click|dblclick|input|change|submit|keydown|keyup|keypress|focus|blur|mouseover|mouseout|mouseenter|mouseleave|load|error)="/g) || []).length;
    if (n) { byFile[f] = n; total += n; }
  }
  return { total, byFile };
}

function audit() {
  return { nativeDialogs: nativeDialogs(), reducedMotion: reducedMotion(), outlineNone: outlineNone(), inlineStyleAttrs: inlineStyleAttrs(), inlineHandlers: inlineHandlers() };
}

/** The figures the ratchet holds: each may fall, none may rise. */
const figures = (a) => ({ nativeDialogs: a.nativeDialogs.total, reducedMotionMissing: a.reducedMotion.missingCount, outlineNone: a.outlineNone.total, inlineStyleAttrs: a.inlineStyleAttrs.total, inlineHandlers: a.inlineHandlers.total });

if (require.main === module) {
  const a = audit();
  const mode = process.argv[2] || '';
  if (mode === '--check') {
    const base = JSON.parse(fs.readFileSync(BASELINE, 'utf8')).figures;
    const now = figures(a);
    const worse = Object.keys(base).filter((k) => now[k] > base[k]);
    for (const k of Object.keys(base)) console.log(`${k}: ${now[k]} (baseline ${base[k]})${now[k] > base[k] ? '  ← above the baseline' : ''}`);
    if (worse.length) {
      if (now.nativeDialogs > base.nativeDialogs) console.log('native dialogs:', JSON.stringify(a.nativeDialogs.byFile));
      if (now.reducedMotionMissing > base.reducedMotionMissing) console.log('stylesheets without a reduced-motion rule:', a.reducedMotion.missing.join(', '));
      console.log('UI quality ratchet: FAILED — use window.famDialog, give a stylesheet its own prefers-reduced-motion rule, and keep a visible focus ring (.claude/skills/familista-ui-quality).');
      process.exit(1);
    }
    console.log('UI quality ratchet: OK');
  } else if (mode === '--write') {
    const prev = fs.existsSync(BASELINE) ? JSON.parse(fs.readFileSync(BASELINE, 'utf8')).figures : null;
    const now = figures(a);
    if (prev && Object.keys(now).some((k) => now[k] > prev[k])) { console.error('refusing to raise the baseline'); process.exit(1); }
    fs.writeFileSync(BASELINE, JSON.stringify({ note: 'Written by scripts/ui-quality-audit.js --write. Each figure may only fall.', figures: now }, null, 2) + '\n');
    console.log('baseline written', JSON.stringify(now));
  } else {
    console.log(JSON.stringify(a, null, 2));
  }
}

module.exports = { audit, figures, dialogCallsIn };
