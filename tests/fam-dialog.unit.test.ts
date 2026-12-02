/**
 * The platform dialog (public/ui/fam-dialog.js, public/ui/fam-dialog.css): the one accessible replacement for the
 * browser's alert, confirm and prompt.
 *
 * What is pinned here is the contract a reader can rely on in source; the behaviour itself (focus in, Tab trapped,
 * Escape and focus back, inline validation, Arabic right to left, 390px, axe, a converted flow reaching the server, no
 * native dialog) is proved in a real browser by P33 (tools/components/ui-dialog-proof.cjs).
 */
import fs from 'fs';
import path from 'path';

const ROOT = path.resolve(__dirname, '..');
const read = (f: string) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const JS = read('public/ui/fam-dialog.js');
const CSS = read('public/ui/fam-dialog.css');
// English variants (en-US) carry only the strings that differ from the base, so they are not asked for these.
const catalogues = () => fs.readdirSync(path.join(ROOT, 'public/i18n/catalogue')).filter((f) => /^[a-zA-Z-]+\.json$/.test(f) && !/^en-/.test(f));

/** Every English string the dialog itself, or a converted call site, puts on screen. */
const DIALOG_STRINGS = [
  'Cancel', 'OK', 'Something went wrong', 'This field is required.', 'Enter a valid email address.', 'Enter a number.',
  'Delete', 'Delete this player?', 'Delete this match?', 'Delete this training session?', 'Delete this injury record?',
  'Delete this video?', 'Delete this note?', 'This cannot be undone.', 'Its clips and transcode jobs are deleted too. This cannot be undone.',
  'Schedule a match', 'Schedule match', 'Abandon this match?', 'Abandon match', 'Add a match event', 'Add', 'Event', 'Minute', 'Note',
  'Add a note', 'Mark as rejected?', 'Reject', 'Shot on target', 'Goalkeeper save', 'Tactical note', 'Assist', 'Foul', 'Corner', 'Tournament',
  'Could not advance pipeline stage.', 'Could not update watchlist.',
];

describe('the platform dialog: one component, accessible by construction', () => {
  it('offers alert, confirm and form as promises on a frozen window.famDialog, and defines itself once', () => {
    expect(JS).toMatch(/window\.famDialog = Object\.freeze\(\{\n\s+alert:[^\n]+\n\s+confirm:[^\n]+\n\s+form:[^\n]+\n\s+\}\);/);
    expect(JS).toContain("if (typeof window === 'undefined' || window.famDialog) return;");
    expect(JS).toContain("then(function (r) { return r === true; })");
  });

  it('is announced as a modal dialog, named by its title and described by its subject and text; the subject is data', () => {
    expect(JS).toContain("role: kind === 'form' ? 'dialog' : 'alertdialog'");
    expect(JS).toContain("'aria-modal': 'true', 'aria-labelledby': id + '-t'");
    expect(JS).toContain("box.setAttribute('aria-describedby', described.join(' '))");
    expect(JS).toContain("{ class: 'fam-dlg-subject', id: id + '-s', 'data-user-content': true }");
    expect(JS).toContain("'data-user-content': o[2] ? true : null");
  });

  it('starts a destructive question on Cancel, keeps Tab inside, cancels on Escape and the backdrop, and returns focus', () => {
    expect(JS).toContain('var start = controls.length ? controls[0].c : (spec.danger && cancel ? cancel : ok);');
    expect(JS).toMatch(/e\.shiftKey && document\.activeElement === first\) \{ e\.preventDefault\(\); last\.focus\(\); \}/);
    expect(JS).toMatch(/!e\.shiftKey && document\.activeElement === last\) \{ e\.preventDefault\(\); first\.focus\(\); \}/);
    expect(JS).toContain("if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); finish(cancelResult); return; }");
    expect(JS).toContain("back.addEventListener('click', function () { finish(cancelResult); });");
    expect(JS).toContain('if (opener && opener.isConnected && typeof opener.focus === \'function\')');
    expect(JS).toContain("document.removeEventListener('keydown', onKey, true);");
  });

  it('validates inline: the field is marked invalid, points at its own message, and the first bad field takes focus', () => {
    expect(JS).toContain("x.c.setAttribute('aria-invalid', 'true'); x.c.setAttribute('aria-describedby', x.err.id);");
    expect(JS).toContain('if (firstBad) { firstBad.focus(); return; }');
    expect(JS).toContain("wrap.appendChild(node('label', { for: fid, class: 'fam-dlg-label' }, f.label));");
    expect(JS).toContain("form', { class: 'fam-dlg-form', novalidate: true }");
  });

  it('renders into its own host on <body>, one dialog at a time, and never writes HTML from a caller', () => {
    expect(JS).toContain("h = node('div', { id: 'fam-dialog-host' }); document.body.appendChild(h);");
    expect(JS).toContain('function next() { if (!current && queue.length) render(queue.shift()); }');
    expect(JS).not.toMatch(/innerHTML|insertAdjacentHTML|outerHTML|document\.write/);
  });
});

