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

describe('a host can keep panels inside its own workspace and its own state', () => {
  const B = { left: 12, top: 140, right: 1268, bottom: 788 };
  it('fitIn keeps a panel inside the box, header below the host nav', () => {
    expect(GW.fitIn({ x: -50, y: 0, w: 400, h: 300 }, B, 320, 200)).toEqual({ x: 12, y: 140, w: 400, h: 300 });
    expect(GW.fitIn({ x: 5000, y: 5000, w: 400, h: 300 }, B, 320, 200)).toEqual({ x: 868, y: 750, w: 400, h: 300 });
    expect(GW.fitIn({ x: 0, y: 0, w: 9000, h: 9000 }, B, 320, 200)).toMatchObject({ w: 1256, h: 648 });
  });
  it('fit is fitIn on the viewport with its 6 px margin, so the first host is unchanged', () => {
    for (const r of [{ x: -9, y: -9, w: 10, h: 10 }, { x: 300, y: 200, w: 500, h: 400 }, { x: 9e3, y: 9e3, w: 9e3, h: 9e3 }])
      expect(GW.fit(r, V, 280, 180)).toEqual(GW.fitIn(r, { left: 6, top: 6, right: V.w - 6, bottom: V.h - 6 }, 280, 180));
  });
  it('tells the host each settled rectangle: after a drag, a key, a viewport resize', () => {
    expect(SRC).toMatch(/function remember\(p\) \{\s*var r = fitB\(rectOf\(p\)\);\s*if \(o\.onChange\) o\.onChange\(p, local\(p, r\)\);/);
    expect(SRC).toMatch(/put\(ps\[i\], r\); if \(o\.onChange\) o\.onChange\(ps\[i\], local\(ps\[i\], r\)\);/);
  });
});

describe('the Squad command windows are its second host', () => {
  const bind = APP.slice(APP.indexOf('function _sqCmdWinBind()'), APP.indexOf('\nfunction _sqCmdInner('));
  const html = APP.slice(APP.indexOf('function _sqCmdWindowHtml('), APP.indexOf('\n}\n', APP.indexOf('function _sqCmdWindowHtml(')));
  it('bind to it inside the Squad workspace and write each rectangle back to SQ_FORM.cmdWins', () => {
    expect(bind).toMatch(/window\.FamGlassWorkspace\.bind\(\{ panel: '\.sqcw', handle: '\[data-cwdrag\]', idAttr: 'data-cmdwin'/);
    expect(bind).toMatch(/bounds: function \(\) \{ var b = _sqCmdWorkspace\(\);/);
    expect(bind).toMatch(/s\.x = r\.x; s\.y = r\.y; if \(!s\.min\) \{ s\.w = r\.w; s\.h = r\.h; \}/);
    expect(bind).not.toMatch(/mousedown|mousemove|mouseup/);
    expect(APP).not.toMatch(/_sqCmdWDrag/);
  });
  it('arrive keyboard-ready with the shared grip, and place themselves without a style attribute', () => {
    expect(html).toContain('class="sqcw-hd glass-handle" data-cwdrag="1" tabindex="0"');
    expect(html).toContain('<span class="glass-resize" data-glass-resize aria-hidden="true"></span>');
    expect(html).toContain('" data-fs="\' + st + \'">');
    expect(html).not.toMatch(/style="/);
  });
  it('stay inside the Squad content column, never under the sidebar that paints above them', () => {
    const ws = APP.slice(APP.indexOf('function _sqCmdWorkspace()'), APP.indexOf('\nfunction _sqCmdClamp('));
    expect(ws).toMatch(/if \(hr && hr\.width >= 320\) \{ left = Math\.max\(left, Math\.round\(hr\.left\)\); right = Math\.min\(right, Math\.round\(hr\.right\)\); \}/);
    expect(ws).toMatch(/return \{ top: top, left: left, right: right, bottom: vh - m, w: right - left,/);
  });
  it('re-render through the W11 shim, so their content logs no CSP violation', () => {
    expect(APP).toContain('if (b) { b.innerHTML = _famInlineToData(_sqFormationBody(null));');
  });
  it('size with the grip, not native resize, and keep touch-sized header controls', () => {
    const css = read('public/app.css');
    expect(css.slice(css.indexOf('.sqcw{'), css.indexOf('}', css.indexOf('.sqcw{')))).not.toMatch(/resize:\s*both/);
    expect(css).toContain('.sqcw.is-min > .glass-resize{ display:none; }');
    expect(css).toMatch(/@media \(pointer: coarse\)\{ \.sqcw-btn\{ min-width:44px; min-height:44px; \} \}/);
  });
});

describe('panels positioned inside a container count from its origin', () => {
  it('moves and reports in the container’s own coordinates', () => {
    expect(SRC).toMatch(/function local\(p, r\) \{ var g = o\.origin \? o\.origin\(p\) : null;/);
    expect(SRC).toMatch(/function put\(p, r\) \{ apply\(p, local\(p, r\)\); \}/);
    expect(SRC).toMatch(/if \(o\.onChange\) o\.onChange\(p, local\(p, r\)\);/);
    expect(SRC).not.toMatch(/\bapply\(act\.p|\bapply\(p, fitB/);
  });
});

describe('the Training desk windows are its third host', () => {
  const bind = APP.slice(APP.indexOf('function _trnWinBind()'), APP.indexOf('\nfunction _trnInner('));
  const html = APP.slice(APP.indexOf('function _trnWinHtml('), APP.indexOf('\n}\n', APP.indexOf('function _trnWinHtml(')));
  it('bind to it in desk coordinates; a maximised window does not move', () => {
    expect(bind).toMatch(/window\.FamGlassWorkspace\.bind\(\{ panel: '\.trnw:not\(\.is-max\)', handle: '\[data-trnw-drag\]', idAttr: 'data-trnw'/);
    expect(bind).toMatch(/origin: function \(\) \{ var d = desk\(\), r = d\.getBoundingClientRect\(\); return \{ x: r\.left \+ d\.clientLeft - d\.scrollLeft/);
    expect(bind).toMatch(/st\.x = r\.x; st\.y = r\.y; st\.w = r\.w; st\.h = r\.h;/);
    expect(bind).not.toMatch(/mousedown|mousemove|mouseup/);
  });
  it('keeps its magnetic edges and double-click maximise', () => {
    expect(bind).toContain('if (st.x < 14) st.x = 0; if (st.y < 14) st.y = 0;');
    expect(bind).toMatch(/addEventListener\('dblclick'/);
  });
  it('arrive keyboard-ready with the shared grip (none when maximised), placed without a style attribute', () => {
    expect(html).toContain("(st.max ? '' : ' glass-handle\" tabindex=\"0\" title=\"Drag or use the arrow keys to move')");
    expect(html).toContain("(st.max ? '' : '<span class=\"glass-resize\" data-glass-resize aria-hidden=\"true\"></span>')");
    expect(html).toContain('data-fs="\' + style + \'"');
    expect(html).not.toMatch(/style="/);
  });
  it('open inside the desk, never with their controls cut off', () => {
    const def = APP.slice(APP.indexOf('function _trnWinDefault('), APP.indexOf('\nfunction _trnWinOpen('));
    expect(def).toMatch(/var x = dw \? Math\.max\(0, Math\.min\(34 \+ off, dw - w\)\)/);
  });
});
