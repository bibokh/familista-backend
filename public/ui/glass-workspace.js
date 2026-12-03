/* ════════════════════════════════════════════════════════════════════════════
   Familista — Glass Workspace (shared)

   One controller for the floating glass panels a workspace opens beside its main
   view, so each surface does not keep its own drag code (the Squad simulation,
   the Squad command windows and the Training desk each grew one; the simulation
   adopts this first — docs/experience-upgrade/ROADMAP.md, W4).

   What a bound panel gets:
     · move by its header with a mouse, a finger or a pen (pointer events, with
       pointer capture), and from the keyboard: focus the header, arrow keys
       move 16 px, Shift for 64 px, Alt + arrows resize;
     · resize from a corner grip (44 × 44 on touch layouts);
     · front on any press; clicking outside never closes it (CLAUDE.md);
     · its last rectangle remembered per panel (localStorage, per browser) and
       always clamped back into the viewport, so a header is never lost.
   Panels are position: fixed and move by their own left / top / width / height,
   so nothing under them moves (CLAUDE.md, "Nothing may move that the reader did
   not move").
   ════════════════════════════════════════════════════════════════════════════ */
(function (root) {
  'use strict';
  function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }
  function viewport() { return { w: root.innerWidth || 1280, h: root.innerHeight || 800 }; }
  /** A rectangle kept usable: at least the minimum size, no wider or taller than the viewport, header on screen. */
  function fit(r, v, minW, minH) {
    var w = clamp(Math.round(r.w), minW, Math.max(minW, v.w - 12)), h = clamp(Math.round(r.h), minH, Math.max(minH, v.h - 12));
    return { x: clamp(Math.round(r.x), 6, Math.max(6, v.w - Math.min(w, v.w) - 6)), y: clamp(Math.round(r.y), 6, Math.max(6, v.h - 44)), w: w, h: h };
  }
  function load(key) { try { var o = JSON.parse(root.localStorage.getItem(key) || '{}'); return o && typeof o === 'object' ? o : {}; } catch (e) { return {}; } }
  function store(key, all) { try { root.localStorage.setItem(key, JSON.stringify(all)); } catch (e) { /* private mode: the layout is simply not kept */ } }
  function apply(el, r) { el.style.left = r.x + 'px'; el.style.top = r.y + 'px'; el.style.width = r.w + 'px'; el.style.height = r.h + 'px'; }
  function rectOf(el) { var b = el.getBoundingClientRect(); return { x: b.left, y: b.top, w: b.width, h: b.height }; }
  function valid(r) { return r && [r.x, r.y, r.w, r.h].every(function (n) { return typeof n === 'number' && isFinite(n); }); }

  /**
   * o: { panel: selector, handle: selector (inside a panel), idAttr: the panel's id attribute,
   *      storage: localStorage key (omit to remember nothing), minW, minH, front(panel) }
   */
  function bind(o) {
    var doc = root.document, minW = o.minW || 280, minH = o.minH || 180, all = o.storage ? load(o.storage) : {}, act = null;
    function idOf(p) { return p.getAttribute(o.idAttr) || ''; }
    function remember(p) { if (!o.storage || !idOf(p)) return; all[idOf(p)] = fit(rectOf(p), viewport(), minW, minH); store(o.storage, all); }
    function decorate(p) {
      var h = p.querySelector(o.handle);
      if (h && !h.classList.contains('glass-handle')) {
        h.classList.add('glass-handle'); h.setAttribute('tabindex', '0'); h.setAttribute('title', 'Drag or use the arrow keys to move');
        if (root.I18N_DOM && root.I18N_DOM.translateTree) { try { root.I18N_DOM.translateTree(h); } catch (e) { /* stays English */ } }
      }
      if (!p.querySelector(':scope > [data-glass-resize]')) {
        var g = doc.createElement('span'); g.className = 'glass-resize'; g.setAttribute('data-glass-resize', ''); g.setAttribute('aria-hidden', 'true'); p.appendChild(g);
      }
    }
    function onDown(e) {
      if (e.button != null && e.button !== 0) return;
      var t = e.target; if (!t || !t.closest) return;
      var p = t.closest(o.panel); if (!p) return;
      if (o.front) o.front(p);
      var grip = t.closest('[data-glass-resize]');
      if (!grip && (!t.closest(o.handle) || t.closest('button, a, input, select, textarea, [contenteditable="true"]'))) return;
      act = { p: p, resize: !!grip, sx: e.clientX, sy: e.clientY, r: rectOf(p), id: e.pointerId };
      try { t.setPointerCapture(e.pointerId); } catch (x) { /* synthetic events cannot be captured */ }
      e.preventDefault();
    }
    function onMove(e) {
      if (!act || e.pointerId !== act.id) return;
      var dx = e.clientX - act.sx, dy = e.clientY - act.sy, r = act.r;
      apply(act.p, fit(act.resize ? { x: r.x, y: r.y, w: r.w + dx, h: r.h + dy } : { x: r.x + dx, y: r.y + dy, w: r.w, h: r.h }, viewport(), minW, minH));
    }
    function onUp(e) { if (!act || (e.pointerId != null && e.pointerId !== act.id)) return; remember(act.p); act = null; }
    function onKey(e) {
      var h = e.target && e.target.closest ? e.target.closest(o.handle) : null; if (!h || !h.classList.contains('glass-handle')) return;
      var p = h.closest(o.panel); if (!p) return;
      var d = e.shiftKey ? 64 : 16, m = { ArrowLeft: [-d, 0], ArrowRight: [d, 0], ArrowUp: [0, -d], ArrowDown: [0, d] }[e.key];
      if (!m) return;
      e.preventDefault();
      var r = rectOf(p);
      apply(p, fit(e.altKey ? { x: r.x, y: r.y, w: r.w + m[0], h: r.h + m[1] } : { x: r.x + m[0], y: r.y + m[1], w: r.w, h: r.h }, viewport(), minW, minH));
      remember(p);
    }
    function onResize() {
      var ps = doc.querySelectorAll(o.panel);
      for (var i = 0; i < ps.length; i++) if (!ps[i].hidden && ps[i].getClientRects().length) apply(ps[i], fit(rectOf(ps[i]), viewport(), minW, minH));
    }
    doc.addEventListener('pointerdown', onDown);
    doc.addEventListener('pointermove', onMove);
    doc.addEventListener('pointerup', onUp);
    doc.addEventListener('pointercancel', onUp);
    doc.addEventListener('keydown', onKey);
    root.addEventListener('resize', onResize);
    return {
      /** Ready a panel and put it where it was last left (clamped to this viewport), or where `fallback` puts it. */
      place: function (p, fallback) {
        decorate(p);
        var s = all[idOf(p)];
        if (valid(s)) apply(p, fit(s, viewport(), minW, minH)); else if (fallback) fallback(p);
      },
      /** Forget every remembered rectangle (a reset of the workspace's layout). */
      forget: function () { all = {}; if (o.storage) store(o.storage, all); },
      destroy: function () {
        doc.removeEventListener('pointerdown', onDown); doc.removeEventListener('pointermove', onMove); doc.removeEventListener('pointerup', onUp);
        doc.removeEventListener('pointercancel', onUp); doc.removeEventListener('keydown', onKey); root.removeEventListener('resize', onResize);
      }
    };
  }

  var api = { bind: bind, fit: fit };
  root.FamGlassWorkspace = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
