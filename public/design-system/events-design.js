/* ─────────────────────────────────────────────────────────────────────────────
   FAMILISTA DESIGN SYSTEM CONTROL — EVENTS DESIGN

   THE PLATFORM'S ONE PLACE FOR HOW EVERY CLUB'S EVENTS LOOK

   Loaded on demand by public/design-system/design-system.js the first time the Platform Owner opens the
   Events design section; never by the page. For each kind of event (tournament, training challenge, talent
   discovery…) it sets the banner artwork and the colour its events wear when their organiser chose none, and
   the layout every club's Events page opens on. A club's own choice for one of its events still wins, and a
   reader's own choice of layout still wins; this is the default beneath them.

   It reads the design through the room's GET reader and writes it through one function, `send`, to one
   audited Owner route (src/routes/events.routes.ts, behind authenticate and assertPlatformOwner):

     GET /events/design             the design in force, every kind's resolved look and where it comes from
     PUT /events/control/design     the whole design, with the version it was read at: a stale one is refused

   The banners are drawn by the Events kit (public/events/events-kit.js), the same artwork every club sees,
   so a preview here is the banner itself and not a picture of it.

   CSP-SAFE: no style attribute, no inline handler, no string evaluated.
   ───────────────────────────────────────────────────────────────────────────── */
