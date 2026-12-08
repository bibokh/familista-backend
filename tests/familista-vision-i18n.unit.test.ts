/**
 * Familista Vision speaks the platform's language (docs/experience-upgrade/ROADMAP.md, W10 / localisation).
 *
 * The page is `data-no-i18n`, as every owner room is, so the room carries its own catalogue and translator: the
 * English on screen is the key, digits are %d slots, and a key with no translation falls back to English. NOT
 * IMPLEMENTED and NOT AVAILABLE are two findings and have two entries. The browser walk in every section, in Arabic
 * (RTL, desktop and phone) and German, with the loading, empty and unavailable states forced, is the screen evidence;
 * this pins the contract.
 */
import fs from 'fs';
import path from 'path';

const ROOT = path.join(__dirname, '..');
const read = (p: string) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const JS = read('public/familista-vision/familista-vision.js');
const cat = (c: string) => JSON.parse(read('public/familista-vision/i18n/' + c + '.json'));

describe('Familista Vision in every official language', () => {
  it('translates at every point it paints, and nothing a person or the data wrote', () => {
    expect(JS).toContain('if (el) { el.innerHTML = workbar(title, actions); fvTranslate(el); }');
    expect(JS).toMatch(/el\.innerHTML = html; el\.scrollTop = 0;\s*fvTranslate\(el\);/);
    expect(JS).toContain("fvTranslate(document.getElementById('vx-drawer-b'));");
    expect(JS).toMatch(/root\.setAttribute\('dir', FV_I18N\.dir\); root\.setAttribute\('lang', loc\[3\] \|\| loc\[0\]\);\s*fvTranslate\(root\);/);
    const walker = JS.slice(JS.indexOf('function fvTranslate('), JS.indexOf('/* ── icons') > 0 ? JS.indexOf('/* ── icons') : JS.indexOf('var ICONS'));
    expect(walker).toContain("n.hasAttribute('data-user-content')");
    // the stage's own label and hint are inside this data-no-i18n page, so the room translates them
    expect(JS).toContain('fvTranslate(holder);');
  });
  it('reads the language from the platform registry and holds no list of its own', () => {
    expect(JS).toContain("window.I18N.roomLocale()");
    expect(JS).toContain("var FV_LOCALES = window.I18N && typeof window.I18N.roomLocales === 'function'");
    expect(JS).toContain("fetch('/familista-vision/i18n/' + want + '.json'");
  });
  it('keeps distinct findings distinct in every language', () => {
    for (const c of ['de', 'ar', 'es', 'fr']) {
      const d = cat(c);
      expect(d['NOT IMPLEMENTED']).not.toBe(d['NOT AVAILABLE']);
      expect(d['MEASURED']).not.toBe(d['PROPAGATED']);
      expect(d['OBSERVED']).not.toBe(d['CONFIRMED']);
    }
  });
  it('covers the loading, empty and unavailable states, not only a loaded session', () => {
    const en = cat('en');
    for (const k of ['NO SESSION LOADED', 'READING SESSIONS', 'VISION SERVICE UNAVAILABLE', 'The Vision service answered HTTP %d', 'Try again', 'none']) expect(en[k]).toBe(k);
  });
  it('writes a figure n() already wrote as markup, never escaped into text', () => {
    expect(JS).not.toMatch(/[^A-Za-z]Tag\(n\(/);
    expect(JS).toMatch(/function TagFig\(html, kind\) \{[^}]*\+ html \+/);
  });
});
