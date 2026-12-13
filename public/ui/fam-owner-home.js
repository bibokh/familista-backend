/**
 * Familista Owner Home — the Platform Owner's one-click way back to the Owner Home dashboard, from anywhere.
 *
 *   famOwnerHome({ hook })   → the button's HTML. `hook` is the attribute a room already listens for
 *                              (`'data-cs-home'`, `'data-nt-action="back"'`), so the room's own leaving steps
 *                              (stop playback, ask about unsaved changes) still run. Without one, the button carries
 *                              data-action="navTo" data-page="owner-home" and the shell's dispatcher takes it,
 *                              through navTo and every guard navTo applies.
 *   famOwnerHome.node(opts)  → the same button as an element, for a room that builds its DOM with nodes.
 *   famOwnerHome.allow()     → the shell, once /system/whoami has said this reader is the Platform Owner.
 *   famOwnerHome.sync(page)  → the shell, after every navigation.
 *
 * Where it appears, with no code in the module that shows it:
 *   - every page that shows the shell's top bar: its copy (#fam-oh-bar) sits at the bar's inline start;
 *   - every Owner room that takes the whole screen: the room draws it in its own head, where its home link was;
 *   - any page that hides the top bar and draws none — a module added later and not yet adopted: a floating copy at
 *     the top inline-start corner, until the page draws its own. So no Owner page is ever a dead end.
 * It is hidden on Owner Home itself.
 *
 * Never security. It is drawn hidden and only allow() reveals it; a club account never sees it, and every Owner Home
 * API refuses a non-owner on the server whatever the interface shows.
 *
 * The label is the platform catalogue's "Owner Home" in the platform's language (public/i18n/catalogue), re-read
 * when <html lang> changes, so a room with its own catalogue needs no entry for it and the label is the same
 * everywhere. Styles: public/ui/fam-owner-home.css. Registered in Design System Control as `owner-home-button`.
 */
(function () {
  'use strict';
  if (typeof window === 'undefined' || window.famOwnerHome) return;

  var LABEL = 'Owner Home';
  var HOOK = /^data-[a-z0-9-]+(="[a-z0-9_-]*")?$/;
  var ICON = '<svg class="fam-oh-ic" viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor"'
    + ' stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">'
    + '<path d="M3 9.4 10 3.5l7 5.9"/><path d="M5 8.1v8.4h3.6v-4.6h2.8v4.6H15V8.1"/></svg>';
  var allowed = false;
  var label = LABEL;
  var queued = false;

  function esc(s) {
    return String(s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; });
  }

  function html(opts) {
    opts = opts || {};
    var hook = opts.hook && HOOK.test(opts.hook) ? opts.hook : 'data-action="navTo" data-page="owner-home"';
    schedule();
    return '<button type="button" class="fam-oh' + (opts.float ? ' fam-oh--float' : '') + '" data-fam-owner-home ' + hook
      + (opts.id ? ' id="' + esc(opts.id) + '"' : '') + (allowed ? '' : ' hidden') + ' title="' + esc(label) + '">'
      + ICON + '<span class="fam-oh-label" data-no-i18n>' + esc(label) + '</span></button>';
  }

  function node(opts) {
    var t = document.createElement('template');
    t.innerHTML = html(opts);
    return t.content.firstChild;
  }

  function all() { return Array.prototype.slice.call(document.querySelectorAll('[data-fam-owner-home]')); }

  function activePage() {
    var a = document.querySelector('.page.active');
    return a && a.id ? a.id.replace(/^pg-/, '') : '';
  }

  /** Things that pass over the top bar for a moment (the phone sidebar closing, a dialog) do not cover it. */
  var TRANSIENT = '#sidebar, #mobile-overlay, #fam-dialog-host';

  /** Drawn and not covered: the top bar's copy can be hidden by a rule or sat under a room that fills the screen. */
  function onTop(el) {
    if (!el || el.hidden) return false;
    var r = el.getBoundingClientRect();
    if (!r.width || !r.height) return false;
    var hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return !!hit && (hit === el || el.contains(hit) || !!(hit.closest && hit.closest(TRANSIENT)));
  }

  function sync(page) {
    if (typeof document === 'undefined' || !document.body) return;
    page = page || activePage();
    var off = !allowed || page === 'owner-home';
    var bar = document.getElementById('fam-oh-bar');
    var float = document.getElementById('fam-oh-float');
    all().forEach(function (b) { if (b !== float) b.hidden = off; });
    var own = !off && all().some(function (b) { return b !== bar && b !== float && b.getClientRects().length > 0; });
    if (float) float.hidden = true; // measured without it, or the float would cover the bar and keep itself
    var need = !off && !own && !onTop(bar);
    if (need && !float) {
      float = node({ float: true, id: 'fam-oh-float' });
      document.body.appendChild(float);
    }
    if (float) float.hidden = !need;
  }

  /** One check per frame, however many rooms draw a copy in it. */
  function schedule() {
    if (queued || typeof requestAnimationFrame !== 'function') return;
    queued = true;
    requestAnimationFrame(function () { queued = false; sync(); });
  }

  function relabel() {
    var tag = document.documentElement.getAttribute('lang') || '';
    var D = window.I18N_DOM;
    function put(text) {
      label = text || LABEL;
      all().forEach(function (b) {
        var l = b.querySelector('.fam-oh-label');
        if (l && l.textContent !== label) l.textContent = label;
        b.setAttribute('title', label);
      });
    }
    if (!D || typeof D.load !== 'function' || !tag || /^en(-|$)/i.test(tag)) return put(LABEL);
    D.load(tag).then(function (cat) {
      if ((document.documentElement.getAttribute('lang') || '') === tag) put(cat && cat[LABEL]);
    }, function () { put(LABEL); });
  }

  function mount() {
    var slot = document.getElementById('fam-oh-bar-slot');
    if (slot && !document.getElementById('fam-oh-bar')) slot.innerHTML = html({ id: 'fam-oh-bar' });
    relabel();
    if (typeof MutationObserver === 'function') {
      new MutationObserver(relabel).observe(document.documentElement, { attributes: true, attributeFilter: ['lang'] });
    }
  }

  var api = function (opts) { return html(opts); };
  api.node = node;
  api.sync = sync;
  api.allow = function () { allowed = true; sync(); };
  api.allowed = function () { return allowed; };
  window.famOwnerHome = api;

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mount);
  else mount();
})();
