/**
 * Owner Home: the Platform Owner's one-click way back to the Owner Home dashboard, on every Owner page.
 *
 * One component (public/ui/fam-owner-home.js + .css), registered in Design System Control as `owner-home-button`.
 * The shell's top bar draws one copy, every full-screen Owner room draws one in its own head carrying the room's own
 * leaving hook (so playback stops and unsaved work is asked about exactly as before), and a page that hides the top bar
 * and draws none gets a floating copy. It is hidden until /system/whoami says this reader is the Platform Owner.
 * The browser walk (every registered workspace, Owner and club accounts, 1440 and 390, five languages) is the proof
 * that it works; this pins the wiring so it cannot quietly come apart.
 */
import fs from 'fs';
import path from 'path';
import vm from 'vm';

const ROOT = path.resolve(__dirname, '..');
const read = (f: string) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const APP = read('public/app.js');
const HTML = read('public/index.html');
const JS = read('public/ui/fam-owner-home.js');
const CSS = read('public/ui/fam-owner-home.css');

/** Each full-screen Owner room, and the hook its Owner Home copy carries (null: the shell's navTo dispatcher). */
const ROOMS: Array<[string, string | null]> = [
  ['public/system/system.js', 'data-sy-home'],
  ['public/cybersecurity/cybersecurity.js', 'data-cs-home'],
  ['public/algorithms/algorithms.js', 'data-al-home'],
  ['public/design-system/design-system.js', 'data-ds-home'],
  ['public/source-core/source-core.js', 'data-sc-home'],
  ['public/data-vault/data-vault.js', 'data-dv-home'],
  ['public/infrastructure-city/infrastructure-city.js', 'data-ic-home'],
  ['public/neural-twin/neural-twin.js', 'data-nt-action="back"'],
  ['public/system-updates/system-updates.js', 'data-su-action="back"'],
  ['public/architecture-view/architecture-view.js', 'data-av-action="back"'],
  ['public/agents-room/agents-room.js', null],
];

/** The component, run in a bare context: no DOM beyond what it asks for while the page is still loading. */
function load() {
  const win: Record<string, unknown> = {};
  const document = { readyState: 'loading', addEventListener: () => undefined, documentElement: { getAttribute: () => 'en-GB' } };
  vm.runInNewContext(JS, { window: win, document });
  return win.famOwnerHome as ((o?: { hook?: string; id?: string; float?: boolean }) => string) & { allow: () => void; allowed: () => boolean };
}

