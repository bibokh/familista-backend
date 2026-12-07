/**
 * The familista-ui-quality skill (.claude/skills/familista-ui-quality) and the app-shell accessibility it introduced.
 *
 * The skill is adapted from elayadesign/ai-design-skills (MIT). Only the rules compatible with Familista were kept: it
 * must stay below the Familista design system, never prescribe a typeface, colour, type scale, spacing or icon set,
 * and carry its licence. The upstream skills are not installed verbatim, because each claims precedence over every UI
 * decision and bans what Familista uses (Inter, gradient surfaces). The skip link and main landmark are proved in a
 * browser by P31 (tools/components/product-design-completion-proof.cjs).
 */
import fs from 'fs';
import path from 'path';

const ROOT = path.resolve(__dirname, '..');
const read = (f: string) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const SKILLS = path.join(ROOT, '.claude/skills');
const SKILL = read('.claude/skills/familista-ui-quality/SKILL.md');

/** The Agent Skills frontmatter rules (agentskills.io/specification), as the upstream validator checks them. */
function frontmatter(text: string): Record<string, string> {
  const m = /^---\n([\s\S]*?)\n---\n/.exec(text);
  if (!m) throw new Error('no frontmatter');
  return Object.fromEntries(m[1].split('\n').map((l) => /^([a-z]+):\s*"?(.*?)"?$/.exec(l)).filter(Boolean).map((x) => [x![1], x![2]]));
}

