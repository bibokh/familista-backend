/**
 * P36 — the Tactical 3D Stage (public/tactical-3d/), proven in a real Chromium with real WebGL.
 *
 * What Jest cannot see: that the stage renders a pitch at all, that it draws nothing while nothing moves, that a
 * mouse, a finger and two fingers move its camera, that a tap and the keyboard pick a player, that the presets and
 * the orthographic top view work, that it survives a lost WebGL context, that it disposes cleanly, that it leaves the
 * host's layout untouched, that reduced motion makes every transition instant, and that a browser with no WebGL gets
 * null (the caller's 2D board) rather than a broken layer. Each check that could pass whatever the stage did is paired
 * with a negative control.
 *
 * It needs no database and no build: it serves public/ as it is and a harness page of its own, with a fixed board
 * (TEST FIXTURE: a 4-3-3 against a 4-4-2, written below, not data from any club).
 *
 *   node tools/components/tactical-3d-proof.cjs <output-dir>
 *
 *   PLAYWRIGHT_CORE  the Playwright module to load (default playwright-core; `playwright` where that is installed)
 *   CHROMIUM         a Chrome or Chromium binary (default: the module's own)
 *   PROOF_TIMING     `gate` or `report` (default). Frame-rate and time-to-first-frame budgets are printed as
 *                    BUDGET MET / BUDGET OVER; CI renders WebGL in software, so hardware performance is accepted on
 *                    real devices, not here. A measurement that was not taken is a FAIL in either mode.
 *
 * Every line is PASS, FAIL, SKIP or BUDGET; the last is `SUMMARY n passed, n failed, n skipped`; exit code 1 on failure.
 * It writes screenshots and p36-tactical-3d-report.json to <output-dir>, and with P36_VIDEO=1 a recording of the
 * interactions (.webm; needs Playwright's ffmpeg).
 */
'use strict';
const fs = require('fs');
const path = require('path');
const http = require('http');

const ROOT = path.resolve(__dirname, '..', '..');
const OUT = process.argv[2];
if (!OUT) { console.error('usage: node tools/components/tactical-3d-proof.cjs <output-dir>'); process.exit(2); }
fs.mkdirSync(OUT, { recursive: true });
const { chromium } = require(process.env.PLAYWRIGHT_CORE || 'playwright-core');
const TIMING = process.env.PROOF_TIMING === 'gate' ? 'gate' : 'report';

let passed = 0, failed = 0, skipped = 0;
const report = { generatedAt: new Date().toISOString(), checks: [], budgets: [], screenshots: [] };
function check(name, ok, detail) {
  const line = (ok ? 'PASS ' : 'FAIL ') + name + (detail ? ' — ' + detail : '');
  console.log(line); report.checks.push({ name, ok: !!ok, detail: detail || '' });
  if (ok) passed++; else failed++;
}
function skip(name, why) { console.log('SKIP ' + name + ' — ' + why); skipped++; report.checks.push({ name, skipped: true, detail: why }); }
function budget(name, value, limit, better) {
  if (typeof value !== 'number' || !isFinite(value)) { check(name + ' (measured)', false, 'no measurement'); return; }
  const met = better === 'lower' ? value <= limit : value >= limit;
  report.budgets.push({ name, value, limit, better, met });
  if (TIMING === 'gate') check(name, met, value.toFixed(1) + ' vs ' + limit);
  else console.log('BUDGET ' + (met ? 'MET ' : 'OVER ') + name + ' — ' + value.toFixed(1) + ' (' + (better === 'lower' ? '≤ ' : '≥ ') + limit + ')');
}

