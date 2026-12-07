/* ════════════════════════════════════════════════════════════════════════════
   Familista — Tactical 3D Stage (shared, Babylon.js)

   One interactive 3D football pitch that any tactical surface can mount over its
   2D board: the Squad simulation first, then Match Centre, Training and Video
   Intelligence. It draws what the caller hands it — players, ball, tactical
   arrows, zones — and invents nothing: no position, statistic or track is
   generated here.

   What it owns, so callers do not each re-solve it:
     · camera: orbit, pan, zoom by mouse, wheel, one finger, two-finger pinch/pan
       and keyboard; presets (broadcast, tactical, top/orthographic, behind goal)
       with animated transitions; the top view is a true orthographic board.
     · picking: tap or click a player, or [ / ] on the keyboard; Escape clears.
     · rendering standards: quality tiers, adaptive resolution against a frame
       budget, render-on-demand (no GPU work while nothing moves), shadows, MSAA
       or FXAA, glow — each gated by tier (QUALITY below).
     · resilience: WebGL context loss and restore, idempotent dispose, and a
       null mount when WebGL is unavailable so the caller keeps its 2D board.
     · motion: transitions honour prefers-reduced-motion (instant when set).

   Coordinates are the caller's board units: x 0..100 along the pitch length
   (0 = own goal line, 100 = opponent's), y 0..100 across it (0 = top touchline
   of the 2D board). They map onto a 105 × 68 m pitch, centre origin, Y up.

   Loaded lazily after /vendor/babylon.js. Pure helpers are exported for Node so
   tests can pin the geometry without a GPU.
   ════════════════════════════════════════════════════════════════════════════ */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.FamTactical3D = api;
})(typeof window !== 'undefined' ? window : this, function () {
  'use strict';

  // ── rendering standards (Design System Control reads these through the docs) ──
  var PITCH = { L: 105, W: 68 };
  var QUALITY = {
    low:    { tex: 1024, shadowMap: 0,    msaa: false, fxaa: true,  glow: false, stands: false, maxDpr: 1,   segs: 10 },
    medium: { tex: 1536, shadowMap: 1024, msaa: true,  fxaa: false, glow: false, stands: true,  maxDpr: 1.5, segs: 14 },
    high:   { tex: 2048, shadowMap: 2048, msaa: true,  fxaa: true,  glow: true,  stands: true,  maxDpr: 2,   segs: 18 }
  };
  // Frame budget the adaptive resolution steers toward: below FPS_LOW it renders fewer pixels, above FPS_HIGH more.
  var FPS_LOW = 45, FPS_HIGH = 58, SCALE_STEP_UP = 0.25, SCALE_STEP_DOWN = 0.125, SCALE_MAX = 2.5;
  // Arrow and zone colours are the 2D board's own (sqsim-ar--*, sqsim-zone--* in app.css), so both views read alike.
  var ARROW_RGB = { pass: [56, 189, 248], press: [248, 113, 113], run: [96, 165, 250], counter: [251, 191, 36], overlap: [167, 139, 250],
    def: [94, 234, 212], 'switch': [226, 232, 240], opp: [232, 121, 249], line: [226, 232, 240] };
  var DASHED = { run: 1, overlap: 1, def: 1 };
  var ZONE_RGB = { half: [96, 165, 250], central: [244, 183, 64], overload: [74, 222, 128], weak: [148, 163, 184], between: [167, 139, 250],
    shadow: [120, 150, 200], strong: [34, 197, 94], danger: [248, 113, 113], poss: [52, 215, 122], press: [248, 113, 113], block: [200, 130, 250] };
  var VIEWS = {
    broadcast: { alpha: -Math.PI / 2, beta: 1.0, fit: 1.08, tx: 0, ortho: false },
    tactical:  { alpha: -Math.PI / 2, beta: 0.62, fit: 1.0, tx: 0, ortho: false },
    top:       { alpha: -Math.PI / 2, beta: 0.0001, fit: 1.0, tx: 0, ortho: true },
    behind:    { alpha: Math.PI, beta: 1.12, fit: 0.78, tx: 8, ortho: false }
  };
  var FOV = 0.8;

  // ── pure helpers ──────────────────────────────────────────────────────────
  function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }
  function num(v, d) { v = +v; return isFinite(v) ? v : d; }
  function smoother(u) { u = clamp(u, 0, 1); return u * u * u * (u * (u * 6 - 15) + 10); }

  // ── the footballer's rig: eleven rigid bones, each part of the figure bound whole to one. The poses are original and
  //    computed here (no captured or third-party motion); they are baked once into a vertex-animation texture, so every
  //    player stays an instance of their kit's one mesh and each runs at their own phase and cadence. Frame 0 is the
  //    standing figure exactly as modelled (every bone at rest); frames 1..RUN_FRAMES are one running stride. ──
  var RIG = [   // [name, parent, pivot x, y, z] in the figure's own metres (1.8 m tall, facing +z)
    ['pelvis', -1, 0, 0.88, 0], ['spine', 0, 0, 0.95, 0], ['head', 1, 0, 1.5, 0],
    ['upperArmL', 1, -0.24, 1.45, 0], ['foreArmL', 3, -0.29, 1.2, 0.02], ['upperArmR', 1, 0.24, 1.45, 0], ['foreArmR', 5, 0.29, 1.2, 0.02],
    ['thighL', 0, -0.1, 0.84, 0], ['shinL', 7, -0.11, 0.43, 0], ['thighR', 0, 0.1, 0.84, 0], ['shinR', 9, 0.11, 0.43, 0]
  ];
  var RUN_FRAMES = 24, KICK_FRAMES = 12;
  // The baked frames. The shader never shows the first frame of a looping range once its clock passes one loop, so
  // each range opens with a lead-in copy of its first pose: 0 rest · 1 lead-in, 2..25 the stride · 26 lead-in,
  // 27..38 the strike.
  var RUN_RANGE = [1, RUN_FRAMES + 1], KICK_RANGE = [RUN_FRAMES + 2, RUN_FRAMES + 2 + KICK_FRAMES], TOTAL_FRAMES = KICK_RANGE[1] + 1;
  /** A keyed track: [u, value] pairs, eased between keys. */
  function track(keys, u) {
    for (var i = 1; i < keys.length; i++) if (u <= keys[i][0]) { var a = keys[i - 1], b = keys[i]; return a[1] + (b[1] - a[1]) * smoother((u - a[0]) / ((b[0] - a[0]) || 1)); }
    return keys[keys.length - 1][1];
  }
  /** The strike, u 0..1: the right leg lifts back, swings through the ball and follows through; the left arm opens for balance. */
  function kickPose(u) {
    var r = RIG.map(function () { return [0, 0, 0]; });
    var elbow = track([[0, 0], [0.3, -0.6], [0.8, -0.5], [1, 0]], u);
    r[1] = [track([[0, 0], [0.3, 0.12], [0.5, -0.08], [1, 0]], u), track([[0, 0], [0.3, -0.22], [0.55, 0.2], [1, 0]], u), 0];
    r[3] = [track([[0, 0], [0.35, 0.15], [1, 0]], u), 0, track([[0, 0], [0.35, -0.85], [0.75, -0.6], [1, 0]], u)];
    r[5] = [track([[0, 0], [0.3, -0.4], [0.55, 0.45], [1, 0]], u), 0, track([[0, 0], [0.35, 0.35], [1, 0]], u)];
    r[4] = [elbow, 0, 0]; r[6] = [elbow, 0, 0];
    r[7] = [track([[0, 0], [0.4, -0.12], [1, 0]], u), 0, 0]; r[8] = [track([[0, 0], [0.4, 0.3], [1, 0]], u), 0, 0];
    r[9] = [track([[0, 0], [0.25, 0.7], [0.45, -0.85], [0.7, -0.6], [1, 0]], u), 0, 0];
    r[10] = [track([[0, 0], [0.25, 1.25], [0.42, 0.15], [0.7, 0.25], [1, 0]], u), 0, 0];
    return { rot: r, rise: 0 };
  }
  /** One pose: per bone [pitch, yaw, roll] in radians, plus the pelvis rise. Positive pitch tips a hanging limb backwards. */
  function runPose(phase) {
    var s = Math.sin(phase), c = Math.cos(phase), flex = function (v) { return 0.28 + 1.05 * Math.max(0, v); };
    var r = RIG.map(function () { return [0, 0, 0]; });
    r[0] = [0, -0.08 * s, 0];                            // the hips turn against the shoulders
    r[1] = [0.2, 0.11 * s, 0];                           // the trunk leans into the run
    r[2] = [-0.16, -0.05 * s, 0];                        // the head stays level, eyes forward
    r[3] = [0.6 * s, 0, 0]; r[5] = [-0.6 * s, 0, 0];      // arms swing against the legs
    r[4] = [-1.2 - 0.18 * s, 0, 0]; r[6] = [-1.2 + 0.18 * s, 0, 0];   // elbows bent near a right angle
    r[7] = [-0.72 * s - 0.08, 0, 0]; r[9] = [0.72 * s - 0.08, 0, 0];  // thighs: left forward while sin > 0
    r[8] = [flex(c + 0.15), 0, 0]; r[10] = [flex(-c + 0.15), 0, 0];   // the knee folds as its leg swings through
    return { rot: r, rise: 0.035 * Math.cos(2 * phase) };
  }
  // 4 × 4 matrices in Babylon's layout (row vectors, translation in [12..14], left-handed rotations)
  function mMul(a, b) { var o = new Array(16); for (var i = 0; i < 4; i++) for (var j = 0; j < 4; j++) { var v = 0; for (var k = 0; k < 4; k++) v += a[i * 4 + k] * b[k * 4 + j]; o[i * 4 + j] = v; } return o; }
  function mT(x, y, z) { return [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1]; }
  function mRot(p, y, r) {
    var a = Math.cos(p), b = Math.sin(p), cy = Math.cos(y), sy = Math.sin(y), cr = Math.cos(r), sr = Math.sin(r);
    var X = [1, 0, 0, 0, 0, a, b, 0, 0, -b, a, 0, 0, 0, 0, 1], Y = [cy, 0, -sy, 0, 0, 1, 0, 0, sy, 0, cy, 0, 0, 0, 0, 1], Z = [cr, sr, 0, 0, -sr, cr, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
    return mMul(mMul(X, Y), Z);
  }
  /** Each bone's skinning matrix for a pose: model space at rest → model space posed. Identity at rest. */
  function poseMatrices(pose) {
    var out = [];
    RIG.forEach(function (b, i) {
      var q = pose ? pose.rot[i] : [0, 0, 0], local = mMul(mMul(mT(-b[2], -b[3], -b[4]), mRot(q[0], q[1], q[2])), mT(b[2], b[3], b[4]));
      if (i === 0 && pose) local = mMul(local, mT(0, pose.rise, 0));
      out.push(b[1] < 0 ? local : mMul(local, out[b[1]]));
    });
    return out;
  }
  /** The baked texture's data: frame-major, (bones + 1) matrices a frame (the last is identity, as Babylon lays it out). */
  function poseAt(f) {
    if (f === 0) return null;
    if (f <= RUN_RANGE[1]) return runPose(2 * Math.PI * Math.max(0, f - RUN_RANGE[0] - 1) / RUN_FRAMES);
    return kickPose(Math.max(0, f - KICK_RANGE[0] - 1) / (KICK_FRAMES - 1));
  }
  function bakeRig() {
    var per = (RIG.length + 1) * 16, data = new Float32Array(per * TOTAL_FRAMES), I = mT(0, 0, 0);
    for (var f = 0; f < TOTAL_FRAMES; f++) poseMatrices(poseAt(f)).concat([I]).forEach(function (m, b) { data.set(m, f * per + b * 16); });
    return data;
  }
  /** The VAT offset that makes a range start on its first shown frame now (the shader's clock is global). */
  function startOffset(range, fps, time) {
    var total = range[1] - range[0] + 1, T = time * fps / total, n = T < 1 ? total : total - 1;
    return (n - (T - Math.floor(T)) * n) % n;
  }
  /** Who strikes the ball in a move: the nearest player within reach of where it starts, when it travels a pass. */
  function striker(players, from, to) {
    if (!from || !to || Math.hypot(to.x - from.x, to.z - from.z) < 5) return -1;
    var best = -1, bd = 3;
    players.forEach(function (p, i) { var d = Math.hypot(p.x - from.x, p.z - from.z); if (d < bd) { bd = d; best = i; } });
    return best;
  }
  /** The run a move asks for: none for a step, otherwise a cadence that keeps the stride honest over the distance. */
  function runFor(distance, ms) {
    if (!(distance > 1.5) || !(ms > 0)) return null;
    var cps = clamp(distance / (ms / 1000) / 6.5, 1.1, 2.4);   // stride cycles a second (≈ 6.5 board-metres a cycle at the figure's scale)
    return { fps: cps * RUN_FRAMES };
  }
  /** How far a runner has turned toward their heading at a point of the move: in early, out late, so they arrive facing as set. */
  function turnWeight(u) { return clamp(Math.min(u / 0.18, (1 - u) / 0.22), 0, 1); }
  function lerpAngle(a, b, w) { var d = Math.atan2(Math.sin(b - a), Math.cos(b - a)); return a + d * w; }
  /** Board units → world metres: x along the length, z across (top of the 2D board is +z, far from the default camera). */
  function toWorld(x, y) { return { x: (clamp(num(x, 50), 0, 100) / 100 - 0.5) * PITCH.L, z: (0.5 - clamp(num(y, 50), 0, 100) / 100) * PITCH.W }; }
  /** Points along an arrow: two for straight, a quadratic Bézier bowed to the left of travel for curved (the 2D board's bend). */
  function arrowPoints(a, segs) {
    var p0 = toWorld(a.x1, a.y1), p2 = toWorld(a.x2, a.y2);
    if (!a.c) return [p0, p2];
    var mx = (p0.x + p2.x) / 2, mz = (p0.z + p2.z) / 2, dx = p2.x - p0.x, dz = p2.z - p0.z, l = Math.sqrt(dx * dx + dz * dz) || 1;
    var bend = Math.min(9, l * 0.28), c = { x: mx - dz / l * bend, z: mz + dx / l * bend }, out = [], n = Math.max(4, segs | 0);
    for (var i = 0; i <= n; i++) { var t = i / n, k = 1 - t; out.push({ x: k * k * p0.x + 2 * k * t * c.x + t * t * p2.x, z: k * k * p0.z + 2 * k * t * c.z + t * t * p2.z }); }
    return out;
  }
  /** Pick a tier from what the browser will say about the device. Unknown values read as mid-range. */
  function chooseQuality(hw) {
    hw = hw || {};
    var cores = num(hw.cores, 4), mem = num(hw.memory, 4);
    if (hw.saveData || cores <= 2 || mem <= 2) return 'low';
    if (hw.coarse || cores <= 4 || mem <= 4) return 'medium';
    return 'high';
  }
  /** Adaptive resolution: hardware scaling level (1 = native pixels, 2 = half) for the measured frame rate. */
  function nextScale(fps, level, min, max) {
    if (!(fps > 0)) return level;
    if (fps < FPS_LOW && level < max) return Math.min(max, level + SCALE_STEP_UP);
    if (fps > FPS_HIGH && level > min) return Math.max(min, level - SCALE_STEP_DOWN);
    return level;
  }
  /** Radius at which the whole pitch (with a margin) fits a viewport of this aspect at the stage's field of view. A tilted
   *  camera sees the pitch's width foreshortened by cos(beta), so a wide, short stage can come closer than a top view. */
  function fitRadius(aspect, fit, beta) {
    aspect = aspect > 0.2 ? aspect : 1.6;
    var c = Math.cos(beta || 0), depth = (PITCH.W + 8) / 2 * (c > 0.99 ? 1 : Math.max(0.45, c) * 1.5);
    var halfH = Math.max(depth, ((PITCH.L + 8) / 2) / aspect);
    return halfH / Math.tan(FOV / 2) * (fit || 1);
  }
  /** Each player's k nearest team-mates (the 2D board's shape network), as index pairs without duplicates. */
  function nearestLinks(pts, k) {
    var seen = {}, out = [];
    for (var i = 0; i < pts.length; i++) {
      var d = [];
      for (var j = 0; j < pts.length; j++) { if (j === i) continue; var dx = pts[i].x - pts[j].x, dz = pts[i].z - pts[j].z; d.push([dx * dx + dz * dz, j]); }
      d.sort(function (a, b) { return a[0] - b[0]; });
      for (var q = 0; q < k && q < d.length; q++) { var a = Math.min(i, d[q][1]), b = Math.max(i, d[q][1]), key = a + ':' + b; if (!seen[key]) { seen[key] = 1; out.push([a, b]); } }
    }
    return out;
  }
  /** Keep only what can be drawn: finite coordinates, known sides; everything else is dropped, never guessed. */
  function sanitizeBoard(b) {
    b = b || {};
    var players = (Array.isArray(b.players) ? b.players : []).filter(function (p) { return p && isFinite(+p.x) && isFinite(+p.y) && (p.side === 'home' || p.side === 'away' || p.side === 'other'); })
      .map(function (p) { return { x: +p.x, y: +p.y, side: p.side, num: p.num == null ? '' : String(p.num).slice(0, 3), role: p.role == null ? '' : String(p.role).slice(0, 6), name: p.name == null ? '' : String(p.name).slice(0, 40), hl: !!p.hl }; });
    var arrows = (Array.isArray(b.arrows) ? b.arrows : []).filter(function (a) { return a && [a.x1, a.y1, a.x2, a.y2].every(function (v) { return isFinite(+v); }); })
      .map(function (a) { return { x1: +a.x1, y1: +a.y1, x2: +a.x2, y2: +a.y2, t: ARROW_RGB[a.t] ? a.t : 'line', c: !!a.c }; });
    var zones = (Array.isArray(b.zones) ? b.zones : []).filter(function (z) { return z && [z.x, z.y, z.w, z.h].every(function (v) { return isFinite(+v); }) && +z.w > 0 && +z.h > 0; })
      .map(function (z) { return { x: +z.x, y: +z.y, w: +z.w, h: +z.h, kind: ZONE_RGB[z.kind] ? z.kind : 'weak', label: z.label ? String(z.label).slice(0, 32) : '' }; });
    // `ground`: the caller knows where the ball meets the pitch, not how high it is, so it is drawn as a mark on the grass
    var ball = (b.ball && isFinite(+b.ball.x) && isFinite(+b.ball.y)) ? { x: +b.ball.x, y: +b.ball.y, ground: !!b.ball.ground } : null;
    return { players: players, arrows: arrows, zones: zones, ball: ball };
  }
  function supported() {
    if (typeof document === 'undefined') return false;
    try { var c = document.createElement('canvas'); return !!(window.WebGL2RenderingContext && c.getContext('webgl2')) || !!c.getContext('webgl'); } catch (e) { return false; }
  }
  function hexRgb(s, d) {
    s = String(s || '').trim(); var m = /^#([0-9a-f]{6})$/i.exec(s);
    if (m) { var n = parseInt(m[1], 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; }
    m = /^rgba?\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)/i.exec(s); return m ? [+m[1], +m[2], +m[3]] : d;
  }
  function el(tag, cls, attrs) { var e = document.createElement(tag); if (cls) e.className = cls; for (var k in (attrs || {})) e.setAttribute(k, attrs[k]); return e; }

  // ── the footballer (W12), for any Babylon scene: the tactical stage and the drill scene draw this one figure, so a
  //    drill's players are the same original, rigged and baked footballer as the board's (no second figure, no asset). ──
  function figures(B, scene, engine, o) {
    o = o || {};
    // ── footballer: an original, procedurally built figure (no third-party asset) — head and hair, shirt torso and
    //    sleeves, forearms, shorts, legs, socks and boots, vertex-coloured into ONE mesh per kit. Every player is an
    //    instance of their kit's figure, so 22 players cost one draw call per kit rather than two per player. ──
    function shade(rgb, k) { return [Math.round(rgb[0] * k), Math.round(rgb[1] * k), Math.round(rgb[2] * k)]; }
    function part(mesh, rgb, x, y, z, rx, rz, bone) {
      mesh.position.set(x || 0, y, z || 0); if (rx) mesh.rotation.x = rx; if (rz) mesh.rotation.z = rz;
      var n = mesh.getTotalVertices(), col = [], idx = [], wt = [], r = rgb[0] / 255, g = rgb[1] / 255, b = rgb[2] / 255;
      for (var k = 0; k < n; k++) { col.push(r, g, b, 1); idx.push(bone, 0, 0, 0); wt.push(1, 0, 0, 0); }
      mesh.setVerticesData(B.VertexBuffer.ColorKind, col);
      // the part moves whole with its bone (rigid skinning); the indices are read only when the rig is attached
      mesh.setVerticesData(B.VertexBuffer.MatricesIndicesKind, idx); mesh.setVerticesData(B.VertexBuffer.MatricesWeightsKind, wt);
      return mesh;
    }
    var SKIN = [205, 160, 128], HAIR = [38, 30, 26], BOOT = [24, 26, 32], seg = Math.max(8, (o.segs || 16) - 4);
    function footballer(name, shirt, shorts, socks) {
      var M = B.MeshBuilder, parts = [], cyl = function (h, dt, db) { return M.CreateCylinder(name + 'p', { height: h, diameterTop: dt, diameterBottom: db, tessellation: seg }, scene); };
      // bones (RIG): 0 pelvis, 1 spine, 2 head, 3/4 left upper arm and forearm, 5/6 right, 7/8 left thigh and shin, 9/10 right
      parts.push(part(M.CreateSphere(name + 'h', { diameter: 0.25, segments: seg }, scene), SKIN, 0, 1.66, 0, 0, 0, 2));
      var hair = part(M.CreateSphere(name + 'hr', { diameter: 0.262, segments: seg, slice: 0.55 }, scene), HAIR, 0, 1.675, 0, 0, 0, 2); parts.push(hair);
      parts.push(part(cyl(0.1, 0.1, 0.11), SKIN, 0, 1.52, 0, 0, 0, 1));
      var torso = part(cyl(0.56, 0.44, 0.34), shirt, 0, 1.22, 0, 0, 0, 1); torso.scaling.z = 0.78; parts.push(torso);
      [-1, 1].forEach(function (sd) {
        var arm = sd < 0 ? 3 : 5, leg = sd < 0 ? 7 : 9;
        parts.push(part(cyl(0.3, 0.13, 0.11), shirt, sd * 0.25, 1.33, 0, 0, sd * 0.2, arm));          // sleeve
        parts.push(part(cyl(0.3, 0.095, 0.075), SKIN, sd * 0.3, 1.06, 0.03, -0.15, sd * 0.1, arm + 1));  // forearm
        parts.push(part(cyl(0.4, 0.17, 0.12), SKIN, sd * 0.1, 0.62, 0, 0, sd * 0.05, leg));          // thigh / knee
        parts.push(part(cyl(0.34, 0.12, 0.09), socks, sd * 0.115, 0.27, 0, 0, 0, leg + 1));          // sock over the shin
        var boot = part(M.CreateBox(name + 'b', { width: 0.11, height: 0.08, depth: 0.25 }, scene), BOOT, sd * 0.115, 0.04, 0.04, 0, 0, leg + 1); parts.push(boot);
      });
      parts.push(part(cyl(0.24, 0.36, 0.4), shorts, 0, 0.86, 0, 0, 0, 0));
      var m = B.Mesh.MergeMeshes(parts, true, true); m.name = name;
      var mat = new B.PBRMaterial(name + 'M', scene); mat.albedoColor = new B.Color3(1, 1, 1); mat.metallic = 0; mat.roughness = 0.68;
      m.material = mat; m.isPickable = false; m.position.y = -50; m.isVisible = false;   // the template; instances are drawn
      if (vat) {
        m.skeleton = rig; m.numBoneInfluencers = 1; m.bakedVertexAnimationManager = vat;
        m.registerInstancedBuffer('bakedVertexAnimationSettingsInstanced', 4);
        m.instancedBuffers.bakedVertexAnimationSettingsInstanced = new B.Vector4(0, 0, 0, 0);
      }
      if (shadowGen) shadowGen.addShadowCaster(m);
      return m;
    }
    // The rig is attached only where the GPU can sample a float texture in the vertex stage; elsewhere every figure
    // stands as modelled, which is also what reduced motion shows.
    var rig = null, vat = null, vatBorn = performance.now(), reduced = !!o.reduced, shadowGen = o.shadowGen || null;
    if (!reduced && engine.getCaps().textureFloat && engine.getCaps().maxVertexTextureImageUnits > 0) {
      try {
        rig = new B.Skeleton('t3dRig', 't3dRig', scene);
        RIG.forEach(function (b) { new B.Bone('t3dBone-' + b[0], rig, null, B.Matrix.Identity()); });
        vat = new B.BakedVertexAnimationManager(scene);
        vat.texture = B.RawTexture.CreateRGBATexture(bakeRig(), (RIG.length + 1) * 4, TOTAL_FRAMES, scene, false, false,
          B.Texture.NEAREST_SAMPLINGMODE, B.Constants.TEXTURETYPE_FLOAT);
      } catch (e) { if (rig) rig.dispose(); rig = null; vat = null; }
    }
    return { make: footballer, shade: shade, rig: rig, vat: vat, born: vatBorn };
  }

  // ── the stadium, for any Babylon scene on the 105 × 68 pitch: tiered stands with a lit rim and four floodlights, kept
  //    low-poly. The tactical stage and the drill scene draw this one bowl; each skips it on a tier without stands.
  //    o.accent is the rim's colour, o.glowOn(mesh) lets a glow layer take the rim and lamps. Returns its meshes. ──
  function stadium(B, scene, o) {
    o = o || {};
    var out = [], glowOn = typeof o.glowOn === 'function' ? o.glowOn : function (m) { return m; };
    function c3(a, k) { k = k || 1; return new B.Color3(a[0] / 255 * k, a[1] / 255 * k, a[2] / 255 * k); }
    function pbr(name, rgb, rough) { var m = new B.PBRMaterial(name, scene); m.albedoColor = c3(rgb); m.metallic = 0; m.roughness = rough; return m; }
    function flat(name, rgb, alpha) {
      var m = new B.StandardMaterial(name, scene); m.disableLighting = true; m.emissiveColor = c3(rgb); m.alpha = alpha == null ? 1 : alpha;
      m.backFaceCulling = false; return m;
    }
    var standMat = pbr('t3dStand', [40, 52, 86], 0.85);
    var crowd = new B.DynamicTexture('t3dCrowd', { width: 512, height: 128 }, scene, true), cc = crowd.getContext(), cs = 11;
    function crnd() { cs = (cs * 16807) % 2147483647; return cs / 2147483647; }
    cc.fillStyle = '#0c1326'; cc.fillRect(0, 0, 512, 128);
    var tones = ['#2b3a66', '#3a4a7a', '#5b6aa0', '#8a95c0', '#c9cfe6', '#6d5aa8', '#2f6b8f'];
    for (var dI = 0; dI < 5200; dI++) { cc.fillStyle = tones[(crnd() * tones.length) | 0]; cc.fillRect(crnd() * 512, crnd() * 128, 2, 2); }
    crowd.update(); crowd.wrapU = crowd.wrapV = B.Texture.WRAP_ADDRESSMODE; crowd.uScale = 6; crowd.vScale = 1;
    standMat.albedoTexture = crowd; standMat.emissiveTexture = crowd; standMat.emissiveColor = new B.Color3(0.35, 0.38, 0.5);
    var rimMat = flat('t3dRim', o.accent || [167, 139, 250], 1);
    [[0, 1, PITCH.L + 30, 'z'], [0, -1, PITCH.L + 30, 'z'], [1, 0, PITCH.W + 30, 'x'], [-1, 0, PITCH.W + 30, 'x']].forEach(function (s) {
      var len = s[2], alongZ = s[3] === 'x';
      for (var tier = 0; tier < 3; tier++) {
        var box = B.MeshBuilder.CreateBox('t3dTier', { width: alongZ ? 6 : len + tier * 12, height: 3 + tier * 3.2, depth: alongZ ? len + tier * 12 : 6 }, scene);
        var off = (alongZ ? PITCH.L / 2 : PITCH.W / 2) + 9 + tier * 6;
        box.position.set(s[0] * off, (3 + tier * 3.2) / 2, s[1] * off); box.material = standMat; box.isPickable = false; out.push(box);
      }
      var rim = B.MeshBuilder.CreateBox('t3dRimStrip', { width: alongZ ? 0.5 : len + 24, height: 0.35, depth: alongZ ? len + 24 : 0.5 }, scene);
      var ro = (alongZ ? PITCH.L / 2 : PITCH.W / 2) + 9 + 12 + 3.2;
      rim.position.set(s[0] * ro, 9.6, s[1] * ro); rim.material = rimMat; rim.isPickable = false; glowOn(rim); out.push(rim);
    });
    var lampMat = flat('t3dLamp', [235, 240, 255], 1), poleMat = pbr('t3dPole', [40, 48, 66], 0.6);
    [[-1, -1], [1, -1], [-1, 1], [1, 1]].forEach(function (q) {
      var pole = B.MeshBuilder.CreateCylinder('t3dPoleM', { height: 30, diameter: 0.7, tessellation: 8 }, scene);
      pole.position.set(q[0] * (PITCH.L / 2 + 22), 15, q[1] * (PITCH.W / 2 + 22)); pole.material = poleMat; pole.isPickable = false; out.push(pole);
      var lamp = B.MeshBuilder.CreateBox('t3dLampM', { width: 5, height: 2.2, depth: 0.6 }, scene);
      lamp.position.set(pole.position.x, 30.5, pole.position.z); lamp.rotation.y = Math.atan2(q[0], q[1]); lamp.material = lampMat; lamp.isPickable = false; glowOn(lamp); out.push(lamp);
    });
    return out;
  }

  // ── the stage ─────────────────────────────────────────────────────────────
  function mount(host, opts) {
    opts = opts || {};
    var B = typeof window !== 'undefined' ? window.BABYLON : null;
    if (!host || !B || !supported()) return null;

    var reduced = opts.reducedMotion != null ? !!opts.reducedMotion
      : !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    var coarse = !!(window.matchMedia && window.matchMedia('(pointer: coarse)').matches);
    var tierName = (opts.quality && QUALITY[opts.quality]) ? opts.quality
      : chooseQuality({ cores: navigator.hardwareConcurrency, memory: navigator.deviceMemory, coarse: coarse, saveData: navigator.connection && navigator.connection.saveData });
    var Q = QUALITY[tierName];
    var colors = opts.colors || {};
    var HOME = hexRgb(colors.home, [52, 215, 122]), AWAY = hexRgb(colors.away, [232, 91, 208]), ACCENT = hexRgb(colors.accent, [167, 139, 250]);
    // `other`: a person the caller places on no team (an unassigned track, an official) — a neutral figure, outside both shapes
    var OTHER = hexRgb(colors.other, [148, 163, 184]);
    function sideRgb(side) { return side === 'home' ? HOME : side === 'away' ? AWAY : OTHER; }
    var labels = opts.labels || {};

    // DOM: one layer over the host's 2D board; it never changes the host's size.
    var wrap = el('div', 't3d' + (reduced ? ' t3d--still' : ''));
    var canvas = el('canvas', 't3d-canvas', { tabindex: '0', role: 'application', 'aria-roledescription': '3D pitch',
      'aria-label': '3D tactical pitch. Arrow keys orbit, plus and minus zoom, 0 resets the view, square brackets select a player.' });
    var live = el('div', 't3d-sr', { 'aria-live': 'polite', role: 'status' });
    var chip = el('div', 't3d-chip', { hidden: '' });
    var status = el('div', 't3d-status', { role: 'status', hidden: '' });
    var hint = el('div', 't3d-hint');
    hint.textContent = coarse ? 'Drag to orbit · Two fingers to pan or pinch to zoom' : 'Drag to orbit · Right-drag to pan · Scroll to zoom';
    var model = el('div', 't3d-model');
    model.textContent = opts.provenance || 'Model positions — not tracking data';
    wrap.appendChild(canvas); wrap.appendChild(model); wrap.appendChild(hint); wrap.appendChild(chip); wrap.appendChild(status); wrap.appendChild(live);
    host.appendChild(wrap);

    var engine, scene, cam, sun, shadowGen = null, glow = null, pipeline = null;
    try {
      engine = new B.Engine(canvas, Q.msaa, { stencil: true, preserveDrawingBuffer: !!opts.preserveDrawingBuffer, powerPreference: 'high-performance', doNotHandleContextLost: false }, false);
    } catch (e) { if (wrap.parentNode) wrap.parentNode.removeChild(wrap); return null; }
    var dpr = Math.min(window.devicePixelRatio || 1, Q.maxDpr), minScale = 1 / dpr, scale = minScale;
    engine.setHardwareScalingLevel(scale);
    scene = new B.Scene(engine);
    scene.clearColor = new B.Color4(0.02, 0.035, 0.08, 1);
    scene.skipPointerMovePicking = true;
    if (Q.stands) { scene.fogMode = B.Scene.FOGMODE_EXP2; scene.fogDensity = 0.0042; scene.fogColor = new B.Color3(0.03, 0.05, 0.11); }

    function c3(a, k) { k = k || 1; return new B.Color3(a[0] / 255 * k, a[1] / 255 * k, a[2] / 255 * k); }
    function pbr(name, rgb, rough, emis) {
      var m = new B.PBRMaterial(name, scene); m.albedoColor = c3(rgb); m.metallic = 0; m.roughness = rough == null ? 0.7 : rough;
      if (emis) m.emissiveColor = c3(rgb, emis); return m;
    }
    function flat(name, rgb, alpha) {
      var m = new B.StandardMaterial(name, scene); m.disableLighting = true; m.emissiveColor = c3(rgb); m.alpha = alpha == null ? 1 : alpha;
      m.backFaceCulling = false; return m;
    }

    // ── camera and input ──
    cam = new B.ArcRotateCamera('t3dCam', VIEWS.broadcast.alpha, VIEWS.broadcast.beta, 90, new B.Vector3(0, 0, 0), scene);
    cam.fov = FOV; cam.minZ = 0.5; cam.maxZ = 800;
    cam.lowerRadiusLimit = 18; cam.upperRadiusLimit = 220; cam.lowerBetaLimit = 0.0001; cam.upperBetaLimit = 1.38;
    cam.wheelDeltaPercentage = 0.012; cam.pinchDeltaPercentage = 0.004; cam.panningSensibility = 40; cam.panningDistanceLimit = 70;
    cam.angularSensibilityX = 900; cam.angularSensibilityY = 900; cam.inertia = reduced ? 0.4 : 0.86; cam.panningInertia = reduced ? 0.4 : 0.86;
    cam.useNaturalPinchZoom = true;
    // Two fingers are the stage's own (below): Babylon's device layer can drop a second touch, so its pinch is off.
    var ptrs = cam.inputs.attached.pointers; if (ptrs) { ptrs.multiTouchPanning = false; ptrs.multiTouchPanAndZoom = false; ptrs.pinchZoom = false; }
    var viewName = opts.view && VIEWS[opts.view] ? opts.view : 'broadcast';
    function attach(panPrimary) { try { cam.detachControl(); } catch (e) {} cam.attachControl(false, true, panPrimary ? 0 : 2); }
    attach(false);

    // ── lights ──
    var hemi = new B.HemisphericLight('t3dSky', new B.Vector3(0.2, 1, -0.3), scene);
    hemi.intensity = 0.85; hemi.diffuse = new B.Color3(0.82, 0.88, 1); hemi.groundColor = new B.Color3(0.12, 0.16, 0.24); hemi.specular = new B.Color3(0.1, 0.1, 0.12);
    sun = new B.DirectionalLight('t3dSun', new B.Vector3(-0.45, -1, 0.35), scene);
    sun.position = new B.Vector3(45, 90, -45); sun.intensity = 2.4;
    if (Q.shadowMap) {
      shadowGen = new B.ShadowGenerator(Q.shadowMap, sun);
      if (tierName === 'high') { shadowGen.useBlurExponentialShadowMap = true; shadowGen.blurKernel = 16; shadowGen.depthScale = 60; }
      else shadowGen.usePoissonSampling = true;
      shadowGen.darkness = 0.35;
    }

    // Only what should glow is added to the glow layer: rings, arrows, the stand rim, lamps. Labels and zones stay crisp.
    if (Q.glow) { glow = new B.GlowLayer('t3dGlow', scene, { mainTextureSamples: 2, blurKernelSize: 24 }); glow.intensity = 0.55; }
    function glowOn(m) { if (glow) glow.addIncludedOnlyMesh(m); return m; }

    // ── pitch: mown stripes and exact markings drawn into one texture ──
    var pitchTex = null, pitchMat = null;
    function drawPitch() {
      var TW = Q.tex, TH = Math.round(Q.tex * (PITCH.W + 8) / (PITCH.L + 8)), c = pitchTex.getContext();
      var sx = TW / (PITCH.L + 8), sz = TH / (PITCH.W + 8), ox = 4 * sx, oz = 4 * sz;
      c.fillStyle = '#1d6e3c'; c.fillRect(0, 0, TW, TH);
      for (var s = 0; s < 18; s++) { c.fillStyle = s % 2 ? '#24854a' : '#1f7a43'; c.fillRect(ox + s * PITCH.L / 18 * sx, oz, PITCH.L / 18 * sx + 1, PITCH.W * sz); }
      // a little grain so the grass is not a flat colour; deterministic, so every render of one board is identical
      var seed = 7; function rnd() { seed = (seed * 16807) % 2147483647; return seed / 2147483647; }
      c.globalAlpha = 0.05; for (var g = 0; g < TW * 2; g++) { c.fillStyle = rnd() > 0.5 ? '#000' : '#fff'; c.fillRect(rnd() * TW, rnd() * TH, 2, 2); } c.globalAlpha = 1;
      function X(m) { return ox + m * sx; } function Z(m) { return oz + m * sz; }
      c.strokeStyle = 'rgba(255,255,255,0.9)'; c.lineWidth = Math.max(2, 0.12 * sx); c.fillStyle = 'rgba(255,255,255,0.92)';
      c.strokeRect(X(0), Z(0), PITCH.L * sx, PITCH.W * sz);
      c.beginPath(); c.moveTo(X(PITCH.L / 2), Z(0)); c.lineTo(X(PITCH.L / 2), Z(PITCH.W)); c.stroke();
      c.beginPath(); c.ellipse(X(PITCH.L / 2), Z(PITCH.W / 2), 9.15 * sx, 9.15 * sz, 0, 0, Math.PI * 2); c.stroke();
      c.beginPath(); c.ellipse(X(PITCH.L / 2), Z(PITCH.W / 2), 0.3 * sx, 0.3 * sz, 0, 0, Math.PI * 2); c.fill();
      [0, 1].forEach(function (end) {
        var gx = end ? PITCH.L : 0, dir = end ? -1 : 1, mid = PITCH.W / 2;
        c.strokeRect(X(Math.min(gx, gx + dir * 16.5)), Z(mid - 20.16), 16.5 * sx, 40.32 * sz);
        c.strokeRect(X(Math.min(gx, gx + dir * 5.5)), Z(mid - 9.16), 5.5 * sx, 18.32 * sz);
        c.beginPath(); c.ellipse(X(gx + dir * 11), Z(mid), 0.3 * sx, 0.3 * sz, 0, 0, Math.PI * 2); c.fill();
        var a = Math.acos(5.5 / 9.15);
        c.beginPath(); if (end) c.ellipse(X(gx - 11), Z(mid), 9.15 * sx, 9.15 * sz, 0, Math.PI - a, Math.PI + a); else c.ellipse(X(gx + 11), Z(mid), 9.15 * sx, 9.15 * sz, 0, -a, a); c.stroke();
        [0, PITCH.W].forEach(function (cz) { c.beginPath(); c.ellipse(X(gx), Z(cz), 1 * sx, 1 * sz, 0, 0, Math.PI * 2); c.stroke(); });
      });
      pitchTex.update();
    }
    var ground = B.MeshBuilder.CreateGround('t3dPitch', { width: PITCH.L + 8, height: PITCH.W + 8, subdivisions: 1 }, scene);
    pitchTex = new B.DynamicTexture('t3dPitchTex', { width: Q.tex, height: Math.round(Q.tex * (PITCH.W + 8) / (PITCH.L + 8)) }, scene, true);
    pitchTex.anisotropicFilteringLevel = tierName === 'low' ? 1 : 8;
    pitchMat = new B.PBRMaterial('t3dPitchMat', scene); pitchMat.albedoTexture = pitchTex; pitchMat.metallic = 0; pitchMat.roughness = 0.92;
    ground.material = pitchMat; ground.receiveShadows = true; ground.isPickable = false;
    drawPitch();
    var apron = B.MeshBuilder.CreateGround('t3dApron', { width: 190, height: 140 }, scene);
    apron.position.y = -0.04; apron.material = pbr('t3dApronMat', [16, 38, 34], 0.95); apron.receiveShadows = true; apron.isPickable = false;

    // goals: posts, crossbar and a faint net
    var postMat = pbr('t3dPost', [240, 244, 250], 0.35);
    [-1, 1].forEach(function (sd) {
      var gx = sd * PITCH.L / 2;
      [-3.66, 3.66].forEach(function (pz) { var p = B.MeshBuilder.CreateCylinder('t3dPostV', { height: 2.44, diameter: 0.14, tessellation: 12 }, scene); p.position.set(gx, 1.22, pz); p.material = postMat; p.isPickable = false; if (shadowGen) shadowGen.addShadowCaster(p); });
      var bar = B.MeshBuilder.CreateCylinder('t3dBar', { height: 7.46, diameter: 0.14, tessellation: 12 }, scene); bar.rotation.x = Math.PI / 2; bar.position.set(gx, 2.44, 0); bar.material = postMat; bar.isPickable = false;
      var net = B.MeshBuilder.CreateBox('t3dNet', { width: 2, height: 2.44, depth: 7.32 }, scene); net.position.set(gx + sd * 1, 1.22, 0); net.isPickable = false;
      var nm = flat('t3dNetMat', [230, 236, 245], 0.14); nm.wireframe = true; net.material = nm;
    });

    // stadium: the shared bowl (stadium, above); skipped on the low tier
    if (Q.stands) stadium(B, scene, { accent: ACCENT, glowOn: glowOn });
    if (Q.fxaa) {
      try { pipeline = new B.DefaultRenderingPipeline('t3dPost', false, scene, [cam]); pipeline.fxaaEnabled = true; pipeline.samples = Q.msaa ? 4 : 1;
        pipeline.imageProcessingEnabled = true; pipeline.imageProcessing.contrast = 1.12; pipeline.imageProcessing.exposure = 1.02;
        pipeline.imageProcessing.vignetteEnabled = true; pipeline.imageProcessing.vignetteWeight = 1.4; } catch (e) { pipeline = null; }
    }

    // ── players ──
    // ── footballers: one mesh per kit from the shared builder (figures, above) ──
    var FIG = figures(B, scene, engine, { segs: Q.segs, reduced: reduced, shadowGen: shadowGen });
    var rig = FIG.rig, vat = FIG.vat, vatBorn = FIG.born, shade = FIG.shade, footballer = FIG.make;
    var IDLE = function () { return new B.Vector4(0, 0, 0, 0); };
    function vatNow() { return (performance.now() - vatBorn) / 1000; }
    /** What a figure plays: the strike while it lasts, then the run if it has one, else it stands. */
    function setMotion(o) {
      if (!vat) return;
      var k = o.kick, r = o.run, v = IDLE();
      if (k) v = new B.Vector4(KICK_RANGE[0], KICK_RANGE[1], startOffset(KICK_RANGE, k.fps, vatNow()), k.fps);
      else if (r) v = new B.Vector4(RUN_RANGE[0], RUN_RANGE[1], o.phase, r.fps);
      o.body.instancedBuffers.bakedVertexAnimationSettingsInstanced = v;
      if (o.shirt && o.shirt.mgr) o.shirt.mgr.setAnimationParameters(v.x, v.y, v.z, v.w);
    }
    function setRun(o, run) { o.run = run || null; setMotion(o); }
    var KITS = {
      home: footballer('t3dKitH', HOME, shade(HOME, 0.32), HOME),
      away: footballer('t3dKitA', AWAY, shade(AWAY, 0.32), AWAY),
      homeGK: footballer('t3dKitHG', [244, 192, 78], [40, 40, 48], [244, 192, 78]),
      awayGK: footballer('t3dKitAG', [94, 234, 212], [40, 40, 48], [94, 234, 212]),
      other: footballer('t3dKitO', OTHER, shade(OTHER, 0.32), OTHER)
    };
    var ringMat = { home: flat('t3dRingH', HOME, 0.95), away: flat('t3dRingA', AWAY, 0.95), other: flat('t3dRingO', OTHER, 0.95) };
    var selMat = flat('t3dSel', [255, 255, 255], 1), hlMat = flat('t3dHl', [251, 191, 36], 0.55);
    var P = [];   // { root, body, ring, halo, label, tex, data, from:{x,z}, to:{x,z} }
    var board = sanitizeBoard(null), selected = -1;
    function makePlayer(i, p) {
      // a tactical board exaggerates scale on purpose: a 1.8 m figure drawn 2.1× reads at broadcast distance
      var root = new B.TransformNode('t3dP' + i, scene); root.scaling.setAll(2.1);
      // facing the goal they attack (+x for home), turned three-quarters toward the main camera so a figure is not a sliver
      root.rotation.y = p.side === 'home' ? Math.PI / 2 + 0.55 : p.side === 'away' ? -Math.PI / 2 - 0.55 : 0.55;
      var body = KITS[p.side + (p.role === 'GK' && p.side !== 'other' ? 'GK' : '')].createInstance('t3dBody' + i);
      body.parent = root; body.position.y = 0; body.isVisible = true;
      if (vat) body.instancedBuffers.bakedVertexAnimationSettingsInstanced = IDLE();
      var head = body;
      var ring = B.MeshBuilder.CreateTorus('t3dRing' + i, { diameter: 1.25, thickness: 0.07, tessellation: 40 }, scene);
      ring.position.y = 0.04; ring.parent = root; ring.material = ringMat[p.side]; glowOn(ring);
      var halo = B.MeshBuilder.CreateDisc('t3dHalo' + i, { radius: 1.0, tessellation: 40 }, scene);
      halo.rotation.x = Math.PI / 2; halo.position.y = 0.03; halo.parent = root; halo.material = hlMat; halo.setEnabled(false);
      var tex = new B.DynamicTexture('t3dNum' + i, { width: 128, height: 64 }, scene, false); tex.hasAlpha = true;
      var lm = new B.StandardMaterial('t3dNumM' + i, scene); lm.diffuseTexture = tex; lm.emissiveColor = new B.Color3(1, 1, 1); lm.disableLighting = true; lm.useAlphaFromDiffuseTexture = true; lm.backFaceCulling = false;
      var label = B.MeshBuilder.CreatePlane('t3dLbl' + i, { width: 2.0, height: 1.0 }, scene);
      label.position.y = 2.35; label.parent = root; label.material = lm; label.billboardMode = B.Mesh.BILLBOARDMODE_ALL; label.isPickable = false;
      var shirt = shirtNumber(i, p, root);
      [body, ring].forEach(function (m) { m.metadata = { t3dPlayer: i }; m.isPickable = true; });
      halo.isPickable = false;
      // phase: each player's stride starts at its own point, so a line running together does not march in step
      return { root: root, body: body, head: head, ring: ring, halo: halo, label: label, tex: tex, lm: lm, shirt: shirt, data: p, from: null, to: null,
        yaw: root.rotation.y, phase: (i * 7) % RUN_FRAMES, run: null, kick: null };
    }
    // The shirt number, printed on the back (W12): a plate skinned to the spine, so it leans and turns with the trunk
    // through the stride and the strike, playing the same baked frames as the figure it is printed on. The figures are
    // instances of one mesh per kit, so the number cannot live in the kit; it is this plate's own texture. A player
    // with no number on the board, and an official, wear none: nothing is invented.
    function shirtNumber(i, p, root) {
      if (!p.num || p.side === 'other') return null;
      var tex = new B.DynamicTexture('t3dShirtT' + i, { width: 64, height: 64 }, scene, true); tex.hasAlpha = true;
      var c = tex.getContext(); c.clearRect(0, 0, 64, 64);
      c.font = '800 ' + (p.num.length > 2 ? 24 : 38) + 'px Inter, system-ui, sans-serif'; c.textAlign = 'center'; c.textBaseline = 'middle';
      // printed in the ink that reads on this kit: dark on a light shirt, white on a dark one
      var gk = p.role === 'GK', kit = p.side === 'home' ? (gk ? [244, 192, 78] : HOME) : (gk ? [94, 234, 212] : AWAY);
      var light = (0.2126 * kit[0] + 0.7152 * kit[1] + 0.0722 * kit[2]) / 255 > 0.55;
      c.lineJoin = 'round'; c.lineWidth = 5; c.strokeStyle = light ? 'rgba(255,255,255,0.35)' : 'rgba(6,10,22,0.55)'; c.strokeText(p.num, 32, 34);
      c.fillStyle = light ? '#0b1226' : '#ffffff'; c.fillText(p.num, 32, 34); tex.update();
      var mat = new B.StandardMaterial('t3dShirtM' + i, scene); mat.diffuseTexture = tex; mat.useAlphaFromDiffuseTexture = true;
      mat.specularColor = new B.Color3(0, 0, 0); mat.emissiveColor = new B.Color3(0.45, 0.45, 0.45); mat.zOffset = -2;
      // on the back of the trunk (the figure faces +z), in the figure's own metres, then bound whole to the spine
      var m = B.MeshBuilder.CreatePlane('t3dShirt' + i, { size: 0.27 }, scene);
      m.position.set(0, 1.25, -0.172); m.bakeCurrentTransformIntoVertices();
      var n = m.getTotalVertices(), idx = [], wt = [];
      for (var k = 0; k < n; k++) { idx.push(1, 0, 0, 0); wt.push(1, 0, 0, 0); }
      m.setVerticesData(B.VertexBuffer.MatricesIndicesKind, idx); m.setVerticesData(B.VertexBuffer.MatricesWeightsKind, wt);
      m.material = mat; m.parent = root; m.isPickable = false;
      var mgr = null;
      if (vat) { mgr = new B.BakedVertexAnimationManager(scene); mgr.texture = vat.texture; m.skeleton = rig; m.numBoneInfluencers = 1; m.bakedVertexAnimationManager = mgr; }
      return { mesh: m, mat: mat, tex: tex, mgr: mgr };
    }
    function drawLabel(o) {
      var c = o.tex.getContext(); c.clearRect(0, 0, 128, 64);
      var rgb = sideRgb(o.data.side);
      c.fillStyle = 'rgba(6,10,22,0.78)'; if (c.roundRect) { c.beginPath(); c.roundRect(14, 6, 100, 52, 14); c.fill(); } else c.fillRect(14, 6, 100, 52);
      c.strokeStyle = 'rgb(' + rgb.join(',') + ')'; c.lineWidth = 4; if (c.roundRect) { c.beginPath(); c.roundRect(14, 6, 100, 52, 14); c.stroke(); } else c.strokeRect(14, 6, 100, 52);
      c.fillStyle = '#fff'; c.font = '800 38px Inter, system-ui, sans-serif'; c.textAlign = 'center'; c.textBaseline = 'middle';
      c.fillText(o.data.num || '·', 64, 33); o.tex.update();
    }
    function disposePlayers() {
      P.forEach(function (o) {
        o.tex.dispose(); o.lm.dispose();
        if (o.shirt) { o.shirt.tex.dispose(); o.shirt.mat.dispose(); if (o.shirt.mgr) o.shirt.mgr.dispose(); }   // the bake is shared: not its texture
        o.root.dispose(false, false);
      });
      P = [];
    }
    function rebuildPlayers(list) { disposePlayers(); list.forEach(function (p, i) { var o = makePlayer(i, p); drawLabel(o); P.push(o); }); }

    var ball = B.MeshBuilder.CreateSphere('t3dBall', { diameter: 0.9, segments: Q.segs }, scene);
    ball.material = pbr('t3dBallMat', [248, 250, 252], 0.4, 0.25); ball.isPickable = false; ball.setEnabled(false);
    if (shadowGen) shadowGen.addShadowCaster(ball);
    var ballFrom = null, ballTo = null, ballGround = false;
    var ballMark = B.MeshBuilder.CreateTorus('t3dBallMark', { diameter: 1.5, thickness: 0.16, tessellation: 36 }, scene);
    ballMark.material = flat('t3dBallMarkM', [248, 250, 252], 0.95); ballMark.isPickable = false; ballMark.position.y = 0.07; ballMark.setEnabled(false);

    // ── overlays: arrows, zones, shape network, movement trails ──
    var overlay = [], overlayMats = [], net = null, trail = null, trailBorn = 0;
    function disposeOverlay() { overlay.forEach(function (m) { m.dispose(false, true); }); overlayMats.forEach(function (m) { m.dispose(true, true); }); overlay = []; overlayMats = []; }
    var arrowMat = {};
    function arrowMaterial(t) { if (!arrowMat[t]) arrowMat[t] = flat('t3dAr-' + t, ARROW_RGB[t], t === 'line' ? 0.5 : 0.95); return arrowMat[t]; }
    function v3(p, y) { return new B.Vector3(p.x, y, p.z); }
    function buildArrow(a) {
      var pts = arrowPoints(a, Q.segs), y = 0.35, mat = arrowMaterial(a.t), r = a.t === 'line' ? 0.07 : 0.17;
      var end = pts[pts.length - 1], prev = pts[pts.length - 2], dx = end.x - prev.x, dz = end.z - prev.z, dl = Math.sqrt(dx * dx + dz * dz) || 1;
      var head = a.t === 'line' ? 0 : 1.7, tip = { x: end.x - dx / dl * head, z: end.z - dz / dl * head };
      var path = pts.slice(0, -1).map(function (p) { return v3(p, y); }); path.push(v3(tip, y));
      if (DASHED[a.t]) {
        // dashes of ~1.6 m along the path, as the 2D board dashes movement and cover lines
        var acc = 0, on = true, seg = [path[0]];
        for (var i = 1; i < path.length; i++) {
          var A = path[i - 1], Bv = path[i], L = B.Vector3.Distance(A, Bv), u = 0;
          while (u < L) { var step = Math.min(L - u, 1.6 - acc); u += step; acc += step; var P2 = B.Vector3.Lerp(A, Bv, u / L);
            if (on) seg.push(P2); if (acc >= 1.6 - 1e-6) { if (on && seg.length > 1) overlay.push(tube(seg, r, mat)); on = !on; acc = 0; seg = [P2]; } }
        }
        if (on && seg.length > 1) overlay.push(tube(seg, r, mat));
      } else overlay.push(tube(path, r, mat));
      if (head) {
        var cone = B.MeshBuilder.CreateCylinder('t3dHead', { height: head, diameterTop: 0, diameterBottom: 1.25, tessellation: 16 }, scene);
        var dir = new B.Vector3(dx / dl, 0, dz / dl), up = B.Vector3.Up(), axis = B.Vector3.Cross(up, dir);
        cone.rotationQuaternion = B.Quaternion.RotationAxis(axis.normalize(), Math.acos(clamp(B.Vector3.Dot(up, dir), -1, 1)));
        cone.position = new B.Vector3(tip.x + dx / dl * head / 2, y, tip.z + dz / dl * head / 2); cone.material = mat; cone.isPickable = false; overlay.push(glowOn(cone));
      }
    }
    function tube(path, r, mat) { var t = B.MeshBuilder.CreateTube('t3dTube', { path: path, radius: r, tessellation: 10, cap: B.Mesh.CAP_ALL }, scene); t.material = mat; t.isPickable = false; return glowOn(t); }
    function buildZone(z) {
      var x0 = clamp(z.x, 0, 100), y0 = clamp(z.y, 0, 100), x1 = clamp(z.x + z.w, 0, 100), y1 = clamp(z.y + z.h, 0, 100);
      var a = toWorld(x0, y0), b = toWorld(x1, y1), w = Math.abs(b.x - a.x), h = Math.abs(b.z - a.z);
      if (w < 0.5 || h < 0.5) return;
      var rgb = ZONE_RGB[z.kind], ppm = 24, TW = Math.min(1024, Math.max(32, Math.round(w * ppm))), TH = Math.min(1024, Math.max(32, Math.round(h * ppm)));
      var tex = new B.DynamicTexture('t3dZoneTex', { width: TW, height: TH }, scene, false); tex.hasAlpha = true;
      var c = tex.getContext(), col = rgb.join(',');
      c.clearRect(0, 0, TW, TH); c.fillStyle = 'rgba(' + col + ',0.18)'; c.fillRect(0, 0, TW, TH);
      c.strokeStyle = 'rgba(' + col + ',0.55)'; c.lineWidth = Math.max(2, ppm * 0.12);
      for (var s = -TH; s < TW; s += ppm * 2.2) { c.beginPath(); c.moveTo(s, TH); c.lineTo(s + TH, 0); c.stroke(); }
      c.strokeStyle = 'rgba(' + col + ',0.9)'; c.lineWidth = Math.max(3, ppm * 0.16); c.strokeRect(1, 1, TW - 2, TH - 2);
      if (z.label) { c.fillStyle = 'rgba(255,255,255,0.92)'; c.font = '600 ' + Math.round(ppm * 1.4) + 'px Inter, system-ui, sans-serif'; c.textBaseline = 'top'; c.fillText(z.label.toUpperCase(), ppm * 0.6, ppm * 0.5); }
      tex.update();
      var m = new B.StandardMaterial('t3dZoneM', scene); m.diffuseTexture = tex; m.useAlphaFromDiffuseTexture = true; m.emissiveColor = new B.Color3(1, 1, 1); m.disableLighting = true; m.backFaceCulling = false;
      var g = B.MeshBuilder.CreateGround('t3dZone', { width: w, height: h }, scene);
      g.position.set((a.x + b.x) / 2, 0.06 + overlay.length * 0.002, (a.z + b.z) / 2); g.material = m; g.isPickable = false;
      overlay.push(g); overlayMats.push(m);
    }
    function netLines(pos) {
      var lines = [], cols = [];
      ['home', 'away'].forEach(function (side) {
        var idx = [], pts = [];
        P.forEach(function (o, i) { if (o.data.side === side) { idx.push(i); pts.push(pos[i]); } });
        var rgb = side === 'home' ? HOME : AWAY, col = new B.Color4(rgb[0] / 255, rgb[1] / 255, rgb[2] / 255, 0.32);
        nearestLinks(pts, 2).forEach(function (l) { lines.push([v3(pts[l[0]], 0.12), v3(pts[l[1]], 0.12)]); cols.push([col, col]); });
      });
      return { lines: lines, colors: cols };
    }
    function updateNet(pos) {
      if (net && net.isDisposed()) net = null;
      var d = netLines(pos);
      if (net && net._t3dCount === d.lines.length) { B.MeshBuilder.CreateLineSystem('t3dNet', { lines: d.lines, colors: d.colors, instance: net }, scene); return; }
      if (net) net.dispose();
      net = d.lines.length ? B.MeshBuilder.CreateLineSystem('t3dNet', { lines: d.lines, colors: d.colors, updatable: true, useVertexAlpha: true }, scene) : null;
      if (net) { net._t3dCount = d.lines.length; net.isPickable = false; }
    }
    function buildTrail() {
      if (trail) { trail.dispose(); trail = null; }
      if (reduced) return;
      var lines = [], cols = [];
      P.forEach(function (o) { if (!o.from) return; var dx = o.to.x - o.from.x, dz = o.to.z - o.from.z; if (dx * dx + dz * dz < 2.25) return;
        var rgb = sideRgb(o.data.side), c = new B.Color4(rgb[0] / 255, rgb[1] / 255, rgb[2] / 255, 0.7);
        lines.push([v3(o.from, 0.2), v3(o.to, 0.2)]); cols.push([new B.Color4(c.r, c.g, c.b, 0), c]); });
      if (!lines.length) return;
      trail = B.MeshBuilder.CreateLineSystem('t3dTrail', { lines: lines, colors: cols, useVertexAlpha: true }, scene); trail.isPickable = false; trailBorn = performance.now();
    }

    // ── board application and animation ──
    var anim = null;   // { t0, dur }
    function positions(u) {
      var e = smoother(u);
      return P.map(function (o) { var f = o.from || o.to; return { x: f.x + (o.to.x - f.x) * e, z: f.z + (o.to.z - f.z) * e }; });
    }
    var lastPlace = 0;
    function placeAll(pos, u) {
      var now = performance.now(), dt = clamp(now - (lastPlace || now), 0, 50), ease = 1 - Math.exp(-dt / 70); lastPlace = now;
      P.forEach(function (o, i) {
        o.root.position.x = pos[i].x; o.root.position.z = pos[i].z;
        if (o.kick && now >= o.kick.until) { o.kick = null; setMotion(o); }
        // a figure turns toward what it is doing — the pass, then the run — and back to its set facing as it arrives
        var want = o.kick ? o.kick.heading : o.run ? lerpAngle(o.yaw, o.run.heading, turnWeight(u)) : o.yaw;
        o.root.rotation.y = u >= 1 ? o.yaw : lerpAngle(o.root.rotation.y, want, ease);
      });
      updateNet(pos);
    }
    /** Who moves in a move: a runner goes further than a step, at a cadence for the distance; the striker plays the
     *  ball first when the board sends it on a pass from their feet. */
    function startRuns(ms) {
      lastPlace = 0;
      var hit = ballFrom && !ballGround ? striker(P.map(function (o) { return o.from || o.to; }), ballFrom, ballTo) : -1;
      P.forEach(function (o, i) {
        var run = o.from && runFor(Math.hypot(o.to.x - o.from.x, o.to.z - o.from.z), ms);
        if (run) run.heading = Math.atan2(o.to.x - o.from.x, o.to.z - o.from.z);
        var kms = Math.min(460, ms * 0.6);
        o.kick = i === hit && vat ? { until: performance.now() + kms, fps: (KICK_FRAMES + 1) / (kms / 1000), heading: Math.atan2(ballTo.x - ballFrom.x, ballTo.z - ballFrom.z) } : null;
        setRun(o, run);
      });
    }
    function stopRuns() { P.forEach(function (o) { var was = o.run || o.kick; o.run = null; o.kick = null; if (was) setMotion(o); o.root.rotation.y = o.yaw; }); }
    function placeBall(u) {
      if (!ballTo) { ball.setEnabled(false); ballMark.setEnabled(false); return; }
      if (ballGround) { ball.setEnabled(false); ballMark.setEnabled(true); ballMark.position.x = ballTo.x; ballMark.position.z = ballTo.z; return; }   // no height, so no flight either
      ballMark.setEnabled(false);
      ball.setEnabled(true); var f = ballFrom || ballTo, e = smoother(u);
      ball.position.set(f.x + (ballTo.x - f.x) * e, 0.45 + (ballFrom ? Math.sin(Math.PI * clamp(u, 0, 1)) * 1.6 : 0), f.z + (ballTo.z - f.z) * e);
    }
    function sameRoster(a, b) { if (a.length !== b.length) return false; for (var i = 0; i < a.length; i++) if (a[i].side !== b[i].side || a[i].num !== b[i].num) return false; return true; }
    function setBoard(next, o) {
      if (disposed) return;
      o = o || {};
      var nb = sanitizeBoard(next), animate = o.animate !== false && !reduced && P.length > 0 && sameRoster(board.players, nb.players);
      if (!sameRoster(board.players, nb.players) || !P.length) { rebuildPlayers(nb.players); selected = -1; }
      P.forEach(function (op, i) {
        var w = toWorld(nb.players[i].x, nb.players[i].y);
        op.from = animate ? { x: op.root.position.x, z: op.root.position.z } : null; op.to = w; op.data = nb.players[i];
        op.halo.setEnabled(!!nb.players[i].hl);
      });
      ballFrom = (animate && ball.isEnabled() && nb.ball) ? { x: ball.position.x, z: ball.position.z } : null;
      ballTo = nb.ball ? toWorld(nb.ball.x, nb.ball.y) : null; ballGround = !!(nb.ball && nb.ball.ground);
      disposeOverlay(); nb.zones.forEach(buildZone); nb.arrows.forEach(buildArrow);
      board = nb;
      if (animate) { buildTrail(); anim = { t0: performance.now(), dur: num(o.duration, 900) }; startRuns(anim.dur); }
      else { anim = null; stopRuns(); placeAll(positions(1), 1); placeBall(1); if (trail) { trail.dispose(); trail = null; } }
      applySelection(); dirty = true; warm = false;
    }

    // ── selection ──
    function applySelection() {
      P.forEach(function (o, i) { var on = i === selected; o.ring.material = on ? selMat : ringMat[o.data.side]; o.ring.scaling.setAll(on ? 1.3 : 1); });
      if (selected < 0 || !P[selected]) { chip.hidden = true; return; }
      var d = P[selected].data;
      chip.hidden = false; chip.innerHTML = '';
      var who = el('b', 't3d-chip-n', { 'data-user-content': '' }); who.textContent = '#' + (d.num || '–') + (d.role ? ' · ' + d.role : '') + (d.name ? ' · ' + d.name : '');
      var side = el('span', 't3d-chip-s t3d-chip-s--' + d.side); side.textContent = d.side === 'home' ? (labels.home || 'Your team') : d.side === 'away' ? (labels.away || 'Opponent') : (labels.other || 'No team');
      chip.appendChild(side); chip.appendChild(who);
      live.textContent = who.textContent;
    }
    function select(i, silent) {
      selected = (i == null || i < 0 || i >= P.length) ? -1 : i; applySelection(); dirty = true;
      if (!silent && typeof opts.onSelect === 'function') { try { opts.onSelect(selected >= 0 ? { index: selected, player: P[selected].data } : null); } catch (e) {} }
    }
    scene.onPointerObservable.add(function (pi) {
      var m = pi.pickInfo && pi.pickInfo.hit ? pi.pickInfo.pickedMesh : null;
      select(m && m.metadata && m.metadata.t3dPlayer != null ? m.metadata.t3dPlayer : -1);
    }, B.PointerEventTypes.POINTERTAP);

    // ── views ──
    var camAnim = null;
    function aspect() { return engine.getRenderWidth() / Math.max(1, engine.getRenderHeight()); }
    function orthoFrom(r) { var halfH = r * Math.tan(FOV / 2), a = aspect(); cam.orthoTop = halfH; cam.orthoBottom = -halfH; cam.orthoLeft = -halfH * a; cam.orthoRight = halfH * a; }
    function setView(name, o) {
      if (disposed || !VIEWS[name]) return;
      o = o || {};
      var v = VIEWS[name], toR = fitRadius(aspect(), v.fit, v.beta), to = { alpha: v.alpha, beta: v.beta, radius: toR, tx: v.tx, tz: 0 };
      var goingOrtho = v.ortho, wasOrtho = viewName === 'top';
      viewName = name;
      if (!goingOrtho) { cam.mode = B.Camera.PERSPECTIVE_CAMERA; cam.lowerBetaLimit = 0.0001; cam.upperBetaLimit = 1.38; cam.lowerAlphaLimit = null; cam.upperAlphaLimit = null; attach(false); }
      var da = to.alpha - cam.alpha; while (da > Math.PI) da -= 2 * Math.PI; while (da < -Math.PI) da += 2 * Math.PI;
      var from = { alpha: cam.alpha, beta: cam.beta, radius: cam.radius, tx: cam.target.x, tz: cam.target.z };
      to.alpha = cam.alpha + da;
      function finish() {
        cam.alpha = to.alpha; cam.beta = to.beta; cam.radius = to.radius; cam.target.x = to.tx; cam.target.z = to.tz;
        if (goingOrtho) { cam.mode = B.Camera.ORTHOGRAPHIC_CAMERA; orthoFrom(cam.radius); cam.lowerAlphaLimit = cam.upperAlphaLimit = cam.alpha; cam.lowerBetaLimit = cam.upperBetaLimit = 0.0001; attach(true); }
        wrap.setAttribute('data-view', name); dirty = true; if (typeof o.done === 'function') o.done();
      }
      if (reduced || o.animate === false || (wasOrtho && goingOrtho)) { camAnim = null; finish(); return; }
      camAnim = { t0: performance.now(), dur: num(o.duration, 750), from: from, to: to, finish: finish };
      dirty = true;
    }
    function resetView() { setView(viewName); }
    function zoomBy(k) { cam.radius = clamp(cam.radius * k, cam.lowerRadiusLimit, cam.upperRadiusLimit); if (cam.mode === B.Camera.ORTHOGRAPHIC_CAMERA) orthoFrom(cam.radius); poke(); }

    // ── two fingers: pinch zooms about the pitch, the midpoint pans; one finger stays Babylon's (orbit, or pan in top view) ──
    var touches = {}, pinch = null, saved = null;
    function touchList() { return Object.keys(touches).map(function (k) { return touches[k]; }); }
    function pinchState() { var t = touchList(), dx = t[1].x - t[0].x, dy = t[1].y - t[0].y; return { d: Math.max(1, Math.sqrt(dx * dx + dy * dy)), mx: (t[0].x + t[1].x) / 2, my: (t[0].y + t[1].y) / 2 }; }
    function onTouchDown(e) {
      if (e.pointerType !== 'touch') return;
      touches[e.pointerId] = { x: e.clientX, y: e.clientY };
      if (touchList().length === 2) {
        var st = pinchState(); pinch = { d: st.d, mx: st.mx, my: st.my, r: cam.radius };
        // while two fingers are down, the first finger must neither orbit nor pan on its own
        saved = { ax: cam.angularSensibilityX, ay: cam.angularSensibilityY, ps: cam.panningSensibility };
        cam.angularSensibilityX = cam.angularSensibilityY = 1e9; cam.panningSensibility = 0;
        cam.inertialAlphaOffset = cam.inertialBetaOffset = cam.inertialPanningX = cam.inertialPanningY = 0;
      }
    }
    function onTouchMove(e) {
      if (e.pointerType !== 'touch' || !touches[e.pointerId]) return;
      touches[e.pointerId].x = e.clientX; touches[e.pointerId].y = e.clientY;
      if (!pinch || touchList().length !== 2) return;
      var st = pinchState();
      cam.radius = clamp(pinch.r * pinch.d / st.d, cam.lowerRadiusLimit, cam.upperRadiusLimit);
      var k = 2 * cam.radius * Math.tan(FOV / 2) / Math.max(1, canvas.clientHeight), dx = (st.mx - pinch.mx) * k, dy = (st.my - pinch.my) * k;
      var rx = -Math.sin(cam.alpha), rz = Math.cos(cam.alpha), fx = -Math.cos(cam.alpha), fz = -Math.sin(cam.alpha);
      var nx = cam.target.x - rx * dx + fx * dy, nz = cam.target.z - rz * dx + fz * dy, lim = cam.panningDistanceLimit || 70, l = Math.sqrt(nx * nx + nz * nz);
      if (l > lim) { nx *= lim / l; nz *= lim / l; }
      cam.target.x = nx; cam.target.z = nz; pinch.mx = st.mx; pinch.my = st.my;
      if (cam.mode === B.Camera.ORTHOGRAPHIC_CAMERA) orthoFrom(cam.radius);
      poke(); dirty = true;
    }
    function onTouchUp(e) {
      if (e.pointerType !== 'touch') return;
      delete touches[e.pointerId];
      if (pinch && touchList().length < 2) { pinch = null; if (saved) { cam.angularSensibilityX = saved.ax; cam.angularSensibilityY = saved.ay; cam.panningSensibility = saved.ps; saved = null; } }
    }
    canvas.addEventListener('pointerdown', onTouchDown);
    canvas.addEventListener('pointermove', onTouchMove);
    canvas.addEventListener('pointerup', onTouchUp);
    canvas.addEventListener('pointercancel', onTouchUp);

    // ── keyboard (the canvas is focusable; arrow keys orbit through Babylon's own keyboard input) ──
    function onKey(e) {
      var k = e.key, handled = true;
      if (k === '+' || k === '=') zoomBy(0.88);
      else if (k === '-' || k === '_') zoomBy(1.14);
      else if (k === '0' || k === 'Home') resetView();
      else if (k === ']') select(P.length ? (selected + 1) % P.length : -1);
      else if (k === '[') select(P.length ? (selected <= 0 ? P.length - 1 : selected - 1) : -1);
      else if (k === 'Escape' && selected >= 0) select(-1);
      else handled = false;
      if (handled) { e.preventDefault(); e.stopPropagation(); }
      poke();
    }
    canvas.addEventListener('keydown', onKey);

    // ── render on demand: nothing is drawn while nothing moves ──
    var dirty = true, warm = false, activeUntil = 0, disposed = false, lost = false, frames = 0, lastFrame = 0, deltas = [], fpsNow = 0;
    function poke() { activeUntil = performance.now() + 320; }
    ['pointerdown', 'pointermove', 'wheel', 'keydown', 'touchstart', 'touchmove'].forEach(function (ev) { canvas.addEventListener(ev, poke, { passive: true }); });
    function inertial() { return !!(cam.inertialAlphaOffset || cam.inertialBetaOffset || cam.inertialRadiusOffset || cam.inertialPanningX || cam.inertialPanningY); }
    function step(now) {
      var busy = false;
      if (camAnim) {
        var u = clamp((now - camAnim.t0) / camAnim.dur, 0, 1), e = smoother(u), f = camAnim.from, t = camAnim.to;
        cam.alpha = f.alpha + (t.alpha - f.alpha) * e; cam.beta = f.beta + (t.beta - f.beta) * e; cam.radius = f.radius + (t.radius - f.radius) * e;
        cam.target.x = f.tx + (t.tx - f.tx) * e; cam.target.z = f.tz + (t.tz - f.tz) * e;
        if (u >= 1) { var fin = camAnim.finish; camAnim = null; fin(); if (disposed) return false; } busy = true;   // a finished move may dispose the stage (2D hand-back)
      }
      if (anim) { var ua = clamp((now - anim.t0) / anim.dur, 0, 1); placeAll(positions(ua), ua); placeBall(ua); if (ua >= 1) { anim = null; stopRuns(); } busy = true; }
      if (vat) { vat.time = (now - vatBorn) / 1000; for (var si = 0; si < P.length; si++) if (P[si].shirt && P[si].shirt.mgr) P[si].shirt.mgr.time = vat.time; }
      if (trail) { var age = (now - trailBorn) / 1800; if (age >= 1) { trail.dispose(); trail = null; } else { trail.alpha = 1 - age; busy = true; } }
      if (cam.mode === B.Camera.ORTHOGRAPHIC_CAMERA) orthoFrom(cam.radius);
      // Shaders compile asynchronously and a mesh whose material is not ready is skipped, so render-on-demand keeps
      // drawing until the scene reports ready — otherwise the last frame before idling can miss the lit meshes.
      if (!warm) { if (scene.isReady()) { warm = true; dirty = true; } else busy = true; }
      return busy;
    }
    engine.runRenderLoop(function () {
      if (disposed || lost) return;
      var now = performance.now(), busy = step(now);
      if (disposed) return;
      if (!(dirty || busy || inertial() || now < activeUntil)) { lastFrame = 0; return; }
      scene.render(); dirty = false; frames++;
      if (lastFrame) { deltas.push(now - lastFrame); if (deltas.length > 40) deltas.shift(); }
      lastFrame = now;
      if (deltas.length >= 40 && frames % 40 === 0) {
        var avg = deltas.reduce(function (s, d) { return s + d; }, 0) / deltas.length; fpsNow = 1000 / avg;
        // adaptiveResolution:false pins the pixel count — for deterministic screenshots, never for viewers
        var ns = opts.adaptiveResolution === false ? scale : nextScale(fpsNow, scale, minScale, SCALE_MAX); if (ns !== scale) { scale = ns; engine.setHardwareScalingLevel(scale); }
      }
    });
    var ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(function () { if (disposed) return; engine.resize(); if (cam.mode === B.Camera.ORTHOGRAPHIC_CAMERA) orthoFrom(cam.radius); dirty = true; }) : null;
    if (ro) ro.observe(wrap); else window.addEventListener('resize', onWinResize);
    function onWinResize() { if (!disposed) { engine.resize(); dirty = true; } }

    // ── context loss: say so, keep the 2D board one click away, rebuild the drawn textures on restore ──
    engine.onContextLostObservable.add(function () { lost = true; status.hidden = false; status.textContent = 'Restoring the 3D pitch…'; if (typeof opts.onContextLost === 'function') opts.onContextLost(); });
    engine.onContextRestoredObservable.add(function () {
      lost = false; warm = false; status.hidden = true; drawPitch(); P.forEach(drawLabel); disposeOverlay(); board.zones.forEach(buildZone); board.arrows.forEach(buildArrow); dirty = true;
      if (typeof opts.onContextRestored === 'function') opts.onContextRestored();
    });

    function dispose() {
      if (disposed) return; disposed = true;
      canvas.removeEventListener('keydown', onKey);
      canvas.removeEventListener('pointerdown', onTouchDown); canvas.removeEventListener('pointermove', onTouchMove);
      canvas.removeEventListener('pointerup', onTouchUp); canvas.removeEventListener('pointercancel', onTouchUp);
      if (ro) ro.disconnect(); else window.removeEventListener('resize', onWinResize);
      try { engine.stopRenderLoop(); scene.dispose(); engine.dispose(); } catch (e) {}
      if (wrap.parentNode) wrap.parentNode.removeChild(wrap);
    }

    engine.resize();
    var startView = opts.startFrom && VIEWS[opts.startFrom] ? opts.startFrom : viewName;
    viewName = startView;
    var sv = VIEWS[startView]; cam.alpha = sv.alpha; cam.beta = sv.beta; cam.radius = fitRadius(aspect(), sv.fit, sv.beta); cam.target.x = sv.tx;
    if (sv.ortho) { cam.mode = B.Camera.ORTHOGRAPHIC_CAMERA; orthoFrom(cam.radius); attach(true); }
    wrap.setAttribute('data-view', startView);
    wrap.setAttribute('data-quality', tierName);

    var api = {
      canvas: canvas, element: wrap, quality: tierName,
      setBoard: setBoard, setView: setView, resetView: resetView, select: function (i) { select(i, true); }, zoomBy: zoomBy,
      getView: function () { return viewName; }, selected: function () { return selected; },
      isDisposed: function () { return disposed; },
      stats: function () { return { quality: tierName, scale: scale, fps: Math.round(fpsNow * 10) / 10, frames: frames, meshes: scene.meshes.length, lost: lost, view: viewName, players: P.length, overlays: overlay.length,
        alpha: cam.alpha, beta: cam.beta, radius: cam.radius, tx: cam.target.x, tz: cam.target.z, ready: warm, ortho: cam.mode === B.Camera.ORTHOGRAPHIC_CAMERA, ball: ballTo ? (ballGround ? 'ground' : 'sphere') : null,
        rig: !!vat, running: P.filter(function (o) { return !!o.run; }).length, striking: P.filter(function (o) { return !!o.kick; }).length }; },
      /** Where player i stands on the canvas, in CSS pixels — for anchoring a panel or a test's tap; null when off-board. */
      project: function (i) {
        var o = P[i]; if (!o || disposed) return null;
        scene.updateTransformMatrix(true);
        var w = engine.getRenderWidth(), h = engine.getRenderHeight(), k = canvas.clientWidth / Math.max(1, w);
        var p = B.Vector3.Project(new B.Vector3(o.root.position.x, 1.5, o.root.position.z), B.Matrix.Identity(), scene.getTransformMatrix(), cam.viewport.toGlobal(w, h));
        return { x: p.x * k, y: p.y * k };
      },
      dispose: dispose
    };
    if (opts.board) setBoard(opts.board, { animate: false });
    if (opts.view && opts.view !== startView) setView(opts.view);
    return api;
  }

  return {
    supported: supported, mount: mount,
    QUALITY: QUALITY, VIEWS: Object.keys(VIEWS), PITCH: PITCH,
    /** The rendering standards every Familista 3D view shares (the drill engine reads them too). */
    standards: { QUALITY: QUALITY, nextScale: nextScale, chooseQuality: chooseQuality, FPS_LOW: FPS_LOW, FPS_HIGH: FPS_HIGH, SCALE_MAX: SCALE_MAX },
    /** The original footballer for another Babylon scene (the drill engine): { make(name, shirt, shorts, socks), rig, vat, born }. */
    figures: figures,
    /** The stadium bowl for another Babylon scene on the same pitch (the drill engine): stadium(B, scene, { accent, glowOn }). */
    stadium: stadium, RUN_RANGE: RUN_RANGE, RUN_FRAMES: RUN_FRAMES, runFor: runFor,
    _pure: { toWorld: toWorld, arrowPoints: arrowPoints, chooseQuality: chooseQuality, nextScale: nextScale, fitRadius: fitRadius,
      nearestLinks: nearestLinks, sanitizeBoard: sanitizeBoard, smoother: smoother, hexRgb: hexRgb, ARROW_RGB: ARROW_RGB, ZONE_RGB: ZONE_RGB,
      FPS_LOW: FPS_LOW, FPS_HIGH: FPS_HIGH, RIG: RIG, RUN_FRAMES: RUN_FRAMES, KICK_FRAMES: KICK_FRAMES, RUN_RANGE: RUN_RANGE,
      KICK_RANGE: KICK_RANGE, TOTAL_FRAMES: TOTAL_FRAMES, runPose: runPose, kickPose: kickPose, poseAt: poseAt, poseMatrices: poseMatrices,
      bakeRig: bakeRig, runFor: runFor, turnWeight: turnWeight, lerpAngle: lerpAngle, startOffset: startOffset, striker: striker }
  };
});
