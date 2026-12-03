// W14 — controls that work under the production CSP (docs/experience-upgrade/ROADMAP.md).
//
// Production's policy (script-src 'self') refuses inline event handlers, so every onclick="…" the app wrote did
// nothing. Markup now names a function with data-call; one delegated listener calls it — only if it is on an explicit
// allowlist — with arguments parsed, never evaluated.

import fs from 'fs';
import path from 'path';
import vm from 'vm';

const ROOT = path.join(__dirname, '..');
const APP = fs.readFileSync(path.join(ROOT, 'public/app.js'), 'utf8');
const fnSource = (name: string) => { const i = APP.indexOf('function ' + name + '('); return APP.slice(i, APP.indexOf('\n}\n', i) + 2); };
const ctx = vm.createContext({});
vm.runInContext(fnSource('_famCallArgs'), ctx);
const parse = (text: string, el: object = { value: 'V', checked: true }, ev: object = { type: 'click' }) =>
  vm.runInContext('(function (t, e, v) { return _famCallArgs(t, e, v); })', ctx)(text, el, ev);

describe('arguments are parsed, never evaluated', () => {
  it('reads strings, numbers, booleans, null and the element and event tokens', () => {
    const el = { value: 'V', checked: true }, ev = { type: 'click' };
    expect(parse('', el, ev)).toEqual([]);
    expect(parse("'abc', -10, 2.5, true, false, null", el, ev)).toEqual(['abc', -10, 2.5, true, false, null]);
    expect(parse("this.value, this.checked", el, ev)).toEqual(['V', true]);
    const r = parse('this, event', el, ev); expect(r[0]).toBe(el); expect(r[1]).toBe(ev);
    expect(parse("'it\\'s'", el, ev)).toEqual(["it's"]);
  });
  it('refuses anything that is not a literal or a known token, so nothing is called', () => {
    for (const bad of ['alert(1)', "fetch('/x')", 'window', 'this.parentNode', 'State.x', "'open", '1;2', 'this.value.length', '`t`']) {
      expect(parse(bad)).toBeNull();
    }
  });
});

describe('the dispatcher calls only what is allowlisted', () => {
  it('checks the allowlist with hasOwnProperty, the event type and an optional key', () => {
    expect(APP).toMatch(/if \(!Object\.prototype\.hasOwnProperty\.call\(_FAM_CALLS, name\)\) return;/);
    expect(APP).toMatch(/if \(\(t\.getAttribute\('data-call-on'\) \|\| 'click'\) !== ev\.type\) return;/);
    expect(APP).toMatch(/var key = t\.getAttribute\('data-call-key'\); if \(key && ev\.key !== key\) return;/);
    expect(APP).toMatch(/document\.addEventListener\('error', _famCallDispatch, true\);/);
  });
  it('allowlists every function the markup names, and each is defined', () => {
    const block = APP.slice(APP.indexOf('var _FAM_CALLS = {'), APP.indexOf('};', APP.indexOf('var _FAM_CALLS = {')));
    const allowed = new Set([...block.matchAll(/([A-Za-z_$][\w$]*): 1/g)].map((m) => m[1]));
    const named = new Set([...APP.matchAll(/data-call="([A-Za-z_$][\w$]*)"/g)].map((m) => m[1]));
    named.add('_famPerfPickA'); named.add('_famPerfPickB');   // passed to selectRow by name
    for (const n of named) expect([n, allowed.has(n)]).toEqual([n, true]);
    for (const n of allowed) expect([n, new RegExp('function ' + n.replace(/\$/g, '\\$') + '\\(').test(APP)]).toEqual([n, true]);
  });
});

describe('no inline handler is left for the policy to refuse', () => {
  it('app.js and index.html write none, and the ratchet holds it at 0', () => {
    const re = /\bon(click|dblclick|input|change|submit|keydown|keyup|keypress|focus|blur|mouseover|mouseout|mouseenter|mouseleave|load|error)="/;
    expect(APP).not.toMatch(re);
    expect(fs.readFileSync(path.join(ROOT, 'public/index.html'), 'utf8')).not.toMatch(re);
    expect(JSON.parse(fs.readFileSync(path.join(ROOT, 'scripts/ui-quality-baseline.json'), 'utf8')).figures.inlineHandlers).toBe(0);
  });
});
