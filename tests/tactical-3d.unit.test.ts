// The Tactical 3D Stage (public/tactical-3d/) — what can be pinned without a GPU.
//
// The browser half (rendering, input, picking, context loss, dispose) is P36,
// tools/components/tactical-3d-proof.cjs. This half pins the geometry every view
// depends on, the honesty rules (nothing drawn that the caller did not give), the
// rendering standards table, and the contract with the Squad simulation that hosts it.

import fs from 'fs';
import path from 'path';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const T3D = require('../public/tactical-3d/tactical-3d.js');
const P = T3D._pure;
const ROOT = path.join(__dirname, '..');
const read = (p: string) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const ENGINE = read('public/tactical-3d/tactical-3d.js');
const CSS = read('public/tactical-3d/tactical-3d.css');
const APP = read('public/app.js');

describe('board units map onto a 105 × 68 m pitch', () => {
  it('puts the corners and the centre spot where a pitch has them', () => {
    expect(P.toWorld(0, 0)).toEqual({ x: -52.5, z: 34 });
    expect(P.toWorld(100, 100)).toEqual({ x: 52.5, z: -34 });
    expect(P.toWorld(50, 50)).toEqual({ x: 0, z: 0 });
  });
  it('keeps a stray coordinate on the pitch rather than off into the stands', () => {
    expect(P.toWorld(140, -20)).toEqual({ x: 52.5, z: 34 });
  });
});

describe('arrows', () => {
  it('a straight arrow is its two ends', () => {
    expect(P.arrowPoints({ x1: 10, y1: 50, x2: 60, y2: 50, c: false }, 12)).toHaveLength(2);
  });
  it('a curved arrow starts and ends exactly where it was asked to, and bows off the straight line', () => {
    const a = { x1: 10, y1: 50, x2: 60, y2: 50, c: true };
    const pts = P.arrowPoints(a, 12);
    const s = P.toWorld(10, 50), e = P.toWorld(60, 50);
    expect(pts[0].x).toBeCloseTo(s.x); expect(pts[0].z).toBeCloseTo(s.z);
    expect(pts[pts.length - 1].x).toBeCloseTo(e.x); expect(pts[pts.length - 1].z).toBeCloseTo(e.z);
    expect(Math.max(...pts.map((p: { z: number }) => Math.abs(p.z)))).toBeGreaterThan(1);
  });
});

describe('honesty: an invalid board draws nothing rather than a guess', () => {
  it('drops players without finite coordinates or a known side', () => {
    const b = P.sanitizeBoard({ players: [{ x: 'NaN', y: 1, side: 'home' }, { x: 5, y: 5, side: 'referee' }, { x: 5, y: 5, side: 'away', num: 9 }] });
    expect(b.players).toEqual([{ x: 5, y: 5, side: 'away', num: '9', role: '', name: '', hl: false }]);
  });
  it('drops zones with no area and arrows with missing ends, and has no ball unless one is given', () => {
    const b = P.sanitizeBoard({ zones: [{ x: 1, y: 1, w: 0, h: 4 }], arrows: [{ x1: 1, y1: 2 }], ball: { x: 'a', y: 2 } });
    expect(b.zones).toEqual([]); expect(b.arrows).toEqual([]); expect(b.ball).toBeNull();
  });
  it('treats an unknown arrow or zone type as a neutral one, never as an alarming colour', () => {
    const b = P.sanitizeBoard({ arrows: [{ x1: 1, y1: 1, x2: 2, y2: 2, t: 'made-up' }], zones: [{ x: 1, y: 1, w: 2, h: 2, kind: 'made-up' }] });
    expect(b.arrows[0].t).toBe('line'); expect(b.zones[0].kind).toBe('weak');
  });
  it('accepts null without throwing', () => {
    expect(P.sanitizeBoard(null)).toEqual({ players: [], arrows: [], zones: [], ball: null });
  });
});

describe('the shape network links each player to the nearest team-mates', () => {
  it('links two each without duplicates', () => {
    const pts = [{ x: 0, z: 0 }, { x: 1, z: 0 }, { x: 10, z: 0 }, { x: 11, z: 0 }];
    const links = P.nearestLinks(pts, 1);
    expect(links).toEqual(expect.arrayContaining([[0, 1], [2, 3]]));
    expect(new Set(links.map((l: number[]) => l.join(':'))).size).toBe(links.length);
  });
});

