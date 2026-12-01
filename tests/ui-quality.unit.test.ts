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
