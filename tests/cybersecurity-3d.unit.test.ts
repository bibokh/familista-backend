/**
 * The Cybersecurity Command Center's security map in 3D (docs/experience-upgrade/ROADMAP.md, W7).
 *
 * The stage draws the groups and areas the 2D map draws, from the same composed evidence, on the owner rooms' one
 * district engine: height is the number of trust boundaries an area answers for, colour its protection state, and a
 * locked domain leaves the areas it does not protect in place, faint. No road, no future plot, no live figure, and a
 * state the evidence does not prove is never painted as protected. The browser behaviour (mount, pick opens the
 * inspector, the lens dims, Escape returns to the stage) is proven by screenshots and a recording; this pins the contract.
 */
import fs from 'fs';
import path from 'path';
import vm from 'vm';

const ROOT = path.join(__dirname, '..');
const read = (p: string) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const JS = read('public/cybersecurity/cybersecurity.js');
const CSS = read('public/cybersecurity/cybersecurity.css');
const en = JSON.parse(read('public/cybersecurity/i18n/en.json'));

function hooks() {
  const sandbox: any = { document: { getElementById: () => null }, console, Intl, Date, Math, JSON, Object, Array, String, Number, Promise, isFinite, parseFloat };
  sandbox.window = sandbox;
  vm.runInNewContext(JS, sandbox);
  return sandbox.__familistaCybersecurity3d;
}

const DATA = {
  groups: [{ id: 'PLATFORM', title: 'Platform' }, { id: 'DATA', title: 'Data' }, { id: 'EMPTY', title: 'Empty' }],
  areas: [
    { id: 'clubs', title: 'Clubs', group: 'PLATFORM', state: 'PARTIAL', rows: [1, 2, 3, 4, 5] },
    { id: 'secrets', title: 'Secrets', group: 'PLATFORM', state: 'PROTECTED', rows: [9] },
    { id: 'rls', title: 'Postgres RLS', group: 'DATA', state: 'OBSERVING', rows: [3, 4] },
    { id: 'vault', title: 'Data Vault', group: 'DATA', state: 'AT_RISK', rows: [] },
    { id: 'odd', title: 'Odd', group: 'DATA', state: 'SOMETHING_NEW', rows: [7] },
  ],
  domains: [{ id: 'tenant', title: 'Tenant isolation', areas: ['clubs', 'rls'] }],
};

describe('the security map in 3D: the composed evidence, on the owner rooms’ one engine', () => {
  const t = hooks();

  it('draws one tower per area the map draws, one plot per group that has areas, and invents nothing', () => {
    const city = t.data(DATA);
    expect(city.roads).toEqual([]);
    expect(city.districts.map((d: any) => d.id)).toEqual(['group:PLATFORM', 'group:DATA']);
    expect(city.districts.every((d: any) => d.futures.length === 0 && d.kind === 'group')).toBe(true);
    expect(city.districts.flatMap((d: any) => d.comps.map((c: any) => c.id)).sort()).toEqual(DATA.areas.map((a) => a.id).sort());
  });

  it('colours a tower by its protection state, and a state the evidence does not prove is never protected', () => {
    const comps = t.data(DATA).districts.flatMap((d: any) => d.comps);
    const kind = (id: string) => comps.find((c: any) => c.id === id).kind;
    expect(['clubs', 'secrets', 'rls', 'vault', 'odd'].map(kind)).toEqual(['warn', 'ok', 'obs', 'crit', 'unknown']);
  });

  it('a tower’s height is the trust boundaries the area answers for: none is the plinth alone', () => {
    expect(t.height({ rows: [] })).toBe(3);
    expect(t.height({})).toBe(3);
    expect(t.height({ rows: [1, 2] })).toBe(8);
    expect(t.height({ rows: new Array(40).fill(1) })).toBe(3 + 12 * 2.5);
  });

  it('a locked domain leaves the areas it does not protect in place, faint', () => {
    const comps = t.data(DATA, 'tenant').districts.flatMap((d: any) => d.comps);
    expect(comps.map((c: any) => c.id + ':' + c.kind).sort()).toEqual(['clubs:warn', 'odd:dim', 'rls:obs', 'secrets:dim', 'vault:dim']);
  });

  it('mounts the shared district engine, never a second one, a pick opens the existing inspector, and leaving disposes', () => {
    const place = JS.slice(JS.indexOf('function cs3dPlace'), JS.indexOf('function cs3dSync'));
    expect(place).toContain("script('/infrastructure-city/city-3d.js'");
    expect(place).toContain('window.FamCity3D.mount(holder');
    expect(place).toContain('onPick: function (id) { if (areaOf(id)) openInspector(host, id, null); }');
    expect(place).toContain("T('3D is not available on this device; the map shows the same areas.')");
    expect(JS).not.toMatch(/new BABYLON|B\.Engine\(/);
    expect(JS).toMatch(/window\.teardownFamilistaCybersecurity = function \(\) \{[^}]*cs3dDispose\(\);/);
    const repaint = JS.slice(JS.indexOf('function repaintBody'), JS.indexOf('function afterPaint'));
    expect(repaint).toContain("var keep3d = body.querySelector('.cs3d-host');");
    expect(repaint).toContain('cs3dPlace(host, keep3d);');
  });

  it('the lens updates the one stage without repainting, and only when the locked domain changed', () => {
    const sync = JS.slice(JS.indexOf('function cs3dSync'), JS.indexOf('function domainsHtml'));
    expect(sync).toContain('if (!CS3D.api || CS3D.api.isDisposed() || CS3D.lens === CS.lens) return;');
    expect(sync).not.toMatch(/innerHTML|outerHTML|repaintBody/);
    expect(JS).toMatch(/function applyFocus\(host\) \{\n\s+cs3dSync\(host\);/);
  });

  it('paints from this stylesheet’s own tokens, with touch targets and no motion under reduced motion', () => {
    for (const k of ['group', 'ok', 'warn', 'crit', 'obs', 'unknown', 'dim']) expect(CSS).toMatch(new RegExp('\\.cs3d-sw--' + k + ' \\{ color: var\\(--cs-[a-z0-9-]+\\); \\}'));
    expect(CSS).not.toMatch(/--fam-/);
    expect(CSS).toMatch(/@media \(pointer: coarse\) \{\s*\.cs-mapview-b \{ min-width: 44px; min-height: 44px; \}\s*\.cs3d-doms \.cs-mdom \{ min-height: 44px; \}/);
    expect(CSS).toContain('.cs-mdom, .cs-area, .cs-district, .cs-mapview-b { transition: none; }');
  });

  it('every string it adds is in the room’s catalogue, and the switch says which view is on', () => {
    for (const k of ['How the map is drawn', 'Map', 'In 3D', 'What a tower’s colour means', '3D is not available on this device; the map shows the same areas.']) expect(en[k]).toBe(k);
    expect(JS).toContain("' aria-pressed=\"' + (CS.mapView === v[0]) + '\">'");
  });
});