(function () {
  'use strict';

  var K = null;   // the room's kit: T, tf, esc, num, chip, emptyState, skeleton, api (GET), dir
  var R = null;   // this section's state while mounted

  var LAYOUT_LABEL = { list: 'List', grid: 'Grid' };

  function T(s) { return K.T(s); }
  function esc(s) { return K.esc(s); }
  function E() { return window.FamEventsKit; }

  // ── the one writer: the audited Owner route ────────────────────────────────
  function apiBase() {
    return (typeof window.FAM_CONFIG !== 'undefined' && window.FAM_CONFIG.API_BASE) ? window.FAM_CONFIG.API_BASE : '/api/v1';
  }
  function token() {
    try { return (window.State && window.State.token) || localStorage.getItem('familista_token') || ''; } catch (_) { return ''; }
  }
  /** PUT the whole design to the one audited route; anything else is refused here. */
  function send(path, body) {
    if (path !== '/events/control/design') return Promise.resolve({ ok: false, status: 0, data: null, message: '' });
    var headers = { Accept: 'application/json', 'Content-Type': 'application/json' }, t = token();
    if (t) headers.Authorization = 'Bearer ' + t;
    return fetch(apiBase() + path, { method: 'PUT', headers: headers, credentials: 'include', cache: 'no-store', body: JSON.stringify(body) }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (b) {
        return { ok: r.ok && b && b.success !== false, status: r.status, data: b && b.data, message: b && typeof b.message === 'string' ? b.message : '' };
      });
    }, function () { return { ok: false, status: 0, data: null, message: '' }; });
  }

  // ── the draft: what the Owner has chosen, beside what is saved ─────────────
  function stylesOf(d) {
    var out = {};
    (d.categories || []).forEach(function (c) {
      var s = {};
      if (c.source && c.source.accent === 'platform') s.accent = c.accent;
      if (c.source && c.source.artwork === 'platform') s.artwork = c.artwork;
      out[c.category] = s;
    });
    return out;
  }
  function same(a, b) { return JSON.stringify(a) === JSON.stringify(b); }
  function dirty() { return !!(R && R.saved && (R.layout !== R.saved.defaultLayout || !same(R.styles, stylesOf(R.saved)))); }
  function catOf(key) { return (R.saved.categories || []).filter(function (c) { return c.category === key; })[0]; }
  function look(key) {
    var c = catOf(key), s = R.styles[key] || {};
    return { accent: s.accent || c.builtIn.accent, artwork: s.artwork || c.builtIn.artwork };
  }

  // ── painting ───────────────────────────────────────────────────────────────
  function panel(title, body, note) {
    return '<section class="ds-panel ed-panel"><div class="ds-panel-head"><h2 class="ds-panel-title">' + esc(T(title)) + '</h2>'
      + (note ? '<span class="ds-panel-note">' + note + '</span>' : '') + '</div>' + body + '</section>';
  }
  function stateLine() {
    if (!R.saved) return '';
    if (R.busy) return esc(T('Saving…'));
    if (R.error) return '<span class="ed-err">' + esc(R.error) + '</span>';
    if (dirty()) return esc(T('Unsaved changes'));
    if (!R.saved.version) return esc(T('The built-in design is in force'));
    return esc(T('Version') + ' ' + K.num(R.saved.version)) + (R.saved.updatedAt ? ' · <time data-no-i18n datetime="' + esc(R.saved.updatedAt) + '">' + esc(when(R.saved.updatedAt)) + '</time>' : '');
  }
  function when(iso) {
    try { return new Intl.DateTimeFormat(K.dir() === 'rtl' ? 'ar-u-nu-latn' : undefined, { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }).format(new Date(iso)); } catch (_) { return iso; }
  }
  function barHtml() {
    var d = dirty();
    return '<div class="ed-bar"><p class="ed-state" role="status" aria-live="polite" data-ed-state>' + stateLine() + '</p>'
      + '<div class="ed-acts"><button class="ds-btn" type="button" data-ed-act="discard"' + (d && !R.busy ? '' : ' disabled') + '>' + esc(T('Discard')) + '</button>'
      + '<button class="ds-btn ed-save" type="button" data-ed-act="save"' + (d && !R.busy ? '' : ' disabled') + '>' + esc(T('Save design')) + '</button></div></div>';
  }
  function layoutHtml() {
    var seg = '<div class="ds-seg ed-seg" role="radiogroup" aria-label="' + esc(T('Opening layout')) + '">' + ['list', 'grid'].map(function (l) {
      var on = R.layout === l;
      return '<button class="ds-seg-b' + (on ? ' is-on' : '') + '" type="button" role="radio" aria-checked="' + (on ? 'true' : 'false') + '" tabindex="' + (on ? '0' : '-1') + '" data-ed-layout="' + l + '">'
        + schematic(l) + '<span>' + esc(T(LAYOUT_LABEL[l])) + '</span></button>';
    }).join('') + '</div>';
    return panel('Opening layout', '<p class="ed-p">' + esc(T('The layout a club\'s Events page opens on. A reader who chooses the other one keeps it.')) + '</p>' + seg);
  }
  function schematic(l) {
    var shapes = l === 'grid'
      ? '<rect x="2" y="2" width="11" height="8" rx="1.5"/><rect x="15" y="2" width="11" height="8" rx="1.5"/><rect x="2" y="12" width="11" height="8" rx="1.5"/><rect x="15" y="12" width="11" height="8" rx="1.5"/>'
      : '<rect x="2" y="2" width="9" height="8" rx="1.5"/><path d="M13 4h13M13 8h9"/><rect x="2" y="12" width="9" height="8" rx="1.5"/><path d="M13 14h13M13 18h9"/>';
    return '<svg class="ed-sch" viewBox="0 0 28 22" aria-hidden="true" focusable="false">' + shapes + '</svg>';
  }
  function cardHtml(c) {
    var lk = look(c.category), s = R.styles[c.category] || {};
    var kit = E();
    var name = T(kit.catName(c.category));
    var art = '<div class="ev-art ed-art ev-acc--' + esc(lk.accent) + '">' + kit.artwork(lk.artwork, lk.accent) + '<span class="ev-art-cat">' + esc(name) + '</span></div>';
    var artSel = '<label class="ds-field ed-field"><span class="ds-field-l">' + esc(T('Artwork')) + '</span><select class="ds-input ed-sel" data-ed-art="' + esc(c.category) + '">'
      + '<option value=""' + (s.artwork ? '' : ' selected') + '>' + esc(T('Built-in') + ' · ' + T(kit.ARTWORK_NAMES[c.builtIn.artwork])) + '</option>'
      + kit.ARTWORKS.map(function (a) { return '<option value="' + a + '"' + (s.artwork === a ? ' selected' : '') + '>' + esc(T(kit.ARTWORK_NAMES[a])) + '</option>'; }).join('')
      + '</select></label>';
    var sw = '<div class="ed-sws" role="radiogroup" aria-labelledby="ed-c-' + esc(c.category) + '">'
      + swatch(c.category, '', c.builtIn.accent, !s.accent, T('Built-in colour'))
      + kit.ACCENTS.map(function (a) { return swatch(c.category, a, a, s.accent === a, T(kit.ACCENT_NAMES[a])); }).join('') + '</div>';
    var src = (s.accent || s.artwork) ? K.chip('ok', T('Platform design'), '', 'ds-chip--sm') : K.chip('none', T('Built-in'), '', 'ds-chip--sm');
    return '<li class="ed-card" data-ed-card="' + esc(c.category) + '">' + art
      + '<div class="ed-card-b"><div class="ed-card-h"><h3 class="ed-card-t">' + esc(T(kit.catName(c.category, true))) + '</h3>' + src + '</div>'
      + artSel + '<div class="ds-field ed-field"><span class="ds-field-l" id="ed-c-' + esc(c.category) + '">' + esc(T('Colour')) + '</span>' + sw + '</div>'
      + '</div></li>';
  }
  function swatch(cat, value, accent, on, label) {
    return '<button type="button" class="ed-sw' + (value ? '' : ' ed-sw--auto') + (on ? ' is-on' : '') + '" role="radio" aria-checked="' + (on ? 'true' : 'false') + '"'
      + ' tabindex="' + (on ? '0' : '-1') + '" aria-label="' + esc(label) + '" title="' + esc(label) + '" data-ed-acc="' + esc(cat) + '" data-ed-v="' + esc(value) + '">'
      + '<span class="ed-sw-c ev-acc--' + esc(accent) + '" aria-hidden="true"></span></button>';
  }
  /** The template library: every artwork the Owner can give an event type, and an organiser one event, at a glance. */
  var TEMPLATE_ACCENT = { trophy: 'violet', sprint: 'rose', scout: 'blue', ai: 'teal', friendly: 'green', camp: 'blue', offer: 'orange', award: 'amber', social: 'slate', custom: 'amber' };
  function templatesHtml() {
    var kit = E();
    return panel('Artwork templates', '<p class="ed-p">' + esc(T('Every banner is drawn from one of these templates, in the colour chosen for its event type. Assign them by type below; an organiser may pick one for a single event.')) + '</p>'
      + '<ul class="ed-tpls">' + kit.ARTWORKS.map(function (a) {
        var acc = TEMPLATE_ACCENT[a] || 'slate';
        return '<li class="ed-tpl"><div class="ev-art ed-tpl-art ev-acc--' + acc + '">' + kit.artwork(a, acc) + '</div><span class="ed-tpl-n">' + esc(T(kit.ARTWORK_NAMES[a])) + '</span></li>';
      }).join('') + '</ul>', esc(K.tf('%d templates', kit.ARTWORKS.length)));
  }
  function bannersHtml() {
    return panel('Banners by event type', '<p class="ed-p">' + esc(T('The banner an event wears when its organiser chose none. An organiser\'s own choice for an event always wins.')) + '</p>'
      + '<ul class="ed-cards">' + R.saved.categories.map(cardHtml).join('') + '</ul>', esc(K.tf('%d types', R.saved.categories.length)));
  }
  /** What a design is not: it creates no event and publishes nothing. Events are made in the Control Center. */
  function noticeHtml() {
    return '<section class="ed-notice" data-ed-notice aria-labelledby="ed-notice-t">'
      + '<div class="ed-notice-b"><h3 class="ed-notice-t" id="ed-notice-t">' + esc(T('A design is not an event')) + '</h3>'
      + '<p class="ed-p">' + esc(T('Saving a design changes how events look on every club\'s Events page. It does not create or publish an event, so a club with no published events still sees an empty page.')) + '</p>'
      + '<p class="ed-p">' + esc(T('Create a global or targeted event and publish it in the Global Events Control Center. Club presidents and administrators create their own club\'s events in the club workspace.')) + '</p></div>'
      + '<button class="ds-btn ed-notice-go" type="button" data-ed-act="control">' + esc(T('Open Global Events Control Center')) + '</button>'
      + '</section>';
  }
  function howHtml() {
    return panel('How it applies', '<ul class="ed-how">'
      + '<li>' + esc(T('Every club draws its events with this design: the Events page, the event panel, the calendar and the Owner\'s Events Control Center.')) + '</li>'
      + '<li>' + esc(T('A change reaches every club within seconds. Nothing is copied into the events themselves, so a change can always be undone.')) + '</li>'
      + '<li>' + esc(T('Every save is recorded in the audit log with who made it. Two people saving at once cannot overwrite each other unseen.')) + '</li>'
      + '</ul>');
  }
  function paint() {
    if (!R || !R.slot) return;
    if (R.loadError) {
      R.slot.innerHTML = '<div class="ed">' + K.emptyState('The event design could not be read', R.loadError) + '<div class="ed-retry"><button class="ds-btn" type="button" data-ed-act="retry">' + esc(T('Try again')) + '</button></div></div>';
      return;
    }
    if (!R.saved || !E()) { R.slot.innerHTML = K.skeleton(6, 'row'); return; }
    var y = (R.slot.querySelector('.ed-body') || {}).scrollTop || 0;
    R.slot.innerHTML = '<div class="ed">' + barHtml() + '<div class="ed-body" data-ed-body>' + noticeHtml() + layoutHtml() + templatesHtml() + bannersHtml() + howHtml() + '</div></div>';
    var b = R.slot.querySelector('.ed-body'); if (b) b.scrollTop = y;
  }
  /** One card and the bar: a choice redraws what it changed and nothing else. */
  function repaintCard(cat) {
    var old = R.slot.querySelector('[data-ed-card="' + cat + '"]');
    if (old) { var tmp = document.createElement('ul'); tmp.innerHTML = cardHtml(catOf(cat)); old.parentNode.replaceChild(tmp.firstChild, old); }
    repaintBar();
  }
  function repaintBar() {
    var bar = R.slot.querySelector('.ed-bar'); if (!bar) return;
    var tmp = document.createElement('div'); tmp.innerHTML = barHtml(); bar.parentNode.replaceChild(tmp.firstChild, bar);
  }

  // ── loading and saving ─────────────────────────────────────────────────────
  function load() {
    var seq = ++R.seq;
    R.loadError = null;
    paint();
    K.api('/events/design').then(function (d) {
      if (!R || seq !== R.seq) return;
      if (!d || !Array.isArray(d.categories) || typeof d.version !== 'number') { R.loadError = T('The answer did not carry the design.'); return paint(); }
      take(d);
      paint();
    }, function (e) { if (!R || seq !== R.seq) return; R.loadError = (e && e.message) || T('Something went wrong'); paint(); });
  }
  function take(d) { R.saved = d; R.layout = d.defaultLayout; R.styles = stylesOf(d); R.error = null; }
  function save() {
    if (!dirty() || R.busy) return;
    var styles = {};
    Object.keys(R.styles).forEach(function (k) { var s = R.styles[k]; if (s.accent || s.artwork) styles[k] = s; });
    R.busy = true; R.error = null; repaintBar();
    send('/events/control/design', { version: R.saved.version, defaultLayout: R.layout, styles: styles }).then(function (res) {
      if (!R) return;
      R.busy = false;
      if (res.ok && res.data) {
        take(res.data);
        if (E() && E().forgetDesign) E().forgetDesign();
        paint();
        var st = R.slot.querySelector('[data-ed-state]');
        if (st) {
          st.textContent = T('Design saved as version %d. Every club\'s event cards use it within seconds. No event was created or published.').replace('%d', K.num(R.saved.version));
          st.classList.add('ed-ok');
        }
        return;
      }
      R.error = res.status === 409 ? T('Someone else changed the design meanwhile. Discard to read their version, then make your change again.')
        : res.status === 403 ? T('Only the platform owner can change the event design.')
          : (res.message ? T(res.message) : T('The design could not be saved.'));
      repaintBar();
    });
  }

  // ── input ──────────────────────────────────────────────────────────────────
  function onClick(e) {
    var t = e.target.closest ? e.target.closest('[data-ed-act],[data-ed-layout],[data-ed-acc]') : null;
    if (!t || !R || !R.slot.contains(t) || t.disabled) return;
    if (t.hasAttribute('data-ed-layout')) {
      R.layout = t.getAttribute('data-ed-layout');
      var seg = t.parentNode;
      Array.prototype.forEach.call(seg.querySelectorAll('[data-ed-layout]'), function (b) {
        var on = b === t; b.classList.toggle('is-on', on); b.setAttribute('aria-checked', on ? 'true' : 'false'); b.setAttribute('tabindex', on ? '0' : '-1');
      });
      return repaintBar();
    }
    if (t.hasAttribute('data-ed-acc')) {
      var cat = t.getAttribute('data-ed-acc'), v = t.getAttribute('data-ed-v');
      R.styles[cat] = R.styles[cat] || {};
      if (v) R.styles[cat].accent = v; else delete R.styles[cat].accent;
      repaintCard(cat);
      var again = R.slot.querySelector('[data-ed-acc="' + cat + '"][data-ed-v="' + v + '"]'); if (again) again.focus();
      return;
    }
    var a = t.getAttribute('data-ed-act');
    if (a === 'save') return save();
    if (a === 'discard') { take(R.saved); return paint(); }
    if (a === 'retry') return load();
    if (a === 'control') return openControl();
  }
  /** SYSTEM, opened on its Events Control Center (system.js reads the request once). */
  function openControl() {
    window.__famSystemModule = 'events-control';
    if (typeof window.navTo === 'function') window.navTo('system');
  }
  function onChange(e) {
    var t = e.target;
    if (!t.hasAttribute || !t.hasAttribute('data-ed-art')) return;
    var cat = t.getAttribute('data-ed-art');
    R.styles[cat] = R.styles[cat] || {};
    if (t.value) R.styles[cat].artwork = t.value; else delete R.styles[cat].artwork;
    repaintCard(cat);
    var again = R.slot.querySelector('[data-ed-art="' + cat + '"]'); if (again) again.focus();
  }
  /** Arrow keys move within a radio group (colours, layout), the reading direction's way. */
  function onKey(e) {
    var t = e.target;
    if (!t.getAttribute || t.getAttribute('role') !== 'radio') return;
    if (['ArrowRight', 'ArrowLeft', 'ArrowUp', 'ArrowDown', 'Home', 'End'].indexOf(e.key) < 0) return;
    var all = Array.prototype.slice.call(t.parentNode.querySelectorAll('[role="radio"]')), i = all.indexOf(t);
    var rtl = K.dir() === 'rtl';
    var step = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : (e.key === 'ArrowRight') !== rtl ? 1 : -1;
    var j = e.key === 'Home' ? 0 : e.key === 'End' ? all.length - 1 : (i + step + all.length) % all.length;
    e.preventDefault();
    all[j].click();
  }

  // ── the section's life ─────────────────────────────────────────────────────
  function mount(slot, kit) {
    K = kit;
    R = { slot: slot, saved: null, layout: 'list', styles: {}, busy: false, error: null, loadError: null, seq: 0 };
    slot.addEventListener('click', onClick);
    slot.addEventListener('change', onChange);
    slot.addEventListener('keydown', onKey);
    load();
  }
  function unmount() {
    if (!R) return;
    R.slot.removeEventListener('click', onClick);
    R.slot.removeEventListener('change', onChange);
    R.slot.removeEventListener('keydown', onKey);
    R.seq++;
    R = null;
  }
  function reset() { R = null; }

  window.FamilistaEventsDesign = { mount: mount, unmount: unmount, reset: reset };
})();
