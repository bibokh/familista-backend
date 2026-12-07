/**
 * The Data Vault's registered sources in 3D (docs/experience-upgrade/ROADMAP.md, W7).
 *
 * The claim is narrow and checkable: the stage draws the sources the registry declares and the counts the database
 * returned, on the owner rooms' one district engine, and nothing else. No road (the registry declares no relationship
 * between sources), no future plot, no estimate, a measured zero drawn as the plinth alone. The behaviour in a real
 * browser (mount, pick, repaint, fallback) is proven by the room's screenshots and recording; this pins the contract.
 */
import fs from 'fs';
import path from 'path';
import vm from 'vm';

const ROOT = path.join(__dirname, '..');
const read = (p: string) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const JS = read('public/data-vault/data-vault.js');
const CSS = read('public/data-vault/data-vault.css');
const en = JSON.parse(read('public/data-vault/i18n/en.json'));

function hooks() {
  const sandbox: any = { document: {}, console, Intl, Date, Math, JSON, Object, Array, String, Number, Promise, isFinite, parseFloat };
  sandbox.window = sandbox;
  vm.runInNewContext(JS, sandbox);
  return sandbox.__DV_TEST__;
}

const SOURCES = [
  { source: 'clubs', name: 'Clubs', category: 'core', total: 1204, today: 3 },
  { source: 'players', name: 'Players', category: 'core', total: 40, today: 0 },
  { source: 'training', name: 'Training', category: 'operations', total: 0, today: 0 },
  { source: 'system', name: 'System', category: 'platform', total: 9, today: 9 },
  { source: 'legacy', name: 'Legacy', category: null, total: 0, today: 0 },
];

describe('the sources in 3D: the registry and the database’s counts, on the owner rooms’ one engine', () => {
  const t = hooks();

  it('draws one tower per registered source, one plot per registry category, and invents nothing', () => {
    const city = t.src3dData(SOURCES);
    expect(city.roads).toEqual([]);
    expect(city.districts.map((d: any) => d.id)).toEqual(['cat:core', 'cat:operations', 'cat:platform', 'cat:-']);
    expect(city.districts.every((d: any) => d.futures.length === 0 && d.kind === 'category')).toBe(true);
    const towers = city.districts.flatMap((d: any) => d.comps.map((c: any) => c.id));
    expect(towers.sort()).toEqual(SOURCES.map((s) => s.source).sort());
    // each source stands on its own category's plot
    for (const s of SOURCES) expect(city.districts.find((d: any) => d.id === 'cat:' + (s.category || '-')).comps.some((c: any) => c.id === s.source)).toBe(true);
  });

  it('colours a tower by what the database recorded: today, only before today, or never', () => {
    const comps = t.src3dData(SOURCES).districts.flatMap((d: any) => d.comps);
    const kind = (id: string) => comps.find((c: any) => c.id === id).kind;
    expect([kind('clubs'), kind('system'), kind('players'), kind('training'), kind('legacy')]).toEqual(['today', 'today', 'recorded', 'none', 'none']);
  });

  it('a tower’s height is the recorded row count on a log scale: a measured zero is the plinth alone, and more is taller', () => {
    expect(t.src3dHeight(0)).toBe(3);
    expect(t.src3dHeight(null)).toBe(3);
    expect(t.src3dHeight(-5)).toBe(3);
    expect(t.src3dHeight(9)).toBeCloseTo(8, 6);
    expect(t.src3dHeight(99)).toBeCloseTo(13, 6);
    expect(t.src3dHeight(1204)).toBeGreaterThan(t.src3dHeight(40));
    expect(t.src3dHeight(1e15)).toBe(3 + 9 * 5);   // capped, so one source cannot leave the stage
  });

  it('mounts the shared district engine, never a second one, and offers the cards when there is no WebGL', () => {
    const place = JS.slice(JS.indexOf('function src3dPlace'), JS.indexOf('function src3dPick('));
    expect(place).toContain("script('/infrastructure-city/city-3d.js'");
    expect(place).toContain('window.FamCity3D.mount(holder');
    expect(place).toContain("T('3D is not available on this device; the cards show the same sources.')");
    expect(JS).not.toMatch(/new BABYLON|B\.Engine\(/);
  });

  it('a pick repaints the one region that changed, ignores an id the registry does not hold, and leaving disposes the stage', () => {
    const pick = JS.slice(JS.indexOf('function src3dPick('), JS.indexOf('// ── STORAGE'));
    expect(pick).toContain("host.querySelector('.dv3d-pick')");
    expect(pick).toContain('if (!list.some(function (x) { return x.source === id; })) return;');
    expect(pick).not.toMatch(/repaintBody|paint\(host\)/);
    expect(JS).toContain('window.teardownFamilistaDataVault = function () { stopPlayback(); src3dDispose(); };');
    // a repaint lifts the running stage out and puts it back, so the canvas is not rebuilt on every repaint
    const repaint = JS.slice(JS.indexOf('function repaintBody'), JS.indexOf('// ── loading'));
    expect(repaint).toContain("var keep3d = body.querySelector('.dv3d-host');");
    expect(repaint).toContain('src3dPlace(host, keep3d);');
  });

  it('paints from this stylesheet’s own tokens: every kind has a swatch, none uses the Design Core namespace', () => {
    for (const k of ['category', 'today', 'recorded', 'none']) expect(CSS).toMatch(new RegExp('\\.dv3d-sw--' + k + ' \\{ color: var\\(--dv-[a-z0-9-]+\\); \\}'));
    expect(CSS).not.toMatch(/--fam-/);
    expect(CSS).toMatch(/@media \(pointer: coarse\) \{\s*\.dv-srcview \.dv-preset \{ min-width: 44px; min-height: 44px; \}/);
    expect(CSS).toMatch(/\.dv3d-host \.icx3d-canvas \{[^}]*touch-action: none;/);
  });

  it('translates the category names it draws, and the view switch says which view is on', () => {
    const labels = (JS.match(/var CATEGORY_LABEL = \{[^}]*\}/) || [''])[0];
    for (const m of labels.matchAll(/: '([^']+)'/g)) expect(en[m[1]]).toBe(m[1]);
    expect(en['Uncategorised']).toBe('Uncategorised');
    expect(JS).toContain("' aria-pressed=\"' + (DV.sourceView === v[0]) + '\">'");
  });

  it('writes no inline style the policy would block: the distribution bars carry data-fs', () => {
    expect(JS).not.toMatch(/<span style="width:/);
    expect(JS).toContain('<span data-fs="width:\' + pct + \'%"></span>');
  });
});
