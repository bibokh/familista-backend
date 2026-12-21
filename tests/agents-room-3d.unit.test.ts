/**
 * The AI Agents Operations Room — the registry in 3D (docs/experience-upgrade/ROADMAP.md, W7)
 *
 * The room's fourth view hands the registry it already read to the owner rooms' one district engine
 * (public/infrastructure-city/city-3d.js). What Jest can prove, with the room's real source in a sandbox and the
 * engine replaced by a recorder:
 *   - every agent of the real registry is a tower and every domain a plot, and nothing else is: no road, no future plot;
 *   - a tower's height is how many tools its manifest grants, its colour the lifecycle it declares, and an agent
 *     the filters leave out stays in place, faint, rather than vanishing (nothing moves that the reader did not move);
 *   - the colours come from the room's stylesheet, through its swatches, never from a list in the script;
 *   - a picked tower opens that agent's manifest in the room's own inspector, and only an agent the registry lists;
 *   - a filter change updates the one engine in place, and leaving the room disposes it;
 *   - without WebGL the view says so and points at the map, which draws the same agents.
 * The pixels (real WebGL, picking, CSP) are proved in a browser by the run recorded in the roadmap.
 */
import fs from 'fs';
import path from 'path';
import { operationsRoomOverview } from '../src/platform/agents/operations-room.service';

const ROOT = path.resolve(__dirname, '..');
const read = (f: string) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const JS = read('public/agents-room/agents-room.js');
const CSS = read('public/agents-room/agents-room.css');
const CITY = read('public/infrastructure-city/city-3d.js');
const CODE = JS.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

/* eslint-disable @typescript-eslint/no-explicit-any */
type Mount = { opts: any; cities: any[]; selected: (string | null)[]; disposed: boolean };

/** A tiny element: enough DOM for the view to place its holder, read its swatches and find its canvas. */
function el(tag: string): any {
  const kids: any[] = [];
  const e: any = {
    tagName: tag.toUpperCase(), className: '', attrs: {} as Record<string, string>, parentNode: null, html: '',
    setAttribute(k: string, v: string) { e.attrs[k] = v; }, getAttribute(k: string) { return e.attrs[k] ?? null; },
    appendChild(c: any) { kids.push(c); c.parentNode = e; return c; },
    removeChild(c: any) { kids.splice(kids.indexOf(c), 1); c.parentNode = null; return c; },
    replaceChild(n: any, o: any) { kids[kids.indexOf(o)] = n; n.parentNode = e; o.parentNode = null; return o; },
    contains(c: any) { return c === e || kids.some((k) => k === c || (k.contains && k.contains(c))); },
    querySelector(s: string) { return s === 'canvas' ? kids.find((k) => k.tagName === 'CANVAS') || null : null; },
    set innerHTML(v: string) { e.html = v; kids.length = 0; }, get innerHTML() { return e.html; },
  };
  return e;
}