describe('the familista-ui-quality skill', () => {
  it('is a valid skill: name equals its folder, lowercase with single hyphens, description under 1024 characters', () => {
    const fm = frontmatter(SKILL);
    expect(fm.name).toBe('familista-ui-quality');
    expect(fm.name).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
    expect(fm.description.length).toBeGreaterThan(0);
    expect(fm.description.length).toBeLessThanOrEqual(1024);
  });

  it('sits below the Familista design system and never prescribes fonts, colours, type sizes, spacing or icons', () => {
    expect(frontmatter(SKILL).description).toContain('Familista design system (CLAUDE.md, the stylesheet of the surface being changed, and the Design Core tokens inside Design System Control), which always takes precedence');
    expect(SKILL).toContain('belong to Design System Control\n     alone');
    expect(SKILL).toMatch(/## Precedence[\s\S]*1\. The Owner's explicit instruction\.[\s\S]*2\. `CLAUDE\.md`[\s\S]*3\. This file\./);
    // what the upstream visual system mandates, and Familista does not use
    for (const banned of ['Geist', 'Manrope', 'Poppins', 'Phosphor', 'Iconamoon', 'text-6xl', 'Spacing-300', '#181818', 'this file wins']) expect(SKILL).not.toContain(banned);
  });

  it('carries the MIT notices of what it adapts, and the upstream skills are not installed verbatim', () => {
    const lic = read('.claude/skills/familista-ui-quality/LICENSE');
    expect(lic).toContain('Copyright (c) 2026 Elaya');
    expect(lic).toContain('Copyright (c) 2026 Leonxlnx');
    expect(lic).toContain('456d9e0d3e2d84c748bb143c6ca3d90c45e16213');
    const installed = fs.readdirSync(SKILLS).filter((d) => fs.statSync(path.join(SKILLS, d)).isDirectory());
    expect(installed).not.toContain('landing-page-design');
    expect(installed).not.toContain('figma-designer');
    // a skill is instructions only: no script, hook or executable beside it
    for (const d of installed) expect(fs.readdirSync(path.join(SKILLS, d)).filter((f) => !/^(SKILL\.md|LICENSE)$/.test(f))).toEqual([]);
  });
});

describe('the app shell: skip link and main landmark', () => {
  const HTML = read('public/index.html');
  const CSS = read('public/app.css');
  const app = HTML.slice(HTML.indexOf('<div class="app" id="main-app"'));

  it('opens the app with a skip link to the page region, which can take focus but is not a second main landmark', () => {
    expect(app.split('\n')[2].trim()).toBe('<a class="fam-skip-link" href="#pages-container">Skip to main content</a>');
    expect(HTML).toContain('<div class="content" id="pages-container" tabindex="-1">');
    // the rooms draw their own <main>; the shell adds none, so there is never a duplicate main landmark
    expect(HTML).not.toMatch(/role="main"|<main[\s>]/);
  });

  it('moves focus to the visible page’s own main region without changing the hash the router reads', () => {
    const JS = read('public/app.js');
    const at = JS.indexOf("ev.target.closest('.fam-skip-link')");
    expect(at).toBeGreaterThan(-1);
    const handler = JS.slice(at, JS.indexOf('\n});', at));
    expect(handler).toContain('ev.preventDefault();');
    expect(handler).toContain("document.querySelectorAll('main')");
    expect(handler).toContain("document.getElementById('pages-container')");
    expect(handler).not.toMatch(/location\.hash|history\.|navTo/);
  });

  it('styles the skip link with this stylesheet’s own variables (never the Design Core tokens), and moves it with opacity and transform', () => {
    const rule = CSS.slice(CSS.indexOf('.fam-skip-link{'), CSS.indexOf('#pages-container:focus, main[tabindex="-1"]:focus'));
    const declared = new Set([...CSS.matchAll(/(--[a-z0-9-]+)\s*:/g)].map((m) => m[1]));
    const used = [...new Set([...rule.matchAll(/var\((--[a-z0-9-]+)\)/g)].map((m) => m[1]))];
    expect(used.length).toBeGreaterThan(5);
    expect(used.filter((t) => !declared.has(t) && t !== '--pitch-600')).toEqual([]);
    expect(CSS).not.toContain('--fam-');
    expect(rule).not.toMatch(/#[0-9a-fA-F]{3,8}\b|rgba?\(/);
    expect(rule).toContain('inset-inline-start:8px');
    expect(rule).toMatch(/transition:opacity [^;]*, transform [^;]*;/);
    expect(rule).toMatch(/\.fam-skip-link:focus,\n\.fam-skip-link:focus-visible\{ opacity:1; transform:none;[^}]*outline:2px solid var\(--green\)/);
    expect(rule).toContain('body.club-theme .fam-skip-link:focus-visible{ outline-color:var(--pitch-600); }');
  });

  it('respects reduced motion on the skip link, and adds no global override that would change how the rooms animate', () => {
    expect(CSS).toContain('@media (prefers-reduced-motion: reduce){ .fam-skip-link{ transition:none; } }');
    // the rooms own their reduced-motion behaviour (the Lab proof pins "animates nothing" as 0s): no blanket rule here
    expect(CSS).not.toMatch(/prefers-reduced-motion[^{]*\{\s*\*,/);
    expect(CSS).not.toContain('transition-duration:0.01ms');
  });

  it('says "Skip to main content" through the catalogue, translated in every locale', () => {
    const dir = path.join(ROOT, 'public/i18n/catalogue');
    const locales = fs.readdirSync(dir).filter((f) => /^[a-z]{2}(-[A-Z]{2})?\.json$/.test(f));
    expect(locales.length).toBeGreaterThan(2);
    for (const f of locales) {
      const v = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'))['Skip to main content'];
      expect([f, typeof v === 'string' && v.trim().length > 0]).toEqual([f, true]);
      if (!f.startsWith('en-')) expect([f, v]).not.toEqual([f, 'Skip to main content']);
    }
  });
});

// ── the standard, enforced: the static ratchet, the browser baseline, and the shell's accessibility ─────────────────
describe('the UI quality ratchet (scripts/ui-quality-audit.js, tools/components/ui-quality-baseline.json)', () => {
  /* eslint-disable @typescript-eslint/no-var-requires */
  const { audit, figures, dialogCallsIn } = require('../scripts/ui-quality-audit.js');
  const base = JSON.parse(read('scripts/ui-quality-baseline.json')).figures;

  it('holds every figure at or below its baseline: native dialogs, stylesheets without reduced motion, removed focus rings', () => {
    const now = figures(audit());
    for (const k of Object.keys(base)) expect([k, now[k] <= base[k]]).toEqual([k, true]);
    expect(base.reducedMotionMissing).toBe(0);
  });

  it('counts a native dialog from the syntax tree: a call, not a sentence, a comment or a module’s own panel', () => {
    const src = "// confirm('no')\nvar s = 'alert(s) queued';\nshell.confirm('panel');\nif (!confirm('Delete?')) {}\nwindow.prompt('Name?');\nfunction x() { return alert('x'); }";
    expect(dialogCallsIn('x.js', src)).toEqual([4, 5, 6]);
  });

  it('keeps a browser baseline for every audited route and view, and P32 runs with the design proof', () => {
    const b = JSON.parse(read('tools/components/ui-quality-baseline.json')).entries;
    const keys = Object.keys(b);
    expect(keys.length).toBeGreaterThanOrEqual(60);
    for (const v of ['desktop', 'mobile', 'desktop-ar']) expect(keys.filter((k) => k.endsWith('|' + v)).length).toBeGreaterThanOrEqual(20);
    expect(read('tools/components/product-design-browser-proof.cjs')).toContain("if (want('P32')) await proofUiAudit();");
  });
});

describe('the shell and the modules: names, landmarks, contrast and touch targets (P32: 143 axe nodes → 0)', () => {
  const HTML = read('public/index.html');
  const JS = read('public/app.js');
  const CSS = read('public/app.css');

  it('names every shell control by what it shows or does, translated through the bundle', () => {
    expect(HTML).toContain('<button class="mobile-menu-btn" type="button" data-action="toggleMobileMenu" aria-label="Toggle navigation" data-i18n-aria="common.toggleNavigation" aria-controls="sidebar" aria-expanded="false">');
    expect(HTML).toContain('data-change="onContextClubChange" aria-label="Club" data-i18n-aria="common.club"');
    expect(HTML).toContain('data-change="onContextTeamChange" aria-label="Team" data-i18n-aria="common.team"');
    // the back button's name is the word it shows: an aria-label of another word fails WCAG 2.5.3
    expect(HTML).toMatch(/<button class="topbar-back" id="topbar-back" data-action="topbarBack" type="button" data-fs="display:none;">/);
    expect(JS).toContain("var b = document.querySelector('.mobile-menu-btn'); if (b) b.setAttribute('aria-expanded', open ? 'true' : 'false');");
    for (const f of fs.readdirSync(path.join(ROOT, 'public/i18n/locales')).filter((x) => x.endsWith('.json'))) {
      const c = JSON.parse(fs.readFileSync(path.join(ROOT, 'public/i18n/locales', f), 'utf8')).common;
      expect([f, typeof c.team === 'string' && c.team.length > 0]).toEqual([f, true]);
    }
  });

  it('keeps exactly one main landmark: the page region only when the page draws no <main> of its own', () => {
    expect(JS).toContain('function _mainLandmarkSync()');
    expect(JS).toContain("if (own) { if (box.getAttribute('role') === 'main') box.removeAttribute('role'); }");
    expect(JS).toContain("else if (box.getAttribute('role') !== 'main') box.setAttribute('role', 'main');");
    expect(JS).toContain('mo.observe(box, { childList: true, subtree: true });');
    expect(JS).toMatch(/function _pageActivate\(pageId\) \{[\s\S]*?_mainLandmarkSoon\(\);\n\}/);
  });

  it('lets a keyboard scroll a region that holds nothing focusable, and gives the tab stop back', () => {
    expect(JS).toContain("pg.setAttribute('tabindex', '0'); pg.setAttribute('data-scroll-stop', '');");
    expect(read('public/familista-vision/familista-vision.js')).toContain("el.setAttribute('tabindex', '0'); el.setAttribute('data-vx-scroll-stop', '');");
  });

  it('puts what a control shows inside its name (bell count, language pickers)', () => {
    expect(JS).toContain('<button class="trn-bell" data-trn-act="notif" type="button"><span class="fam-sr-only">Notifications</span><span aria-hidden="true">&#128276;</span>');
    expect(CSS).toContain('.fam-sr-only{ position:absolute !important;');
    expect(read('public/infrastructure-city/infrastructure-city.js')).toContain("'<span class=\"ic-sr\">' + esc(T('Infrastructure City language')) + '</span>'");
    for (const l of ['en', 'de', 'ar', 'es', 'fr']) expect(typeof JSON.parse(read(`public/infrastructure-city/i18n/${l}.json`))['Infrastructure City language']).toBe('string');
    expect(read('public/algorithms/algorithms.js')).toContain("'<span class=\"al-sr\">' + esc(T('Algorithms language')) + '</span>'");
  });

  it('meets contrast and touch-target minimums where the audit found them short, with the surfaces’ own variables', () => {
    expect(CSS).toContain('.club-meta{font-size:11px;color:var(--tx-2);');
    expect(CSS).toContain('color: var(--t-secondary) !important;');
    expect(CSS).toMatch(/\.vi-notice-badge\{[^}]*color:var\(--tx-2\)/);
    expect(CSS).toMatch(/\.vi-notice-sub\{[^}]*color:var\(--tx-2\)/);
    expect(read('public/familista-vision/familista-vision.css')).toContain('.vx-item { width: auto; flex: 0 0 auto; min-height: 44px; min-width: 44px;');
  });

  it('stops the admin console’s motion for readers who ask, component by component (no global override)', () => {
    const admin = read('public/familista-admin.css');
    expect(admin).toMatch(/@media \(prefers-reduced-motion: reduce\) \{\n {2}\.nav-link, \.btn, \.drawer-backdrop, \.drawer \{ transition: none; \}\n {2}\.skel, \.toast \{ animation: none; \}\n\}/);
    expect(admin).not.toMatch(/prefers-reduced-motion[^{]*\{\s*\*/);
  });
});

describe('transitions read one duration, and reduced motion makes them instant (ROADMAP W13)', () => {
  const CSS = read('public/app.css');
  const DIALOG = read('public/ui/fam-dialog.css');
  it('zeroes the one club motion variable under reduced motion, so every transition reading it is instant', () => {
    expect(CSS).toMatch(/@media \(prefers-reduced-motion: reduce\)\{ :root\{ --trans: 0s linear; \} \.page\{ animation:none; \} \}/);
    expect(CSS).not.toMatch(/\*\s*\{[^}]*animation-duration[^}]*!important/);   // never a global override
  });
  it('plays the page fade only for a reader who has not asked for less motion (the !important rule used to win)', () => {
    expect(CSS).toMatch(/@media \(prefers-reduced-motion: no-preference\)\{\s*\.page\{ animation: fosPageFadeIn var\(--trans\) both !important; \}\s*\}/);
    expect(CSS).not.toMatch(/animation-name: fosPageFadeIn !important/);
  });
  it('enters pages, modals, toasts, overlays and floating panels on --trans, not a literal duration; the dialog stops its own', () => {
    for (const rule of [/\.page\{[^}]*animation:fadeIn var\(--trans\) both/, /\.modal\{[^}]*animation:fadeIn var\(--trans\) both/,
      /animation:toastIn var\(--trans\) both/, /\.sqtc-ov\{[^}]*animation:sqtcPop var\(--trans\) both/, /\.sqtc-ov-back\{[^}]*animation:sqtcFade var\(--trans\) both/,
      /\.trn-chatpanel\{[^}]*animation:trnBodyIn var\(--trans\) both/, /\.trn-anim\{ animation:trnBodyIn var\(--trans\) both; \}/]) expect(CSS).toMatch(rule);
    // The shared dialog keeps its own short durations: it is also loaded by the client app and the admin console, whose
    // token sets do not declare --trans (tests/fam-dialog.unit.test.ts), so it stops them itself under reduced motion.
    expect(DIALOG).toMatch(/@media \(prefers-reduced-motion: reduce\) \{\s*\.fam-dlg-backdrop, \.fam-dlg \{ animation: none; \}/);
    // and every floating panel and workspace window: League, Match Centre, People, Transfers, the Training desk, the Squad panels
    expect(CSS.replace(/\/\*[\s\S]*?\*\//g, '')).not.toMatch(/animation:\s*(fadeIn|toastIn|sqtcPop|sqtcFade|trnBodyIn|sqccFade|trnWinIn|tfxDr|lgFade|lgRise|mcxFade|mcxRise|paFade|paRise) \.\d+s/);
  });
});
