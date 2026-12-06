/* ════════════════════════════════════════════════════════════════════════════
   Familista — Architecture View in 3D (Owner room; docs/experience-upgrade/ROADMAP.md, W7;
   docs/ARCHITECTURE_VIEW_PROPOSAL.md §3.4, §3.6)

   The platform's architecture as a stack of six glass layers, one per band
   (Experience at the top, Platform & Delivery at the bottom). On each layer a
   system is a glass plate and every part the view keeps for it (components, API
   routers, data-model sections, agents, SYSTEM modules, trust boundaries,
   planned items) stands on that plate, shaped by its kind. A relationship is a
   curve between two parts, across layers where it crosses bands. Nothing is
   added: the room hands over GET /system/architecture as it came, and this file
   only places and draws it.

   It is not Infrastructure City (a city of components on one ground, coloured by
   live health) and not the Owner Control map (where to go): position here says
   one thing, which band and which system a part belongs to, and colour says one
   thing, its kind. Maturity is the fill, never a colour: solid is implemented,
   translucent is partial, a wire frame is planned, and a violet wire frame is
   unverified. No runtime health is drawn: the view is built from the source.

   Built on the shared rendering standards (FamTactical3D.standards when loaded):
   the quality tier and its pixel-ratio cap, render on demand, context loss and
   restore, idempotent dispose, reduced motion respected, and null without WebGL
   (the room's outline view is the same graph, and the accessible path).
   ════════════════════════════════════════════════════════════════════════════ */