// ── TEST FIXTURE: board units (x along the length 0..100, y across 0..100) ──
const FIXTURE = {
  players: [
    [6, 50, '1', 'GK'], [24, 85, '2', 'RB'], [21, 62, '4', 'CB'], [21, 38, '5', 'CB'], [24, 15, '3', 'LB'], [38, 50, '6', 'DM'],
    [46, 68, '8', 'CM'], [46, 32, '10', 'CAM'], [68, 84, '7', 'RW'], [72, 50, '9', 'ST'], [68, 16, '11', 'LW'],
  ].map((p) => ({ x: p[0], y: p[1], num: p[2], role: p[3], side: 'home' })).concat([
    [94, 50, '1', 'GK'], [77, 16, '2', 'RB'], [79, 38, '5', 'CB'], [79, 62, '4', 'CB'], [77, 84, '3', 'LB'], [62, 14, '7', 'RM'],
    [60, 40, '8', 'CM'], [60, 60, '6', 'CM'], [62, 86, '11', 'LM'], [50, 43, '9', 'ST'], [52, 60, '10', 'ST'],
  ].map((p) => ({ x: p[0], y: p[1], num: p[2], role: p[3], side: 'away' }))),
  arrows: [
    { x1: 46, y1: 32, x2: 68, y2: 16, t: 'pass', c: true }, { x1: 72, y1: 50, x2: 86, y2: 42, t: 'run' },
    { x1: 50, y1: 43, x2: 40, y2: 48, t: 'press' }, { x1: 24, y1: 85, x2: 50, y2: 90, t: 'overlap', c: true },
  ],
  zones: [{ x: 70, y: 56, w: 22, h: 34, kind: 'press', label: 'Press trap' }, { x: 55, y: 6, w: 16, h: 22, kind: 'half' }],
  ball: { x: 46, y: 32 },
};
const MOVED = JSON.parse(JSON.stringify(FIXTURE));
MOVED.players.forEach((p, i) => { if (i < 11) p.x = Math.min(96, p.x + 8); });
MOVED.ball = { x: 68, y: 16 };

