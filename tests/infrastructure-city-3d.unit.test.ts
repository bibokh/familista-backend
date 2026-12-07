// W7 — Infrastructure City in 3D (public/infrastructure-city/city-3d.js): the room's manifest, nothing added.
import fs from 'fs';
import path from 'path';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const C3 = require('../public/infrastructure-city/city-3d.js');
const ROOT = path.join(__dirname, '..');
const ROOM = fs.readFileSync(path.join(ROOT, 'public/infrastructure-city/infrastructure-city.js'), 'utf8');
const SRC = fs.readFileSync(path.join(ROOT, 'public/infrastructure-city/city-3d.js'), 'utf8');

describe('the city has exactly what the manifest has', () => {
  const city = { districts: [
    { id: 'a', comps: [{ id: 'x' }, { id: 'y' }], futures: [{ name: 'later' }] },
    { id: 'b', comps: [{ id: 'z' }], futures: [] },
  ], roads: [] };
  it('puts one tower per component and one empty plot per future item, on its own district', () => {
    const L = C3.layout(city);
    expect(Object.keys(L.towers).filter((k) => !k.startsWith('future:')).sort()).toEqual(['x', 'y', 'z']);
    expect(Object.keys(L.towers).filter((k) => k.startsWith('future:'))).toHaveLength(1);
    expect(L.plots.map((p: { id: string }) => p.id)).toEqual(['a', 'b']);
  });
  it('keeps towers inside their district plot', () => {
    const L = C3.layout(city), a = L.plots[0];
    for (const id of ['x', 'y']) { expect(Math.abs(L.towers[id].x - a.x)).toBeLessThan(13); expect(Math.abs(L.towers[id].z - a.z)).toBeLessThan(13); }
  });
  it('makes a tower as tall as the room’s own link rank says, within its five storeys', () => {
    expect(C3.towerHeight(1)).toBeLessThan(C3.towerHeight(5));
    expect(C3.towerHeight(9)).toBe(C3.towerHeight(5));
  });
  it('draws a road only where both ends are on the map', () => {
    expect(SRC).toMatch(/var a = byId\[r\.from\], b = byId\[r\.to\]; if \(!a \|\| !b\) return;/);
  });
});

describe('the room hands over its own data and keeps its rules', () => {
  it('builds the city from the manifest the other views draw (state, rank, futures, relationships)', () => {
    expect(ROOM).toMatch(/kind: stateKind\(componentState\(c\)\), rank: towerRank\(linkCount\(c\.id\)\)/);
    expect(ROOM).toMatch(/roads: \(IC\.manifest\.relationships \|\| \[\]\)\.map/);
  });
  it('never colours no-data as healthy: those states are greys and violet, not the ok green', () => {
    expect(C3.KIND_RGB.off).not.toEqual(C3.KIND_RGB.ok);
    expect(C3.KIND_RGB.unver).not.toEqual(C3.KIND_RGB.ok);
    expect(C3.KIND_RGB.unknown).not.toEqual(C3.KIND_RGB.ok);
  });
  it('keeps the stage across repaints, disposes it on a full paint, and picks into the existing inspector', () => {
    expect(ROOM).toMatch(/var keep3d = body\.querySelector\('\.icx3d-host'\); if \(keep3d\) keep3d\.parentNode\.removeChild\(keep3d\);/);
    expect(ROOM).toMatch(/city3dDispose\(\);   \/\/ a full paint replaces everything/);
    expect(ROOM).toMatch(/onPick: function \(id\) \{ IC\.inspect = id; repaintBody\(host\); \}/);
  });
});

describe('a live update is drawn whole', () => {
  // The regression this pins: setCity and select marked one frame dirty, and a mesh whose new material had not finished
  // compiling was skipped in that frame; render on demand then went idle, so a filter or a lens showed towers without
  // their plots and roofs until the reader touched the stage.
  it('renders after setCity and select until the scene is ready, not once', () => {
    const set = SRC.slice(SRC.indexOf('function setCity'), SRC.indexOf('function select'));
    const sel = SRC.slice(SRC.indexOf('function select'), SRC.indexOf('scene.onPointerObservable'));
    expect(set).toMatch(/dirty = true; warm = false;/);
    expect(sel).toMatch(/dirty = true; warm = false;/);
    expect(SRC).toMatch(/if \(!warm\) \{ if \(scene\.isReady\(\)\) warm = true; dirty = true; \}/);
  });
});