(function (root) {
  'use strict';

  var BANDS = ['experience', 'governance', 'application', 'intelligence', 'data', 'platform'];
  var CELL = 4.2, MARGIN = 3.2, PLATE_GAP = 6, LAYER_GAP = 30, SLAB_PAD = 10;
  /** The order parts stand in on a plate: a component first, then what nests under it, so a family stays together. */
  var KIND_ORDER = { component: 0, api: 1, sysmodule: 2, model: 3, agent: 4, boundary: 5, planned: 6 };
  /** Default kind colours (the room passes its own, read from the design tokens at run time). */
  var KIND_RGB = {
    component: [96, 165, 250], api: [34, 211, 238], model: [165, 180, 252], agent: [167, 139, 250],
    sysmodule: [125, 211, 252], boundary: [216, 180, 254], planned: [148, 163, 184], unverified: [167, 139, 250],
    plate: [14, 22, 44], slab: [99, 102, 241], edge: [129, 140, 248], select: [255, 255, 255],
  };
  var FOV = 0.8;

  /** The system a node belongs to: its own id for a system, otherwise up the parent chain. */
  function systemIndex(view) {
    var by = {}, out = {};
    view.nodes.forEach(function (n) { by[n.id] = n; });
    view.nodes.forEach(function (n) {
      var cur = n, guard = 0;
      while (cur && cur.parent && guard++ < 16) cur = by[cur.parent];
      out[n.id] = cur ? cur.id : n.id;
    });
    return out;
  }

  /**
   * Where everything stands: pure and deterministic, so a test can pin it. A system's parts sit on a square grid on its
   * plate (a part directly under the system first, each followed by what nests under it); a band's plates are packed in
   * rows of a common width; the six layers share one size and are stacked from Experience down.
   */
  function layout(view) {
    var sysOf = systemIndex(view), by = {}, parts = {};
    view.nodes.forEach(function (n) { by[n.id] = n; });
    view.nodes.forEach(function (n) {
      if (n.kind === 'system') return;
      (parts[sysOf[n.id]] = parts[sysOf[n.id]] || []).push(n);
    });
    function rank(n) {
      var p = n.parent && by[n.parent] && by[n.parent].kind !== 'system' ? by[n.parent] : n;
      return [KIND_ORDER[p.kind] != null ? KIND_ORDER[p.kind] : 9, p.id, p === n ? 0 : 1, KIND_ORDER[n.kind] != null ? KIND_ORDER[n.kind] : 9, n.id];
    }
    function cmp(a, b) { var x = rank(a), y = rank(b); for (var i = 0; i < x.length; i++) { if (x[i] < y[i]) return -1; if (x[i] > y[i]) return 1; } return 0; }
    var out = { layers: [], plates: {}, parts: {}, w: 0, d: 0, h: (BANDS.length - 1) * LAYER_GAP, sysOf: sysOf };
    var bandPlates = BANDS.map(function (bid) {
      var band = (view.bands || []).filter(function (b) { return b.id === bid; })[0];
      var ids = band ? band.systems.slice() : [];
      return ids.map(function (sid) {
        var list = (parts[sid] || []).slice().sort(cmp), per = Math.max(1, Math.ceil(Math.sqrt(list.length || 1)));
        var side = per * CELL + 2 * MARGIN;
        return { id: sid, side: side, per: per, list: list };
      });
    });
    var area = 0, widest = 0;
    bandPlates.forEach(function (ps) { var a = 0; ps.forEach(function (p) { a += (p.side + PLATE_GAP) * (p.side + PLATE_GAP); widest = Math.max(widest, p.side); }); area = Math.max(area, a); });
    var rowW = Math.max(widest, Math.sqrt(area) * 1.5);
    bandPlates.forEach(function (ps, li) {
      // shelf packing: plates in order, a new row when the next would pass the common width
      var x = 0, z = 0, rowD = 0, placed = [];
      ps.forEach(function (p) {
        if (x > 0 && x + p.side > rowW) { x = 0; z += rowD + PLATE_GAP; rowD = 0; }
        placed.push({ p: p, x: x, z: z }); x += p.side + PLATE_GAP; rowD = Math.max(rowD, p.side);
      });
      var usedW = 0; placed.forEach(function (q) { usedW = Math.max(usedW, q.x + q.p.side); });
      var usedD = z + rowD;
      out.w = Math.max(out.w, usedW); out.d = Math.max(out.d, usedD);
      out.layers.push({ id: BANDS[li], y: (BANDS.length - 1 - li) * LAYER_GAP, usedW: usedW, usedD: usedD, placed: placed });
    });
    out.layers.forEach(function (L) {
      var ox = -L.usedW / 2, oz = L.usedD / 2;
      L.placed.forEach(function (q) {
        var cx = ox + q.x + q.p.side / 2, cz = oz - q.z - q.p.side / 2;
        out.plates[q.p.id] = { x: cx, y: L.y, z: cz, side: q.p.side, band: L.id };
        q.p.list.forEach(function (n, j) {
          var gx = (j % q.p.per) - (q.p.per - 1) / 2, gz = Math.floor(j / q.p.per) - (Math.ceil(q.p.list.length / q.p.per) - 1) / 2;
          out.parts[n.id] = { x: cx + gx * CELL, y: L.y, z: cz - gz * CELL };
        });
      });
      delete L.placed;
    });
    out.w += 2 * SLAB_PAD; out.d += 2 * SLAB_PAD;
    return out;
  }

  /** The relationships between systems, summed: what the stack shows when nothing is selected. Membership in a trust
   *  boundary is a classification, not a flow, so it is drawn only for a selected node. */
  var FLOW_KINDS = { IMPORTS: 1, DATA: 1, DEPENDS_ON: 1, INFRA: 1, IMPLEMENTED_BY: 1, USES_TOOLS: 1 };
  function systemFlows(view, sysOf) {
    var acc = {};
    view.edges.forEach(function (e) {
      if (!FLOW_KINDS[e.kind]) return;
      var a = sysOf[e.from], b = sysOf[e.to];
      if (!a || !b || a === b) return;
      var k = a + '\u0000' + b;
      acc[k] = acc[k] || { from: a, to: b, via: 0 };
      acc[k].via += e.via;
    });
    return Object.keys(acc).sort().map(function (k) { return acc[k]; });
  }

  /** Where the camera stands to show the whole stack, on a wide stage or a phone. */
  function frame(L, aspect) {
    var a = isFinite(aspect) && aspect > 0 ? aspect : 1, t = Math.tan(FOV / 2), beta = 1.12;
    var across = Math.max(L.w, L.d), tall = L.h + Math.max(L.w, L.d) * Math.cos(beta) * 0.6;
    return { alpha: a >= 1 ? -Math.PI / 2.4 : -Math.PI / 2, beta: beta, radius: Math.max(90, 1.2 * across / 2 / (t * a), 1.25 * tall / 2 / t) };
  }

  function mount(host, opts) {
    opts = opts || {};
    var B = root.BABYLON; if (!host || !B) return null;
    try { var probe = root.document.createElement('canvas'); if (!(probe.getContext('webgl2') || probe.getContext('webgl'))) return null; } catch (e) { return null; }
    var STD = root.FamTactical3D && root.FamTactical3D.standards, tier = 'medium';
    if (STD) tier = STD.chooseQuality({ cores: navigator.hardwareConcurrency, memory: navigator.deviceMemory });
    var Q = STD ? STD.QUALITY[tier] : { maxDpr: 1.5, msaa: true };
    var reduced = !!(root.matchMedia && root.matchMedia('(prefers-reduced-motion: reduce)').matches);
    var P = {}; Object.keys(KIND_RGB).forEach(function (k) { P[k] = KIND_RGB[k]; });
    if (opts.palette) Object.keys(opts.palette).forEach(function (k) { var v = opts.palette[k]; if (v && v.length === 3 && v.every(function (n) { return isFinite(n); })) P[k] = v; });

    var wrap = root.document.createElement('div'); wrap.className = 'avx3d';
    var canvas = root.document.createElement('canvas'); canvas.className = 'avx3d-canvas'; canvas.setAttribute('tabindex', '0');
    canvas.setAttribute('role', 'application');
    canvas.setAttribute('aria-label', opts.label || 'The platform architecture in 3D: six layers, one per band. Drag or use the arrow keys to rotate, scroll or + and − to zoom, select a part to inspect it.');
    wrap.appendChild(canvas); host.appendChild(wrap);
    var engine; try { engine = new B.Engine(canvas, !!Q.msaa, { stencil: true, preserveDrawingBuffer: !!opts.preserveDrawingBuffer }, false); } catch (e) { host.removeChild(wrap); return null; }
    engine.setHardwareScalingLevel(1 / Math.min(root.devicePixelRatio || 1, Q.maxDpr || 1.5));
    var scene = new B.Scene(engine); scene.clearColor = new B.Color4(0.02, 0.03, 0.075, 1); scene.skipPointerMovePicking = true;
    var cam = new B.ArcRotateCamera('avxCam', -Math.PI / 2.4, 1.12, 260, B.Vector3.Zero(), scene); cam.fov = FOV;
    cam.lowerRadiusLimit = 25; cam.upperRadiusLimit = 900; cam.lowerBetaLimit = 0.12; cam.upperBetaLimit = 1.5;
    cam.wheelDeltaPercentage = 0.012; cam.panningSensibility = 30; cam.inertia = reduced ? 0.4 : 0.86; cam.attachControl(false, true, 2);
    var hemi = new B.HemisphericLight('avxSky', new B.Vector3(0.2, 1, -0.3), scene); hemi.intensity = 0.7; hemi.groundColor = new B.Color3(0.08, 0.1, 0.2);
    var sun = new B.DirectionalLight('avxSun', new B.Vector3(-0.4, -1, 0.5), scene); sun.intensity = 1.3;
    scene.fogMode = B.Scene.FOGMODE_EXP2; scene.fogColor = new B.Color3(0.02, 0.03, 0.075); scene.fogDensity = 0.0012;
    var glow = null;
    if (STD && STD.QUALITY[tier] && STD.QUALITY[tier].glow) { glow = new B.GlowLayer('avxGlow', scene, { mainTextureSamples: 2, blurKernelSize: 24 }); glow.intensity = 0.45; }

    function c3(a, k) { k = k || 1; return new B.Color3(a[0] / 255 * k, a[1] / 255 * k, a[2] / 255 * k); }
    var mats = {};
    /** One material per kind and maturity: colour is the kind, the fill is the maturity. */
    function mat(kind, maturity) {
      var key = kind + '|' + maturity;
      if (mats[key]) return mats[key];
      var rgb = maturity === 'UNVERIFIED' ? P.unverified : (P[kind] || P.planned), m;
      if (maturity === 'PLANNED' || maturity === 'UNVERIFIED') {
        m = new B.StandardMaterial('avx-' + key, scene); m.disableLighting = true; m.emissiveColor = c3(rgb, 0.85); m.wireframe = true;
      } else {
        m = new B.PBRMaterial('avx-' + key, scene); m.albedoColor = c3(rgb, 0.32).toLinearSpace(); m.metallic = 0.3; m.roughness = 0.42;
        m.emissiveColor = c3(rgb, maturity === 'PARTIAL' ? 0.22 : 0.4);
        if (maturity === 'PARTIAL') { m.alpha = 0.5; m.transparencyMode = B.PBRMaterial.PBRMATERIAL_ALPHABLEND; }
      }
      return (mats[key] = m);
    }
    var slabMat = new B.StandardMaterial('avxSlab', scene); slabMat.disableLighting = true; slabMat.emissiveColor = c3(P.slab, 0.16); slabMat.alpha = 0.22; slabMat.backFaceCulling = false;
    var slabEdge = c3(P.slab, 0.7);
    var plateMat = new B.StandardMaterial('avxPlate', scene); plateMat.disableLighting = true; plateMat.emissiveColor = c3(P.plate); plateMat.alpha = 0.86;
    var plateSel = new B.StandardMaterial('avxPlateSel', scene); plateSel.disableLighting = true; plateSel.emissiveColor = c3(P.plate, 1.9); plateSel.alpha = 0.92;

    var view = null, L = null, built = [], meshOf = {}, plateOf = {}, flowLines = null, selLines = null, selected = null, focusBand = null;
    var dirty = true, activeUntil = 0, disposed = false, lost = false, framed = false;
    function keep(m) { built.push(m); return m; }
    function clear() { built.forEach(function (m) { m.dispose(false, true); }); built = []; meshOf = {}; plateOf = {}; flowLines = null; selLines = null; }

    function partMesh(n) {
      var m, s = 2.6;
      switch (n.kind) {
        case 'component': m = B.MeshBuilder.CreateBox('p', { width: s, depth: s, height: 3.2 }, scene); m.position.y = 1.6; break;
        case 'api': m = B.MeshBuilder.CreateCylinder('p', { diameter: s, height: 2, tessellation: 6 }, scene); m.position.y = 1; break;
        case 'model': m = B.MeshBuilder.CreateCylinder('p', { diameter: s, height: 0.9, tessellation: 20 }, scene); m.position.y = 0.45; break;
        case 'agent': m = B.MeshBuilder.CreateIcoSphere('p', { radius: 1.35, subdivisions: 1 }, scene); m.position.y = 1.45; break;
        case 'sysmodule': m = B.MeshBuilder.CreateBox('p', { width: s, depth: s, height: 1.2 }, scene); m.position.y = 0.6; break;
        case 'boundary': m = B.MeshBuilder.CreateTorus('p', { diameter: 2.4, thickness: 0.42, tessellation: 20 }, scene); m.position.y = 0.4; break;
        default: m = B.MeshBuilder.CreateBox('p', { width: s, depth: s, height: 2.4 }, scene); m.position.y = 1.2;
      }
      return m;
    }
    function label(text, w) {
      var tex = new B.DynamicTexture('avxLbl', { width: 512, height: 96 }, scene, true), ctx = tex.getContext();
      ctx.clearRect(0, 0, 512, 96);
      ctx.font = '600 40px Inter, system-ui, sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillStyle = 'rgba(226, 232, 255, 0.96)';
      var t = String(text); while (ctx.measureText(t).width > 490 && t.length > 4) t = t.slice(0, -2);
      if (t !== String(text)) t = t.slice(0, -1) + '…';
      ctx.fillText(t, 256, 50); tex.update(); tex.hasAlpha = true;
      var m = new B.StandardMaterial('avxLblM', scene); m.disableLighting = true; m.emissiveTexture = tex; m.opacityTexture = tex; m.backFaceCulling = false;
      var plane = B.MeshBuilder.CreatePlane('avxLblP', { width: w, height: w * 96 / 512 }, scene);
      plane.material = m; plane.billboardMode = B.Mesh.BILLBOARDMODE_ALL; plane.isPickable = false;
      return plane;
    }

    function curve(a, b) {
      var mid = new B.Vector3((a.x + b.x) / 2, Math.max(a.y, b.y) + 6 + Math.abs(a.y - b.y) * 0.15, (a.z + b.z) / 2);
      return B.Curve3.CreateQuadraticBezier(a, mid, b, 16).getPoints();
    }
    /** Where a part or a system is in the scene. A part's mesh is placed absolutely (its layer's height is already in its
     *  position), so its centre is its position; a plate's is the top of the plate. */
    function center(id) {
      if (!L) return null;
      if (meshOf[id]) return meshOf[id].position.clone();
      var p = L.plates[id]; if (!p) return null;
      return new B.Vector3(p.x, p.y + 0.6, p.z);
    }

    function setView(v) {
      if (disposed) return;
      clear(); view = v; L = layout(v);
      var slabW = L.w, slabD = L.d;
      L.layers.forEach(function (layer) {
        var slab = keep(B.MeshBuilder.CreateBox('avxSlab-' + layer.id, { width: slabW, depth: slabD, height: 0.4 }, scene));
        slab.position.y = layer.y - 0.3; slab.material = slabMat; slab.isPickable = false;
        slab.enableEdgesRendering(); slab.edgesWidth = 6; slab.edgesColor = new B.Color4(slabEdge.r, slabEdge.g, slabEdge.b, 0.55);
        slab.metadata = { band: layer.id };
      });
      Object.keys(L.plates).forEach(function (sid) {
        var p = L.plates[sid], node = v.nodes.filter(function (n) { return n.id === sid; })[0];
        var plate = keep(B.MeshBuilder.CreateBox('avxPlate', { width: p.side, depth: p.side, height: 0.5 }, scene));
        plate.position.set(p.x, p.y + 0.05, p.z); plate.material = plateMat; plate.metadata = { avx: sid };
        plate.enableEdgesRendering(); plate.edgesWidth = 4; plate.edgesColor = new B.Color4(slabEdge.r, slabEdge.g, slabEdge.b, 0.9);
        plateOf[sid] = plate;
        var lbl = keep(label(node ? node.label : sid, Math.max(12, Math.min(26, p.side))));
        lbl.position.set(p.x, p.y + 6.5, p.z - p.side / 2 + 1);
      });
      v.nodes.forEach(function (n) {
        if (n.kind === 'system' || !L.parts[n.id]) return;
        var q = L.parts[n.id], m = keep(partMesh(n));
        m.position.x = q.x; m.position.z = q.z; m.position.y += q.y + 0.3;
        m.material = mat(n.kind, n.maturity); m.metadata = { avx: n.id };
        meshOf[n.id] = m;
        if (glow && n.maturity === 'IMPLEMENTED') glow.addIncludedOnlyMesh(m);
      });
      drawFlows();
      if (!framed) { reframe(false); framed = true; }
      if (selected) select(selected);
      dirty = true;
    }

    function drawFlows() {
      if (flowLines) { flowLines.dispose(); flowLines = null; }
      var flows = systemFlows(view, L.sysOf), lines = [], colors = [], max = 1;
      flows.forEach(function (f) { max = Math.max(max, f.via); });
      flows.forEach(function (f) {
        var a = L.plates[f.from], b = L.plates[f.to]; if (!a || !b) return;
        var pts = curve(new B.Vector3(a.x, a.y + 0.4, a.z), new B.Vector3(b.x, b.y + 0.4, b.z));
        var k = 0.18 + 0.5 * Math.log(1 + f.via) / Math.log(1 + max), col = new B.Color4(P.edge[0] / 255, P.edge[1] / 255, P.edge[2] / 255, k);
        lines.push(pts); colors.push(pts.map(function () { return col; }));
      });
      if (!lines.length) return;
      flowLines = keep(B.MeshBuilder.CreateLineSystem('avxFlows', { lines: lines, colors: colors, useVertexAlpha: true }, scene));
      flowLines.isPickable = false;
      flowLines.setEnabled(!selected);
    }

    /** One node selected: its own outline, its relationships drawn, everything else quieter. */
    function select(id) {
      if (disposed || !view) return;
      if (selLines) { selLines.dispose(); selLines = null; }
      Object.keys(meshOf).forEach(function (k) { meshOf[k].renderOutline = false; meshOf[k].visibility = 1; });
      Object.keys(plateOf).forEach(function (k) { plateOf[k].material = plateMat; });
      selected = id && (meshOf[id] || plateOf[id]) ? id : null;
      if (flowLines) flowLines.setEnabled(!selected);
      if (!selected) { dirty = true; return; }
      var near = {}; near[selected] = 1;
      var lines = [], colors = [], here = center(selected);
      view.edges.forEach(function (e) {
        if (e.from !== selected && e.to !== selected) return;
        var other = e.from === selected ? e.to : e.from, there = center(other);
        near[other] = 1;
        if (!here || !there) return;
        var pts = curve(here, there), col = new B.Color4(P.select[0] / 255, P.select[1] / 255, P.select[2] / 255, e.from === selected ? 0.95 : 0.6);
        lines.push(pts); colors.push(pts.map(function () { return col; }));
      });
      // a system's own parts stay lit with it
      view.nodes.forEach(function (n) { if (L.sysOf[n.id] === selected) near[n.id] = 1; });
      Object.keys(meshOf).forEach(function (k) { if (!near[k]) meshOf[k].visibility = 0.28; });
      if (meshOf[selected]) { var m = meshOf[selected]; m.renderOutline = true; m.outlineWidth = 0.18; m.outlineColor = c3(P.select); }
      if (plateOf[selected]) plateOf[selected].material = plateSel;
      if (lines.length) { selLines = keep(B.MeshBuilder.CreateLineSystem('avxSel', { lines: lines, colors: colors, useVertexAlpha: true }, scene)); selLines.isPickable = false; }
      dirty = true;
    }

    // The camera is aimed by moving its target vector in place. Assigning cam.target would go through setTarget, which
    // keeps the camera where it stands and re-derives alpha, beta and radius from there: the framing would drift.
    var tween = null;
    function aim(v) { cam.target.copyFrom(v); }
    function moveTo(target, radius, animate) {
      if (reduced || !animate) { tween = null; aim(target); if (radius) cam.radius = radius; dirty = true; return; }
      tween = { from: cam.target.clone(), to: target.clone(), r0: cam.radius, r1: radius || cam.radius, t0: performance.now(), ms: 420 };
      activeUntil = performance.now() + tween.ms + 120;
    }
    function stepTween(now) {
      if (!tween) return;
      var k = Math.min(1, (now - tween.t0) / tween.ms), e = k < 0.5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2;
      aim(B.Vector3.Lerp(tween.from, tween.to, e)); cam.radius = tween.r0 + (tween.r1 - tween.r0) * e;
      if (k >= 1) tween = null;
      dirty = true;
    }
    function reframe(animate) {
      if (!L) return;
      var f = frame(L, canvas.clientWidth / Math.max(1, canvas.clientHeight));
      cam.alpha = f.alpha; cam.beta = f.beta;
      moveTo(new B.Vector3(0, L.h / 2, 0), f.radius, animate);
      scene.fogDensity = 0.22 / f.radius;
      focusBand = null;
    }
    /** Bring one layer to the middle of the stage, from above at a working distance. */
    function focusLayer(bid) {
      moved = true;
      var layer = L && L.layers.filter(function (x) { return x.id === bid; })[0]; if (!layer) return;
      focusBand = bid;
      var f = frame({ w: L.w, d: L.d, h: 0 }, canvas.clientWidth / Math.max(1, canvas.clientHeight));
      cam.beta = 0.95;
      moveTo(new B.Vector3(0, layer.y, 0), f.radius * 0.8, true);
    }
    function focusNode(id) {
      moved = true;
      var c = id && center(id); if (!c) return;
      moveTo(c, Math.min(cam.radius, plateOf[id] ? 90 : 60), true);
    }

    scene.onPointerObservable.add(function (pi) {
      var m = pi.pickInfo && pi.pickInfo.hit ? pi.pickInfo.pickedMesh : null, id = m && m.metadata ? m.metadata.avx : null;
      if (typeof opts.onPick === 'function') opts.onPick(id || null);
    }, B.PointerEventTypes.POINTERTAP);
    var moved = false;
    function poke(e) { activeUntil = Math.max(activeUntil, performance.now() + 320); if (e && e.type !== 'pointermove') moved = true; }
    function onKey(e) {
      if (e.key === '+' || e.key === '=') { cam.radius = Math.max(cam.lowerRadiusLimit, cam.radius * 0.85); dirty = true; e.preventDefault(); }
      else if (e.key === '-' || e.key === '_') { cam.radius = Math.min(cam.upperRadiusLimit, cam.radius / 0.85); dirty = true; e.preventDefault(); }
      else if (e.key === 'Escape' && typeof opts.onEscape === 'function') opts.onEscape();
    }
    ['pointerdown', 'pointermove', 'wheel', 'keydown'].forEach(function (ev) { canvas.addEventListener(ev, poke, { passive: true }); });
    canvas.addEventListener('keydown', onKey);
    function inertial() { return !!(cam.inertialAlphaOffset || cam.inertialBetaOffset || cam.inertialRadiusOffset || cam.inertialPanningX || cam.inertialPanningY); }
    var warm = false;
    engine.runRenderLoop(function () {
      if (disposed || lost) return;
      if (!warm) { if (scene.isReady()) warm = true; dirty = true; }
      var now = performance.now(); stepTween(now);
      if (!(dirty || inertial() || now < activeUntil)) return;
      scene.render(); dirty = false;
    });
    // The stage may be mounted before its box has a size; until the reader moves the camera, a new size reframes the stack.
    var ro = root.ResizeObserver ? new root.ResizeObserver(function () {
      if (disposed) return; engine.resize(); if (!moved && canvas.clientWidth && canvas.clientHeight && L) reframe(false); dirty = true;
    }) : null; if (ro) ro.observe(wrap);
    engine.onContextLostObservable.add(function () { lost = true; });
    engine.onContextRestoredObservable.add(function () { lost = false; warm = false; dirty = true; });
    function dispose() {
      if (disposed) return; disposed = true; if (ro) ro.disconnect();
      canvas.removeEventListener('keydown', onKey);
      try { engine.stopRenderLoop(); scene.dispose(); engine.dispose(); } catch (e) { /* already gone */ }
      if (wrap.parentNode) wrap.parentNode.removeChild(wrap);
    }
    if (opts.view) setView(opts.view);
    return {
      element: wrap, canvas: canvas, setView: setView, select: select, focusNode: focusNode, focusLayer: focusLayer, reset: function () { moved = false; reframe(true); },
      zoom: function (k) { moved = true; cam.radius = Math.max(cam.lowerRadiusLimit, Math.min(cam.upperRadiusLimit, cam.radius * k)); dirty = true; },
      rotate: function (rad) { moved = true; cam.alpha += rad; dirty = true; },
      tilt: function (rad) { moved = true; cam.beta = Math.max(cam.lowerBetaLimit, Math.min(cam.upperBetaLimit, cam.beta + rad)); dirty = true; },
      dispose: dispose, isDisposed: function () { return disposed; },
      stats: function () {
        return { parts: Object.keys(meshOf).length, plates: Object.keys(plateOf).length, layers: L ? L.layers.length : 0, selected: selected, focusBand: focusBand,
          flows: flowLines ? flowLines.isEnabled() : false, selEdges: selLines ? 1 : 0, ready: warm, lost: lost, tier: tier, meshes: scene.meshes.length,
          camera: { alpha: cam.alpha, beta: cam.beta, radius: cam.radius } };
      },
      project: function (id) {
        var c = center(id); if (!c) return null; scene.updateTransformMatrix(true);
        var w = engine.getRenderWidth(), h = engine.getRenderHeight(), k = canvas.clientWidth / Math.max(1, w);
        var p = B.Vector3.Project(c, B.Matrix.Identity(), scene.getTransformMatrix(), cam.viewport.toGlobal(w, h)); return { x: p.x * k, y: p.y * k };
      },
    };
  }

  var api = { mount: mount, layout: layout, systemFlows: systemFlows, frame: frame, BANDS: BANDS, KIND_RGB: KIND_RGB };
  root.FamArchitecture3D = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