const HARNESS = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Tactical 3D Stage — proof harness</title><link rel="icon" href="data:,">
<link rel="stylesheet" href="/tokens/familista-tokens.css"><link rel="stylesheet" href="/app.css"><link rel="stylesheet" href="/tactical-3d/tactical-3d.css">
<style>html,body{margin:0;background:#05080f;color:#e5e7eb;font-family:Inter,system-ui,sans-serif}main{padding:16px}
.stage{position:relative;width:min(1180px,100%);aspect-ratio:16/10;border-radius:12px;overflow:hidden;margin:0 auto}</style></head>
<body><main><div class="stage" id="stage"></div></main>
<script src="/vendor/babylon.js"></script><script src="/tactical-3d/tactical-3d.js"></script>
<script>window.FIXTURE=${JSON.stringify(FIXTURE)};window.MOVED=${JSON.stringify(MOVED)};
window.mountStage=function(o){o=o||{};var st=document.getElementById('stage');window.__rectBefore=st.getBoundingClientRect().toJSON();
window.__t0=performance.now();window.t3d=FamTactical3D.mount(st,Object.assign({board:FIXTURE,quality:'high',preserveDrawingBuffer:true,adaptiveResolution:false},o));
window.__rectAfter=st.getBoundingClientRect().toJSON();return !!window.t3d;};</script></body></html>`;

const TYPES = { '.js': 'text/javascript', '.css': 'text/css', '.glb': 'model/gltf-binary', '.svg': 'image/svg+xml', '.json': 'application/json', '.woff2': 'font/woff2' };
const PUB = path.join(ROOT, 'public');
const server = http.createServer((req, res) => {
  const u = decodeURIComponent((req.url || '/').split('?')[0]);
  if (u === '/__t3d/harness.html') { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); res.end(HARNESS); return; }
  const f = path.normalize(path.join(PUB, u));
  if (!f.startsWith(PUB + path.sep) || !fs.existsSync(f) || !fs.statSync(f).isFile()) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { 'content-type': TYPES[path.extname(f)] || 'application/octet-stream' }); fs.createReadStream(f).pipe(res);
});

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function shot(page, name) { const p = path.join(OUT, name + '.png'); await page.screenshot({ path: p }); report.screenshots.push(name + '.png'); }
const stats = (page) => page.evaluate(() => window.t3d && window.t3d.stats());
// How much of the canvas is drawn: distinct colours on a grid, and the share that reads as grass.
const pixels = (page) => page.evaluate(() => new Promise((resolve) => {
  const img = new Image(); img.onload = () => {
    const c = document.createElement('canvas'); c.width = 160; c.height = 100; const x = c.getContext('2d'); x.drawImage(img, 0, 0, 160, 100);
    const d = x.getImageData(0, 0, 160, 100).data, seen = new Set(); let green = 0, n = 0;
    for (let i = 0; i < d.length; i += 4 * 7) { n++; seen.add((d[i] >> 4) + ',' + (d[i + 1] >> 4) + ',' + (d[i + 2] >> 4)); if (d[i + 1] > d[i] + 25 && d[i + 1] > d[i + 2] + 15) green++; }
    resolve({ colours: seen.size, green: green / n });
  }; img.src = window.t3d.canvas.toDataURL('image/png');
}));
async function centre(page) { const b = await page.locator('.t3d-canvas').boundingBox(); return { x: b.x + b.width / 2, y: b.y + b.height / 2, b }; }

(async () => {
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const BASE = 'http://127.0.0.1:' + server.address().port;
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM || undefined,
    args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
  try {
    // ── 1 · desktop, mouse and keyboard, recorded ──
    // P36_VIDEO=1 records the interactions (.webm); it needs Playwright's ffmpeg, which CI's playwright-core does not ship
    const VIDEO = process.env.P36_VIDEO === '1';
    const ctx = await browser.newContext(Object.assign({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 }, VIDEO ? { recordVideo: { dir: OUT, size: { width: 1280, height: 800 } } } : {}));
    const page = await ctx.newPage();
    const errors = []; page.on('pageerror', (e) => errors.push(String(e))); page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
    await page.goto(BASE + '/__t3d/harness.html');
    const mounted = await page.evaluate(() => window.mountStage());
    check('mount returns a stage when WebGL is available', mounted);
    await page.waitForFunction(() => window.t3d && window.t3d.stats().frames > 0, null, { timeout: 30000 });
    const ttf = await page.evaluate(() => performance.now() - window.__t0);
    report.timeToFirstFrameMs = ttf;
    const rects = await page.evaluate(() => [window.__rectBefore, window.__rectAfter, document.getElementById('stage').getBoundingClientRect().toJSON()]);
    check('mounting does not move or resize the host', ['x', 'y', 'width', 'height'].every((k) => Math.abs(rects[0][k] - rects[1][k]) < 0.5 && Math.abs(rects[0][k] - rects[2][k]) < 0.5), JSON.stringify(rects[0]));
    await page.waitForFunction(() => window.t3d.stats().ready, null, { timeout: 60000 });
    report.timeToReadyMs = await page.evaluate(() => performance.now() - window.__t0);
    check('mounting does not take keyboard focus', await page.evaluate(() => document.activeElement !== window.t3d.canvas));
    let s = await stats(page);
    check('22 players and the fixture overlays are drawn', s.players === 22 && s.overlays >= 6, 'players ' + s.players + ', overlay meshes ' + s.overlays);
    check('the quality tier asked for is the one used', s.quality === 'high');
    const px = await pixels(page);
    check('the canvas shows a pitch, not a blank or a flat fill', px.colours > 40 && px.green > 0.15, px.colours + ' colours, ' + Math.round(px.green * 100) + '% grass');
    const ring = await page.evaluate(() => { const f = document.querySelector(':focus-visible'), a = document.activeElement; return { focusVisible: f ? f.tagName + '.' + f.className : null, active: a ? a.tagName + '.' + a.className : null }; });
    check('nothing shows a focus ring before the reader acts', !ring.focusVisible, JSON.stringify(ring));
    await shot(page, 'p36-rec-broadcast');

    const f0 = (await stats(page)).frames; await sleep(700); const f1 = (await stats(page)).frames;
    check('render on demand: no frame is drawn while nothing moves', f1 === f0, f0 + ' → ' + f1);

    // mouse orbit, wheel zoom, right-drag pan
    let c = await centre(page);
    const a0 = (await stats(page)).alpha;
    await page.mouse.move(c.x, c.y); await page.mouse.down();
    for (let i = 1; i <= 30; i++) { await page.mouse.move(c.x + i * 9, c.y + i * 1.5); await sleep(16); }
    await page.mouse.up(); await sleep(800);
    s = await stats(page);
    check('dragging with the mouse orbits the camera', Math.abs(s.alpha - a0) > 0.1, 'alpha ' + a0.toFixed(2) + ' → ' + s.alpha.toFixed(2));
    report.fpsDuringOrbit = s.fps;
    const r0 = s.radius; await page.mouse.move(c.x, c.y); for (let i = 0; i < 6; i++) { await page.mouse.wheel(0, -120); await sleep(30); } await sleep(700);
    s = await stats(page);
    check('the wheel zooms in', s.radius < r0 - 1, 'radius ' + r0.toFixed(1) + ' → ' + s.radius.toFixed(1));
    const t0 = { x: s.tx, z: s.tz };
    await page.mouse.move(c.x, c.y); await page.mouse.down({ button: 'right' });
    for (let i = 1; i <= 20; i++) { await page.mouse.move(c.x - i * 8, c.y + i * 4); await sleep(16); }
    await page.mouse.up({ button: 'right' }); await sleep(700);
    s = await stats(page);
    check('a right-drag pans the camera target', Math.hypot(s.tx - t0.x, s.tz - t0.z) > 1, 'target moved ' + Math.hypot(s.tx - t0.x, s.tz - t0.z).toFixed(1) + ' m');

    // presets: each lands, and the top view is a true orthographic board
    for (const v of ['tactical', 'top', 'behind', 'broadcast']) {
      await page.evaluate((view) => window.t3d.setView(view), v);
      // a transition ends on time, but in software rendering a frame can take most of a second: wait for the state
      await page.waitForFunction((view) => { const t = window.t3d.stats(); return t.view === view && (view === 'top') === t.ortho; }, v, { timeout: 15000 }).catch(() => {});
      await sleep(300); s = await stats(page);
      check('preset ' + v + ' lands', s.view === v && (v === 'top' ? s.ortho : !s.ortho), 'ortho ' + s.ortho);
      await shot(page, 'p36-rec-' + v);
    }

    // picking: a tap on a player selects exactly that player; a tap on empty grass clears it
    const target = 9; const at = await page.evaluate((i) => window.t3d.project(i), target); c = await centre(page);
    await page.mouse.click(c.b.x + at.x, c.b.y + at.y); await sleep(400);
    const sel = await page.evaluate(() => window.t3d.selected());
    const chip = await page.locator('.t3d-chip').textContent();
    check('clicking a player selects it', sel === target, 'selected ' + sel + ', chip "' + (chip || '').trim() + '"');
    await shot(page, 'p36-rec-selected');
    await page.mouse.click(c.b.x + 6, c.b.y + c.b.height - 6); await sleep(400);
    check('negative control: clicking empty space clears the selection', (await page.evaluate(() => window.t3d.selected())) === -1);

    // keyboard: focus, [ ] select, Escape clears, + zooms, 0 resets
    await page.locator('.t3d-canvas').focus();
    await page.keyboard.press(']'); await sleep(150);
    check('] selects the first player from the keyboard', (await page.evaluate(() => window.t3d.selected())) === 0);
    const live = await page.locator('.t3d-sr').textContent();
    check('the selection is announced to assistive technology', /#1/.test(live || ''), JSON.stringify(live));
    await page.keyboard.press('Escape'); await sleep(150);
    check('Escape clears the selection', (await page.evaluate(() => window.t3d.selected())) === -1);
    const rk = (await stats(page)).radius; await page.keyboard.press('+'); await sleep(200);
    check('+ zooms in from the keyboard', (await stats(page)).radius < rk);
    const focusRing = await page.evaluate(() => getComputedStyle(document.querySelector('.t3d-canvas'), null).outlineStyle);
    check('the focused canvas shows a focus outline', focusRing && focusRing !== 'none', focusRing);

    // a new board animates, and a moved board is honoured exactly
    await page.evaluate(() => window.t3d.setView('top', { animate: false })); await sleep(300);
    const before = await page.evaluate(() => [window.t3d.project(0), window.t3d.project(11)]);
    await page.evaluate(() => window.t3d.setBoard(window.MOVED, { duration: 600 })); await sleep(1000);
    // the move ends on time, but in software rendering a frame can take most of a second: wait until the board has
    // settled (the moved player stands still across two polls and nobody is still running), then measure
    await page.waitForFunction(() => {
      const a = window.t3d.project(0), w = window.__p36settle; window.__p36settle = a;
      return !!(a && w && Math.abs(a.x - w.x) < 0.01 && Math.abs(a.y - w.y) < 0.01 && window.t3d.stats().running === 0);
    }, null, { polling: 300, timeout: 15000 }).catch(() => {});
    const after = await page.evaluate(() => [window.t3d.project(0), window.t3d.project(11)]);
    check('a new board moves the players it moved, and only those', after[0].x - before[0].x > 20 && Math.abs(after[1].x - before[1].x) < 1,
      'home GK ' + before[0].x.toFixed(0) + ' → ' + after[0].x.toFixed(0) + ' px, away GK ' + before[1].x.toFixed(0) + ' → ' + after[1].x.toFixed(0) + ' px');
    await page.evaluate(() => window.t3d.setBoard({ players: [{ x: 'NaN', y: 5, side: 'home' }, { x: 50, y: 50, side: 'nobody' }], arrows: [{ x1: 1 }], zones: [{ x: 1, y: 1, w: -3, h: 2 }] }));
    s = await stats(page);
    check('negative control: an invalid board draws nothing rather than guessing', s.players === 0 && s.overlays === 0, JSON.stringify({ players: s.players, overlays: s.overlays }));
    await page.evaluate(() => window.t3d.setBoard(window.FIXTURE, { animate: false }));

    // context loss and restore
    const ctxLost = await page.evaluate(async () => {
      const gl = window.t3d.canvas.getContext('webgl2') || window.t3d.canvas.getContext('webgl'); const ext = gl && gl.getExtension('WEBGL_lose_context');
      if (!ext) return null; ext.loseContext(); await new Promise((r) => setTimeout(r, 400));
      const during = { lost: window.t3d.stats().lost, status: !document.querySelector('.t3d-status').hidden };
      ext.restoreContext(); await new Promise((r) => setTimeout(r, 2500)); window.t3d.setView('tactical'); await new Promise((r) => setTimeout(r, 1200));
      return { during, after: window.t3d.stats() };
    });
    if (!ctxLost) skip('context loss and restore', 'WEBGL_lose_context is not exposed');
    else {
      check('a lost context is noticed and said', ctxLost.during.lost && ctxLost.during.status);
      check('a restored context renders again', !ctxLost.after.lost && ctxLost.after.frames > 0);
      const pxr = await pixels(page);
      check('after restore the pitch is drawn again', pxr.colours > 40 && pxr.green > 0.1, pxr.colours + ' colours');
      await shot(page, 'p36-desktop-after-context-restore');
    }
    check('no page or console error on the desktop path', errors.length === 0, errors.slice(0, 3).join(' | '));

    // dispose: idempotent and leaves nothing behind
    const disp = await page.evaluate(() => { window.t3d.dispose(); window.t3d.dispose(); return { gone: !document.querySelector('.t3d'), flag: window.t3d.isDisposed() }; });
    check('dispose removes the layer and can be called twice', disp.gone && disp.flag);
    await ctx.close();
    const vids = fs.readdirSync(OUT).filter((f) => f.endsWith('.webm'));
    if (vids.length) { fs.renameSync(path.join(OUT, vids[vids.length - 1]), path.join(OUT, 'p36-desktop-interaction.webm')); report.recording = 'p36-desktop-interaction.webm'; }

    // ── 1b · the reference screenshots, from a context of their own (no recording, nothing focused) ──
    const gctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
    const gp = await gctx.newPage(); await gp.goto(BASE + '/__t3d/harness.html'); await gp.evaluate(() => window.mountStage());
    await gp.waitForFunction(() => window.t3d.stats().ready, null, { timeout: 60000 });
    for (const v of ['broadcast', 'tactical', 'top', 'behind']) {
      await gp.evaluate((view) => window.t3d.setView(view, { animate: false }), v);
      await gp.waitForFunction(() => window.t3d.stats().ready, null, { timeout: 30000 }); await sleep(250);
      await shot(gp, 'p36-desktop-' + v);
    }
    await gp.evaluate(() => { window.t3d.setView('broadcast', { animate: false }); window.t3d.select(9); }); await sleep(400);
    await shot(gp, 'p36-desktop-selected');
    await gctx.close();

    // ── 2 · touch: one finger orbits, two fingers pinch ──
    for (const [name, vp] of [['tablet', { width: 820, height: 1180 }], ['mobile', { width: 390, height: 844 }]]) {
      const tctx = await browser.newContext({ viewport: vp, deviceScaleFactor: 1, hasTouch: true, isMobile: true });
      const tp = await tctx.newPage(); await tp.goto(BASE + '/__t3d/harness.html');
      await tp.evaluate(() => window.mountStage({ quality: 'medium', adaptiveResolution: true }));
      await tp.waitForFunction(() => window.t3d.stats().ready, null, { timeout: 60000 });
      const tpx = await pixels(tp);
      check(name + ': the medium tier draws its lit materials (the pitch is green, not black)', tpx.green > 0.12, Math.round(tpx.green * 100) + '% grass');
      const cdp = await tctx.newCDPSession(tp); const tc = await centre(tp);
      let ts = await stats(tp);
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: tc.x, y: tc.y, id: 1 }] });
      for (let i = 1; i <= 15; i++) { await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: tc.x + i * 6, y: tc.y, id: 1 }] }); await sleep(16); }
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }); await sleep(800);
      let ts2 = await stats(tp);
      check(name + ': one finger orbits', Math.abs(ts2.alpha - ts.alpha) > 0.05, ts.alpha.toFixed(2) + ' → ' + ts2.alpha.toFixed(2));
      const rr = ts2.radius;
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: tc.x - 20, y: tc.y, id: 1 }] }); await sleep(30);
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: tc.x - 20, y: tc.y, id: 1 }, { x: tc.x + 20, y: tc.y, id: 2 }] });
      for (let i = 1; i <= 15; i++) { await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: tc.x - 20 - i * 6, y: tc.y, id: 1 }, { x: tc.x + 20 + i * 6, y: tc.y, id: 2 }] }); await sleep(16); }
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }); await sleep(800);
      ts2 = await stats(tp);
      check(name + ': spreading two fingers zooms in', ts2.radius < rr - 0.5, 'radius ' + rr.toFixed(1) + ' → ' + ts2.radius.toFixed(1));
      // the controller measures over 40 continuous frames: keep the stage drawing until it has a measurement
      await tp.evaluate(() => new Promise((resolve) => { const t0 = performance.now(); (function go() { window.t3d.zoomBy(1); if (window.t3d.stats().fps > 0 || performance.now() - t0 > 60000) resolve(); else requestAnimationFrame(go); })(); }));
      const sc = await stats(tp);
      check(name + ': adaptive resolution renders fewer pixels when frames are slow', sc.fps > 0 && (sc.fps >= 45 || sc.scale > 1), 'fps ' + sc.fps + ', scaling level ' + sc.scale);
      const ov = await tp.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      check(name + ': no sideways overflow', ov <= 0, ov + 'px');
      await shot(tp, 'p36-' + name + '-touch');
      await tctx.close();
    }

    // ── 3 · reduced motion: every transition is instant ──
    const rctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, reducedMotion: 'reduce' });
    const rp = await rctx.newPage(); await rp.goto(BASE + '/__t3d/harness.html'); await rp.evaluate(() => window.mountStage());
    await rp.waitForFunction(() => window.t3d.stats().frames > 0, null, { timeout: 30000 });
    const instant = await rp.evaluate(() => { window.t3d.setView('top'); return window.t3d.stats(); });
    check('reduced motion: a preset applies at once', instant.view === 'top' && instant.ortho);
    const anim = await rp.evaluate(() => getComputedStyle(document.querySelector('.t3d')).animationName);
    check('reduced motion: the layer does not fade in', anim === 'none', anim);
    await rctx.close();

    // ── 4 · right to left: the captions mirror, the pitch does not ──
    const lctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const lp = await lctx.newPage(); await lp.goto(BASE + '/__t3d/harness.html');
    await lp.evaluate(() => { document.documentElement.dir = 'rtl'; document.documentElement.lang = 'ar'; window.mountStage(); });
    await lp.waitForFunction(() => window.t3d.stats().frames > 0, null, { timeout: 30000 }); await sleep(600);
    const rtl = await lp.evaluate(() => { const s = document.getElementById('stage').getBoundingClientRect(), m = document.querySelector('.t3d-model').getBoundingClientRect(); return { stageRight: s.right, modelRight: m.right, stageLeft: s.left, modelLeft: m.left }; });
    check('RTL: the provenance caption sits at the inline start (right)', rtl.stageRight - rtl.modelRight < 24 && rtl.modelLeft - rtl.stageLeft > 100, JSON.stringify(rtl));
    await shot(lp, 'p36-desktop-rtl');
    await lctx.close();

    // ── 4b · disposing from a camera move's end while a scene is still animating (the 2D hand-back): nothing may run on
    //         the disposed scene. A real defect found in CI: the shape network was updated on a disposed mesh. ──
    const xctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const xp = await xctx.newPage(); const xerr = []; xp.on('pageerror', (e) => xerr.push(e.message));
    await xp.goto(BASE + '/__t3d/harness.html'); await xp.evaluate(() => window.mountStage({ quality: 'low' }));
    await xp.waitForFunction(() => window.t3d.stats().ready, null, { timeout: 60000 });
    await xp.evaluate(() => { window.t3d.setBoard(window.MOVED, { duration: 6000 }); window.t3d.setView('top', { duration: 300, done: () => window.t3d.dispose() }); });
    await sleep(2500);
    check('disposing from the end of a camera move, mid-animation, raises no error', (await xp.evaluate(() => window.t3d.isDisposed())) && xerr.length === 0, xerr.slice(0, 2));
    await xctx.close();

    // ── 5 · negative control: no WebGL → null, nothing left in the host ──
    const nctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    await nctx.addInitScript(() => { const g = HTMLCanvasElement.prototype.getContext; HTMLCanvasElement.prototype.getContext = function (t, o) { return /webgl/.test(t) ? null : g.call(this, t, o); }; });
    const np = await nctx.newPage(); await np.goto(BASE + '/__t3d/harness.html');
    const none = await np.evaluate(() => ({ ok: window.mountStage(), layer: !!document.querySelector('.t3d') }));
    check('without WebGL the stage returns null and leaves the host as it was', none.ok === false && !none.layer, JSON.stringify(none));
    await nctx.close();

    budget('time to first 3D frame (ms)', report.timeToFirstFrameMs, 3000, 'lower');
    budget('time until every material is drawn (ms)', report.timeToReadyMs, 5000, 'lower');
    budget('frame rate during orbit (fps)', report.fpsDuringOrbit, 50, 'higher');
  } catch (e) {
    check('proof ran to the end', false, String(e && e.stack || e));
  } finally {
    await browser.close(); server.close();
    fs.writeFileSync(path.join(OUT, 'p36-tactical-3d-report.json'), JSON.stringify(report, null, 2));
    console.log('SUMMARY ' + passed + ' passed, ' + failed + ' failed, ' + skipped + ' skipped');
    process.exit(failed ? 1 : 0);
  }
})();
