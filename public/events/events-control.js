/* ════════════════════════════════════════════════════════════════════════════
   Familista SYSTEM — Events Control Center

   The Platform Owner's room for every event on the platform: what is running and how many clubs take part, every
   event of every organiser, the club events waiting for Familista's approval to reach other clubs, and the platform's
   own events, created, targeted, published and run from here.

   It reads and writes the Owner's routes and nothing else (src/routes/events.routes.ts):
     GET  /events/control/overview | /control/events | /control/approvals | /control/targets
     POST /events/control/events/:id/publication          (through the shared event detail)
     and, for one event, the same detail, standings and organising routes as the club page, where the server's
     canManage admits the Owner for every event and assertPlatformOwner guards /control.
   The event detail, the form and the banner artwork are the club page's own (public/events/events-kit.js): one design,
   one set of rules, in both places.

   HOW IT LIVES INSIDE SYSTEM
   SYSTEM repaints its host on navigation, so this room keeps its own DOM and is handed SYSTEM's host after every paint
   (window.evcMount), as People & Access is. A repaint here touches only the region that changed. Text is English in
   the markup and translated by SYSTEM's catalogue (window.syT, window.sySyncTranslate); names of events, clubs and
   countries are data-user-content dir="auto". A figure is a count the server read; a value it does not keep is "—".
   CSP-safe: no style attribute, no inline handler. Questions are window.famDialog.
   ════════════════════════════════════════════════════════════════════════════ */