async function room(opts: { webgl?: boolean } = {}) {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const vm = require('vm');
  const listeners: Record<string, (e: unknown) => void> = {};
  const mounts: Mount[] = [];
  // The view region: its children are the slot the markup writes, then the holder that replaces it.
  const view = el('div');
  const kids: any[] = [];
  view.appendChild = (c: any) => { kids.push(c); c.parentNode = view; return c; };
  view.removeChild = (c: any) => { kids.splice(kids.indexOf(c), 1); c.parentNode = null; return c; };
  view.replaceChild = (n: any, o: any) => { kids[kids.indexOf(o)] = n; n.parentNode = view; o.parentNode = null; return o; };
  const find = (cls: string) => kids.find((k) => k.className === cls) || null;
  let viewHtml = '';
  const viewRegion: any = {
    set innerHTML(v: string) {
      viewHtml = v;
      kids.length = 0;   // the markup is replaced; a kept stage was lifted out before
      if (v.includes('class="ar3d-slot"')) { const sl = el('div'); sl.className = 'ar3d-slot'; view.appendChild(sl); }
    },
    get innerHTML() { return viewHtml; },
    querySelector: (s: string) => (s === '.ar3d-host' ? find('ar3d-host') : null),
    setAttribute() {}, scrollTop: 0,
  };
  const insp: any = { html: '', set innerHTML(v: string) { insp.html = v; }, get innerHTML() { return insp.html; },
    classList: { add() {}, remove() {}, toggle() {} }, setAttribute() {}, removeAttribute() {}, querySelector: () => null };
  const host: any = {
    set innerHTML(_v: string) { kids.length = 0; }, setAttribute() {}, contains: () => true, querySelectorAll: () => [],
    querySelector: (s: string) => (s === '#ar-view' ? viewRegion : s === '#ar-insp' ? insp : s === '.ar3d-slot' ? find('ar3d-slot') : null),
    addEventListener: (t: string, fn: (e: unknown) => void) => { listeners[t] = fn; },
  };
  const SW: Record<string, string> = {
    domain: 'rgb(245, 158, 11)', 'lc-running': 'rgb(241, 245, 249)', 'lc-lab': 'rgb(167, 139, 250)', 'lc-draft': 'rgb(71, 85, 105)',
    'lc-retired': 'rgba(255, 255, 255, 0.22)', 'lc-unknown': 'rgba(255, 255, 255, 0.22)', unknown: 'rgba(255, 255, 255, 0.22)', dim: 'rgba(255, 255, 255, 0.08)',
  };
  const reply = (d: unknown) => Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ success: true, data: d }) });
  const overview = JSON.parse(JSON.stringify(operationsRoomOverview()));
  const sandbox: any = {
    document: { getElementById: () => host, createElement: (t: string) => el(t), body: { contains: (n: any) => !!n.parentNode } },
    getComputedStyle: (n: any) => ({ color: SW[String(n.className).replace('ar3d-sw ar3d-sw--', '')] || '' }),
    fetch: (u: string) => {
      const m = /\/system\/agents(?:\/(.+))?$/.exec(String(u));
      if (m && m[1] === 'runtime') return Promise.resolve({ ok: false, status: 500, json: () => Promise.resolve({}) });
      if (m && m[1]) return reply(null);
      return reply(overview);
    },
    _famLoad3DStage: (cb: (ok: boolean) => void) => cb(opts.webgl !== false),
    _famScript: (_src: string, cb: (ok: boolean) => void) => cb(true),
    FamCity3D: {
      mount: (holder: any, o: any) => {
        if (opts.webgl === false) return null;
        const m: Mount = { opts: o, cities: [o.city], selected: [], disposed: false };
        const canvas = el('canvas'); holder.appendChild(canvas);
        mounts.push(m);
        return { element: canvas, setCity: (c: any) => m.cities.push(c), select: (id: string | null) => m.selected.push(id),
          isDisposed: () => m.disposed, dispose: () => { m.disposed = true; } };
      },
    },
    setTimeout, clearTimeout, Intl, console, Promise, Object, Array, String, Number, Date, Math, JSON, isFinite, parseFloat, encodeURIComponent, decodeURIComponent,
  };
  sandbox.window = sandbox;
  vm.runInNewContext(JS, sandbox);
  sandbox.renderFamilistaAgentsRoom(host);
  const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 30));
  await settle();
  const on = (selector: string, attrs: Record<string, string>) => ({
    closest: (s: string) => (s.split(',').map((x) => x.trim()).includes(selector) ? { getAttribute: (k: string) => attrs[k] ?? null, closest: () => null, hasAttribute: (k: string) => k in attrs } : null),
  });
  return {
    overview, mounts, insp, viewHtml: () => viewHtml, sandbox,
    open3d: async () => { listeners.click({ target: on('[data-ar-view]', { 'data-ar-view': 'ops3d' }) }); await settle(); },
    filter: async (id: string, value: string) => { listeners.change({ target: { id, value, closest: () => null } }); await settle(); },
  };
}

