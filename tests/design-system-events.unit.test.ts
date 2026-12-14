/**
 * Design System Control: the Events design section.
 *
 * The one place the platform's event look is set: the layout a club's Events page opens on, and the banner
 * (artwork and accent) each kind of event wears when its organiser chose none. It is a lazy section of the room,
 * it reads one public route and writes one Owner-only, audited route, it draws its banners with the club page's own
 * kit so the Owner sees what clubs see, it styles only with tokens that exist, and it says everything through the
 * room's catalogue in every official language.
 */
import fs from 'fs';
import path from 'path';
import { officialCodes } from './helpers/platform-i18n';

const ROOT = path.resolve(__dirname, '..');
const read = (p: string) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const JS = read('public/design-system/events-design.js');
const CSS = read('public/design-system/events-design.css');
const ROOM = read('public/design-system/design-system.js');
const CONTROL = read('public/events/events-control.js');
const KIT = read('public/events/events-kit.js');
const code = JS.replace(/\/\*[\s\S]*?\*\//g, '').split('\n').filter((l) => !/^\s*\/\//.test(l)).join('\n');
const dict = (c: string) => JSON.parse(read(`public/design-system/i18n/${c}.json`)) as Record<string, string>;

describe('Design System Control: the Events design section', () => {
  it('is a lazy section of the room, after the Product Design Studio, loaded only when it opens', () => {
    expect(ROOM).toContain("['product', 'Product Design Studio'], ['events', 'Events design']]");
    expect(ROOM).toContain("api: 'FamilistaEventsDesign'");
    expect(ROOM).toContain("css: '/design-system/events-design.css', js: '/design-system/events-design.js'");
    expect(JS).toContain('window.FamilistaEventsDesign = { mount: mount, unmount: unmount, reset: reset };');
    // Its top bar says a change here is audited, as the Product Design Studio's does.
    expect(ROOM).toContain("T('A change to the event design is recorded in the platform audit log.')");
  });

  it('reads the one public design route and writes only the one Owner route, with PUT', () => {
    expect([...new Set([...code.matchAll(/K\.api\('([^'?]+)/g)].map((m) => m[1]))]).toEqual(['/events/design']);
    expect([...code.matchAll(/method:\s*'([A-Z]+)'/g)].map((m) => m[1])).toEqual(['PUT']);
    expect(code).toContain("if (path !== '/events/control/design') return Promise.resolve(");
    expect([...code.matchAll(/send\('([^']+)'/g)].map((m) => m[1])).toEqual(['/events/control/design']);
    // The server is the authority: the route is the Platform Owner's, and every save is audited.
    const routes = read('src/routes/events.routes.ts');
    expect(routes).toMatch(/router\.put\('\/control\/design'/);
    expect(routes).toMatch(/router\.get\('\/design'/);
    const svc = read('src/events-center/design.service.ts');
    expect(svc).toContain('await assertPlatformOwner(');
    expect(svc).toContain("auditWrite(");
  });

  it('answers a stale save and a refusal in words, and never with a native dialog', () => {
    expect(code).toMatch(/status === 409/);
    expect(code).toMatch(/status === 403/);
    expect(code).not.toMatch(/\b(alert|confirm|prompt)\(/);
  });

  it('draws each banner with the club page’s own kit, so the Owner sees what a club will see', () => {
    expect(code).toContain('window.FamEventsKit');
    expect(code).toMatch(/kit\.ACCENTS\.map/);
    expect(code).toMatch(/kit\.ARTWORKS\.map/);
    for (const name of ['ACCENTS', 'ARTWORKS', 'ACCENT_NAMES', 'ARTWORK_NAMES', 'artwork', 'catName', 'forgetDesign']) expect(KIT).toMatch(new RegExp(`\\b${name}: ${name}\\b`));
    // and the Owner's Events Control Center opens this section in one step
    expect(CONTROL).toContain("root.__famDesignSystemSection = 'events';");
    expect(ROOM).toContain('window.__famDesignSystemSection');
  });

  it('lets a keyboard reach and change every choice, and names each group', () => {
    expect(code).toMatch(/role="radiogroup"/);
    expect(code).toMatch(/aria-labelledby=/);
    expect(code).toMatch(/role="radio"/);
    expect(code).toMatch(/ArrowRight|ArrowLeft/);
  });

  it('styles with tokens that exist, scrolls inside itself, and returns small windows to ordinary scrolling', () => {
    const declared = new Set([...read('public/tokens/familista-tokens.css').matchAll(/(--fam-[a-z0-9-]+)\s*:/g)].map((m) => m[1]));
    const used = [...new Set([...CSS.matchAll(/var\((--fam-[a-z0-9-]+)\)/g)].map((m) => m[1]))];
    expect(used.length).toBeGreaterThan(10);
    expect(used.filter((t) => !declared.has(t))).toEqual([]);
    // It defines no custom property of its own; the only others it reads are the kit's accent colours, so a swatch is the banner's colour.
    expect(CSS).not.toMatch(/(^|[\s{;])--[a-z-]+\s*:/m);
    expect([...new Set([...CSS.matchAll(/var\((--(?!fam-)[a-z0-9-]+)\)/g)].map((m) => m[1]))].sort()).toEqual(['--ev-c1', '--ev-c2']);
    expect(CSS).not.toMatch(/#[0-9a-fA-F]{3,8}\b|rgba?\(/);
    expect(CSS).toMatch(/overflow-y: auto; scrollbar-gutter: stable;/);
    expect(CSS).toContain('@media (max-width: 980px), (max-height: 620px) {');
    expect(CSS).toMatch(/@media \(pointer: coarse\) \{[^}]*min-width: 44px; min-height: 44px;/);
    expect(CSS).not.toMatch(/transition:[^;]*(width|height|top|left|margin|padding)/);
  });

  it('says everything through the room’s catalogue, in every official language', () => {
    const literals = new Set<string>();
    for (const m of code.matchAll(/\b(?:T|K\.tf|panel|K\.emptyState)\(\s*'((?:[^'\\]|\\.)*)'/g)) literals.add(m[1].replace(/\\'/g, "'"));
    // What the kit names: every kind of event (both forms), accent and artwork.
    const cats = KIT.slice(KIT.indexOf('var CATEGORIES = ['), KIT.indexOf('];', KIT.indexOf('var CATEGORIES = [')));
    for (const m of cats.matchAll(/\['[A-Z_]+', '([^']+)', '([^']+)'\]/g)) { literals.add(m[1]); literals.add(m[2]); }
    for (const name of ['ACCENT_NAMES', 'ARTWORK_NAMES']) {
      const at = KIT.indexOf(`var ${name} = {`);
      for (const m of KIT.slice(at, KIT.indexOf('};', at)).matchAll(/:\s*'([^']+)'/g)) literals.add(m[1]);
    }
    for (const k of ['Events design', 'The Events design section could not be loaded']) literals.add(k);
    const keys = [...literals].filter((k) => /[A-Za-z]{2}/.test(k));
    expect(keys.length).toBeGreaterThan(50);
    const en = dict('en');
    expect(keys.filter((k) => !(k in en))).toEqual([]);
    const SAME = ['Version', 'Orange', 'Sprint'];
    for (const c of officialCodes()) {
      const d = dict(c);
      expect([c, keys.filter((k) => !(typeof d[k] === 'string' && d[k].trim()))]).toEqual([c, []]);
      if (c === 'de' || c === 'ar') expect([c, keys.filter((k) => d[k] === k && !SAME.includes(k))]).toEqual([c, []]);
      if (c === 'ar') expect(keys.filter((k) => !/[؀-ۿ]/.test(d[k]))).toEqual([]);
    }
  });
});
