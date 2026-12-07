/**
 * Familista Architecture View — the room (public/architecture-view/), Phase 1 of docs/ARCHITECTURE_VIEW_PROPOSAL.md.
 *
 * tests/architecture-view.unit.test.ts pins the projection and its owner-only API. This file pins what the owner sees:
 * the 3D renderer's pure parts run on the real projection (every part placed, the stack in band order, the flows the
 * scene draws summed from the graph's own relationships, the camera framing), the room's catalogues, its stylesheet
 * and script rules, and how the shell loads it. The browser behaviour (the stage, selection, camera, outline, panels,
 * RTL, CSP) is proven by the browser proofs that list this route.
 */
import fs from 'fs';
import path from 'path';
import { composeTwin } from '../src/platform/neural-twin/compose';
import { BANDS, projectArchitecture, type ArchitectureView } from '../src/platform/architecture/view';

const ROOT = path.join(__dirname, '..');
const read = (p: string) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const json = (p: string) => JSON.parse(read(p));
const V: ArchitectureView = projectArchitecture(composeTwin(ROOT));
// eslint-disable-next-line @typescript-eslint/no-var-requires
const R3D = require('../public/architecture-view/architecture-3d.js');
const JS = read('public/architecture-view/architecture-view.js');
const JS3D = read('public/architecture-view/architecture-3d.js');
const CSS = read('public/architecture-view/architecture-view.css');
const APP = read('public/app.js');

describe('1. the 3D renderer, on the real projection', () => {
  const L = R3D.layout(V);

  it('places every part on its system\'s plate and every system on its band\'s layer, the same way every time', () => {
    expect(JSON.stringify(R3D.layout(V))).toBe(JSON.stringify(L));
    const systems = V.nodes.filter((n) => n.kind === 'system'), parts = V.nodes.filter((n) => n.kind !== 'system');
    expect(Object.keys(L.plates).sort()).toEqual(systems.map((n) => n.id).sort());
    expect(Object.keys(L.parts).sort()).toEqual(parts.map((n) => n.id).sort());
    for (const s of systems) expect([s.id, L.plates[s.id].band]).toEqual([s.id, s.band]);
    for (const p of parts) expect([p.id, L.parts[p.id].y]).toEqual([p.id, L.plates[L.sysOf[p.id]].y]);
    // no two parts stand in the same place
    const at = new Set(parts.map((p) => [L.parts[p.id].x.toFixed(3), L.parts[p.id].y, L.parts[p.id].z.toFixed(3)].join()));
    expect(at.size).toBe(parts.length);
  });

  it('stacks the six layers in band order, Experience on top, evenly', () => {
    expect(R3D.BANDS).toEqual([...BANDS]);
    expect(L.layers.map((l: { id: string }) => l.id)).toEqual([...BANDS]);
    const ys = L.layers.map((l: { y: number }) => l.y);
    for (let i = 1; i < ys.length; i += 1) expect(ys[i - 1] - ys[i]).toBe(ys[0] - ys[1]);
    expect(ys[ys.length - 1]).toBe(0);
  });

  it('draws between systems only the graph\'s own flows, summed, never a boundary membership or a self-loop', () => {
    const flows = R3D.systemFlows(V, L.sysOf) as Array<{ from: string; to: string; via: number }>;
    expect(flows.length).toBeGreaterThan(0);
    expect(flows.every((f) => f.from !== f.to)).toBe(true);
    const want = new Map<string, number>();
    for (const e of V.edges) {
      if (e.kind === 'IN_BOUNDARY') continue;
      const a = L.sysOf[e.from], b = L.sysOf[e.to];
      if (a === b) continue;
      want.set(a + '>' + b, (want.get(a + '>' + b) || 0) + e.via);
    }
    expect(new Map(flows.map((f) => [f.from + '>' + f.to, f.via]))).toEqual(want);
    // negative control: an edge between two parts of one system adds no flow
    const db = V.nodes.filter((n) => L.sysOf[n.id] === 'system:database' && n.kind !== 'system');
    const extra = { ...V, edges: [...V.edges, { from: db[0].id, to: db[1].id, kind: 'DATA', weight: 1, via: 99, evidence: [] }] };
    expect(R3D.systemFlows(extra, L.sysOf)).toEqual(flows);
  });

  it('frames the whole stack from a finite camera, straight on for a phone', () => {
    const wide = R3D.frame(L, 16 / 9), tall = R3D.frame(L, 390 / 520), odd = R3D.frame(L, NaN);
    for (const f of [wide, tall, odd]) for (const v of [f.alpha, f.beta, f.radius]) expect(Number.isFinite(v)).toBe(true);
    expect(tall.alpha).toBeCloseTo(-Math.PI / 2);
    expect(tall.radius).toBeGreaterThanOrEqual(wide.radius);
  });

  it('aims the camera in place, so a framing or a focus keeps its angles (the target setter would re-derive them)', () => {
    expect(JS3D).not.toMatch(/cam\.target\s*=(?!=)/);
    expect(JS3D).not.toMatch(/CreateAndStartAnimation\([^)]*'target'/);
    expect(JS3D).toContain('function aim(v) { cam.target.copyFrom(v); }');
    // a part's mesh stands at its absolute position: its centre is that position, not the layer's height added again
    expect(JS3D).toContain('if (meshOf[id]) return meshOf[id].position.clone();');
  });

  it('keeps the shared rendering standards: render on demand, context loss, dispose, reduced motion, null without WebGL', () => {
    expect(JS3D).toMatch(/FamTactical3D && root\.FamTactical3D\.standards/);
    expect(JS3D).toMatch(/if \(!\(dirty \|\| inertial\(\) \|\| now < activeUntil\)\) return;/);
    expect(JS3D).toMatch(/onContextLostObservable/);
    expect(JS3D).toMatch(/function dispose\(\) \{\s*if \(disposed\) return;/);
    expect(JS3D).toMatch(/prefers-reduced-motion: reduce/);
    expect(JS3D).toMatch(/getContext\('webgl2'\) \|\| probe\.getContext\('webgl'\)\)\) return null;/);
  });
});

