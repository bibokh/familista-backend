// W4 — the shared glass workspace (public/ui/glass-workspace.js). The browser half (pointer, touch, keyboard, resize,
// remembered layout) is exercised on the compiled app; this pins the geometry and the contract with its hosts.
import fs from 'fs';
import path from 'path';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const GW = require('../public/ui/glass-workspace.js');
const ROOT = path.join(__dirname, '..');
const read = (p: string) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const SRC = read('public/ui/glass-workspace.js');
const CSS = read('public/ui/glass-workspace.css');
const APP = read('public/app.js');
const V = { w: 1280, h: 800 };

describe('a panel always stays usable', () => {
  it('keeps the header on screen however far it is dragged', () => {
    expect(GW.fit({ x: -500, y: -300, w: 400, h: 300 }, V, 280, 180)).toEqual({ x: 6, y: 6, w: 400, h: 300 });
    expect(GW.fit({ x: 5000, y: 5000, w: 400, h: 300 }, V, 280, 180)).toEqual({ x: 874, y: 756, w: 400, h: 300 });
  });
  it('never shrinks below its minimum nor grows past the viewport', () => {
    expect(GW.fit({ x: 10, y: 10, w: 20, h: 20 }, V, 280, 180)).toMatchObject({ w: 280, h: 180 });
    expect(GW.fit({ x: 10, y: 10, w: 9000, h: 9000 }, V, 280, 180)).toMatchObject({ w: 1268, h: 788 });
  });
});

describe('every input moves it, nothing else closes it', () => {
  it('uses pointer events with capture (mouse, touch, pen) and the keyboard from a focusable header', () => {
    expect(SRC).toMatch(/addEventListener\('pointerdown', onDown\)/);
    expect(SRC).toMatch(/setPointerCapture\(e\.pointerId\)/);
    expect(SRC).toMatch(/ArrowLeft: \[-d, 0\], ArrowRight: \[d, 0\], ArrowUp: \[0, -d\], ArrowDown: \[0, d\]/);
    expect(SRC).toMatch(/h\.setAttribute\('tabindex', '0'\)/);
    expect(SRC).not.toMatch(/mousedown|mouseup|'click'/);
  });
  it('gives touch layouts 44 px grips and keeps the page from scrolling under a drag', () => {
    expect(CSS).toMatch(/@media \(pointer: coarse\) \{\s*\.glass-resize \{ width: 44px; height: 44px; \}/);
    expect(CSS).toMatch(/\.glass-handle \{ touch-action: none;/);
    expect(CSS.replace(/\/\*[\s\S]*?\*\//g, '')).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(|--fam-/i);
  });
});

describe('the Squad simulation is its first host', () => {
  it('binds its panels to it, and places a panel where it was last left', () => {
    expect(APP).toMatch(/_sqSim\._ws = window\.FamGlassWorkspace\.bind\(\{ panel: '\[data-simpanel\]', handle: '\[data-simdrag\]'/);
    expect(APP).toMatch(/if \(_sqSim\._ws\) _sqSim\._ws\.place\(el, _sqSimPanelPlace\);/);
    expect(APP).not.toMatch(/_sqSimDrag/);
  });
});
