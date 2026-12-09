/**
 * tests/club-vi-workspace.unit.test.ts
 *
 * The Club Video Intelligence workspace (public/club-vi/) is a surface over
 * Familista Vision, not a second engine. These tests hold the lines it must not
 * cross:
 *
 *   - every figure is counted from what the club's own endpoints return, with
 *     the engine's own rules (FamVisionKit), and nothing the engine marks as not
 *     validated (speed, distance) is derived on the way;
 *   - a heat map is drawn only from calibrated positions;
 *   - a test stream says so, and the 3D stage says where its positions come from;
 *   - the page runs under the CSP (no inline style attributes), keeps the
 *     workspace escape hatch, its own reduced-motion rule and 44px touch targets;
 *   - it is wired into the existing page, and reaches no Owner surface.
 */
import fs from 'fs';
import path from 'path';
import vm from 'vm';

const ROOT = path.resolve(__dirname, '..');
const read = (f: string) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const VISION = read('public/familista-vision/familista-vision.js');
const DATA = read('public/club-vi/club-vi-data.js');
const UI = read('public/club-vi/club-vi.js');
const CSS = read('public/club-vi/club-vi.css');
const HTML = read('public/index.html');
const APP = read('public/app.js');

/* eslint-disable @typescript-eslint/no-explicit-any */
/** The engine's own indexing and heat rules, lifted from its source and run as written. */
const kitSrc = VISION.slice(VISION.indexOf('function trackIndex('), VISION.indexOf('function applyTrackFilters'))
  + VISION.slice(VISION.indexOf('var HEAT_CX'), VISION.indexOf('function heatCells('));
// eslint-disable-next-line no-new-func
const KIT = new Function(`${kitSrc}; return { trackIndex: trackIndex, heatGrid: heatGrid };`)() as { trackIndex: (s: any) => any[]; heatGrid: (p: any[]) => any };

function loadData(): any {
  const window: any = { FamVisionKit: KIT };
  vm.runInNewContext(DATA, { window, globalThis: window });
  return window.FamClubVIData;
}

const tr = (o: Record<string, unknown>) => ({
  frameNumber: 1, timestamp: 0.04, identity: '7#1', trackId: 7, teamId: 'team_a', role: 'PLAYER',
  pitchXM: 50, pitchYM: 30, calibrationErrorM: 0.5, classificationConfidence: 0.8, calibrationChain: 'H', ...o,
});
function session() {
  return {
    summary: { source: { fps: 25, width: 1920, height: 1080 } },
    tracks: [
      tr({ frameNumber: 1, timestamp: 0.04 }),
      tr({ frameNumber: 3, timestamp: 0.12, pitchXM: 60, pitchYM: 30, calibrationErrorM: 1.5 }),
      tr({ frameNumber: 3, timestamp: 0.12, identity: '9#2', trackId: 9, teamId: 'team_b', pitchXM: null, pitchYM: null, calibrationErrorM: null }),
      tr({ frameNumber: 5, timestamp: 0.2, identity: '1#3', trackId: 1, teamId: null, role: 'REFEREE', pitchXM: 52, pitchYM: 34 }),
    ],
    ball: [{ frameNumber: 2, timestamp: 0.08, state: 'OBSERVED' }],
    events: [{ type: 'CONTROL', timestamp: 0.12, trackIds: ['7#1'], teamId: 'team_a' }],
  };
}

describe('the workspace counts what the engine recorded, and derives nothing it does not validate', () => {
  const D = loadData();
  const s = session();
  const ix = D.index(s);

  it('indexes frames on the engine’s own timestamps and steps between them', () => {
    expect(ix.frames).toEqual([1, 2, 3, 5]);
    expect(ix.t0).toBeCloseTo(0.04); expect(ix.t1).toBeCloseTo(0.2);
    expect(ix.frameAt(0.1)).toBe(2);
    expect(ix.step(3, 1)).toBe(5); expect(ix.step(5, 1)).toBe(5); expect(ix.step(1, -1)).toBe(1);
  });

  it('per player: time tracked, findings, observations, calibrated share and mean calibration error — counted, not estimated', () => {
    const p = ix.byId['7#1'];
    expect(p.obs).toBe(2); expect(p.withCoords).toBe(2);
    expect(p.trackedSec).toBeCloseTo(0.08);
    expect(p.meanErrorM).toBeCloseTo(1);
    expect(p.calibratedShare).toBe(1);
    expect(p.findings).toBe(1);
    const q = ix.byId['9#2'];
    expect(q.withCoords).toBe(0); expect(q.meanErrorM).toBeNull(); expect(q.calibratedShare).toBe(0);
  });

  it('carries no speed, distance or any other physical metric — the engine marks those as not validated', () => {
    const keys = new Set<string>();
    ix.people.forEach((p: any) => Object.keys(p).forEach((k) => keys.add(k)));
    ix.teams.forEach((t: any) => Object.keys(t).forEach((k) => keys.add(k)));
    expect([...keys].filter((k) => /dist|speed|sprint|km|metre|meter|accel|load/i.test(k))).toEqual([]);
    expect(UI).not.toMatch(/['>](Distance|Top speed|Sprints?|Distance covered)['<]/);
  });

  it('team rows are counts from tracking; a player without a team is not given one', () => {
    const by = Object.fromEntries(ix.teams.map((t: any) => [t.teamId, t]));
    expect(by.team_a).toMatchObject({ identities: 1, observations: 2, calibrated: 2, events: 1 });
    expect(by.team_b).toMatchObject({ identities: 1, observations: 1, calibrated: 0, events: 0 });
    expect(by.UNASSIGNED).toMatchObject({ identities: 1 });
    expect(ix.ballObserved).toBe(true);
  });

  it('draws a heat map only from calibrated positions, and says so when there are none', () => {
    expect(D.heat(s, ix, { identity: '7#1' }).n).toBe(2);
    expect(D.heat(s, ix, { team: 'team_b' })).toEqual({ grid: null, n: 0 });
    expect(D.heat(s, ix, null).n).toBe(3);
    expect(UI).toContain('A heatmap needs positions on the pitch, and these tracks have none.');
  });
});

