/**
 * Design System Control — the Product Design Studio section (public/design-system/product.*).
 *
 * What Jest can prove from the source: the section is registered as a lazy section of the room; it reads exactly the two
 * Owner routes and writes exactly one (a club's studio release, the audited rollout route); everything it says is in the
 * room's five catalogues; it marks a club's name as data; it styles only with tokens that exist and keeps the rule that
 * nothing moves (a scrolling body with a stable gutter, an escape hatch for small windows); it names what is not built in
 * words. The server's answers are proved on PostgreSQL (tests/product-design-persistence.integration.test.ts); the
 * rendering in a browser by the proof run reported with the change.
 */
import fs from 'fs';
import path from 'path';
import { officialCodes } from './helpers/platform-i18n';

const ROOT = path.resolve(__dirname, '..');
const read = (f: string) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const JS = read('public/design-system/product.js');
const CSS = read('public/design-system/product.css');
const ROOM = read('public/design-system/design-system.js');
const PD = read('public/product-design/product-design.js');
const ROUTES = read('src/routes/product-design.routes.ts');
const code = JS.replace(/\/\*[\s\S]*?\*\//g, '').split('\n').filter((l) => !/^\s*\/\//.test(l)).join('\n');
const dict = (c: string) => JSON.parse(read(`public/design-system/i18n/${c}.json`)) as Record<string, string>;

describe('Design System Control: the Product Design Studio section', () => {
  it('is a lazy section of the room, after the Specimen Lab, loaded only when it opens', () => {
    expect(ROOM).toContain("['lab', 'Specimen Lab'], ['product', 'Product Design Studio'], ['events', 'Events design']]");
    expect(ROOM).toContain("api: 'FamilistaDesignProductAdmin'");
    expect(ROOM).toContain("css: '/design-system/product.css', js: '/design-system/product.js'");
    expect(JS).toContain('window.FamilistaDesignProductAdmin = { mount: mount, unmount: unmount, reset: reset };');
    // Its top bar does not call the section read-only: it changes a club's release, and says that change is audited.
    expect(ROOM).toContain("(DS.section === 'product'");
  });

  it('reads through the room’s GET reader and writes only through `send`, to the five audited Owner routes', () => {
    const reads = [...new Set([...code.matchAll(/K\.api\('([^'?]+)/g)].map((m) => m[1]))].sort();
    expect(reads).toEqual(expect.arrayContaining(['/system/agents', '/system/product-design/analytics', '/system/product-design/catalogue/materials',
      '/system/product-design/catalogue/products', '/system/product-design/overview', '/system/product-design/workspaces/']));
    expect(reads.every((r) => /^\/system\/(product-design|agents)/.test(r))).toBe(true);
    expect([...code.matchAll(/method:\s*'([A-Z]+)'/g)].map((m) => m[1])).toEqual(['PUT']);
    expect([...code.matchAll(/\bfetch\(/g)].length).toBe(1);
    // `send` refuses any path that is not one of the five audited routes, before anything leaves the browser.
    expect(code).toContain("if (!/^\\/system\\/product-design\\/(rollout\\/[A-Za-z0-9_-]+|rollout-defaults\\/[a-zA-Z]+|catalogue\\/(materials|products)\\/[a-z0-9.-]+|workspaces\\/(club|creator)\\/[A-Za-z0-9_-]+\\/overrides\\/[a-z0-9.-]+)$/.test(path)) {");
    for (const r of ["router.put('/rollout/:clubId', changeRollout);", "router.put('/rollout-defaults/:key', changeRolloutDefault);", "router.put('/catalogue/materials/:key', ownerSaveMaterial);",
      "router.put('/catalogue/products/:templateKey', ownerSaveProduct);", "router.put('/workspaces/:kind/:id/overrides/:templateKey', ownerSaveOverride);"]) expect(ROUTES).toContain(r);
    expect(code).not.toMatch(/\beval\(|new Function\(|document\.write|style=|onclick=|localStorage\.setItem|sessionStorage/);
  });

  it('translates an agent’s registry title through the room’s catalogue, as the analytics tab does', () => {
    expect(code).toContain("'<tr><td>' + esc(T(x.title)) + '<div class=\"ds-sub\">'");
    expect(code).not.toContain('esc(x.title)');
  });

  it('writes each attribute once: a submit button is not also a plain button', () => {
    expect(code).toContain("'<button class=\"ds-btn ps-act\"' + (submit ? '' : ' type=\"button\"')");
  });

  it('marks a club’s name as data, escapes every value, and redraws one row when a release changes', () => {
    expect(code).toContain('<span data-user-content>\' + esc(c.name) + \'</span>');
    expect(code).toMatch(/row\.parentNode\.replaceChild\(tmp\.firstChild, row\)/);
    expect(code).not.toMatch(/innerHTML = [^;]*\b(c|club|x|t)\.(name|title|action)\b(?! *\))/);
  });

  it('names what depends on something outside the platform in words, and no longer calls built capabilities unbuilt', () => {
    for (const k of ['payments', "'supplier-integrations'", 'email']) expect(code).toContain(`${k}: [`);
    expect(read('src/platform/product-design/overview.service.ts')).toContain("externallyDependent: ['payments', 'supplier-integrations', 'email'],");
    expect(read('src/platform/product-design/overview.service.ts')).toContain('notImplemented: [],');
    expect(code).not.toContain('Not implemented');
  });

  it('says everything through the room’s catalogue, in every official language', () => {
    const literals = new Set<string>();
    for (const m of code.matchAll(/\b(?:T|K\.tf|panel|metric|goBtn|act|field|K\.emptyState)\(\s*'((?:[^'\\]|\\.)*)'/g)) literals.add(m[1]);
    for (const m of code.matchAll(/\byes\([^,]+,\s*'([^']+)',\s*'([^']+)'\)/g)) { literals.add(m[1]); literals.add(m[2]); }
    for (const m of code.matchAll(/\[\s*'([A-Z][^']+)'\s*(?:,\s*1)?\s*\]/g)) literals.add(m[1]);
    for (const name of ['TABS', 'KEY_LABEL', 'SETTING_LABEL', 'FORM_LABEL', 'SCOPE_LABEL', 'TEMPLATE_LABEL', 'CATEGORY_LABEL', 'METHOD_LABEL', 'SOURCE_LABEL', 'EVENT_LABEL', 'AGENT_LABEL', 'EXTERNAL']) {
      const at = code.indexOf(`var ${name} = `);
      const body = code.slice(at, code.indexOf(';\n', at));
      for (const m of body.matchAll(/'([^']*[A-Za-z]{2}[^']*)'/g)) if (!/^[a-z][a-zA-Z.-]*$/.test(m[1])) literals.add(m[1]); // keys and tokens are not words
    }
    const keys = [...literals].filter((k) => /[A-Za-z]{2}/.test(k));
    expect(keys.length).toBeGreaterThan(200);
    const en = dict('en');
    expect(keys.filter((k) => !(k in en))).toEqual([]);
    for (const c of officialCodes()) {
      const d = dict(c);
      expect([c, keys.filter((k) => !(typeof d[k] === 'string' && d[k].trim()))]).toEqual([c, []]);
      if (c === 'de' || c === 'ar') expect([c, keys.filter((k) => d[k] === k && !['Overview', 'Club', 'Version', 'Name'].includes(k))]).toEqual([c, []]);
      if (c === 'ar') expect(keys.filter((k) => !/[؀-ۿ]/.test(d[k]))).toEqual([]);
    }
  });

  it('styles with tokens that exist, scrolls inside itself, and returns small windows to ordinary scrolling', () => {
    const declared = new Set([...read('public/tokens/familista-tokens.css').matchAll(/(--fam-[a-z0-9-]+)\s*:/g)].map((m) => m[1]));
    const used = [...new Set([...CSS.matchAll(/var\((--fam-[a-z0-9-]+)\)/g)].map((m) => m[1]))];
    expect(used.filter((t) => !declared.has(t))).toEqual([]);
    expect(CSS).not.toMatch(/(^|\s)--(?!fam-)[a-z-]+\s*:/m);
    expect(CSS).toMatch(/\.ps-body \{[^}]*overflow-y: auto;[^}]*scrollbar-gutter: stable;/);
    expect(CSS).toContain('@media (max-width: 980px), (max-height: 620px) {');
    expect(CSS).not.toMatch(/transition:[^;]*(width|height|top|left|margin|padding)/);
  });

  it('opens the studio room’s own consoles: only the Owner’s, only a known action, once', () => {
    expect(code).toContain("if (kind === 'mfg' || kind === 'bl') window.__famPdOpen = { act: kind, tab: tab };");
    expect(PD).toContain("if (!want || typeof want !== 'object' || tenantWorkspace()) return;");
    expect(PD).toContain("if (!/^(mfg|bl)$/.test(act) || !/^[a-z]{0,16}$/.test(tab)) return;");
    expect(PD).toContain('window.__famPdOpen = null;');
    // and the room's way back to Design System Control, worded in each of its languages
    expect(PD).toContain("{ page: 'design-system', icon: 'grid', label: L('Design System Control') },");
    for (const c of officialCodes()) expect(typeof JSON.parse(read(`public/product-design/i18n/${c}.json`))['Design System Control']).toBe('string');
  });
});
