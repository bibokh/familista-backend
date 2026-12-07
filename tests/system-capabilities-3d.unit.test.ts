/**
 * SYSTEM's capability registry in 3D (docs/experience-upgrade/ROADMAP.md, W7).
 *
 * The stage draws the capabilities the server's registry declares (GET /system/capabilities) on the owner rooms' one
 * district engine: a group of the rail is a plot, a capability a tower; colour is whether it is live, height the risk
 * the registry declares. Nothing measured, nothing invented, no road. Off until the owner asks, and torn down when the
 * owner leaves SYSTEM. The browser behaviour is proven by screenshots and a recording; this pins the contract.
 */
import fs from 'fs';
import path from 'path';
import vm from 'vm';

const ROOT = path.join(__dirname, '..');
const read = (p: string) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const JS = read('public/system/system.js');
const CSS = read('public/system/system.css');
const APP = read('public/app.js');
const en = JSON.parse(read('public/system/i18n/en.json'));

function hooks() {
  const sandbox: any = { document: { getElementById: () => null, documentElement: { setAttribute() {} } }, console, Intl, Date, Math, JSON, Object, Array, String, Number, Promise, isFinite, parseFloat, localStorage: { getItem: () => null, setItem() {} } };
  sandbox.window = sandbox;
  vm.runInNewContext(JS, sandbox);
  return sandbox.__familistaSystem3d;
}

const CAPS = [
  { key: 'club.inspect', module: 'clubs', label: 'Inspect club', status: 'LIVE', risk: 'SAFE' },
  { key: 'club.create', module: 'clubs', label: 'Create club', status: 'LIVE', risk: 'CRITICAL' },
  { key: 'club.suspend', module: 'clubs', label: 'Suspend club', status: 'NOT_AVAILABLE', risk: 'PROTECTED' },
  { key: 'ai.models', module: 'models', label: 'Model registry', status: 'PARTIAL', risk: 'SAFE' },
  { key: 'email.status', module: 'settings', label: 'Email', status: 'LIVE', risk: 'SAFE' },
  { key: 'odd.thing', module: 'not-a-module', label: 'Odd', status: 'LIVE', risk: 'UNHEARD_OF' },
];

describe('the capability registry in 3D: what the registry declares, on the owner rooms’ one engine', () => {
  const t = hooks();

  it('draws one tower per registered capability, on the plot of its module’s rail group, and invents nothing', () => {
    const city = t.data(CAPS);
    expect(city.roads).toEqual([]);
    expect(city.districts.map((d: any) => d.id)).toEqual(['group:SYSTEM', 'group:INTELLIGENCE', 'group:OPERATIONS', 'group:OTHER']);
    expect(city.districts.every((d: any) => d.futures.length === 0 && d.kind === 'group')).toBe(true);
    expect(city.districts.flatMap((d: any) => d.comps.map((c: any) => c.id)).sort()).toEqual(CAPS.map((c) => c.key).sort());
  });

  it('colours a tower by availability and raises it by the declared risk; an unnamed tier is the plinth alone', () => {
    const comps = t.data(CAPS).districts.flatMap((d: any) => d.comps);
    const c = (id: string) => comps.find((x: any) => x.id === id);
    expect(['club.inspect', 'ai.models', 'club.suspend'].map((id) => c(id).kind)).toEqual(['live', 'partial', 'none']);
    expect(['club.inspect', 'club.create', 'club.suspend', 'odd.thing'].map((id) => c(id).h)).toEqual([7, 15, 19, 3]);
  });

  it('runs no canvas until the owner asks, keeps the stage across paints, and tears it down on leaving SYSTEM', () => {
    expect(JS).toContain('cap3d: false,');
    const place = JS.slice(JS.indexOf('function cap3dPlace'), JS.indexOf('function cap3dPick('));
    expect(place).toContain("if (!slot || SY.module !== 'overview' || !SY.cap3d || !list.length) { cap3dDispose(); return; }");
    expect(place).toContain("script('/infrastructure-city/city-3d.js'");
    expect(place).toContain('window.FamCity3D.mount(holder');
    expect(JS).not.toMatch(/new BABYLON|B\.Engine\(/);
    const paint = JS.slice(JS.indexOf('function paint(host)'), JS.indexOf('function go(host, module)'));
    expect(paint).toContain("var keep3d = host.querySelector('.sy-3d-host');");
    expect(paint).toContain('cap3dPlace(host, keep3d);');
    expect(JS).toContain('window.teardownFamilistaSystem = function () { cap3dDispose(); };');
    expect(APP).toMatch(/if \(_wasSystem && page !== 'system' && typeof window\.teardownFamilistaSystem === 'function'\) \{\s*window\.teardownFamilistaSystem\(\);/);
  });

  it('a pick repaints the one card that changed and ignores an id the registry does not hold', () => {
    const pick = JS.slice(JS.indexOf('function cap3dPick('), JS.indexOf('function cardHtml'));
    expect(pick).toContain('if (!list.some(function (x) { return x.key === id; })) return;');
    expect(pick).toContain("host.querySelector('.sy-3d-pick')");
    expect(pick).not.toMatch(/paint\(host\)/);
  });

  it('paints from this stylesheet’s own tokens and says every word in the room’s catalogue', () => {
    for (const k of ['group', 'live', 'partial', 'none']) expect(CSS).toMatch(new RegExp('\\.sy-3d-sw--' + k + ' \\{ color: var\\(--sy-[a-z0-9-]+\\); \\}'));
    expect(CSS).not.toMatch(/--fam-/);
    for (const k of ['Capability registry', 'Show in 3D', 'Hide the 3D view', 'Open this module', 'PARTIAL', 'SAFE', 'SENSITIVE', 'CRITICAL', 'PROTECTED',
      'Height: the risk the registry declares, from safe to protected. Colour: whether the capability is live. Each plot is a group of the rail.']) expect(en[k]).toBe(k);
  });
});