describe('Owner Home: one shared component', () => {
  it('is loaded by the shell before app.js, styled by its own stylesheet, and has a slot at the top bar\'s inline start', () => {
    expect(HTML).toContain('<link rel="stylesheet" href="/ui/fam-owner-home.css?v=');
    const at = HTML.indexOf('<script src="/ui/fam-owner-home.js?v=');
    expect(at).toBeGreaterThan(-1);
    expect(at).toBeLessThan(HTML.indexOf('<script src="/app.js'));
    const head = HTML.slice(HTML.indexOf('<div class="header-left">'), HTML.indexOf('id="topbar-back"'));
    expect(head).toContain('<span class="fam-oh-slot" id="fam-oh-bar-slot"></span>');
  });

  it('is drawn hidden, and only the Platform Owner answer from /system/whoami reveals it', () => {
    const oh = load();
    expect(oh.allowed()).toBe(false);
    expect(oh()).toMatch(/^<button type="button" class="fam-oh" data-fam-owner-home data-action="navTo" data-page="owner-home" hidden title="Owner Home">/);
    oh.allow();
    expect(oh.allowed()).toBe(true);
    expect(oh()).not.toContain(' hidden');
    // the single call site: the yes branch of _isPlatformOwner, beside the rest of the owner-only chrome
    expect(APP.match(/famOwnerHome\.allow\(\)/g)).toHaveLength(1);
    expect(APP).toContain("if (yes) { try { _langSwitchShow(); } catch (_) {} try { _ownerNavShow(); } catch (_) {} try { if (window.famOwnerHome) { window.famOwnerHome.allow();");
    // and every navigation re-decides where it shows (hidden on Owner Home itself)
    expect(APP).toContain('window.famOwnerHome.sync(page);');
    expect(JS).toContain("var off = !allowed || page === 'owner-home';");
  });

  it('carries a room\'s own hook, and nothing that is not a plain data attribute', () => {
    const oh = load();
    expect(oh({ hook: 'data-cs-home' })).toContain('data-fam-owner-home data-cs-home hidden');
    expect(oh({ hook: 'data-nt-action="back"' })).toContain('data-nt-action="back"');
    for (const bad of ['onclick="x()"', 'data-x="a" onclick="y()"', 'data-x"><img src=x>', 'style="color:red"']) {
      expect(oh({ hook: bad })).toContain('data-action="navTo" data-page="owner-home"');
      expect(oh({ hook: bad })).not.toContain(bad);
    }
    expect(oh({ float: true, id: 'fam-oh-float' })).toContain('class="fam-oh fam-oh--float"');
  });

  it('names itself with the visible label (WCAG 2.5.3), a house that is not an arrow, and no inline style (CSP)', () => {
    const out = load()();
    expect(out).toContain('<span class="fam-oh-label" data-no-i18n>Owner Home</span>');
    expect(out).toContain('aria-hidden="true" focusable="false"');
    expect(out).not.toMatch(/style=|fam-dir-ic|aria-label=/);
  });

  it('every full-screen Owner room draws it in its head, in place of its own home link', () => {
    for (const [file, hook] of ROOMS) {
      const src = read(file);
      const call = hook ? `window.famOwnerHome({ hook: '${hook}' })` : 'window.famOwnerHome()';
      expect([file, src.includes(call)]).toEqual([file, true]);
    }
    expect(read('public/familista-vision/familista-vision.js')).toContain("window.famOwnerHome({ hook: 'data-vx-platform=\"' + PLATFORM_HOME + '\"' })");
    expect(read('public/design-studio/studio.js')).toContain("window.famOwnerHome.node({ hook: 'data-st-act=\"home\"' })");
    // Product Design is also a club's room: the Owner's copy only, never in a club or personal workspace
    expect(read('public/product-design/product-design.js')).toContain('var home = !tenantWorkspace() && window.famOwnerHome ? window.famOwnerHome.node() : null;');
    // the contextual way back stays where it means something else: the Agents room's SYSTEM, the club bar's Clubs
    expect(read('public/agents-room/agents-room.js')).toContain("t.closest('[data-ar-back]')) { try { window.navTo('system');");
    expect(APP).toContain("var ownerHomeShown = area === 'system' && !!(window.famOwnerHome && window.famOwnerHome.allowed());");
  });

  it('any other Owner page that hides the top bar still has a way home: the floating copy', () => {
    expect(JS).toContain('var need = !off && !own && !onTop(bar);');
    expect(CSS).toMatch(/\.fam-oh--float \{\s*position: fixed;/);
  });

  it('meets the platform standard: logical placement, a visible focus, 44 × 44 by touch, still under reduced motion', () => {
    const css = CSS.replace(/\/\*[\s\S]*?\*\//g, '');
    expect(css).toContain('inset-inline-start:');
    expect(css).not.toMatch(/[{;]\s*(left|right|margin-left|margin-right|padding-left|padding-right)\s*:/);
    expect(css).toContain('.fam-oh:focus-visible { outline: 2px solid var(--sel-ink); outline-offset: 2px; }');
    // no colour of its own: the platform's selection palette only (and the raw-colour ratchet, colour-baseline.json, holds it at 0)
    expect(css).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(/i);
    expect(css).toMatch(/@media \(pointer: coarse\) \{\s*\.fam-oh \{ min-width: 44px; min-height: 44px; \}/);
    expect(css).toMatch(/@media \(prefers-reduced-motion: reduce\) \{\s*\.fam-oh \{ transition: none; \}/);
    expect(css).not.toMatch(/transition:[^;]*(width|height|left|top|margin|padding)/);
  });

  it('is governed by Design System Control', () => {
    const reg = JSON.parse(read('tools/components/registry.json')) as { components: Array<{ id: string; css: { classes: string[]; files: string[] } }> };
    const c = reg.components.find((x) => x.id === 'owner-home-button');
    expect(c && c.css).toEqual({ classes: ['fam-oh'], files: ['public/ui/fam-owner-home.css'] });
  });

  it('says "Owner Home" in every official language from the platform catalogue, no second copy of the string', () => {
    const want: Record<string, string> = { 'de-DE': 'Eigentümer-Start', ar: 'الصفحة الرئيسية للمالك', 'fr-FR': 'Accueil propriétaire', 'es-ES': 'Inicio del propietario' };
    for (const [tag, text] of Object.entries(want)) {
      expect([tag, JSON.parse(read(`public/i18n/catalogue/${tag}.json`))['Owner Home']]).toEqual([tag, text]);
    }
    expect(JS).toContain("D.load(tag).then(function (cat) {");
  });
});