describe('the registry in 3D: what the room already read, on the owner rooms’ one engine', () => {
  it('draws every agent as a tower and every domain as a plot, and invents nothing: no road, no future plot', async () => {
    const r = await room();
    await r.open3d();
    expect(r.mounts).toHaveLength(1);
    const city = r.mounts[0].opts.city;
    expect(city.districts.map((d: any) => d.id)).toEqual(Object.keys(r.overview.registry.byDomain));
    const towers = city.districts.flatMap((d: any) => d.comps.map((c: any) => c.id));
    expect(towers.sort()).toEqual(r.overview.agents.map((a: any) => a.id).sort());
    expect(city.roads).toEqual([]);
    expect(city.districts.every((d: any) => d.futures.length === 0)).toBe(true);
    // Each agent stands in its own domain's plot.
    for (const a of r.overview.agents) expect(city.districts.find((d: any) => d.id === a.domain).comps.some((c: any) => c.id === a.id)).toBe(true);
  });

  it('a tower’s height is how many tools its manifest grants, its colour the declared lifecycle', async () => {
    const r = await room();
    await r.open3d();
    const comps = r.mounts[0].opts.city.districts.flatMap((d: any) => d.comps);
    for (const a of r.overview.agents) {
      const c = comps.find((x: any) => x.id === a.id);
      expect(`${a.id} ${c.h} ${c.kind}`).toBe(`${a.id} ${3 + a.tools * 2} lc-${String(a.lifecycle).toLowerCase()}`);
    }
    // The registry grants different numbers of tools, so height says something (every agent declares one ceiling today).
    expect(new Set(comps.map((c: any) => c.h)).size).toBeGreaterThan(1);
    expect(new Set(r.overview.agents.map((a: any) => a.autonomyCeiling)).size).toBe(1);
  });

  it('a summary without a tool count stands as the plinth alone, never as a guess', () => {
    expect(CODE).toContain("var n = typeof a.tools === 'number' ? a.tools : Array.isArray(a.tools) ? a.tools.length : 0; return 3 + Math.min(12, Math.max(0, n)) * 2;");
  });

  it('takes its colours from the stylesheet’s swatches, a translucent one laid over the stage', async () => {
    const r = await room();
    await r.open3d();
    const p = r.mounts[0].opts.palette;
    expect(p['lc-lab']).toEqual([167, 139, 250]);
    expect(p.domain).toEqual([245, 158, 11]);
    // rgba(255,255,255,0.22) over the stage's own background (5, 8, 18).
    expect(p['lc-retired']).toEqual([60, 62, 70]);
    // The script holds no colour of its own for any of them.
    const block = CODE.slice(CODE.indexOf('var AR3D = {'), CODE.indexOf('// ── the catalogue'));
    expect(block).not.toMatch(/#[0-9a-f]{3,8}\b/i);
    expect(block).not.toContain('KIND_RGB');
  });

  it('declares each swatch with a token, and never paints a lifecycle with a result colour', () => {
    const sw = CSS.split('\n').filter((l) => l.includes('.ar3d-sw--'));
    expect(sw.length).toBeGreaterThanOrEqual(6);
    for (const l of sw) expect(l).toMatch(/color: var\(--fam-[a-z0-9-]+\);/);
    expect(sw.join('\n')).not.toMatch(/status-(success|critical)/);
  });

  it('an agent the filters leave out stays in place, faint; the one engine is updated, not rebuilt', async () => {
    const r = await room();
    await r.open3d();
    const lab = r.overview.agents.find((a: any) => a.lifecycle === 'LAB') || r.overview.agents[0];
    await r.filter('ar-lifecycle', lab.lifecycle);
    expect(r.mounts).toHaveLength(1);
    const m = r.mounts[0];
    expect(m.cities.length).toBeGreaterThan(1);
    const last = m.cities[m.cities.length - 1].districts.flatMap((d: any) => d.comps);
    expect(last).toHaveLength(r.overview.agents.length);
    for (const a of r.overview.agents) {
      const c = last.find((x: any) => x.id === a.id);
      expect(`${a.id} ${c.kind}`).toBe(`${a.id} ${a.lifecycle === lab.lifecycle ? 'lc-' + a.lifecycle.toLowerCase() : 'dim'}`);
    }
  });

  it('a picked tower opens that agent’s manifest in the room’s inspector; an id the registry does not list opens nothing', async () => {
    const r = await room();
    await r.open3d();
    const pick = r.mounts[0].opts.onPick;
    pick('platform.not-in-the-registry');
    expect(r.insp.html).toBe('');
    const a = r.overview.agents[0];
    pick(a.id);
    expect(r.insp.html).toContain(a.id);
    expect(r.mounts[0].selected).toContain(a.id);
  });

  it('is labelled and sourced in the room’s language, and leaving the room disposes the engine', async () => {
    const r = await room();
    await r.open3d();
    const o = r.mounts[0].opts;
    expect(o.label).toContain('select a tower to open its manifest');
    expect(o.provenance).toBe('From the registry the server reads; nothing here is live activity');
    expect(r.viewHtml()).toContain('Height: how many tools each manifest grants.');
    r.sandbox.teardownFamilistaAgentsRoom();
    expect(r.mounts[0].disposed).toBe(true);
  });

  it('without WebGL it says so and points at the map, which draws the same agents', async () => {
    const r = await room({ webgl: false });
    await r.open3d();
    expect(r.mounts).toHaveLength(0);
    expect(JS).toContain("'3D is not available on this device; the registry map shows the same agents.'");
  });
});

describe('one district engine for the owner rooms', () => {
  it('takes a room’s own label and palette, and keeps Infrastructure City’s defaults when given none', () => {
    expect(CITY).toContain("canvas.setAttribute('aria-label', opts.label || '3D city of the platform’s registered components.");
    expect(CITY).toContain('if (opts.palette) Object.keys(opts.palette).forEach(');
    // Every colour the engine paints comes from this mount's palette.
    const mount = CITY.slice(CITY.indexOf('function mount('), CITY.indexOf('var api = {'))
      .replace('var P = {}; Object.keys(KIND_RGB).forEach(function (k) { P[k] = KIND_RGB[k]; });', '');
    expect(mount).not.toContain('KIND_RGB');
    // A room may give a tower its own height; Infrastructure City keeps its link rank.
    expect(CITY).toContain('var h = isFinite(c.h) && c.h > 0 ? c.h : towerHeight(c.rank), box');
  });

  it('the room loads the same engine file, never a copy', () => {
    expect(JS).toContain("script('/infrastructure-city/city-3d.js'");
    expect(fs.readdirSync(path.join(ROOT, 'public/agents-room')).filter((f) => /3d/i.test(f))).toEqual([]);
  });

  it('reaches the 3D view by keyboard, in the tab order', () => {
    expect(JS).toContain("var order = ['map', 'ops3d', 'catalogue', 'workflows', 'office'];");
    expect(JS).toContain("tab('ops3d', 'Registry in 3D')");
  });
});

describe('the district engine frames the whole city on any stage', () => {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const city = require('../public/infrastructure-city/city-3d.js');
  it('frames the whole city: from the long side when wide, turned so the long side runs into a portrait stage', () => {
    const L = city.layout({ districts: Array.from({ length: 16 }, (_, i) => ({ id: 'd' + i, comps: [{ id: 'c' + i }] })) });
    expect(L.w).toBeGreaterThan(L.d);
    const t = Math.tan(0.4);
    const fits = (f: { alpha: number; radius: number }, aspect: number) => {
      const across = L.w * Math.abs(Math.sin(f.alpha)) + L.d * Math.abs(Math.cos(f.alpha));
      const along = (L.w * Math.abs(Math.cos(f.alpha)) + L.d * Math.abs(Math.sin(f.alpha))) * Math.cos(0.95);
      // Half of what is visible across and along the stage at that distance holds half the city, with room to spare.
      return f.radius * t * aspect >= across / 2 * 1.2 && f.radius * t >= along / 2 * 1.2;
    };
    const wide = city.frame(L, 16 / 9), phone = city.frame(L, 348 / 500);
    expect(fits(wide, 16 / 9)).toBe(true);
    expect(fits(phone, 348 / 500)).toBe(true);
    // On the phone the long side runs into the screen: what lies across is the short side, mostly.
    expect(Math.abs(Math.cos(phone.alpha))).toBeGreaterThan(0.95);
    expect(Math.abs(Math.sin(wide.alpha))).toBeGreaterThan(0.85);
    // A stage not yet laid out (0 × 0) frames as square, never as infinity.
    expect(Number.isFinite(city.frame(L, NaN).radius)).toBe(true);
  });
});