(function (root) {
  'use strict';
  var doc = root.document;

  function K() { return root.FamEventsKit; }
  function T(s) { try { return typeof root.syT === 'function' ? root.syT(s) : s; } catch (_) { return s; } }
  // The module's name, from the bundle key the club sidebar reads (Events / Veranstaltungen / الأحداث); the SYSTEM
  // catalogue's word for a happening is never borrowed for it.
  function moduleName() { try { return root.I18N && typeof root.I18N.t === 'function' ? root.I18N.t('navigation.events') : 'Events'; } catch (_) { return 'Events'; } }
  function translate(el) { try { if (el && typeof root.sySyncTranslate === 'function') root.sySyncTranslate(el); } catch (_) { /* untranslated is still readable */ } }
  function lang() { try { return typeof root.syLang === 'function' ? root.syLang() : 'en'; } catch (_) { return 'en'; } }
  function esc(v) { return K().esc(v); }
  function num(v) { var n = K().num(v); return n == null ? '<span class="ev-na">—</span>' : '<span data-no-i18n>' + esc(n) + '</span>'; }

  var TABS = [['overview', 'Overview'], ['events', 'All events'], ['approvals', 'Approvals']];
  var STATUSES = [['', 'Every state'], ['DRAFT', 'Draft'], ['SCHEDULED', 'Upcoming'], ['REGISTRATION_OPEN', 'Registration open'],
    ['ACTIVE', 'Live now'], ['COMPLETED', 'Completed'], ['CANCELLED', 'Cancelled'], ['ARCHIVED', 'Archived']];
  var SCOPES = [['', 'Every organiser'], ['PLATFORM', 'Familista'], ['CLUB', 'Clubs']];
  var PUBLICATIONS = [['', 'Any audience'], ['PENDING', 'Waiting for approval'], ['APPROVED', 'Approved for other clubs'], ['REJECTED', 'Not approved for other clubs']];
  var PAGE = 25;

  var C = {
    root: null, lang: null, tab: 'overview', seq: 0, qt: 0, timer: 0,
    ov: null, ovErr: null,
    list: null, listErr: null, f: { status: '', scope: '', category: '', publication: '', q: '', page: 1 },
    appr: null, apprErr: null,
    float: null, detail: null, opener: null,
  };

  // ── the shell: drawn once, then only its body and badge change ─────────────
  function shellHtml() {
    return '<div class="evc">'
      + '<div class="evc-bar">'
      + '<div class="evc-tabs" role="tablist" aria-label="Events Control Center">' + TABS.map(function (t) {
        var on = t[0] === C.tab;
        return '<button type="button" role="tab" class="evc-tab' + (on ? ' is-on' : '') + '" id="evc-tab-' + t[0] + '" aria-controls="evc-panel"'
          + ' aria-selected="' + (on ? 'true' : 'false') + '" tabindex="' + (on ? '0' : '-1') + '" data-evc-tab="' + t[0] + '">'
          + '<span>' + t[1] + '</span>' + (t[0] === 'approvals' ? '<span class="evc-badge" data-evc-badge data-no-i18n hidden></span>' : '') + '</button>';
      }).join('') + '</div>'
      + '<div class="evc-acts">'
      + '<button type="button" class="lg-act" data-evc-design>Events design</button>'
      + '<button type="button" class="lg-act lg-act--primary" data-evc-new>New platform event</button>'
      + '</div></div>'
      + '<div class="evc-body" id="evc-panel" role="tabpanel" aria-labelledby="evc-tab-' + C.tab + '" tabindex="-1" data-evc-body></div>'
      + '</div>';
  }

  function body() { return C.root && C.root.querySelector('[data-evc-body]'); }
  function paintBody() {
    var b = body(); if (!b) return;
    b.setAttribute('aria-labelledby', 'evc-tab-' + C.tab);
    b.innerHTML = C.tab === 'events' ? eventsHtml() : C.tab === 'approvals' ? approvalsHtml() : overviewHtml();
    translate(b);
  }
  function paintBadge() {
    var n = C.ov ? C.ov.pendingApprovals : C.appr ? C.appr.rows.length : null;
    var el = C.root && C.root.querySelector('[data-evc-badge]'); if (!el) return;
    el.hidden = !(n > 0);
    el.textContent = n > 0 ? (K().num(n) || String(n)) : '';
  }
  function failed(title, err) {
    return K().empty(title, esc(err)) + '<div class="evc-retry"><button type="button" class="lg-act" data-evc-retry>Try again</button></div>';
  }
  function skeletonRows(n) {
    var s = '<div class="evc-skel" aria-hidden="true">';
    for (var i = 0; i < n; i++) s += '<span class="ev-skel evc-skel-r"></span>';
    return s + '</div>';
  }

  // ── Overview ───────────────────────────────────────────────────────────────
  function overviewHtml() {
    if (C.ovErr) return failed('The overview could not be loaded', C.ovErr);
    var o = C.ov;
    if (!o) return '<div class="evc-metrics">' + [0, 1, 2, 3, 4, 5].map(function () { return '<div class="lg-metric evc-metric-skel" aria-hidden="true"><span class="ev-skel"></span><span class="ev-skel ev-skel--t"></span></div>'; }).join('') + '</div>' + skeletonRows(6);
    var st = o.events.byStatus || {}, sc = o.events.byScope || {}, en = o.entries.byStatus || {}, aw = o.awards || {};
    var g = function (m, k) { return m[k] || 0; };
    var metrics = '<div class="evc-metrics">'
      + metric('<span data-i18n="navigation.events" data-no-i18n>' + esc(moduleName()) + '</span>', o.events.total, num(g(sc, 'PLATFORM')) + ' <span>Familista</span> · ' + num(g(sc, 'CLUB')) + ' <span>clubs</span>')
      + metric('Live now', g(st, 'ACTIVE'), null)
      + metric('Registration open', g(st, 'REGISTRATION_OPEN'), null)
      + metric('Starting this week', o.startingThisWeek, null)
      + metric('Waiting for approval', o.pendingApprovals, o.pendingApprovals > 0 ? '<button type="button" class="evc-link" data-evc-tab="approvals">Review</button>' : null)
      + metric('Clubs taking part', o.entries.clubsTakingPart, null)
      + '</div>';
    var entries = '<section class="lg-panel evc-panel"><header class="evc-ph"><h2>Entries</h2></header><div class="evc-kv">'
      + kv('Registered', g(en, 'REGISTERED')) + kv('Waiting list', g(en, 'WAITLISTED')) + kv('Withdrawn', g(en, 'WITHDRAWN')) + kv('Declined', g(en, 'REJECTED'))
      + kv('Certificates', g(aw, 'CERTIFICATE')) + kv('Rewards', g(aw, 'REWARD'))
      + '</div></section>';
    var states = '<section class="lg-panel evc-panel"><header class="evc-ph"><h2>Events by state</h2></header><div class="evc-kv">'
      + STATUSES.slice(1).map(function (s) { return kv(s[1], g(st, s[0])); }).join('') + '</div></section>';
    var maxCat = Math.max.apply(null, [1].concat((o.byCategory || []).map(function (c) { return c.events; })));
    var cats = '<section class="lg-panel evc-panel evc-panel--wide"><header class="evc-ph"><h2>By type</h2><span>Events · entries · waiting</span></header>'
      + ((o.byCategory || []).length
        ? '<ul class="evc-cats">' + o.byCategory.map(function (c) {
          return '<li class="evc-cat"><span class="evc-cat-ic">' + K().emblem({ category: c.category, artwork: null, accent: null }) + '</span>'
            + '<span class="evc-cat-n">' + K().catName(c.category, true) + '</span>'
            + '<span class="evc-cat-b">' + K().bar(c.events, maxCat) + '</span>'
            + '<span class="evc-cat-v">' + num(c.events) + '</span><span class="evc-cat-v">' + num(c.registered) + '</span><span class="evc-cat-v">' + num(c.waitlisted) + '</span></li>';
        }).join('') + '</ul>'
        : K().empty('No events yet', 'Events created by Familista or by clubs appear here.'))
      + '</section>';
    var top = '<section class="lg-panel evc-panel evc-panel--wide"><header class="evc-ph"><h2>Most entered</h2></header>'
      + ((o.mostEntered || []).length
        ? '<ol class="evc-top">' + o.mostEntered.map(function (e) {
          return '<li><button type="button" class="evc-top-i" data-evc-open="' + esc(e.id) + '">'
            + '<span class="evc-top-ic">' + K().emblem({ category: e.category, accent: e.accent }) + '</span>'
            + '<span class="evc-top-t"><b data-user-content dir="auto">' + esc(e.title) + '</b><i><span>' + K().catName(e.category) + '</span> · ' + K().time(e.startsAt, K().day(e.startsAt)) + '</i></span>'
            + '<span class="evc-top-v">' + num(e.registeredCount) + (e.capacity ? ' <span class="evc-of">/ ' + num(e.capacity) + '</span>' : '') + '</span>'
            + '<span class="evc-top-b">' + K().bar(e.registeredCount, e.capacity) + '</span></button></li>';
        }).join('') + '</ol>'
        : K().empty('Nothing entered yet', 'The events with the most entries appear here.'))
      + '</section>';
    return metrics + '<div class="evc-grid">' + cats + top + entries + states + '</div>';
  }
  function metric(label, value, sub) { return K().metric(label, value == null ? null : num(value), sub); }
  function kv(label, value) { return '<div class="evc-kv-i"><span>' + label + '</span><b>' + num(value) + '</b></div>'; }

  // ── All events ─────────────────────────────────────────────────────────────
  function opts(list, cur) { return list.map(function (o) { return '<option value="' + esc(o[0]) + '"' + (o[0] === cur ? ' selected' : '') + '>' + o[1] + '</option>'; }).join(''); }
  function filtersHtml() {
    var f = C.f;
    var cats = [['', 'Every type']].concat(K().CATEGORIES.map(function (c) { return [c[0], c[1]]; }));
    return '<div class="evc-filters" role="search">'
      + '<label class="evc-search"><span class="evc-sr">Search events or clubs</span><input class="ev-in" type="search" data-evc-q value="' + esc(f.q) + '" placeholder="Search events or clubs" aria-label="Search events or clubs" autocomplete="off" maxlength="80"></label>'
      + sel('status', 'State', STATUSES, f.status) + sel('scope', 'Organiser', SCOPES, f.scope) + sel('category', 'Type', cats, f.category) + sel('publication', 'Audience', PUBLICATIONS, f.publication)
      + '</div>';
  }
  function sel(name, label, list, cur) {
    return '<label class="evc-sel"><span class="evc-sr">' + label + '</span><select class="ev-in" data-evc-f="' + name + '" aria-label="' + label + '">' + opts(list, cur) + '</select></label>';
  }
  function eventsHtml() {
    var out = filtersHtml();
    if (C.listErr) return out + failed('Events could not be loaded', C.listErr);
    if (!C.list) return out + skeletonRows(8);
    var L = C.list;
    if (!L.rows.length) {
      var filtered = C.f.q || C.f.status || C.f.scope || C.f.category || C.f.publication;
      return out + K().empty(filtered ? 'No event matches these filters' : 'No events yet', filtered ? 'Clear a filter to see more.' : 'Create the first with New platform event.');
    }
    return out + '<div class="evc-count" data-no-i18n>' + esc(countText(L.total)) + '</div>' + table(L.rows) + pager(L);
  }
  function countText(n) { return n === 1 ? T('1 event') : T('%d events').replace('%d', K().num(n)); }
  function table(rows) {
    return '<div class="evc-table-w"><table class="evc-table"><thead><tr>'
      + '<th scope="col">Event name</th><th scope="col">Organiser</th><th scope="col">State</th><th scope="col">Dates</th><th scope="col" class="ev-num">Entries</th>'
      + '</tr></thead><tbody>' + rows.map(rowHtml).join('') + '</tbody></table></div>';
  }
  function orgName(e) { return e.organiser && e.organiser.club && e.organiser.club.name ? e.organiser.club.name : '—'; }
  function rowHtml(e) {
    var org = e.scope === 'PLATFORM' ? '<span class="evc-org evc-org--fam">Familista</span>' : '<span class="evc-org" data-user-content dir="auto">' + esc(orgName(e)) + '</span>';
    var pub = e.publication === 'PENDING' ? ' <span class="lg-chip lg-chip--warn">Waiting for approval</span>' : '';
    return '<tr class="evc-row" data-evc-open="' + esc(e.id) + '" tabindex="0" role="button" data-key-activate aria-label="' + esc(e.title) + '">'
      + '<td><span class="evc-ev"><span class="evc-ev-ic">' + K().emblem(e) + '</span><span class="evc-ev-t"><b data-user-content dir="auto">' + esc(e.title) + '</b><i>' + K().catName(e.category) + '</i></span></span></td>'
      + '<td>' + org + '</td>'
      + '<td>' + K().statusChip(e.status) + pub + '</td>'
      + '<td class="evc-dates">' + K().range(e.startsAt, e.endsAt) + '</td>'
      + '<td class="ev-num">' + num(e.registeredCount) + (e.capacity ? ' <span class="evc-of">/ ' + num(e.capacity) + '</span>' : '') + '</td>'
      + '</tr>';
  }
  function pager(L) {
    var pages = Math.max(1, Math.ceil(L.total / L.pageSize));
    if (pages <= 1) return '';
    // Back and forward point the reading direction's way (the stylesheet mirrors .fam-dir-ic right to left).
    var arrow = function (d) { var g = d === 'back' ? '←' : '→'; return typeof root.famDirArrow === 'function' ? root.famDirArrow(g) : '<span class="fam-dir-ic" aria-hidden="true">' + g + '</span>'; };
    return '<nav class="evc-pager" aria-label="Pages">'
      + '<button type="button" class="lg-act" data-evc-page="-1"' + (L.page <= 1 ? ' disabled' : '') + '>' + arrow('back') + ' <span>Previous</span></button>'
      + '<span class="evc-page" data-no-i18n>' + esc(K().num(L.page)) + ' / ' + esc(K().num(pages)) + '</span>'
      + '<button type="button" class="lg-act" data-evc-page="1"' + (L.page >= pages ? ' disabled' : '') + '><span>Next</span> ' + arrow('forward') + '</button></nav>';
  }

  // ── Approvals ──────────────────────────────────────────────────────────────
  function approvalsHtml() {
    if (C.apprErr) return failed('Approvals could not be loaded', C.apprErr);
    if (!C.appr) return skeletonRows(4);
    if (!C.appr.rows.length) return K().empty('Nothing is waiting for approval', 'A club that offers its event to other clubs appears here until Familista decides.');
    return '<p class="evc-note">A club event reaches other clubs only once Familista approves it. Open one to read it in full and decide.</p>'
      + '<ul class="evc-appr">' + C.appr.rows.map(function (e) {
        return '<li class="evc-appr-i"><div class="evc-ev"><span class="evc-ev-ic">' + K().emblem(e) + '</span><span class="evc-ev-t">'
          + '<b data-user-content dir="auto">' + esc(e.title) + '</b><i><span data-user-content dir="auto">' + esc(orgName(e)) + '</span> · <span>' + K().catName(e.category) + '</span> · ' + K().range(e.startsAt, e.endsAt) + '</i></span></div>'
          + '<button type="button" class="lg-act lg-act--primary" data-evc-open="' + esc(e.id) + '" data-evc-at="organise">Review</button></li>';
      }).join('') + '</ul>';
  }

  // ── loading: each region is read on its own and repainted alone ────────────
  function load(what) {
    var seq = C.seq;
    var ok = function () { return seq === C.seq && C.root; };
    var kit = K();
    if (what === 'overview') {
      C.ovErr = null;
      return kit.get('/control/overview', null, true).then(function (d) { if (!ok()) return; C.ov = d; if (C.tab === 'overview') paintBody(); paintBadge(); },
        function (e) { if (!ok()) return; C.ovErr = kit.errText(e); if (C.tab === 'overview') paintBody(); });
    }
    if (what === 'events') {
      C.listErr = null;
      var f = C.f, mine = ++C.lseq;
      return kit.get('/control/events', { status: f.status || null, scope: f.scope || null, category: f.category || null, publication: f.publication || null, q: f.q || null, page: f.page, pageSize: PAGE }, true)
        .then(function (d) { if (!ok() || mine !== C.lseq) return; C.list = d; if (C.tab === 'events') paintList(); },
          function (e) { if (!ok() || mine !== C.lseq) return; C.listErr = kit.errText(e); if (C.tab === 'events') paintList(); });
    }
    if (what === 'approvals') {
      C.apprErr = null;
      return kit.get('/control/approvals', null, true).then(function (d) { if (!ok()) return; C.appr = d; if (C.tab === 'approvals') paintBody(); paintBadge(); },
        function (e) { if (!ok()) return; C.apprErr = kit.errText(e); if (C.tab === 'approvals') paintBody(); });
    }
    return Promise.resolve();
  }
  C.lseq = 0;
  // The list repaints below its filters, so typing in the search keeps its focus and caret.
  function paintList() {
    var b = body(); if (!b) return;
    var keep = b.querySelector('.evc-filters');
    if (!keep) return paintBody();
    var rest = doc.createElement('div');
    rest.innerHTML = eventsHtml();
    var fresh = rest.querySelector('.evc-filters'); if (fresh) fresh.remove();
    while (keep.nextSibling) keep.nextSibling.remove();
    while (rest.firstChild) b.appendChild(rest.firstChild);
    Array.prototype.forEach.call(b.children, function (n) { if (n !== keep) translate(n); });
  }
  function reloadAll() { load('overview'); if (C.tab === 'events' || C.list) load('events'); load('approvals'); }

  function showTab(tab, focus) {
    if (!TABS.some(function (t) { return t[0] === tab; })) return;
    C.tab = tab;
    Array.prototype.forEach.call(C.root.querySelectorAll('.evc-tab'), function (b) {
      var on = b.getAttribute('data-evc-tab') === tab;
      b.classList.toggle('is-on', on); b.setAttribute('aria-selected', on ? 'true' : 'false'); b.setAttribute('tabindex', on ? '0' : '-1');
      if (on && focus) b.focus();
    });
    var b = body(); if (b) b.scrollTop = 0;
    paintBody();
    if (tab === 'events' && !C.list) load('events');
    if (tab === 'approvals' && !C.appr) load('approvals');
  }

  // ── the event, in the shared detail panel ──────────────────────────────────
  function floatEl() { return C.float && C.float.querySelector('[data-ev-detail]'); }
  function openEvent(id, tab, opener) {
    if (!C.detail) C.detail = K().Detail({ el: floatEl, owner: true, T: T, translate: translate, onChanged: reloadAll, onClose: closeEvent });
    if (!C.float) {
      var bg = doc.createElement('div');
      bg.className = 'lg-float-bg ev-float-bg evc-float-bg';
      bg.setAttribute('dir', doc.documentElement.getAttribute('data-sy-dir') || (lang() === 'ar' ? 'rtl' : 'ltr'));
      bg.innerHTML = '<div class="lg-float lg-float--lg ev-float" role="dialog" aria-modal="true" aria-labelledby="evc-float-t">'
        + '<header class="lg-float-h"><div class="lg-float-id"><span class="lg-float-t" id="evc-float-t">Event details</span></div>'
        + '<button class="lg-float-x" type="button" data-evc-close aria-label="Close">✕</button></header>'
        + '<div class="lg-float-b ev-float-b" data-ev-detail></div></div>';
      doc.body.appendChild(bg);
      C.float = bg;
      C.detail.bind(bg);
      bg.addEventListener('click', function (e) { if (e.target === bg || (e.target.closest && e.target.closest('[data-evc-close]'))) closeEvent(); });
      bg.addEventListener('keydown', trap);
      translate(bg.querySelector('.lg-float-h'));
    }
    C.opener = opener || doc.activeElement;
    if (id) C.detail.load(id, tab);
    else C.detail.openForm('PLATFORM', null);
    var x = C.float.querySelector('[data-evc-close]'); if (x) x.focus();
    clearInterval(C.timer);
    C.timer = setInterval(function () { if (!doc.hidden && C.detail) C.detail.tick(); }, 1000);
  }
  function closeEvent() {
    clearInterval(C.timer); C.timer = 0;
    if (!C.float) return;
    C.float.remove(); C.float = null; C.detail = null;
    try { if (C.opener && C.opener.isConnected) C.opener.focus(); } catch (_) { /* nothing to return to */ }
    C.opener = null;
  }
  function trap(e) {
    if (e.key === 'Escape') { e.preventDefault(); closeEvent(); return; }
    if (e.key !== 'Tab' || !C.float) return;
    var f = Array.prototype.filter.call(C.float.querySelectorAll('button,[href],input,select,textarea,[tabindex]:not([tabindex="-1"])'), function (n) { return !n.disabled && n.offsetParent !== null; });
    if (!f.length) return;
    var first = f[0], last = f[f.length - 1];
    if (e.shiftKey && doc.activeElement === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && doc.activeElement === last) { e.preventDefault(); first.focus(); }
  }

  /** The platform's event design is Design System Control's: open it on its Events section. */
  function openDesign() {
    root.__famDesignSystemSection = 'events';
    if (typeof root.navTo === 'function') root.navTo('design-system');
  }

  // ── input ──────────────────────────────────────────────────────────────────
  function onClick(e) {
    var t = e.target.closest ? e.target.closest('[data-evc-tab],[data-evc-open],[data-evc-new],[data-evc-design],[data-evc-page],[data-evc-retry]') : null;
    if (!t || !C.root.contains(t) || t.disabled) return;
    if (t.hasAttribute('data-evc-tab')) return showTab(t.getAttribute('data-evc-tab'), false);
    if (t.hasAttribute('data-evc-open')) return openEvent(t.getAttribute('data-evc-open'), t.getAttribute('data-evc-at') || 'overview', t);
    if (t.hasAttribute('data-evc-new')) return openEvent(null, null, t);
    if (t.hasAttribute('data-evc-design')) return openDesign();
    if (t.hasAttribute('data-evc-page')) { C.f.page = Math.max(1, C.f.page + Number(t.getAttribute('data-evc-page'))); C.list = null; paintList(); var b = body(); if (b) b.scrollTop = 0; return load('events'); }
    if (t.hasAttribute('data-evc-retry')) { if (C.tab === 'overview') C.ov = null; else if (C.tab === 'events') C.list = null; else C.appr = null; paintBody(); return load(C.tab); }
  }
  function onInput(e) {
    var t = e.target;
    if (t.matches && t.matches('[data-evc-q]')) {
      clearTimeout(C.qt);
      C.qt = setTimeout(function () { C.f.q = t.value.trim(); C.f.page = 1; C.list = null; paintList(); load('events'); }, 300);
    } else if (t.matches && t.matches('[data-evc-f]')) {
      C.f[t.getAttribute('data-evc-f')] = t.value; C.f.page = 1; C.list = null; paintList(); load('events');
    }
  }
  function onKey(e) {
    var t = e.target;
    if (t.classList && t.classList.contains('evc-tab') && (e.key === 'ArrowRight' || e.key === 'ArrowLeft' || e.key === 'Home' || e.key === 'End')) {
      var keys = TABS.map(function (x) { return x[0]; }), i = keys.indexOf(C.tab);
      var rtl = doc.documentElement.getAttribute('data-sy-dir') === 'rtl' || lang() === 'ar';
      var step = (e.key === 'ArrowRight') !== rtl ? 1 : -1;
      var j = e.key === 'Home' ? 0 : e.key === 'End' ? keys.length - 1 : (i + step + keys.length) % keys.length;
      e.preventDefault(); showTab(keys[j], true); return;
    }
    if ((e.key === 'Enter' || e.key === ' ') && t.hasAttribute && t.hasAttribute('data-evc-open') && t.tagName === 'TR') {
      e.preventDefault(); openEvent(t.getAttribute('data-evc-open'), 'overview', t);
    }
  }

  // ── mount: SYSTEM hands its host over after every paint ────────────────────
  root.evcMount = function (hostId) {
    var host = doc.getElementById(hostId);
    if (!host || !K()) return;
    var now = lang();
    if (!C.root) {
      C.root = doc.createElement('div');
      C.root.className = 'evc-root';
      C.root.innerHTML = shellHtml();
      C.root.addEventListener('click', onClick);
      C.root.addEventListener('input', onInput);
      C.root.addEventListener('change', onInput);
      C.root.addEventListener('keydown', onKey);
      C.lang = now;
      translate(C.root);
      host.appendChild(C.root);
      paintBody();
      reloadAll();
      return;
    }
    host.appendChild(C.root);
    if (C.lang !== now) {
      C.lang = now;
      C.root.innerHTML = shellHtml();
      translate(C.root);
      paintBody(); paintBadge();
    }
  };
  /** SYSTEM moved to another module: the panel closes; what was read stays for the way back. */
  root.evcUnmount = function () { closeEvent(); clearTimeout(C.qt); };
})(typeof window !== 'undefined' ? window : globalThis);
