/* ════════════════════════════════════════════════════════════════════════════
   Familista — Glass Workspace (shared)

   One controller for the floating glass panels a workspace opens beside its main
   view, so each surface does not keep its own drag code (the Squad simulation,
   the Squad command windows and the Training desk each grew one; all three use
   this now — docs/experience-upgrade/ROADMAP.md, W4).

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
  /** A rectangle kept usable inside box { left, top, right, bottom }: at least the minimum size, no larger than the
      box, its header inside it. */
  function fitIn(r, b, minW, minH) {
    var bw = b.right - b.left, bh = b.bottom - b.top;
    var w = clamp(Math.round(r.w), minW, Math.max(minW, bw)), h = clamp(Math.round(r.h), minH, Math.max(minH, bh));
    return { x: clamp(Math.round(r.x), b.left, Math.max(b.left, b.right - Math.min(w, bw))), y: clamp(Math.round(r.y), b.top, Math.max(b.top, b.bottom - 38)), w: w, h: h };
  }
  /** The same, in the viewport v = { w, h } with a 6 px margin. */
  function fit(r, v, minW, minH) { return fitIn(r, { left: 6, top: 6, right: v.w - 6, bottom: v.h - 6 }, minW, minH); }
  function load(key) { try { var o = JSON.parse(root.localStorage.getItem(key) || '{}'); return o && typeof o === 'object' ? o : {}; } catch (e) { return {}; } }
  function store(key, all) { try { root.localStorage.setItem(key, JSON.stringify(all)); } catch (e) { /* private mode: the layout is simply not kept */ } }
  function apply(el, r) { el.style.left = r.x + 'px'; el.style.top = r.y + 'px'; el.style.width = r.w + 'px'; el.style.height = r.h + 'px'; }
  function rectOf(el) { var b = el.getBoundingClientRect(); return { x: b.left, y: b.top, w: b.width, h: b.height }; }
  function valid(r) { return r && [r.x, r.y, r.w, r.h].every(function (n) { return typeof n === 'number' && isFinite(n); }); }

  /**
   * o: { panel: selector, handle: selector (inside a panel), idAttr: the panel's id attribute,
   *      storage: localStorage key (omit to remember nothing), minW, minH, front(panel),
   *      bounds(): the box panels stay in, { left, top, right, bottom } (omit for the viewport),
   *      onChange(panel, rect): told each settled rectangle, for a host that keeps its own layout state,
   *      origin(panel): the viewport point { x, y } a panel's left / top count from, for panels positioned
   *        absolute inside a container (omit for position: fixed); bounds() stays in viewport coordinates and
   *        onChange is told the rectangle in the container's own }
   */
  function bind(o) {
    var doc = root.document, minW = o.minW || 280, minH = o.minH || 180, all = o.storage ? load(o.storage) : {}, act = null;
    function box() { if (o.bounds) return o.bounds(); var v = viewport(); return { left: 6, top: 6, right: v.w - 6, bottom: v.h - 6 }; }
    function fitB(r) { return fitIn(r, box(), minW, minH); }
    function local(p, r) { var g = o.origin ? o.origin(p) : null; return g ? { x: r.x - g.x, y: r.y - g.y, w: r.w, h: r.h } : r; }
    function put(p, r) { apply(p, local(p, r)); }
    function idOf(p) { return p.getAttribute(o.idAttr) || ''; }
    function remember(p) {
      var r = fitB(rectOf(p));
      if (o.onChange) o.onChange(p, local(p, r));
      if (!o.storage || !idOf(p)) return; all[idOf(p)] = r; store(o.storage, all);
    }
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
      put(act.p, fitB(act.resize ? { x: r.x, y: r.y, w: r.w + dx, h: r.h + dy } : { x: r.x + dx, y: r.y + dy, w: r.w, h: r.h }));
    }
    function onUp(e) { if (!act || (e.pointerId != null && e.pointerId !== act.id)) return; remember(act.p); act = null; }
    function onKey(e) {
      var h = e.target && e.target.closest ? e.target.closest(o.handle) : null; if (!h || !h.classList.contains('glass-handle')) return;
      var p = h.closest(o.panel); if (!p) return;
      var d = e.shiftKey ? 64 : 16, m = { ArrowLeft: [-d, 0], ArrowRight: [d, 0], ArrowUp: [0, -d], ArrowDown: [0, d] }[e.key];
      if (!m) return;
      e.preventDefault();
      var r = rectOf(p);
      put(p, fitB(e.altKey ? { x: r.x, y: r.y, w: r.w + m[0], h: r.h + m[1] } : { x: r.x + m[0], y: r.y + m[1], w: r.w, h: r.h }));
      remember(p);
    }
    function onResize() {
      var ps = doc.querySelectorAll(o.panel);
      for (var i = 0; i < ps.length; i++) if (!ps[i].hidden && ps[i].getClientRects().length) { var r = fitB(rectOf(ps[i])); put(ps[i], r); if (o.onChange) o.onChange(ps[i], local(ps[i], r)); }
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
        if (valid(s)) put(p, fitB(s)); else if (fallback) fallback(p);
      },
      /** Forget every remembered rectangle (a reset of the workspace's layout). */
      forget: function () { all = {}; if (o.storage) store(o.storage, all); },
      destroy: function () {
        doc.removeEventListener('pointerdown', onDown); doc.removeEventListener('pointermove', onMove); doc.removeEventListener('pointerup', onUp);
        doc.removeEventListener('pointercancel', onUp); doc.removeEventListener('keydown', onKey); root.removeEventListener('resize', onResize);
      }
    };
  }

  var api = { bind: bind, fit: fit, fitIn: fitIn };
  root.FamGlassWorkspace = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
