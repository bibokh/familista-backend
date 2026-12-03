// W11 — inline styles without CSP violations (docs/experience-upgrade/ROADMAP.md).
//
// Production's policy (style-src 'self') blocks every style="…" attribute and logs a violation for each; app.js's
// inline-style rescue then re-applies them through the CSSOM. Markup now carries data-fs="…" instead, applied by the
// same rescue without a violation, and scripts/ui-quality-audit.js counts what is left (inlineStyleAttrs, may only fall).

import fs from 'fs';
import path from 'path';
import vm from 'vm';

const ROOT = path.join(__dirname, '..');
const read = (p: string) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const APP = read('public/app.js');
// _famInlineToData is a one-line function: its source is its line.
const line = (name: string) => { const i = APP.indexOf('function ' + name + '('); return APP.slice(i, APP.indexOf('\n', i)); };
const ctx = vm.createContext({});
vm.runInContext(line('_famInlineToData'), ctx);
const toData = (html: string) => vm.runInContext('_famInlineToData(' + JSON.stringify(html) + ')', ctx) as string;

describe('the conversion carries a tag’s own style attribute, and nothing else', () => {
  it('converts the attribute wherever it stands in the tag', () => {
    expect(toData('<div class="a" style="color:red">x</div>')).toBe('<div class="a" data-fs="color:red">x</div>');
    expect(toData('<i style="width:5%"></i><b style="top:1px">')).toBe('<i data-fs="width:5%"></i><b data-fs="top:1px">');
  });
  it('leaves text that merely reads like an attribute, escaped data, and other attributes alone', () => {
    expect(toData('<p>write style="x" in CSS</p>')).toBe('<p>write style="x" in CSS</p>');
    expect(toData('<p title="a &quot; style=&quot;x">t</p>')).toBe('<p title="a &quot; style=&quot;x">t</p>');
    expect(toData('<div data-style="x" mystyle="y">')).toBe('<div data-style="x" mystyle="y">');
  });
});

describe('the rescue applies data-fs, and the boot and lazy renders go through the conversion', () => {
  it('applies data-fs through the CSSOM and removes it', () => {
    expect(APP).toMatch(/var fs = el\.getAttribute\('data-fs'\);\s*if \(fs\) \{ el\.removeAttribute\('data-fs'\); setDecls\(el, fs\);/);
  });
  it('no longer writes a style attribute to test whether style attributes are blocked (that test was itself a violation)', () => {
    expect(APP).not.toMatch(/function inlineStylesBlocked/);
  });
  it('converts every eager page at boot and every lazily mounted page', () => {
    expect(APP).toMatch(/container\.innerHTML = _famInlineToData\(html\);/);
    expect(APP).toMatch(/tmp\.innerHTML = _famInlineToData\(html\);/);
  });
  it('index.html, the Squad simulation, System and Vision write no style attribute any more', () => {
    expect(read('public/index.html')).not.toMatch(/\bstyle="/);
    expect(read('public/system/system.js')).not.toMatch(/\bstyle="/);
    expect(read('public/familista-vision/familista-vision.js')).not.toMatch(/\bstyle="/);
    const sim = APP.slice(APP.indexOf('function _sqTcSimulation('), APP.indexOf('function _sqSimStop('));
    expect(sim).not.toMatch(/\bstyle="/);
  });
  it('holds the remaining count in the UI quality ratchet, which may only fall', () => {
    const base = JSON.parse(read('scripts/ui-quality-baseline.json')).figures;
    expect(typeof base.inlineStyleAttrs).toBe('number');
    expect(base.inlineStyleAttrs).toBeLessThan(6095);   // the count before W11 began
  });
});