describe('the dialog stylesheet: the app surface, stable layout, right to left, touch and reduced motion', () => {
  it('uses the app stylesheet variables, never the Design Core tokens', () => {
    expect(CSS).toContain('background: var(--card); color: var(--tx);');
    expect(CSS).toContain('border-radius: var(--radius-xl);');
    expect(CSS).not.toMatch(/--fam-/);
  });

  it('holds no colour of its own: no literal, no fallback, only the official names (it is a Design System Control host at 0)', () => {
    const decl = CSS.replace(/\/\*[\s\S]*?\*\//g, '');
    expect(decl.match(/#[0-9a-fA-F]{3,8}(?![\w-])|(?<![\w-])(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\(\s*(?!var\()/gi)).toBeNull();
    expect(decl).not.toMatch(/var\(--[a-z0-9-]+\s*,/);
    const baseline = JSON.parse(read('tools/components/colour-baseline.json'));
    expect([baseline.files['public/ui/fam-dialog.css'], baseline.slices['fam-dialog']]).toEqual([0, { 'public/ui/fam-dialog.css': 0 }]);
    expect(JSON.parse(read('tools/components/registry.json')).components.find((c: { id: string }) => c.id === 'fam-dialog').css.files).toEqual(['public/ui/fam-dialog.css']);
  });

  it('every page that loads it declares each name it reads, and where that is not app.css, with app.css’s own value', () => {
    const decls = (text: string, from: string) => {
      const at = text.indexOf(from);
      const body = text.slice(text.indexOf('{', at) + 1, text.indexOf('}', at));
      return Object.fromEntries([...body.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/g)].map((m) => [m[1], m[2].trim().replace(/\s+/g, ' ')]));
    };
    const official = decls(read('public/app.css'), ':root');
    const names = [...new Set((CSS.match(/var\(--[a-z0-9-]+/g) || []).map((v) => v.slice(4)))].sort();
    expect(names.length).toBeGreaterThan(10);
    expect(names.filter((n) => !(n in official))).toEqual([]);
    // The admin console uses its own token names; the official ones are declared on the dialog's host, equal to app.css.
    const admin = decls(read('public/familista-admin.css'), '#fam-dialog-host {');
    expect(names.map((n) => [n, admin[n]])).toEqual(names.map((n) => [n, official[n]]));
    // The client app: the names it lacked are declared with app.css's values; the ones it already had keep its own.
    const client = decls(read('client/src/styles/tokens.css'), ':root');
    expect(names.filter((n) => !(n in client))).toEqual([]);
    const added = ['--bg-2', '--bg-3', '--bd', '--bd-2', '--bd-3', '--green-700', '--red-bg', '--radius', '--radius-xl'];
    expect(added.map((n) => [n, client[n]])).toEqual(added.map((n) => [n, official[n]]));
    // and the built client (public/app, rebuilt from client/) carries them.
    const builtCss = read('public/app/index.html').match(/assets\/index-[\w-]+\.css/);
    expect(builtCss).not.toBeNull();
    const built = read('public/app/' + (builtCss as RegExpMatchArray)[0]);
    for (const n of added) expect([n, built.includes(n + ':')]).toEqual([n, true]);
  });

  it('floats: fixed, centred with logical properties, mirrored right to left, animating opacity only', () => {
    expect(CSS).toMatch(/\.fam-dlg \{\n\s+position: fixed; inset-block-start: 50%; inset-inline-start: 50%; transform: translate\(-50%, -50%\);/);
    expect(CSS).toContain('[dir="rtl"] .fam-dlg { transform: translate(50%, -50%); }');
    for (const kf of CSS.match(/@keyframes [^{]+\{[^}]*\}[^}]*\}/g) || []) expect(kf).not.toMatch(/(width|height|top|left|margin|padding|inset)\s*:/);
  });

  it('stops its motion under reduced motion, without a global override', () => {
    expect(CSS).toContain('@media (prefers-reduced-motion: reduce) {\n  .fam-dlg-backdrop, .fam-dlg { animation: none; }\n}');
    expect(CSS).not.toMatch(/!important/);
  });

  it('stacks full-width 44px buttons on a phone, keeps a visible focus ring, and a destructive answer readable at 4.5:1', () => {
    expect(CSS).toMatch(/@media \(max-width: 480px\) \{[^}]*flex-direction: column-reverse;[^}]*\}\s*\.fam-dlg-foot \.btn \{ width: 100%; justify-content: center; min-height: 44px; \}/);
    expect(CSS).toContain('.fam-dlg-foot .btn:focus-visible { outline: 2px solid var(--green); outline-offset: 2px; }');
    // The destructive answer is the app's own .btn-danger colour (6:1 or better since phase 3, tests/ui-keyboard.unit.test.ts),
    // held at (0,2,0) so a host's .btn rule (the admin console's) cannot take it; the fallback button for pages without
    // app.css mixes the same way.
    expect(CSS).toContain('.fam-dlg .btn-danger { color: color-mix(in srgb, var(--red) 60%, var(--tx)); }');
    expect(read('public/app.css')).toContain('color:color-mix(in srgb,var(--red) 60%,var(--tx));');
    expect(CSS).toContain(':where(.fam-dlg .btn-danger) { background: var(--red-bg); color: color-mix(in srgb, var(--red) 60%, var(--tx));');
    expect(CSS).toContain('.fam-dlg-err { margin: 0; font-size: 12px; color: color-mix(in srgb, var(--red) 60%, var(--tx)); }');
    expect(CSS).not.toMatch(/outline:\s*none/);
  });
});

describe('every surface that asks a question loads the dialog, and none asks the browser to', () => {
  it('is loaded by the app shell (after its stylesheet, before its script), the admin console and the client app', () => {
    const index = read('public/index.html');
    expect(index.indexOf('/ui/fam-dialog.css')).toBeGreaterThan(index.indexOf('href="/app.css'));
    expect(index.indexOf('/ui/fam-dialog.js')).toBeGreaterThan(-1);
    expect(index.indexOf('/ui/fam-dialog.js')).toBeLessThan(index.indexOf('src="/app.js'));
    const admin = read('public/familista-admin.html');
    expect(admin.indexOf('/ui/fam-dialog.js')).toBeLessThan(admin.indexOf('/familista-admin-ui.js'));
    expect(read('client/index.html')).toMatch(/<script src="\/ui\/fam-dialog\.js" defer><\/script>/);
  });

  it('the built client app carries the dialog too (public/app is rebuilt from client/)', () => {
    const built = read('public/app/index.html');
    expect(built).toContain('/ui/fam-dialog.css');
    expect(built).toContain('/ui/fam-dialog.js');
  });

  it('holds the native-dialog count at zero, in the static ratchet and in every production source', () => {
    /* eslint-disable @typescript-eslint/no-var-requires */
    const { audit, figures } = require('../scripts/ui-quality-audit.js');
    expect(JSON.parse(read('scripts/ui-quality-baseline.json')).figures.nativeDialogs).toBe(0);
    expect(figures(audit()).nativeDialogs).toBe(0);
  });

  it('asks the shared helpers, never the browser, in the app, the System room, the admin console and the video centre', () => {
    const app = read('public/app.js');
    expect(app).toContain('return window.famDialog.confirm(opts);');
    expect(app).toContain("return _famConfirm({ title: title, subject: subject || null, message: message || 'This cannot be undone.', confirmLabel: 'Delete', danger: true });");
    const system = read('public/system/system.js');
    expect(system).toMatch(/function confirmCritical\(title, message, confirmLabel, subject\)/);
    expect(read('public/familista-admin-ui.js')).toContain('function confirmWithReason(title, subject, confirmLabel)');
    expect(read('client/src/pages/video/VideoCenter.tsx')).toContain('window.famDialog.confirm({');
    expect(read('client/src/vite-env.d.ts')).toMatch(/interface Window \{ famDialog\?: FamDialog \}/);
  });

  it('a missing dialog fails safe: a question nobody could answer is a no, never a silent yes', () => {
    const app = read('public/app.js');
    expect(app).toMatch(/if \(!window\.famDialog\) \{ try \{ console\.error\('famDialog is not loaded'\); \} catch \(_\) \{ \/\* no console \*\/ \} return Promise\.resolve\(false\); \}/);
    expect(read('client/src/pages/video/VideoCenter.tsx')).not.toMatch(/famDialog\s*\?\s*[^:]+:\s*true/);
  });
});

describe('everything the dialog says is translated', () => {
  it('has every dialog and call-site string in every catalogue', () => {
    for (const f of catalogues()) {
      const cat = JSON.parse(read('public/i18n/catalogue/' + f));
      const missing = DIALOG_STRINGS.filter((k) => typeof cat[k] !== 'string' || !cat[k].trim());
      expect([f, missing]).toEqual([f, []]);
    }
  });

  it('has the System room’s new questions in each of its own catalogues', () => {
    const dir = path.join(ROOT, 'public/system/i18n');
    const files = fs.readdirSync(dir).filter((f) => f.endsWith('.json') && f !== 'en.json');
    expect(files.length).toBeGreaterThan(0);
    for (const k of ['The action did not complete']) {
      for (const f of files) expect([f, typeof JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'))[k]]).toEqual([f, 'string']);
    }
  });

  it('P33 proves it in a browser with the design proof', () => {
    expect(read('tools/components/product-design-browser-proof.cjs')).toContain("if (want('P33')) await proofDialog();");
  });
});