describe('rendering standards', () => {
  it('has a low, a medium and a high tier, each costing no less than the one below it', () => {
    const Q = T3D.QUALITY;
    expect(Object.keys(Q)).toEqual(['low', 'medium', 'high']);
    expect(Q.low.tex).toBeLessThan(Q.medium.tex); expect(Q.medium.tex).toBeLessThan(Q.high.tex);
    expect(Q.low.shadowMap).toBe(0); expect(Q.low.glow).toBe(false); expect(Q.low.stands).toBe(false);
    expect(Q.low.maxDpr).toBeLessThanOrEqual(Q.medium.maxDpr); expect(Q.medium.maxDpr).toBeLessThanOrEqual(Q.high.maxDpr);
  });
  it('chooses a tier from what the device reports, and a saving-data or weak device gets the low one', () => {
    expect(P.chooseQuality({ cores: 8, memory: 8 })).toBe('high');
    expect(P.chooseQuality({ cores: 8, memory: 8, coarse: true })).toBe('medium');
    expect(P.chooseQuality({ cores: 2, memory: 8 })).toBe('low');
    expect(P.chooseQuality({ cores: 8, memory: 8, saveData: true })).toBe('low');
    expect(P.chooseQuality({})).toBe('medium');
  });
  it('adaptive resolution renders fewer pixels below the frame budget, more above it, and holds between', () => {
    expect(P.nextScale(20, 1, 0.5, 2.5)).toBe(1.25);
    expect(P.nextScale(60, 1, 0.5, 2.5)).toBe(0.875);
    expect(P.nextScale(52, 1, 0.5, 2.5)).toBe(1);
    expect(P.nextScale(20, 2.5, 0.5, 2.5)).toBe(2.5);
    expect(P.nextScale(60, 0.5, 0.5, 2.5)).toBe(0.5);
    expect(P.nextScale(NaN, 1, 0.5, 2.5)).toBe(1);
  });
  it('fits the whole pitch: a narrow (phone) viewport puts the camera further back than a wide one', () => {
    expect(P.fitRadius(0.6, 1)).toBeGreaterThan(P.fitRadius(1.8, 1));
  });
  it('draws arrows and zones in the 2D board’s own colours, so both views read alike', () => {
    const appCss = read('public/app.css');
    expect(appCss).toMatch(/\.sqsim-zone--press\{[^}]*rgba\(248,113,113/);
    expect(P.ZONE_RGB.press).toEqual([248, 113, 113]);
    expect(P.ARROW_RGB.pass).toEqual([56, 189, 248]);
    expect(APP).toMatch(/\['pass', '#38bdf8'\]/);
  });
});

describe('the engine owns the resilience every caller would otherwise re-solve', () => {
  it('handles context loss and restore, and redraws what it drew into textures', () => {
    expect(ENGINE).toMatch(/onContextLostObservable\.add/);
    expect(ENGINE).toMatch(/onContextRestoredObservable\.add\(function \(\) \{[^}]*drawPitch\(\)/);
  });
  it('renders on demand, and keeps rendering until shaders have compiled', () => {
    expect(ENGINE).toMatch(/if \(!\(dirty \|\| busy \|\| inertial\(\) \|\| now < activeUntil\)\)/);
    expect(ENGINE).toMatch(/if \(!warm\) \{ if \(scene\.isReady\(\)\)/);
  });
  it('honours reduced motion', () => {
    expect(ENGINE).toMatch(/prefers-reduced-motion: reduce/);
    expect(CSS).toMatch(/@media \(prefers-reduced-motion: reduce\)[\s\S]*\.t3d \{ animation: none; \}/);
  });
  it('returns null (the caller keeps its 2D board) when WebGL or Babylon is missing', () => {
    expect(ENGINE).toMatch(/if \(!host \|\| !B \|\| !supported\(\)\) return null;/);
  });
});

describe('the layer never moves what the reader did not move', () => {
  it('is absolutely positioned over its host and appears on opacity alone', () => {
    expect(CSS).toMatch(/\.t3d \{[^}]*position: absolute; inset: 0;/);
    expect(CSS).toMatch(/@keyframes t3d-in \{ from \{ opacity: 0; \} to \{ opacity: 1; \} \}/);
  });
  it('hides the host’s 2D layers instead of removing them, so the fallback keeps its measurements', () => {
    expect(CSS).toMatch(/\[data-t3d="on"\] \[data-t3d-2d\] \{ visibility: hidden; \}/);
  });
  it('mirrors its captions with logical properties and gives its controls 44 px targets on touch', () => {
    expect(CSS).not.toMatch(/\.t3d[^{]*\{[^}]*\b(left|right):/);
    expect(CSS).toMatch(/@media \(pointer: coarse\) \{\s*\.t3d-btn \{ min-width: 44px; min-height: 44px; \}/);
  });
  it('takes its colours from app.css’s official variables, as the platform dialog does: no literals, no Design Core namespace', () => {
    const code = CSS.replace(/\/\*[\s\S]*?\*\//g, '');
    expect(code).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(/i);
    expect(code).not.toMatch(/--fam-/);
    for (const v of ['--card', '--bd-2', '--tx', '--tx-2', '--radius', '--font']) expect(code).toContain('var(' + v + ')');
  });
});

describe('the Squad simulation hosts the stage', () => {
  const SIM = APP.slice(APP.indexOf('// ── Tactical 3D Stage on the simulation board'), APP.indexOf('function sqSimReplay()'));
  it('feeds it the scene the 2D board enters, from the formation model, and says the positions are a model', () => {
    expect(APP).toMatch(/_sq3dSync\(!!instant\);\n\}\nfunction _sqSimInit/);
    expect(SIM).toMatch(/provenance: 'Formation model — not tracking data'/);
    expect(SIM).toMatch(/M\.my\.players\.concat\(M\.opp\.players\)/);
  });
  it('disposes it whenever the board is torn down', () => {
    expect(APP).toMatch(/function _sqSimStop\(\) \{[^\n]*_sq3dDispose\(\); \}/);
  });
  it('marks the 2D board and wires every control through the delegated action handler', () => {
    expect(APP).toMatch(/<div class="sqsim-cam" data-role="cam" data-t3d-2d>/);
    for (const a of ['sqSim3d', 'sqSim3dCam', 'sqSim3dFull']) {
      expect(SIM).toMatch(new RegExp('data-action="' + a + '"'));
      expect(APP).toMatch(new RegExp("case '" + a + "':"));
    }
  });
  it('loads Babylon once, shared with the drill engine', () => {
    expect(APP).toMatch(/\(window\.BABYLON \? function \(f\) \{ f\(true\); \} : function \(f\) \{ _famScript\('\/vendor\/babylon\.js', f\); \}\)/);
    expect((APP.match(/'\/vendor\/babylon\.js'/g) || []).length).toBe(2);
  });
  it('names its controls by what they show (WCAG 2.5.3) and keeps state in aria-pressed', () => {
    expect(SIM).toMatch(/data-mode="2d" aria-pressed="true" title="2D board">2D<\/button>/);
    expect(SIM).toMatch(/aria-label="Reset view" title="Reset view"/);
  });
});

describe('nothing runs on a disposed stage', () => {
  it('stops the frame as soon as a finished camera move disposes the stage (the 2D hand-back)', () => {
    expect(ENGINE).toMatch(/fin\(\); if \(disposed\) return false; \}/);
    expect(ENGINE).toMatch(/busy = step\(now\);\s*if \(disposed\) return;/);
    expect(ENGINE).toMatch(/if \(net && net\.isDisposed\(\)\) net = null;/);
  });
});

describe('the drill engine (Training) follows the same rendering standards', () => {
  const DE = read('public/de3d.js');
  it('reads the shared standards table rather than keeping its own', () => {
    expect(DE).toMatch(/var STD = \(window\.FamTactical3D && window\.FamTactical3D\.standards\) \|\| null;/);
    expect(T3D.standards.QUALITY).toBe(T3D.QUALITY);
    expect(APP).toMatch(/_famScript\('\/tactical-3d\/tactical-3d\.js' \+ \(v \? '\?v=' \+ v : ''\), function \(\) \{\s*inject\('\/de3d\.js'/);
  });
  it('draws nothing while a drill is paused and settled, and keeps drawing until shaders compile', () => {
    expect(DE).toMatch(/if \(!playing && performance\.now\(\) > activeUntil && scene\.isReady\(\)\) return;/);
    expect(DE).toMatch(/function updateFrame\(snap\) \{\s*poke\(\);/);
  });
  it('draws the stage’s own original footballer, never a second figure or a third-party file (W5)', () => {
    expect(DE).toContain('FIG = window.FamTactical3D.figures(B, scene, engine,');
    expect(DE).toMatch(/kitFor\(pl\.team\)\.createInstance\('de_body' \+ idx\)/);
    expect(DE).not.toMatch(/SceneLoader|player\.glb|CesiumMan|instantiateModelsToScene/);
    expect(APP).not.toMatch(/babylonjs\.loaders/);
    expect(typeof T3D.figures).toBe('function');
    // and the test figure and its loader are gone from the vendor directory, not merely unreferenced
    for (const f of ['player.glb', 'babylonjs.loaders.min.js']) expect(fs.existsSync(path.join(__dirname, '..', 'public', 'vendor', f))).toBe(false);
    // a paused drill stands as modelled; a run's cadence moves in steps so the stride does not stutter
    expect(DE).toMatch(/var cps = !playing \|\| !\(speed > 0\.6\) \? 0 :/);
  });
  it('caps the pixel ratio per tier, steers resolution while playing, and survives a lost context', () => {
    expect(DE).toMatch(/1 \/ Math\.min\(window\.devicePixelRatio \|\| 1, tier\.maxDpr\)/);
    expect(DE).toMatch(/STD\.nextScale\(engine\.getFps\(\), scaleNow, scaleMin, STD\.SCALE_MAX\)/);
    expect(DE).toMatch(/onContextLostObservable\.add\(function \(\) \{ lost = true; \}\)/);
  });
});

describe('the footballer runs on an original rig, baked once (W12)', () => {
  const I = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  const per = (P.RIG.length + 1) * 16;
  const apply = (m: number[], v: number[]) => [0, 1, 2].map((j) => v[0] * m[j] + v[1] * m[4 + j] + v[2] * m[8 + j] + m[12 + j]);
  it('stands exactly as modelled in frame 0: every bone at rest', () => {
    const data = P.bakeRig();
    expect(data.length).toBe(per * P.TOTAL_FRAMES);
    expect(Array.from(data.slice(0, per) as ArrayLike<number>).every((v, i) => Math.abs(v - I[i % 16]) < 1e-6)).toBe(true);
    expect(Array.from(data).every(Number.isFinite)).toBe(true);
  });
  it('closes the stride: the frame after the last is the first again', () => {
    const a = P.poseMatrices(P.runPose(0)), b = P.poseMatrices(P.runPose(2 * Math.PI));
    a.forEach((m: number[], i: number) => m.forEach((v, k) => expect(v).toBeCloseTo(b[i][k], 6)));
  });
  it('swings the legs in counter-phase and the arms against the legs', () => {
    const at = (phase: number) => P.poseMatrices(P.runPose(phase));
    const foot = (ms: number[][], side: 'L' | 'R') => apply(ms[side === 'L' ? 8 : 10], [side === 'L' ? -0.115 : 0.115, 0.04, 0.04]);
    const hand = (ms: number[][], side: 'L' | 'R') => apply(ms[side === 'L' ? 4 : 6], [side === 'L' ? -0.3 : 0.3, 0.92, 0.03]);
    const q = at(Math.PI / 2);   // left thigh forward
    expect(foot(q, 'L')[2]).toBeGreaterThan(0.3);
    expect(foot(q, 'R')[2]).toBeLessThan(-0.3);
    expect(hand(q, 'L')[2]).toBeLessThan(hand(q, 'R')[2]);
    const r = at(3 * Math.PI / 2);   // right thigh forward
    expect(foot(r, 'R')[2]).toBeGreaterThan(0.3);
    expect(foot(r, 'L')[2]).toBeLessThan(-0.3);
  });
  it('keeps every foot above the ground through the stride', () => {
    for (let f = 0; f < P.RUN_FRAMES; f++) {
      const ms = P.poseMatrices(P.runPose(2 * Math.PI * f / P.RUN_FRAMES));
      [[8, -0.115], [10, 0.115]].forEach(([b, x]) => expect(apply(ms[b], [x, 0, 0.04])[1]).toBeGreaterThan(-0.05));
    }
  });
  it('opens each looping range with a lead-in copy of its first pose (the shader skips it after one loop)', () => {
    const at = (f: number) => Array.from(P.bakeRig().slice(f * per, (f + 1) * per));
    expect(at(P.RUN_RANGE[0])).toEqual(at(P.RUN_RANGE[0] + 1));
    expect(at(P.KICK_RANGE[0])).toEqual(at(P.KICK_RANGE[0] + 1));
    expect(P.KICK_RANGE[0]).toBe(P.RUN_RANGE[1] + 1);
    expect(P.TOTAL_FRAMES).toBe(P.KICK_RANGE[1] + 1);
  });
  it('strikes from rest and returns to rest, the right foot swinging through to the front', () => {
    const rest = P.poseMatrices(null);
    [0, 1].forEach((u) => P.poseMatrices(P.kickPose(u)).forEach((m: number[], i: number) => m.forEach((v, k) => expect(v).toBeCloseTo(rest[i][k], 6))));
    const lift = P.poseMatrices(P.kickPose(0.25)), through = P.poseMatrices(P.kickPose(0.45));
    const toe = (ms: number[][]) => apply(ms[10], [0.115, 0.04, 0.16]);
    expect(toe(lift)[2]).toBeLessThan(-0.2);      // back-lift: the foot behind the body
    expect(toe(through)[2]).toBeGreaterThan(0.3); // through the ball: in front
  });
  it('starts the strike on its first frame whatever the shared clock reads', () => {
    [0.3, 5.7, 123.45].forEach((t) => {
      const fps = 20, total = P.KICK_RANGE[1] - P.KICK_RANGE[0] + 1, T = t * fps / total, n = T < 1 ? total : total - 1;
      const off = P.startOffset(P.KICK_RANGE, fps, t), frame = Math.floor(((T - Math.floor(T)) * n + off) % n);
      expect(frame).toBe(0);
    });
  });
  it('gives the ball to the nearest player within reach, and only for a pass', () => {
    const players = [{ x: 0, z: 0 }, { x: 2, z: 0 }, { x: 10, z: 0 }];
    expect(P.striker(players, { x: 1.6, z: 0 }, { x: 20, z: 0 })).toBe(1);
    expect(P.striker(players, { x: 30, z: 0 }, { x: 50, z: 0 })).toBe(-1);   // nobody within reach
    expect(P.striker(players, { x: 0, z: 0 }, { x: 3, z: 0 })).toBe(-1);    // a touch, not a pass
    expect(P.striker(players, null, { x: 3, z: 0 })).toBe(-1);
  });
  it('runs only for a move longer than a step, at a cadence bounded either way', () => {
    expect(P.runFor(1, 900)).toBeNull();
    expect(P.runFor(10, 0)).toBeNull();
    const slow = P.runFor(3, 6000), fast = P.runFor(60, 400);
    expect(slow.fps).toBeCloseTo(1.1 * P.RUN_FRAMES, 6);
    expect(fast.fps).toBeCloseTo(2.4 * P.RUN_FRAMES, 6);
  });
  it('turns toward the run early and back to the set facing on arrival', () => {
    expect(P.turnWeight(0)).toBe(0);
    expect(P.turnWeight(0.5)).toBe(1);
    expect(P.turnWeight(1)).toBe(0);
    expect(P.lerpAngle(3, -3, 1)).toBeCloseTo(-3 + 2 * Math.PI, 6);   // the short way round, never a full spin
  });
  it('keeps every kit one mesh and one draw call: the rig rides the instances, reduced motion stands still', () => {
    expect(ENGINE).toMatch(/registerInstancedBuffer\('bakedVertexAnimationSettingsInstanced', 4\)/);
    expect(ENGINE).toMatch(/if \(!reduced && engine\.getCaps\(\)\.textureFloat/);
    expect(ENGINE).toMatch(/\.createInstance\('t3dBody' \+ i\)/);
    expect(ENGINE).not.toMatch(/\.clone\('t3dBody/);
  });
});

describe('the shirt number is printed on the back and moves with the trunk (W12)', () => {
  const fn = ENGINE.slice(ENGINE.indexOf('function shirtNumber('), ENGINE.indexOf('function drawLabel('));
  it('a player with no number, and an official, wear none: nothing is invented', () => {
    expect(fn).toContain("if (!p.num || p.side === 'other') return null;");
  });
  it('is bound whole to the spine and plays the figure’s own baked frames, never a second bake', () => {
    expect(fn).toContain('idx.push(1, 0, 0, 0); wt.push(1, 0, 0, 0);');
    expect(fn).toContain('mgr.texture = vat.texture;');
    expect(fn).not.toMatch(/bakeRig\(|CreateRGBATexture/);
    expect(ENGINE).toContain('if (o.shirt && o.shirt.mgr) o.shirt.mgr.setAnimationParameters(v.x, v.y, v.z, v.w);');
    expect(ENGINE).toMatch(/vat\.time = \(now - vatBorn\) \/ 1000; for \(var si = 0; si < P\.length; si\+\+\) if \(P\[si\]\.shirt && P\[si\]\.shirt\.mgr\) P\[si\]\.shirt\.mgr\.time = vat\.time;/);
  });
  it('reads on every kit, and leaving disposes the plate but not the shared bake', () => {
    expect(fn).toMatch(/c\.fillStyle = light \? '#0b1226' : '#ffffff';/);
    expect(ENGINE).toContain('if (o.shirt) { o.shirt.tex.dispose(); o.shirt.mat.dispose(); if (o.shirt.mgr) o.shirt.mgr.dispose(); }');
    expect(ENGINE).not.toMatch(/shirt\.mgr\.dispose\(true\)/);
  });
});

describe('the Neural Digital Twin draws on the same rendering standards (W7)', () => {
  const NT = fs.readFileSync(path.join(__dirname, '..', 'public', 'neural-twin', 'neural-twin.js'), 'utf8');
  it('caps the pixel ratio by the device tier, as the district engine does, and does not let Babylon adapt past it', () => {
    expect(NT).toContain('var STD = window.FamTactical3D && window.FamTactical3D.standards;');
    expect(NT).toMatch(/gl\.dpr = Math\.min\(window\.devicePixelRatio \|\| 1, STD \? STD\.QUALITY\[gl\.tier\]\.maxDpr : 1\.5\);/);
    expect(NT).toMatch(/new B\.Engine\(canvas, true, \{[^}]*\}, false\);\s*engine\.setHardwareScalingLevel\(1 \/ gl\.dpr\);/);
  });
  it('stops drawing on a lost context and draws again when it is restored', () => {
    expect(NT).toContain('engine.onContextLostObservable.add(function () { gl.lost = true; });');
    expect(NT).toContain('engine.onContextRestoredObservable.add(function () { gl.lost = false; gl.dirty = true; wake(); });');
    expect(NT).toMatch(/if \(document\.hidden \|\| gl\.lost \|\|/);
  });
});

describe('Design System Control shows the 3D standards it does not own (W3)', () => {
  const DSJ = fs.readFileSync(path.join(__dirname, '..', 'public', 'design-system', 'design-system.js'), 'utf8');
  const read = (p: string) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');
  it('reads the engine\'s own table, never a copy of its numbers', () => {
    expect(DSJ).toContain("function standards() { return window.FamTactical3D && window.FamTactical3D.standards ? window.FamTactical3D.standards : null; }");
    expect(DSJ).toContain("s.src = '/tactical-3d/tactical-3d.js';");
    const tab = DSJ.slice(DSJ.indexOf('function renderingTabHtml('), DSJ.indexOf('function tokensHtml('));
    expect(tab).toMatch(/var Q = S3\.QUALITY/);
    expect(tab).toContain('S3.FPS_LOW'); expect(tab).toContain('S3.FPS_HIGH'); expect(tab).toContain('S3.SCALE_MAX');
    // no tier figure is written into the room: every number on the tab comes from the table
    expect(tab).not.toMatch(/\b(1024|1536|2048|45|58|2\.5)\b/);
    expect(tab).toContain("emptyState('The 3D standards could not be read'");
  });
  it('is a fourth tab of Design Tokens, reachable by the arrow keys like the others', () => {
    expect(DSJ).toContain("var TAB_ORDER = ['tokens', 'layers', 'contrast', '3d'];");
    expect(DSJ).toContain('var order = TAB_ORDER;');
  });
  it('lists only views that really draw to the standards', () => {
    const list = DSJ.slice(DSJ.indexOf('var STD_VIEWS = ['), DSJ.indexOf('];', DSJ.indexOf('var STD_VIEWS = [')));
    const files = [...list.matchAll(/'(public\/[^']+\.js)'/g)].map((m) => m[1]);
    expect(files.length).toBe(4);
    for (const f of files) {
      const src = read(f);
      const reads = /FamTactical3D(?:\.standards|\.mount\()|chooseQuality\(\{ cores: navigator\.hardwareConcurrency/.test(src);
      expect(`${f}: ${reads}`).toBe(`${f}: true`);
    }
  });
  it('is in the room\'s catalogue in every official language', () => {
    for (const c of ['en', 'de', 'ar', 'es', 'fr']) {
      const d = JSON.parse(read(`public/design-system/i18n/${c}.json`));
      for (const k of ['3D rendering', 'Quality tiers', 'Adaptive resolution', 'Views that draw to these standards', 'The 3D standards could not be read']) expect(typeof d[k]).toBe('string');
    }
  });
});

describe('one stadium for every pitch scene: the stage and the drill draw the same bowl', () => {
  // A stand-in for the few Babylon calls the bowl makes: it records meshes, glow and the rim colour, nothing else.
  function fakeBabylon() {
    const made: any[] = [];
    const ctx = { fillStyle: '', fillRect() { /* drawn into nothing */ } };
    const mesh = (name: string) => { const m: any = { name, rotation: {}, position: { x: 0, y: 0, z: 0, set(x: number, y: number, z: number) { this.x = x; this.y = y; this.z = z; } } }; made.push(m); return m; };
    function Color3(this: any, r: number, g: number, b: number) { this.r = r; this.g = g; this.b = b; }
    function Material(this: any, name: string) { this.name = name; }
    function DynamicTexture(this: any) { this.getContext = () => ctx; this.update = () => undefined; }
    const B = { Color3, PBRMaterial: Material, StandardMaterial: Material, DynamicTexture, Texture: { WRAP_ADDRESSMODE: 1 },
      MeshBuilder: { CreateBox: (n: string) => mesh(n), CreateCylinder: (n: string) => mesh(n) } };
    return { B, made };
  }

  it('builds three tiers and a lit rim on each side, and four floodlights, and hands the lit parts to the glow', () => {
    const { B, made } = fakeBabylon();
    const glowed: any[] = [];
    const out = T3D.stadium(B, {}, { accent: [167, 139, 250], glowOn: (m: any) => { glowed.push(m); return m; } });
    expect(out.length).toBe(4 * 3 + 4 + 4 * 2);
    expect(out).toEqual(made);
    expect(glowed.map((m) => m.name).sort()).toEqual([...Array(4).fill('t3dLampM'), ...Array(4).fill('t3dRimStrip')]);
    for (const m of out) expect(m.isPickable).toBe(false);
    // every tier stands outside the 105 × 68 pitch: nothing of the bowl is on the field of play
    for (const m of out.filter((x: any) => x.name === 't3dTier')) expect(Math.abs(m.position.x) > 52.5 || Math.abs(m.position.z) > 34).toBe(true);
    const rim = out.find((m: any) => m.name === 't3dRimStrip');
    expect([rim.material.emissiveColor.r, rim.material.emissiveColor.g, rim.material.emissiveColor.b].map((v: number) => Math.round(v * 255))).toEqual([167, 139, 250]);
  });

  it('works without a glow layer', () => {
    const { B } = fakeBabylon();
    expect(T3D.stadium(B, {}, {}).length).toBe(24);
  });

  it('is the only bowl: the stage mounts it on a tier with stands, and builds no second one inline', () => {
    expect(ENGINE).toMatch(/if \(Q\.stands\) stadium\(B, scene, \{ accent: ACCENT, glowOn: glowOn \}\);/);
    expect((ENGINE.match(/CreateBox\('t3dTier'/g) || []).length).toBe(1);
    expect(T3D.QUALITY.low.stands).toBe(false);
  });

  it('the drill scene draws it on the tiers the shared standards give stands, and reports how many meshes it drew', () => {
    const DE = read('public/de3d.js');
    expect(DE).toMatch(/tierQ && tierQ\.stands && typeof window\.FamTactical3D\.stadium === 'function'/);
    // the rim keeps the identity violet: a drill's own colour can be red or green, which mean a state, not a place
    expect(DE).toMatch(/window\.FamTactical3D\.stadium\(B, scene, \{\}\)/);
    expect(DE).toMatch(/stands: standMeshes \}/);
    expect(DE).not.toMatch(/CreateBox\('t3dTier'/);
  });
});