describe('2. the room speaks every official language from its own catalogue', () => {
  const LANGS = ['en', 'de', 'es', 'fr', 'ar'];
  const cat = (l: string) => json('public/architecture-view/i18n/' + l + '.json') as Record<string, string>;
  const asked = () => {
    const keys = new Set<string>(), lit = "'((?:[^'\\\\]|\\\\.)*)'";
    for (const m of JS.matchAll(new RegExp('\\b(?:T|tf)\\(' + lit, 'g'))) keys.add(m[1]);
    for (const name of ['KIND', 'KIND_PLURAL', 'MATURITY', 'MATURITY_SAYS', 'EVIDENCE', 'EVIDENCE_SAYS', 'EDGE', 'ROOMS', 'BAND_LABEL']) {
      const b = JS.slice(JS.indexOf('var ' + name + ' = {'));
      for (const m of b.slice(0, b.indexOf('};')).matchAll(new RegExp(':\\s*' + lit, 'g'))) keys.add(m[1]);
    }
    for (const m of JS.matchAll(new RegExp("camBtn\\('\\w+', " + lit + '\\)', 'g'))) keys.add(m[1]);
    for (const m of JS.matchAll(new RegExp("\\[\\s*'(?:3d|outline|IMPLEMENTED|PARTIAL|PLANNED|UNVERIFIED)', " + lit + '\\]', 'g'))) keys.add(m[1]);
    const navAt = APP.indexOf('var OWNER_NAV = [');
    for (const m of APP.slice(navAt, APP.indexOf('];', navAt)).matchAll(/label: '([^']+)'/g)) keys.add(m[1]);
    keys.delete('');
    return new Set([...keys].map((k) => k.replace(/\\'/g, "'")));
  };

  it('has one catalogue per language with the same keys, English as itself, and every %d kept', () => {
    const en = cat('en');
    for (const l of LANGS) {
      const c = cat(l);
      expect([l, Object.keys(c).sort()]).toEqual([l, Object.keys(en).sort()]);
      for (const k of Object.keys(en)) {
        if (l === 'en') expect(c[k]).toBe(k);
        expect(c[k]).not.toBe('');
        expect([l, k, (c[k].match(/%d/g) || []).length]).toEqual([l, k, (k.match(/%d/g) || []).length]);
      }
    }
  });
  it('every string the room can show is in the catalogue, and the catalogue holds nothing the room does not ask for', () => {
    const want = asked(), en = cat('en');
    expect([...want].filter((k) => !(k in en))).toEqual([]);
    expect(Object.keys(en).filter((k) => !want.has(k))).toEqual([]);
  });
  it('loads only its own catalogue and the registry\'s languages, and marks names as data, never translated', () => {
    expect(JS).toContain("fetch('/architecture-view/i18n/' + tag + '.json')");
    expect(JS).toMatch(/window\.I18N\.roomLocales\(\)/);
    expect(JS).toContain('<bdi dir="ltr" data-user-content>');
    for (const l of ['de', 'es', 'fr', 'ar']) expect(json(`public/i18n/catalogue/${l === 'ar' ? 'ar' : { de: 'de-DE', es: 'es-ES', fr: 'fr-FR' }[l]}.json`)['Architecture View']).toBe(cat(l)['Architecture View']);
  });
});

describe('3. the room keeps the owner-room rules', () => {
  it('reads only declared design tokens, declares none, uses no raw colour, and keeps the escape hatch and a stable gutter', () => {
    const declared = new Set([...read('public/tokens/familista-tokens.css').matchAll(/(--fam-[a-z0-9-]+)\s*:/g)].map((m) => m[1]));
    const used = [...CSS.matchAll(/var\((--[a-z0-9-]+)/g)].map((m) => m[1]);
    expect(used.length).toBeGreaterThan(60);
    expect(used.filter((v) => !v.startsWith('--fam-') || !declared.has(v))).toEqual([]);
    expect(CSS).not.toMatch(/^\s*--[a-z0-9-]+\s*:/m);
    expect(CSS.replace(/\/\*[\s\S]*?\*\//g, '')).not.toMatch(/#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/);
    expect(CSS).toMatch(/@media \(max-width: 980px\), \(max-height: 620px\)/);
    expect(CSS).toMatch(/scrollbar-gutter: stable/);
    expect(CSS).toMatch(/@media \(prefers-reduced-motion: reduce\)/);
    expect(CSS).not.toMatch(/outline:\s*none/);
    expect(read('tools/tokens/scripts/verify.mjs')).toMatch(/const CONSUMERS = \[[^\]]*'public\/architecture-view\/'[^\]]*\];/);
    expect(read('tools/tokens/lib/production.mjs')).toContain("files: ['public/architecture-view/architecture-view.css']");
  });
  it('floats its panels: position fixed, arriving on opacity and transform only, through the shared glass workspace', () => {
    expect(CSS).toMatch(/\.av-insp, \.av-disc \{\s*position: fixed;/);
    expect(CSS).toMatch(/@keyframes av-arrive \{ from \{ opacity: 0; transform: [^}]+\} to \{ opacity: 1; transform: none; \} \}/);
    expect(JS).toContain("window.FamGlassWorkspace.bind({ panel: '.av-insp, .av-disc', handle: '[data-av-handle]'");
    expect(JS).toMatch(/if \(AV\.ws\) \{ AV\.ws\.destroy\(\); AV\.ws = null; \}/);
  });
  it('writes no inline style or handler, evaluates nothing, and calls the platform with GET only', () => {
    expect(JS).not.toMatch(/style="/);
    expect(JS).not.toMatch(/\son[a-z]+="/);
    expect(JS).not.toMatch(/\beval\(|new Function\(/);
    expect([...JS.matchAll(/fetch\((.+?), \{/g)].map((m) => m[1].trim())).toEqual(['apiBase() + path']);
    expect(JS).toContain("{ method: 'GET',");
    expect(JS).not.toMatch(/method: '(POST|PUT|PATCH|DELETE)'/);
  });
  it('reads exactly the contract\'s fields and says so when one is absent, rather than drawing it empty', () => {
    expect(JS).toContain("var REQUIRED = ['schemaVersion', 'source', 'bands', 'counts', 'nodes', 'edges', 'discrepancies', 'commit'];");
    expect(JS).toMatch(/T\('CONTRACT ERROR'\)/);
  });
  it('binds its delegated listeners once per root ELEMENT, so a rebuilt page is never left with dead controls', () => {
    expect(JS).toMatch(/function bind\(root\) \{\s*if \(AV\.boundRoot === root\) return;/);
    expect(JS).not.toMatch(/AV\.bound\b(?!Root)/);
  });
  it('keeps maturity, runtime health and evidence apart, and draws no health it does not have', () => {
    expect(JS).toMatch(/'Runtime health is measured for components only\.'/);
    expect(JS).toMatch(/n\.facts && n\.facts\.healthSignal === true/);
    expect(JS).not.toMatch(/HEALTHY|DEGRADED|status-success|status-critical/);
  });
});

describe('4. it is wired into the shell like the other owner rooms, loaded only for the owner', () => {
  it('is a Platform Owner destination with its own loader, teardown, renderer and page', () => {
    expect(APP).toMatch(/\{ page: 'architecture', label: 'Architecture View',/);
    expect(APP).toMatch(/'architecture': 1,/);
    expect(APP).toMatch(/function _famLoadOwnerRoom\(room, v, css, scripts, done\)[\s\S]*?_isPlatformOwner\(\)/);
    expect(APP).toMatch(/function _loadArchitectureView\(done\) \{\s*_famLoadOwnerRoom\(_AV_ROOM, '[^']+', '\/architecture-view\/architecture-view\.css', \['\/architecture-view\/architecture-3d\.js', '\/architecture-view\/architecture-view\.js'\], done\);/);
    expect(APP).toMatch(/document\.body\.classList\.toggle\('av-room-open', page === 'architecture'\)[\s\S]*?window\.teardownFamilistaArchitectureView\(\)/);
    expect(APP).toMatch(/'architecture':\s+renderArchitectureViewHTML,/);
    expect(APP).toContain('<div class="page" id="pg-architecture" data-no-i18n data-fam-context="owner"><div id="av-root"></div></div>');
    expect(read('public/index.html')).not.toMatch(/architecture-view/);
  });
});