describe('labels that keep the workspace honest', () => {
  it('a test pattern is labelled as a test stream, never as a camera', () => {
    expect(UI).toMatch(/o === 'TEST_PATTERN'\) tags\.push\([^)]*TEST STREAM — NOT A CAMERA/);
    expect(UI).toMatch(/f\.origin === 'TEST_PATTERN' \? 'TEST STREAM — NOT A CAMERA'/);
  });

  it('the 3D stage names its positions as calibrated tracking data, not a model', () => {
    expect(UI).toContain("provenance: 'Tracking data · calibrated positions'");
  });

  it('live video is never paired with recorded positions or a recorded clock', () => {
    expect(UI).toContain("var b = VI.mode === 'live' ? { players: [] } : boardNow();");
    expect(UI).toContain("board: (VI.mode === 'live' ? null : boardNow()) || { players: [] }");
    expect(UI).toContain("var ix = VI.mode === 'recorded' ? VI.ix : null;");
  });

  it('what the engine cannot answer is said, not filled', () => {
    for (const k of ['playerRatings', 'mentalAttributes', 'tacticalRecommendations', 'physicalMetrics']) expect(UI).toContain(`${k}: [`);
    expect(UI).toContain('Recording is not enabled on this deployment');
  });

  it('a recording from another origin is not handed to hls.js', () => {
    expect(UI).toMatch(/if \(!sameOrigin\) \{[^}]*native HLS/);
  });
});

describe('the workspace on the platform', () => {
  it('runs under the CSP: no inline style attribute in any markup it writes', () => {
    expect(UI).not.toMatch(/style\s*=\s*\\?["']/);
  });

  it('keeps the workspace escape hatch, its own reduced-motion rule and 44px touch targets', () => {
    expect(CSS).toMatch(/@media \(max-width:980px\), \(max-height:620px\)\{/);
    const still = CSS.slice(CSS.indexOf('@media (prefers-reduced-motion: reduce)'));
    expect(still).toMatch(/animation:none/); expect(still).toMatch(/transition:none/);
    const coarse = CSS.slice(CSS.indexOf('@media (pointer: coarse)'), CSS.indexOf('@media (max-width:980px)'));
    expect(coarse).toMatch(/min-height:44px/); expect(coarse).toMatch(/min-width:44px/);
    expect(CSS).not.toMatch(/transition:\s*all/);
    expect(CSS).toMatch(/\.cvi-vmsg\[hidden\][^{]*\{\s*display:none/);
  });

  it('is loaded by the app shell and mounted on its own page, and torn down on leaving it', () => {
    for (const f of ['/club-vi/club-vi.css', '/club-vi/club-vi-data.js', '/club-vi/club-vi.js']) expect(HTML).toContain(f);
    expect(APP).toContain("window.FamClubVI.mount(document.getElementById('cvi-root'))");
    expect(APP).toContain('window.FamClubVI.teardown()');
  });

  it('reuses Familista Vision’s own rules through FamVisionKit instead of copying them', () => {
    expect(VISION).toMatch(/window\.FamVisionKit = Object\.freeze\(\{\s*board: vx3dBoard, trackIndex: trackIndex, heatGrid: heatGrid/);
    expect(DATA).not.toMatch(/function trackIndex|function heatGrid|HEAT_CX\s*=/);
  });

  it('hands the live client’s full endpoint paths to the API wrapper without a second /api/v1', async () => {
    const seen: string[] = [];
    const ctxWindow: any = { FamVisionKit: KIT, FamilistaAPI: { post: (p: string) => { seen.push(p); return Promise.resolve({ data: { ok: true } }); } } };
    vm.runInNewContext(DATA, { window: ctxWindow, globalThis: ctxWindow });
    await ctxWindow.FamClubVIData.liveRequest('/api/v1/live-video/playback', { kind: 'match', id: 'm1' });
    await ctxWindow.FamClubVIData.liveRequest('/live-video/playback', { kind: 'match', id: 'm1' });
    expect(seen).toEqual(['/live-video/playback', '/live-video/playback']);
  });

  it('reaches only club endpoints — nothing under the Owner or admin surfaces', () => {
    for (const src of [DATA, UI]) expect(src).not.toMatch(/['"]\/(api\/v1\/)?(owner|admin|super-admin)\b/);
  });
});
