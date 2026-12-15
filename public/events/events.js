/* ════════════════════════════════════════════════════════════════════════════
   Familista — Events Center (club workspace)

   The club's window onto every event it may take part in: the Owner's platform events that reach it and its own
   club events. Left, the kinds of event and the club's own record; centre, the events as cinematic banners or a
   grid; right, the month and what is next. An event opens in a floating panel over the page, so the reader never
   leaves the screen and nothing under the panel moves.

   Everything is read from /api/v1/events (the server decides visibility, eligibility and authority; this file
   only draws what it is told). The kit (events-kit.js) draws the shared parts. Text is English in the markup and
   translated by the catalogue (public/i18n/dom.js); names are data-user-content dir="auto".
   ════════════════════════════════════════════════════════════════════════════ */
(function (root) {
  'use strict';
  var doc = root.document;
  var K = function () { return root.FamEventsKit; };
  var PREFS = 'fam.events.prefs';

  var EV = {
    root: null, bound: false, timer: 0, qTimer: 0, seq: 0,
    tab: 'all', category: null, q: '', view: 'list', mode: 'catalogue',
    rows: null, total: 0, page: 1, counts: null, err: null, loading: false, more: false,
    month: null, cal: null, calErr: null, day: null,
    up: null, upErr: null, side: null, sideErr: null,
    float: null, opener: null, detail: null,
  };

  function esc(v) { return K().esc(v); }
  // The module's own name (Events / Veranstaltungen / الأحداث) is the bundle key the sidebar reads, never the
  // catalogue's bare "Events": that word is Vision's, the audit trail's and the match feed's for a happening.
  function moduleName() { try { return root.I18N && typeof root.I18N.t === 'function' ? root.I18N.t('navigation.events') : 'Events'; } catch (_) { return 'Events'; } }
  function $(s) { return EV.root ? EV.root.querySelector(s) : null; }
  function access(cap) { try { return typeof root._access === 'function' ? !!root._access(cap) : false; } catch (e) { return false; } }
  function canOrganise() { return access('canManageClubEvents'); }
  function canEnter() { return access('canManageClubEvents') || access('canAccessTeamWorkspace'); }
  function prefs(patch) { var o = {}; try { o = JSON.parse(root.localStorage.getItem(PREFS) || '{}') || {}; } catch (e) { o = {}; } if (patch) { for (var k in patch) o[k] = patch[k]; try { root.localStorage.setItem(PREFS, JSON.stringify(o)); } catch (e) { /* not kept */ } } return o; }
  function arrow(g) { return typeof root.famDirArrow === 'function' ? root.famDirArrow(g) : '<span class="fam-dir-ic" aria-hidden="true">' + g + '</span>'; }
  function lang() { return doc.documentElement.getAttribute('lang') || 'en-GB'; }

  // ── icons for the rail (one stroke family, 20 × 20) ─────────────────────────
  var IC = {
    all: 'M4 4h5v5H4zM11 4h5v5h-5zM4 11h5v5H4zM11 11h5v5h-5z',
    TOURNAMENT: 'M6 3h8v4a4 4 0 01-8 0zM6 5H3.5a2.5 2.5 0 003 3M14 5h2.5a2.5 2.5 0 01-3 3M8.5 11.5h3V14h-3zM6.5 17h7l-.6-3h-5.8z',
    TRAINING_CHALLENGE: 'M10 6.5a5 5 0 100 10 5 5 0 000-10zM10 9v2.5l1.6 1M8.5 3h3M14.5 5l1 1',
    TALENT_DISCOVERY: 'M8.5 3.5a5 5 0 100 10 5 5 0 000-10zM12.2 12.2L16.5 16.5',
    AI_TACTICAL_CHALLENGE: 'M5 5h10v10H5zM8 2.5v2.5M12 2.5v2.5M8 15v2.5M12 15v2.5M2.5 8H5M2.5 12H5M15 8h2.5M15 12h2.5M8 8h4v4H8z',
    FRIENDLY_MATCH: 'M10 3a7 7 0 100 14 7 7 0 000-14zM10 7.2l2.7 2-1 3.2H8.3l-1-3.2z',
    TRAINING_CAMP: 'M10 3L17 16H3zM10 9l3 7H7z',
    COMMERCIAL_OFFER: 'M3.5 3.5h6l7 7-6 6-7-7zM7 7h.01',
    REWARDS_CERTIFICATES: 'M10 8a4.5 4.5 0 100 9 4.5 4.5 0 000-9zM7 3h2l1.5 5M13 3h-2L9.5 8',
    ADMINISTRATIVE_SOCIAL: 'M4 5h12v11H4zM4 8.5h12M7.5 3v3M12.5 3v3',
    CUSTOM: 'M10 3l2.1 4.3 4.7.7-3.4 3.3.8 4.7L10 13.8 5.8 16l.8-4.7L3.2 8l4.7-.7z',
    history: 'M4 10a6 6 0 106-6 6 6 0 00-4.5 2M4 3.5V6.5h3M10 7v3.2l2 1.3',
    awards: 'M10 2.5l2 4 4.5.6-3.2 3.1.8 4.4L10 12.5l-4.1 2.1.8-4.4L3.5 7.1 8 6.5z',
    archive: 'M3.5 4.5h13v3h-13zM4.5 7.5V16h11V7.5M8 10.5h4',
    search: 'M8.5 3.5a5 5 0 100 10 5 5 0 000-10zM12.2 12.2L16.5 16.5',
    list: 'M7 5h10M7 10h10M7 15h10M3.5 5h.01M3.5 10h.01M3.5 15h.01',
    grid: 'M4 4h5v5H4zM11 4h5v5h-5zM4 11h5v5H4zM11 11h5v5h-5z',
    plus: 'M10 4v12M4 10h12', cal: 'M4 5h12v11H4zM4 8.5h12M7.5 3v3M12.5 3v3', next: 'M5 10h10M11 6l4 4-4 4',
    events: 'M4 5h12v11H4zM4 8.5h12M7.5 3v3M12.5 3v3M7 12h2v2H7z',
  };
  function ic(k) { return '<svg class="ev-ic" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="' + IC[k] + '"/></svg>'; }

  // ── the shell ──────────────────────────────────────────────────────────────
  // All events, Familista's own (global and targeted), the club's own, then by time.
  var TABS = [['all', 'All'], ['global', 'Global events'], ['club', 'Club events'], ['live', 'Live now'], ['upcoming', 'Upcoming'], ['completed', 'Completed']];
  function railBtn(key, label, icon, on) {
    return '<li><button type="button" class="ev-rail-i" data-ev-rail="' + key + '" aria-pressed="' + (on ? 'true' : 'false') + '">' + ic(icon) + '<span>' + label + '</span></button></li>';
  }
  function shell() {
    var cats = K().CATEGORIES;
    var rail = '<nav class="ev-rail lg-panel" aria-label="Event types"><ul>' + railBtn('all', 'All events', 'all', true)
      + cats.map(function (c) { return railBtn('cat:' + c[0], c[1], c[0], false); }).join('') + '</ul>'
      + '<div class="ev-rail-h">Your club</div><ul>'
      + railBtn('history', 'Our entries', 'history', false) + railBtn('awards', 'Certificates & rewards', 'awards', false) + railBtn('archive', 'Event archive', 'archive', false)
      + '</ul></nav>';
    var bar = '<header class="ev-bar">'
      + '<div class="ev-title"><span class="ev-title-ic">' + ic('events') + '</span><div><h1 data-i18n="navigation.events" data-no-i18n>' + esc(moduleName()) + '</h1><p class="ev-sub">Tournaments, challenges and opportunities for your club</p></div></div>'
      + '<label class="ev-search">' + ic('search') + '<input type="search" data-ev-q placeholder="Search events" aria-label="Search events" autocomplete="off" maxlength="80"></label>'
      + '<div class="ev-views" role="group" aria-label="Layout">'
      + '<button type="button" class="ev-view" data-ev-view="list" aria-pressed="true" aria-label="List" title="List">' + ic('list') + '</button>'
      + '<button type="button" class="ev-view" data-ev-view="grid" aria-pressed="false" aria-label="Grid" title="Grid">' + ic('grid') + '</button></div>'
      + '<button type="button" class="lg-act lg-act--primary ev-new" data-ev-new hidden>' + ic('plus') + '<span>New event</span></button>'
      + '</header>';
    var chips = '<div class="ev-chips"><div class="ev-chips-l" role="tablist" aria-label="Show">' + TABS.map(function (t, i) {
      return '<button type="button" role="tab" class="ev-chip" data-ev-tab="' + t[0] + '" aria-selected="' + (i === 0) + '" tabindex="' + (i === 0 ? 0 : -1) + '">'
        + (t[0] === 'live' ? '<i class="ev-live-dot" aria-hidden="true"></i>' : '') + '<span>' + t[1] + '</span> <b data-ev-count="' + t[0] + '" data-no-i18n></b></button>';
    }).join('') + '</div><span class="ev-chips-meta" data-ev-slot="meta" aria-live="polite"></span></div>';
    var side = '<aside class="ev-side" aria-label="Calendar and upcoming events">'
      + '<section class="lg-panel ev-cal"><div class="ev-cal-h"><button type="button" class="ev-ib" data-ev-month="-1" aria-label="Previous month">' + arrow('←') + '</button>'
      + '<h2 data-ev-slot="month" data-no-i18n></h2><button type="button" class="ev-ib" data-ev-month="1" aria-label="Next month">' + arrow('→') + '</button></div>'
      + '<div data-ev-slot="cal"></div></section>'
      + '<section class="lg-panel ev-up"><div class="lg-panel-h"><h2><i class="lg-rule" aria-hidden="true"></i><span data-ev-slot="side-t">Upcoming events</span></h2>'
      + '<button type="button" class="ev-link" data-ev-slot="side-clear" data-ev-day-clear hidden>Show upcoming</button></div>'
      + '<div class="ev-up-b" data-ev-slot="side" data-ev-scroll tabindex="0" aria-label="Events list"></div></section>'
      + '</aside>';
    return '<div class="ev" data-ev-root>' + bar + chips
      + '<div class="ev-body">' + rail
      + '<main class="ev-main" aria-label="' + esc(moduleName()) + '" data-i18n-aria="navigation.events"><div class="ev-list" data-ev-slot="list" data-ev-scroll tabindex="-1"></div></main>'
      + side + '</div></div>';
  }

  // ── painting ───────────────────────────────────────────────────────────────
  function paintList() {
    var host = $('[data-ev-slot="list"]'); if (!host) return;
    var grid = EV.view === 'grid';
    host.classList.toggle('is-grid', grid);
    if (EV.mode === 'history') return paintHistory(host);
    if (EV.mode === 'awards') return paintAwards(host);
    if (EV.err) { host.innerHTML = K().empty('Events could not be loaded', esc(EV.err)) + '<div class="ev-more"><button type="button" class="lg-act" data-ev-retry>Try again</button></div>'; return; }
    if (!EV.rows) { var s = ''; for (var i = 0; i < (grid ? 6 : 3); i++) s += K().skeleton(grid); host.innerHTML = s; return; }
    if (!EV.rows.length) {
      var why = EV.q ? 'No event matches this search.' : EV.tab === 'live' ? 'No event is running right now.' : EV.tab === 'completed' ? 'No event has finished yet.'
        : EV.tab === 'club' ? (canOrganise() ? 'Your club has no events yet.' : 'Your club has not published an event yet.')
        : EV.tab === 'global' ? 'Familista has not published an event for your club yet.'
        : EV.tab === 'archive' ? 'Nothing has been archived.' : 'No event is open to your club yet.';
      host.innerHTML = K().empty(why, canOrganise() && EV.tab === 'club' ? 'Create one with New event. It stays a draft, seen only by the club\'s organisers, until you publish it.'
        : EV.tab === 'global' ? 'Events Familista publishes for every club, or for yours, appear here.'
        : 'Events published by Familista or your club appear here.');
      return;
    }
    var can = canEnter();
    host.innerHTML = EV.rows.map(function (e) { return K().card(e, { grid: grid, canEnter: can }); }).join('')
      + (EV.rows.length < EV.total ? '<div class="ev-more"><button type="button" class="lg-act" data-ev-more' + (EV.more ? ' disabled' : '') + '>Show more</button></div>' : '');
  }
  function paintCounts() {
    var c = EV.counts || {};
    TABS.forEach(function (t) { var b = $('[data-ev-count="' + t[0] + '"]'); if (b) b.textContent = c[t[0]] != null ? K().num(c[t[0]]) : ''; });
    var meta = $('[data-ev-slot="meta"]');
    if (meta) meta.textContent = EV.rows && EV.mode === 'catalogue' ? (EV.total === 1 ? '1 event' : EV.total + ' events') : '';
  }
  function paintHistory(host) {
    var d = EV.side && EV.side.kind === 'history' ? EV.side.data : null;
    if (EV.sideErr) { host.innerHTML = K().empty('Your club\'s entries could not be loaded', esc(EV.sideErr)); return; }
    if (!d) { host.innerHTML = K().skeleton(false); return; }
    if (!d.rows.length) { host.innerHTML = K().empty('Your club has not entered an event yet', 'Entries appear here with their results and certificates.'); return; }
    host.innerHTML = '<section class="lg-panel"><div class="lg-panel-h"><h2><i class="lg-rule" aria-hidden="true"></i><span>Our entries</span></h2></div>'
      + '<table class="ev-table"><thead><tr><th scope="col">Event name</th><th scope="col">Entry</th><th scope="col">Dates</th><th scope="col">State</th><th scope="col" class="ev-num">Result</th><th scope="col" class="ev-num">Certificates</th></tr></thead><tbody>'
      + d.rows.map(function (r) {
        return '<tr><td><button type="button" class="ev-link" data-ev-open="' + esc(r.event.id) + '" data-user-content dir="auto">' + esc(r.event.title) + '</button></td>'
          + '<td>' + (r.participantType === 'CLUB' ? 'The whole club' : '<span data-user-content dir="auto">' + esc(r.name || '—') + '</span>') + '</td>'
          + '<td>' + K().range(r.event.startsAt, r.event.endsAt) + '</td><td>' + K().entryChip(r.status) + '</td>'
          + '<td class="ev-num" data-no-i18n>' + esc(r.result && r.result.rank != null ? '#' + r.result.rank : '—') + '</td><td class="ev-num" data-no-i18n>' + esc(K().num(r.awards)) + '</td></tr>';
      }).join('') + '</tbody></table></section>';
  }
  function paintAwards(host) {
    var d = EV.side && EV.side.kind === 'awards' ? EV.side.data : null;
    if (EV.sideErr) { host.innerHTML = K().empty('Certificates could not be loaded', esc(EV.sideErr)); return; }
    if (!d) { host.innerHTML = K().skeleton(false); return; }
    if (!d.rows.length) { host.innerHTML = K().empty('No certificates or rewards yet', 'They appear here when an organiser issues them to your club\'s entries.'); return; }
    host.innerHTML = '<div class="ev-awards">' + d.rows.map(function (w) {
      return '<article class="ev-award ev-acc--' + esc(w.event.accent || 'amber') + '"><span class="ev-award-ic">' + K().artwork(w.kind === 'CERTIFICATE' ? 'award' : 'offer', w.event.accent, 'sm') + '</span>'
        + '<div><span class="lg-chip">' + (w.kind === 'CERTIFICATE' ? 'Certificate' : 'Reward') + '</span><h3 data-user-content dir="auto">' + esc(w.title) + '</h3>'
        + '<p><span data-user-content dir="auto">' + esc(w.recipient || '—') + '</span> · <button type="button" class="ev-link" data-ev-open="' + esc(w.event.id) + '" data-user-content dir="auto">' + esc(w.event.title) + '</button></p>'
        + '<p class="ev-award-m">' + K().time(w.issuedAt, K().day(w.issuedAt)) + ' · <code data-no-i18n>' + esc(w.serial) + '</code></p></div></article>';
    }).join('') + '</div>';
  }

  // ── the calendar ───────────────────────────────────────────────────────────
  function monthStart(d) { return new Date(d.getFullYear(), d.getMonth(), 1); }
  function gridStart(m) { var first = monthStart(m); var dow = (first.getDay() + 6) % 7; return new Date(first.getFullYear(), first.getMonth(), 1 - dow); }
  function key(d) { return d.getFullYear() + '-' + (d.getMonth() + 1) + '-' + d.getDate(); }
  function paintCal() {
    var m = EV.month, host = $('[data-ev-slot="cal"]'), title = $('[data-ev-slot="month"]'); if (!host || !m) return;
    try { title.textContent = new Intl.DateTimeFormat(lang(), { month: 'long', year: 'numeric' }).format(m); } catch (e) { title.textContent = m.getFullYear() + '-' + (m.getMonth() + 1); }
    var start = gridStart(m), today = key(new Date(K().now()));
    var byDay = {};
    (EV.cal || []).forEach(function (e) {
      var a = new Date(e.startsAt), b = new Date(e.endsAt);
      for (var d = new Date(a.getFullYear(), a.getMonth(), a.getDate()); d <= b && d < new Date(start.getTime() + 42 * 86400000); d.setDate(d.getDate() + 1)) {
        (byDay[key(d)] = byDay[key(d)] || []).push(e);
      }
    });
    var heads = '';
    for (var w = 0; w < 7; w++) { var dd = new Date(2024, 0, 1 + w); var nm; try { nm = new Intl.DateTimeFormat(lang(), { weekday: 'narrow' }).format(dd); } catch (e) { nm = 'MTWTFSS'[w]; } heads += '<span class="ev-cal-wd" aria-hidden="true">' + esc(nm) + '</span>'; }
    var cells = '';
    for (var i = 0; i < 42; i++) {
      var d2 = new Date(start.getFullYear(), start.getMonth(), start.getDate() + i);
      var k = key(d2), list = byDay[k] || [];
      var cls = 'ev-cal-d' + (d2.getMonth() !== m.getMonth() ? ' is-out' : '') + (k === today ? ' is-today' : '') + (EV.day === k ? ' is-sel' : '') + (list.length ? ' has-ev' : '');
      var label; try { label = new Intl.DateTimeFormat(lang(), { day: 'numeric', month: 'long' }).format(d2); } catch (e) { label = k; }
      var dots = list.slice(0, 3).map(function (e) { return '<i class="ev-dot ev-acc--' + esc(e.accent || 'amber') + '"></i>'; }).join('');
      cells += '<button type="button" class="' + cls + '" data-ev-day="' + k + '" aria-pressed="' + (EV.day === k) + '" aria-label="' + esc(label) + (list.length ? ' · ' + list.length : '') + '" data-no-i18n>'
        + '<span>' + d2.getDate() + '</span><span class="ev-dots">' + dots + '</span></button>';
    }
    host.innerHTML = '<div class="ev-cal-g">' + heads + cells + '</div>' + (EV.calErr ? '<p class="ev-note">' + esc(EV.calErr) + '</p>' : '');
  }
  function paintSide() {
    var host = $('[data-ev-slot="side"]'), t = $('[data-ev-slot="side-t"]'), clear = $('[data-ev-slot="side-clear"]'); if (!host) return;
    if (EV.day) {
      var list = (EV.cal || []).filter(function (e) { var p = EV.day.split('-'); var d = new Date(+p[0], +p[1] - 1, +p[2]); var e0 = new Date(e.startsAt), e1 = new Date(e.endsAt); return e0 < new Date(d.getTime() + 86400000) && e1 > d; });
      t.textContent = 'Events on this day'; clear.hidden = false;
      host.innerHTML = list.length ? '<ul class="ev-up-l">' + list.map(upRow).join('') + '</ul>' : '<p class="ev-na">No event on this day.</p>';
      return;
    }
    t.textContent = 'Upcoming events'; clear.hidden = true;
    if (EV.upErr) { host.innerHTML = '<p class="ev-na">' + esc(EV.upErr) + '</p>'; return; }
    if (!EV.up) { host.innerHTML = '<span class="ev-skel"></span><span class="ev-skel ev-skel--s"></span><span class="ev-skel"></span>'; return; }
    host.innerHTML = EV.up.length ? '<ul class="ev-up-l">' + EV.up.map(upRow).join('') + '</ul>' : '<p class="ev-na">Nothing is scheduled yet.</p>';
  }
  function upRow(e) {
    return '<li><button type="button" class="ev-up-i ev-acc--' + esc(e.accent || 'amber') + '" data-ev-open="' + esc(e.id) + '">'
      + '<span class="ev-up-ic">' + K().artwork(e.artwork || K().ART_OF[e.category], e.accent, 'sm') + '</span>'
      + '<span class="ev-up-t"><b data-user-content dir="auto">' + esc(e.title) + '</b><i>' + K().range(e.startsAt, e.endsAt) + '</i></span>'
      + '</button></li>';
  }

  // ── loading ────────────────────────────────────────────────────────────────
  function loadList(append) {
    var my = ++EV.seq;
    if (!append) { EV.rows = null; EV.err = null; EV.page = 1; paintList(); paintCounts(); }
    else { EV.more = true; paintList(); }
    var q = { tab: EV.tab, category: EV.category, q: EV.q || null, page: EV.page, pageSize: 12 };
    K().get('', q, true).then(function (d) {
      if (my !== EV.seq) return;
      EV.rows = append ? (EV.rows || []).concat(d.rows) : d.rows; EV.total = d.total; EV.more = false;
      if (d.counts) EV.counts = d.counts;
      paintList(); paintCounts();
    }, function (e) { if (my !== EV.seq) return; EV.more = false; EV.err = K().errText(e); if (append) EV.page -= 1; paintList(); paintCounts(); });
  }
  function loadCal() {
    var m = EV.month, from = gridStart(m), to = new Date(from.getFullYear(), from.getMonth(), from.getDate() + 42);
    var tag = key(m); EV.calTag = tag;
    K().get('/calendar', { from: from.toISOString(), to: to.toISOString() }, true).then(function (d) { if (EV.calTag !== tag) return; EV.cal = d.events; EV.calErr = null; paintCal(); if (EV.day) paintSide(); },
      function (e) { if (EV.calTag !== tag) return; EV.cal = []; EV.calErr = K().errText(e); paintCal(); });
  }
  function loadUp() { K().get('/upcoming', { limit: 6 }, true).then(function (d) { EV.up = d.rows; EV.upErr = null; paintSide(); }, function (e) { EV.upErr = K().errText(e); paintSide(); }); }
  function loadMine(kind) {
    EV.side = null; EV.sideErr = null; paintList();
    K().get('/' + kind, { pageSize: 50 }, true).then(function (d) { if (EV.mode !== kind) return; EV.side = { kind: kind, data: d }; paintList(); }, function (e) { if (EV.mode !== kind) return; EV.sideErr = K().errText(e); paintList(); });
  }
  function reloadAll() { if (EV.mode === 'catalogue') loadList(false); else loadMine(EV.mode); loadCal(); loadUp(); }

  // ── the floating event panel ───────────────────────────────────────────────
  function floatEl() { return EV.float && EV.float.querySelector('[data-ev-detail]'); }
  function openEvent(id, tab, opener) {
    if (!EV.detail) {
      // A new event is a draft of the club's: show it where its organiser will look for it, under Club events.
      EV.detail = K().Detail({ el: floatEl, onChanged: function () {
        if (EV.creating && canOrganise()) { EV.creating = false; setTab('club'); loadCal(); loadUp(); } else reloadAll();
      }, onClose: closeEvent });
    }
    if (!EV.float) {
      var bg = doc.createElement('div');
      bg.className = 'lg-float-bg ev-float-bg';
      bg.setAttribute('data-ev-float', '');
      bg.innerHTML = '<div class="lg-float lg-float--lg ev-float" role="dialog" aria-modal="true" aria-labelledby="ev-float-t">'
        + '<header class="lg-float-h"><div class="lg-float-id"><span class="lg-float-t" id="ev-float-t">Event details</span></div>'
        + '<button class="lg-float-x" type="button" data-ev-close aria-label="Close">✕</button></header>'
        + '<div class="lg-float-b ev-float-b" data-ev-detail></div></div>';
      doc.body.appendChild(bg);
      EV.float = bg;
      EV.detail.bind(bg);
      bg.addEventListener('click', function (e) { if (e.target === bg || (e.target.closest && e.target.closest('[data-ev-close]'))) closeEvent(); });
      bg.addEventListener('keydown', trap);
    }
    EV.opener = opener || doc.activeElement;
    EV.creating = !id;
    if (id) EV.detail.load(id, tab);
    else EV.detail.openForm('CLUB', null);
    var x = EV.float.querySelector('[data-ev-close]'); if (x) x.focus();
  }
  function closeEvent() {
    if (!EV.float) return;
    EV.float.remove(); EV.float = null; EV.detail = null;
    try { if (EV.opener && EV.opener.isConnected) EV.opener.focus(); } catch (e) { /* nothing to return to */ }
    EV.opener = null;
  }
  function trap(e) {
    if (e.key === 'Escape') { e.preventDefault(); closeEvent(); return; }
    if (e.key !== 'Tab' || !EV.float) return;
    var f = Array.prototype.filter.call(EV.float.querySelectorAll('button,[href],input,select,textarea,[tabindex]:not([tabindex="-1"])'), function (n) { return !n.disabled && n.offsetParent !== null; });
    if (!f.length) return;
    var first = f[0], last = f[f.length - 1];
    if (e.shiftKey && doc.activeElement === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && doc.activeElement === last) { e.preventDefault(); first.focus(); }
  }

  // ── events ─────────────────────────────────────────────────────────────────
  function setRail(keyName) {
    Array.prototype.forEach.call(EV.root.querySelectorAll('[data-ev-rail]'), function (b) { b.setAttribute('aria-pressed', b.getAttribute('data-ev-rail') === keyName ? 'true' : 'false'); });
  }
  function setTab(t, focus) {
    EV.tab = t; EV.mode = 'catalogue';
    Array.prototype.forEach.call(EV.root.querySelectorAll('[data-ev-tab]'), function (b) { var on = b.getAttribute('data-ev-tab') === t; b.setAttribute('aria-selected', on ? 'true' : 'false'); b.tabIndex = on ? 0 : -1; if (on && focus) b.focus(); });
    loadList(false);
  }
  function onClick(e) {
    var t = e.target.closest ? e.target.closest('button') : null;
    if (!t || !EV.root.contains(t)) {
      // A click on a card's body opens it; the title is the keyboard's way in.
      var c = e.target.closest && e.target.closest('[data-ev-card]');
      if (c && !(e.target.closest('a,button,input,select,textarea'))) openEvent(c.getAttribute('data-ev-card'), null, c.querySelector('.ev-card-open'));
      return;
    }
    if (t.hasAttribute('data-ev-open')) return openEvent(t.getAttribute('data-ev-open'), t.getAttribute('data-ev-tab'), t);
    if (t.hasAttribute('data-ev-tab')) return setTab(t.getAttribute('data-ev-tab'));
    if (t.hasAttribute('data-ev-rail')) {
      var k = t.getAttribute('data-ev-rail'); setRail(k);
      if (k === 'history' || k === 'awards') { EV.mode = k; paintCounts(); return loadMine(k); }
      if (k === 'archive') { EV.category = null; return setTab('archive'); }
      EV.category = k.indexOf('cat:') === 0 ? k.slice(4) : null;
      if (EV.tab === 'archive') EV.tab = 'all';
      return setTab(EV.tab);
    }
    if (t.hasAttribute('data-ev-view')) {
      EV.view = t.getAttribute('data-ev-view'); prefs({ view: EV.view });
      Array.prototype.forEach.call(EV.root.querySelectorAll('[data-ev-view]'), function (b) { b.setAttribute('aria-pressed', b === t ? 'true' : 'false'); });
      return paintList();
    }
    if (t.hasAttribute('data-ev-more')) { EV.page += 1; return loadList(true); }
    if (t.hasAttribute('data-ev-retry')) return reloadAll();
    if (t.hasAttribute('data-ev-new')) { openEvent(null, null, t); return; }  // an empty form in the same panel
    if (t.hasAttribute('data-ev-month')) { var s = +t.getAttribute('data-ev-month'); EV.month = new Date(EV.month.getFullYear(), EV.month.getMonth() + s, 1); EV.day = null; paintSide(); paintCal(); return loadCal(); }
    if (t.hasAttribute('data-ev-day')) { var d = t.getAttribute('data-ev-day'); EV.day = EV.day === d ? null : d; paintCal(); paintSide(); return; }
    if (t.hasAttribute('data-ev-day-clear')) { EV.day = null; paintCal(); paintSide(); }
  }
  function onInput(e) {
    if (!e.target.matches || !e.target.matches('[data-ev-q]')) return;
    clearTimeout(EV.qTimer); var v = e.target.value.trim();
    EV.qTimer = setTimeout(function () { if (v === EV.q) return; EV.q = v; if (EV.mode !== 'catalogue') { EV.mode = 'catalogue'; setRail(EV.category ? 'cat:' + EV.category : 'all'); } loadList(false); }, 280);
  }
  function onKey(e) {
    var t = e.target;
    if (t.classList && t.classList.contains('ev-chip') && /^(ArrowLeft|ArrowRight|Home|End)$/.test(e.key)) {
      var all = Array.prototype.slice.call(EV.root.querySelectorAll('.ev-chip')); var i = all.indexOf(t);
      var rtl = doc.documentElement.getAttribute('dir') === 'rtl'; var step = (e.key === 'ArrowRight') !== rtl ? 1 : -1;
      var j = e.key === 'Home' ? 0 : e.key === 'End' ? all.length - 1 : (i + step + all.length) % all.length;
      e.preventDefault(); setTab(all[j].getAttribute('data-ev-tab'), true);
    }
  }

  // ── lifecycle ──────────────────────────────────────────────────────────────
  function mount(host) {
    host = host || doc.getElementById('ev-root'); if (!host || !K()) return;
    if (EV.root !== host) { EV.root = host; EV.bound = false; host.innerHTML = shell(); }
    if (!EV.bound) {
      EV.bound = true;
      host.addEventListener('click', onClick); host.addEventListener('input', onInput); host.addEventListener('keydown', onKey);
    }
    var nb = host.querySelector('[data-ev-new]'); if (nb) nb.hidden = !canOrganise();
    if (!EV.month) EV.month = monthStart(new Date());
    paintCal(); paintSide();
    // The reader's own choice of layout, else the one the platform's design opens on. The design is read before the
    // first paint of the list, so the list never redraws itself from one layout into the other under the reader.
    var p = prefs(), seq = EV.seq;
    var start = function (view) {
      if (seq !== EV.seq || EV.root !== host) return;
      EV.view = view;
      Array.prototype.forEach.call(host.querySelectorAll('[data-ev-view]'), function (b) { b.setAttribute('aria-pressed', b.getAttribute('data-ev-view') === EV.view ? 'true' : 'false'); });
      reloadAll();
    };
    if (p.view === 'grid' || p.view === 'list') start(p.view);
    else K().design().then(function (d) { start(d && d.defaultLayout === 'grid' ? 'grid' : 'list'); });
    clearInterval(EV.timer);
    EV.timer = setInterval(function () {
      if (doc.hidden || !EV.root) return;
      var m = {}; (EV.rows || []).forEach(function (r) { m[r.id] = r; });
      K().tick($('[data-ev-slot="list"]'), m);
      if (EV.detail) EV.detail.tick();
    }, 1000);
  }
  function teardown() {
    clearInterval(EV.timer); EV.timer = 0; clearTimeout(EV.qTimer);
    closeEvent();
    EV.seq++;
  }

  root.FamEvents = Object.freeze({
    html: function () { return '<div id="ev-root" class="ev-host"></div>'; },
    mount: mount, teardown: teardown,
    state: function () { return { tab: EV.tab, category: EV.category, mode: EV.mode, view: EV.view, rows: EV.rows ? EV.rows.length : null, total: EV.total, open: !!EV.float }; },
  });
})(typeof window !== 'undefined' ? window : globalThis);
