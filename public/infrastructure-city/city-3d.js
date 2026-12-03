/* ════════════════════════════════════════════════════════════════════════════
   Familista — Infrastructure City in 3D (Owner room; docs/experience-upgrade/ROADMAP.md, W7)

   The room's own manifest, drawn as a city: a district is a plot, a registered
   component is a tower on it, a future item is an empty plot, and a relationship
   the repository proves is a road. Nothing is added: the caller hands over the
   districts, components, states and relationships the room already shows in its
   City, Map and Topology views, and the tower height is the room's own link rank.
   Colour is the room's health state, and the four ways of having no data are
   never drawn as healthy.

   Built on the shared rendering standards (FamTactical3D.standards when loaded):
   render on demand, a per-tier pixel-ratio cap, context loss and restore,
   idempotent dispose, and null without WebGL (the room keeps its 2D views).
   ════════════════════════════════════════════════════════════════════════════ */
(function (root) {
  'use strict';
  // the room's own state colours (infrastructure-city.css: --ic-ok, --ic-warn, --ic-crit, --ic-off, --ic-unver)
  var KIND_RGB = { ok: [52, 211, 153], warn: [251, 191, 36], crit: [248, 113, 113], off: [91, 100, 128], unver: [167, 139, 250], future: [102, 112, 139], unknown: [102, 112, 139] };
  var PLOT = 26, GAP = 8, COLS = 6, CELL = 6.5;

  /** District plots in rows, each tower on a sub-grid of its plot: pure, so a test can pin it. */
  function layout(city) {
    var out = { plots: [], towers: {}, w: 0, d: 0 };
    var n = city.districts.length, cols = Math.min(COLS, Math.max(1, n)), rows = Math.ceil(n / cols);
    out.w = cols * PLOT + (cols - 1) * GAP; out.d = rows * PLOT + (rows - 1) * GAP;
    city.districts.forEach(function (d, i) {
      var cx = (i % cols) * (PLOT + GAP) - out.w / 2 + PLOT / 2, cz = -(Math.floor(i / cols) * (PLOT + GAP) - out.d / 2 + PLOT / 2);
      out.plots.push({ id: d.id, x: cx, z: cz });
      var items = (d.comps || []).concat((d.futures || []).map(function (f) { return { future: true, name: f.name }; }));
      var per = Math.max(1, Math.ceil(Math.sqrt(items.length)));
      items.forEach(function (c, j) {
        var gx = (j % per) - (per - 1) / 2, gz = Math.floor(j / per) - (Math.ceil(items.length / per) - 1) / 2;
        if (!c.future) out.towers[c.id] = { x: cx + gx * CELL, z: cz - gz * CELL };
        else out.towers['future:' + d.id + ':' + j] = { x: cx + gx * CELL, z: cz - gz * CELL, future: true };
      });
    });
    return out;
  }
  function towerHeight(rank) { return 3 + Math.max(1, Math.min(5, rank | 0)) * 4; }

  function mount(host, opts) {
    opts = opts || {};
    var B = root.BABYLON; if (!host || !B) return null;
    try { var probe = root.document.createElement('canvas'); if (!(probe.getContext('webgl2') || probe.getContext('webgl'))) return null; } catch (e) { return null; }
    var STD = root.FamTactical3D && root.FamTactical3D.standards, tier = 'medium';
    if (STD) tier = STD.chooseQuality({ cores: navigator.hardwareConcurrency, memory: navigator.deviceMemory });
    var Q = STD ? STD.QUALITY[tier] : { maxDpr: 1.5, msaa: true };
    var reduced = !!(root.matchMedia && root.matchMedia('(prefers-reduced-motion: reduce)').matches);

    var wrap = root.document.createElement('div'); wrap.className = 'icx3d';
    var canvas = root.document.createElement('canvas'); canvas.className = 'icx3d-canvas'; canvas.setAttribute('tabindex', '0');
    canvas.setAttribute('role', 'application'); canvas.setAttribute('aria-label', '3D city of the platform’s registered components. Drag to orbit, scroll to zoom, select a tower to inspect it.');
    var cap = root.document.createElement('div'); cap.className = 'icx3d-cap'; cap.textContent = opts.provenance || '';
    wrap.appendChild(canvas); if (opts.provenance) wrap.appendChild(cap); host.appendChild(wrap);

    var engine; try { engine = new B.Engine(canvas, !!Q.msaa, { stencil: true, preserveDrawingBuffer: !!opts.preserveDrawingBuffer }, false); } catch (e) { host.removeChild(wrap); return null; }
    engine.setHardwareScalingLevel(1 / Math.min(root.devicePixelRatio || 1, Q.maxDpr || 1.5));
    var scene = new B.Scene(engine); scene.clearColor = new B.Color4(0.02, 0.035, 0.08, 1); scene.skipPointerMovePicking = true;
    var cam = new B.ArcRotateCamera('icxCam', -Math.PI / 2.6, 0.95, 140, B.Vector3.Zero(), scene);
    cam.lowerRadiusLimit = 30; cam.upperRadiusLimit = 420; cam.lowerBetaLimit = 0.15; cam.upperBetaLimit = 1.35;
    cam.wheelDeltaPercentage = 0.012; cam.panningSensibility = 40; cam.inertia = reduced ? 0.4 : 0.86; cam.attachControl(false, true, 2);
    var hemi = new B.HemisphericLight('icxSky', new B.Vector3(0.2, 1, -0.3), scene); hemi.intensity = 0.62; hemi.groundColor = new B.Color3(0.1, 0.13, 0.22);
    var sun = new B.DirectionalLight('icxSun', new B.Vector3(-0.5, -1, 0.4), scene); sun.intensity = 1.6;

    function c3(a, k) { k = k || 1; return new B.Color3(a[0] / 255 * k, a[1] / 255 * k, a[2] / 255 * k); }
    var mats = {};
    function mat(kind) {
      if (mats[kind]) return mats[kind];
      var m = new B.PBRMaterial('icx-' + kind, scene), rgb = KIND_RGB[kind] || KIND_RGB.unknown;
      m.albedoColor = c3([26, 34, 58]).toLinearSpace(); m.metallic = 0.2; m.roughness = 0.55; m.emissiveColor = c3(rgb, 0.22);
      return (mats[kind] = m);
    }
    var roofMats = {};
    function roof(kind) { if (roofMats[kind]) return roofMats[kind]; var m = new B.StandardMaterial('icxr-' + kind, scene); m.disableLighting = true; m.emissiveColor = c3(KIND_RGB[kind] || KIND_RGB.unknown); return (roofMats[kind] = m); }
    var plotMat = new B.PBRMaterial('icxPlot', scene); plotMat.albedoColor = c3([16, 24, 46]).toLinearSpace(); plotMat.metallic = 0; plotMat.roughness = 0.95;
    var baseMat = new B.PBRMaterial('icxBase', scene); baseMat.albedoColor = c3([5, 8, 18]).toLinearSpace(); baseMat.metallic = 0; baseMat.roughness = 1;
    var futureMat = new B.StandardMaterial('icxFuture', scene); futureMat.disableLighting = true; futureMat.emissiveColor = c3([148, 163, 184], 0.6); futureMat.wireframe = true;
    var roadMat = new B.StandardMaterial('icxRoad', scene); roadMat.disableLighting = true; roadMat.emissiveColor = c3([96, 165, 250], 0.75); roadMat.alpha = 0.75;
    var selMat = new B.StandardMaterial('icxSel', scene); selMat.disableLighting = true; selMat.emissiveColor = new B.Color3(1, 1, 1);

    var framed = false, built = [], towerMesh = {}, selected = null, dirty = true, activeUntil = 0, disposed = false, lost = false;
    function clear() { built.forEach(function (m) { m.dispose(false, false); }); built = []; towerMesh = {}; }
    function setCity(city) {
      if (disposed) return;
      clear();
      var L = layout(city), byId = {};
      var base = B.MeshBuilder.CreateGround('icxBase', { width: L.w + 40, height: L.d + 40 }, scene); base.material = baseMat; base.position.y = -0.05; base.isPickable = false; built.push(base);
      city.districts.forEach(function (d, i) {
        var p = L.plots[i], plot = B.MeshBuilder.CreateGround('icxPlot' + i, { width: PLOT, height: PLOT }, scene);
        plot.position.set(p.x, 0.02, p.z); plot.material = plotMat; plot.isPickable = false; built.push(plot);
        var rim = B.MeshBuilder.CreateLines('icxRim' + i, { points: [[-1, -1], [1, -1], [1, 1], [-1, 1], [-1, -1]].map(function (q) { return new B.Vector3(p.x + q[0] * PLOT / 2, 0.06, p.z + q[1] * PLOT / 2); }),
          colors: [0, 1, 2, 3, 4].map(function () { var rgb = KIND_RGB[d.kind] || KIND_RGB.unknown; return new B.Color4(rgb[0] / 255, rgb[1] / 255, rgb[2] / 255, 0.7); }) }, scene);
        rim.isPickable = false; built.push(rim);
        (d.comps || []).forEach(function (c) {
          var t = L.towers[c.id]; if (!t) return; byId[c.id] = t;
          var h = towerHeight(c.rank), box = B.MeshBuilder.CreateBox('icxT-' + c.id, { width: 3.6, depth: 3.6, height: h }, scene);
          box.position.set(t.x, h / 2, t.z); box.material = mat(c.kind); box.metadata = { icx: c.id, kind: c.kind }; built.push(box); towerMesh[c.id] = box;
          var cap = B.MeshBuilder.CreateBox('icxC-' + c.id, { width: 3.8, depth: 3.8, height: 0.4 }, scene);
          cap.position.set(t.x, h + 0.2, t.z); cap.material = roof(c.kind); cap.metadata = { icx: c.id }; built.push(cap);
        });
        Object.keys(L.towers).forEach(function (k) {
          var t = L.towers[k]; if (!t.future || k.indexOf('future:' + d.id + ':') !== 0) return;
          var f = B.MeshBuilder.CreateBox('icxF', { width: 3.6, depth: 3.6, height: 0.3 }, scene); f.position.set(t.x, 0.15, t.z); f.material = futureMat; f.isPickable = false; built.push(f);
        });
      });
      (city.roads || []).forEach(function (r) {
        var a = byId[r.from], b = byId[r.to]; if (!a || !b) return;   // a road needs both ends on the map
        var path = [new B.Vector3(a.x, 0.12, a.z), new B.Vector3(b.x, 0.12, a.z), new B.Vector3(b.x, 0.12, b.z)];
        var tube = B.MeshBuilder.CreateTube('icxRoad', { path: path, radius: 0.18, tessellation: 6 }, scene); tube.material = roadMat; tube.isPickable = false; built.push(tube);
      });
      if (!framed) { cam.radius = Math.max(70, Math.max(L.w, L.d) * 0.95); framed = true; }   // frame once; a live update keeps the reader's camera
      if (selected && towerMesh[selected]) towerMesh[selected].material = selMat;
      dirty = true;
    }
    function select(id) {
      if (selected && towerMesh[selected]) towerMesh[selected].material = mat(towerMesh[selected].metadata.kind);
      selected = id || null;
      if (selected && towerMesh[selected]) towerMesh[selected].material = selMat;
      dirty = true;
    }
    scene.onPointerObservable.add(function (pi) {
      var m = pi.pickInfo && pi.pickInfo.hit ? pi.pickInfo.pickedMesh : null, id = m && m.metadata ? m.metadata.icx : null;
      if (id && typeof opts.onPick === 'function') opts.onPick(id);
    }, B.PointerEventTypes.POINTERTAP);
    function poke() { activeUntil = performance.now() + 320; }
    ['pointerdown', 'pointermove', 'wheel', 'keydown'].forEach(function (ev) { canvas.addEventListener(ev, poke, { passive: true }); });
    function inertial() { return !!(cam.inertialAlphaOffset || cam.inertialBetaOffset || cam.inertialRadiusOffset || cam.inertialPanningX || cam.inertialPanningY); }
    var warm = false;
    engine.runRenderLoop(function () {
      if (disposed || lost) return;
      if (!warm) { if (scene.isReady()) warm = true; dirty = true; }
      if (!(dirty || inertial() || performance.now() < activeUntil)) return;
      scene.render(); dirty = false;
    });
    var ro = root.ResizeObserver ? new root.ResizeObserver(function () { if (!disposed) { engine.resize(); dirty = true; } }) : null; if (ro) ro.observe(wrap);
    engine.onContextLostObservable.add(function () { lost = true; });
    engine.onContextRestoredObservable.add(function () { lost = false; warm = false; dirty = true; });
    function dispose() { if (disposed) return; disposed = true; if (ro) ro.disconnect(); try { engine.stopRenderLoop(); scene.dispose(); engine.dispose(); } catch (e) { /* already gone */ } if (wrap.parentNode) wrap.parentNode.removeChild(wrap); }
    if (opts.city) setCity(opts.city);
    return { element: wrap, setCity: setCity, select: select, dispose: dispose, isDisposed: function () { return disposed; },
      stats: function () { return { towers: Object.keys(towerMesh).length, meshes: scene.meshes.length, ready: warm, lost: lost, tier: tier }; },
      project: function (id) { var m = towerMesh[id]; if (!m) return null; scene.updateTransformMatrix(true); var w = engine.getRenderWidth(), h = engine.getRenderHeight(), k = canvas.clientWidth / Math.max(1, w);
        var p = B.Vector3.Project(m.getBoundingInfo().boundingBox.centerWorld, B.Matrix.Identity(), scene.getTransformMatrix(), cam.viewport.toGlobal(w, h)); return { x: p.x * k, y: p.y * k }; } };
  }

  var api = { mount: mount, layout: layout, towerHeight: towerHeight, KIND_RGB: KIND_RGB };
  root.FamCity3D = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
