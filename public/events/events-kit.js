/* ════════════════════════════════════════════════════════════════════════════
   Familista — Events Center kit

   What the club's Events page (public/events/events.js) and the Owner's Events Control Center
   (public/events/events-control.js) share: the API, the server-corrected clock, the cinematic banner artwork,
   the event card, the countdown, the event detail (overview, entries, standings, organising) and the event form.

   Rules it keeps:
   · Everything shown comes from /api/v1/events. A value the event does not have is "—", never a guess.
   · Names of clubs, teams, players and events are data: data-user-content dir="auto", never translated.
   · English in the markup; the club page is translated by the catalogue (public/i18n/dom.js), SYSTEM by its own
     (ctx.T for text JavaScript speaks, ctx.translate for a region painted after SYSTEM's paint).
   · No inline style (CSP). Widths are SVG attributes; colours are classes (ev-acc--<accent>).
   · Questions are window.famDialog; nothing here calls alert, confirm or prompt.
   ════════════════════════════════════════════════════════════════════════════ */
(function (root) {
  'use strict';
  var doc = root.document;

  // ── small helpers ──────────────────────────────────────────────────────────
  function esc(v) { return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function lang() { return doc.documentElement.getAttribute('lang') || 'en-GB'; }
  function num(v) { if (v == null || !isFinite(v)) return null; try { return new Intl.NumberFormat(lang()).format(v); } catch (e) { return String(v); } }
  function dash(v) { return v == null || v === '' ? '<span class="ev-na">—</span>' : v; }
  function pad(n) { return (n < 10 ? '0' : '') + n; }
  var ACCENTS = ['amber', 'violet', 'green', 'blue', 'rose', 'teal', 'orange', 'slate'];
  function acc(a) { return ACCENTS.indexOf(a) >= 0 ? a : 'amber'; }

  // ── the API, and the clock it answers with ─────────────────────────────────
  // serverNow on every answer keeps a countdown right on a device whose clock is wrong.
  var skew = 0;
  function api() { return root.FamilistaAPI; }
  function unwrap(r) {
    var d = r && r.data !== undefined && r.success !== undefined ? r.data : r;
    if (d && d.serverNow) { var t = Date.parse(d.serverNow); if (isFinite(t)) skew = t - Date.now(); }
    if (d && d.event && d.event.serverNow) { var u = Date.parse(d.event.serverNow); if (isFinite(u)) skew = u - Date.now(); }
    return d;
  }
  function qs(q) {
    var out = [];
    for (var k in q) if (q[k] != null && q[k] !== '') out.push(encodeURIComponent(k) + '=' + encodeURIComponent(q[k]));
    return out.length ? '?' + out.join('&') : '';
  }
  function get(path, q, fresh) { return api().get('/events' + path + qs(q || {}), fresh ? { fresh: true } : undefined).then(unwrap); }
  function send(method, path, body) { return api()[method]('/events' + path, body || {}).then(unwrap); }
  function now() { return Date.now() + skew; }
  function errText(e) {
    var b = e && e.body;
    return (b && (b.message || (b.error && b.error.message))) || (e && (e.userMessage || e.message)) || 'Something went wrong';
  }

  // ── the platform's event design (Design System Control → Events design) ──────
  // Read once and kept briefly: the layout a club's page opens on and, per kind of event, the banner its events wear
  // when their organiser chose none. The server has already resolved every event's own look; this is for the places
  // that draw a look before an event exists — the form's preview — and for the page's opening layout.
  var designMemo = null;
  function design(fresh) {
    if (!fresh && designMemo && Date.now() - designMemo.at < 60000) return designMemo.p;
    var p = get('/design', null, true).then(null, function () { return null; });
    designMemo = { at: Date.now(), p: p };
    return p;
  }
  function designLook(d, category) {
    var c = d && d.categories ? d.categories.filter(function (x) { return x.category === category; })[0] : null;
    // Without the design (it could not be read) the form still previews something honest: the kind's own emblem.
    return c ? { accent: c.accent, artwork: c.artwork } : { accent: 'amber', artwork: ART_OF[category] || 'custom' };
  }
  function forgetDesign() { designMemo = null; }

  // ── words ──────────────────────────────────────────────────────────────────
  var CATEGORIES = [
    ['TOURNAMENT', 'Tournaments', 'Tournament'],
    ['TRAINING_CHALLENGE', 'Training challenges', 'Training challenge'],
    ['TALENT_DISCOVERY', 'Talent discovery', 'Talent discovery'],
    ['AI_TACTICAL_CHALLENGE', 'AI tactical challenges', 'AI tactical challenge'],
    ['FRIENDLY_MATCH', 'Friendly matches', 'Friendly match'],
    ['TRAINING_CAMP', 'Training camps', 'Training camp'],
    ['COMMERCIAL_OFFER', 'Offers & sponsorships', 'Offer'],
    ['REWARDS_CERTIFICATES', 'Rewards & certificates', 'Rewards'],
    ['ADMINISTRATIVE_SOCIAL', 'Club & social events', 'Club event'],
    ['CUSTOM', 'Custom events', 'Custom event'],
  ];
  var ART_OF = { TOURNAMENT: 'trophy', TRAINING_CHALLENGE: 'sprint', TALENT_DISCOVERY: 'scout', AI_TACTICAL_CHALLENGE: 'ai', FRIENDLY_MATCH: 'friendly', TRAINING_CAMP: 'camp', COMMERCIAL_OFFER: 'offer', REWARDS_CERTIFICATES: 'award', ADMINISTRATIVE_SOCIAL: 'social', CUSTOM: 'custom' };
  // The names the Banner choices are offered under (form, Design System Control).
  var ACCENT_NAMES = { amber: 'Amber', violet: 'Violet', green: 'Green', blue: 'Blue', rose: 'Rose', teal: 'Teal', orange: 'Orange', slate: 'Slate' };
  var ARTWORKS = ['trophy', 'sprint', 'scout', 'ai', 'friendly', 'camp', 'offer', 'award', 'social', 'custom'];
  var ARTWORK_NAMES = { trophy: 'Trophy', sprint: 'Sprint', scout: 'Scouting', ai: 'AI analysis', friendly: 'Handshake', camp: 'Camp', offer: 'Offer', award: 'Medal', social: 'Community', custom: 'Star' };
  function catName(c, plural) { for (var i = 0; i < CATEGORIES.length; i++) if (CATEGORIES[i][0] === c) return CATEGORIES[i][plural ? 1 : 2]; return 'Event'; }
  // A state gets a colour only when it is an availability (open, live) or an outcome (cancelled): CLAUDE.md.
  var STATUS = {
    DRAFT: ['Draft', 'warn'], SCHEDULED: ['Upcoming', 'up'], REGISTRATION_OPEN: ['Registration open', 'live'],
    ACTIVE: ['Live now', 'live'], COMPLETED: ['Completed', 'done'], CANCELLED: ['Cancelled', 'cancel'], ARCHIVED: ['Archived', 'up'],
  };
  function statusChip(s) { var x = STATUS[s] || STATUS.SCHEDULED; return '<span class="lg-chip lg-chip--' + x[1] + ' ev-status">' + x[0] + '</span>'; }
  var UNIT = { INDIVIDUAL: ['player', 'players'], TEAM: ['team', 'teams'], CLUB: ['club', 'clubs'] };
  function unit(p, n) { var u = UNIT[p] || UNIT.TEAM; return n === 1 ? u[0] : u[1]; }
  var ENTRY = { REGISTERED: ['Registered', 'live'], WAITLISTED: ['Waiting list', 'warn'], WITHDRAWN: ['Withdrawn', 'up'], REJECTED: ['Declined', 'cancel'] };
  function entryChip(s) { var x = ENTRY[s] || ENTRY.REGISTERED; return '<span class="lg-chip lg-chip--' + x[1] + '">' + x[0] + '</span>'; }

  // ── dates ──────────────────────────────────────────────────────────────────
  function fmt(iso, o) { if (!iso) return null; try { return new Intl.DateTimeFormat(lang(), o).format(new Date(iso)); } catch (e) { return new Date(iso).toDateString(); } }
  function day(iso) { return fmt(iso, { day: 'numeric', month: 'short' }); }
  function dayTime(iso) { return fmt(iso, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }); }
  function time(iso, text) { return iso ? '<time datetime="' + esc(iso) + '" data-no-i18n>' + esc(text) + '</time>' : '<span class="ev-na">—</span>'; }
  function range(a, b) {
    if (!a) return '<span class="ev-na">—</span>';
    var same = b && new Date(a).toDateString() === new Date(b).toDateString();
    return time(a, same ? dayTime(a) : day(a)) + (b && !same ? ' – ' + time(b, day(b)) : '');
  }

  // ── the countdown ──────────────────────────────────────────────────────────
  // One phrase, whole, so a language with several plural forms translates it as one (the catalogue's |plural).
  function countdown(ev, at) {
    var t = at == null ? now() : at;
    var s = ev.status;
    if (s === 'CANCELLED') return { text: 'Cancelled', tone: 'off' };
    if (s === 'COMPLETED' || s === 'ARCHIVED') return { text: 'Finished', tone: 'off' };
    if (s === 'DRAFT') return { text: 'Not published', tone: 'off' };
    var target, which;
    if (s === 'ACTIVE') { target = Date.parse(ev.endsAt); which = 'Ends in'; }
    else { target = Date.parse(ev.startsAt); which = 'Starts in'; }
    var left = target - t;
    if (!isFinite(left)) return { text: '—', tone: 'off' };
    if (left <= 0) return { text: s === 'ACTIVE' ? 'Finished' : 'Starting now', tone: 'live' };
    var days = Math.floor(left / 86400000);
    if (days >= 1) return { text: which + ' ' + days + (days === 1 ? ' day' : ' days'), tone: s === 'ACTIVE' ? 'live' : 'up' };
    var h = Math.floor(left / 3600000), m = Math.floor(left / 60000) % 60, sec = Math.floor(left / 1000) % 60;
    return { label: which, clock: pad(h) + ':' + pad(m) + ':' + pad(sec), tone: s === 'ACTIVE' ? 'live' : 'soon' };
  }
  function countdownHtml(ev) {
    var c = countdown(ev);
    return '<span class="ev-cd ev-cd--' + c.tone + '" data-ev-cd="' + esc(ev.id) + '">' + countdownInner(c) + '</span>';
  }
  function countdownInner(c) {
    var icon = '<svg class="ev-cd-ic" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" aria-hidden="true" focusable="false"><circle cx="10" cy="11" r="6.5"/><path d="M10 7.5V11l2.2 1.6M8 2.5h4"/></svg>';
    if (c.clock) return icon + '<span class="ev-cd-l">' + c.label + '</span> <b class="ev-cd-v" data-no-i18n>' + c.clock + '</b>';
    return icon + '<span class="ev-cd-l">' + c.text + '</span>';
  }
  function closesHtml(ev) {
    if (!ev.registrationOpen || !ev.registrationClosesAt) return '';
    var left = Date.parse(ev.registrationClosesAt) - now();
    if (!(left > 0) || left > 14 * 86400000) return '';
    var d = Math.floor(left / 86400000);
    var text = d >= 1 ? 'Registration closes in ' + d + (d === 1 ? ' day' : ' days') : 'Registration closes today';
    return '<span class="ev-closes">' + text + '</span>';
  }
  /** Repaint every countdown inside `el`, touching only the text that changed. */
  // `translate` (SYSTEM's catalogue) re-translates a countdown whose phrase changed; the club page's catalogue
  // watches the DOM itself and needs none.
  function tick(el, byId, translate) {
    if (!el) return;
    var nodes = el.querySelectorAll('[data-ev-cd]');
    for (var i = 0; i < nodes.length; i++) {
      var ev = byId[nodes[i].getAttribute('data-ev-cd')]; if (!ev) continue;
      var c = countdown(ev);
      var cls = 'ev-cd ev-cd--' + c.tone;
      if (nodes[i].className !== cls) nodes[i].className = cls;
      var v = nodes[i].querySelector('.ev-cd-v');
      if (c.clock && v) { if (v.textContent !== c.clock) v.textContent = c.clock; continue; }
      var key = c.clock ? 'clock' : c.text;
      if (nodes[i].getAttribute('data-ev-k') !== key) { nodes[i].setAttribute('data-ev-k', key); nodes[i].innerHTML = countdownInner(c); if (translate) translate(nodes[i]); }
    }
  }

  // ── artwork: a floodlit pitch and a three-dimensional emblem, drawn per category ──
  // One stroke family is not the point here: these are illustrations, lit from the top left, with a rim, a body,
  // a shadow and a specular highlight. Colour comes from the accent class (stop-color in CSS), so a banner can be
  // re-coloured in Design Studio without touching this file.
  var uid = 0;
  var EMBLEM = {
    trophy: function (g) {
      return '<ellipse cx="60" cy="100" rx="30" ry="5" class="ev-sh"/>'
        + '<path d="M40 30H28c-2 14 6 24 16 25M80 30h12c2 14-6 24-16 25" fill="none" stroke="url(#' + g + 'm)" stroke-width="6" stroke-linecap="round"/>'
        + '<path d="M36 22h48v18c0 20-11 33-24 33S36 60 36 40z" fill="url(#' + g + 'm)"/>'
        + '<path d="M36 22h48v6H36z" fill="url(#' + g + 'r)"/>'
        + '<path d="M54 72h12v10H54z" fill="url(#' + g + 'd)"/>'
        + '<path d="M40 82h40l5 14H35z" fill="url(#' + g + 'm)"/><path d="M40 82h40l1 4H39z" fill="url(#' + g + 'r)"/>'
        + '<path d="M60 34l3.2 6.6 7.2 1-5.2 5 1.3 7.2L60 50.4l-6.5 3.4 1.3-7.2-5.2-5 7.2-1z" class="ev-em-star"/>'
        + '<path d="M42 28c0 14 3 24 9 30" class="ev-spec"/>';
    },
    sprint: function (g) {
      return '<ellipse cx="62" cy="100" rx="30" ry="5" class="ev-sh"/>'
        + '<path d="M14 54h18M10 66h20M16 78h14" class="ev-speed"/>'
        + '<path d="M55 18h14v10H55z" fill="url(#' + g + 'd)"/><path d="M80 26l7 7-5 5-7-7z" fill="url(#' + g + 'd)"/>'
        + '<circle cx="62" cy="62" r="32" fill="url(#' + g + 'm)"/>'
        + '<circle cx="62" cy="62" r="24" class="ev-face"/>'
        + '<path d="M62 62V44M62 62l12 8" class="ev-hand"/><circle cx="62" cy="62" r="3.5" fill="url(#' + g + 'r)"/>'
        + '<path d="M40 44a28 28 0 0 1 18-12" class="ev-spec"/>';
    },
    scout: function (g) {
      return '<ellipse cx="62" cy="100" rx="30" ry="5" class="ev-sh"/>'
        + '<path d="M74 72l20 20" stroke="url(#' + g + 'd)" stroke-width="13" stroke-linecap="round"/>'
        + '<circle cx="54" cy="52" r="30" fill="url(#' + g + 'm)"/><circle cx="54" cy="52" r="22" class="ev-lens"/>'
        + '<circle cx="54" cy="45" r="6" class="ev-em-fig"/><path d="M42 66c1-9 6-13 12-13s11 4 12 13" class="ev-em-fig"/>'
        + '<path d="M36 40a22 22 0 0 1 14-10" class="ev-spec"/>';
    },
    ai: function (g) {
      var pins = '';
      for (var i = 0; i < 4; i++) { var p = 38 + i * 15; pins += '<path d="M' + p + ' 16v10M' + p + ' 94v10M16 ' + p + 'h10M94 ' + p + 'h10" class="ev-pin"/>'; }
      return '<ellipse cx="60" cy="104" rx="32" ry="5" class="ev-sh"/>' + pins
        + '<rect x="26" y="26" width="68" height="68" rx="14" fill="url(#' + g + 'm)"/><rect x="26" y="26" width="68" height="8" rx="4" fill="url(#' + g + 'r)"/>'
        + '<path d="M44 48l16 12 16-14M44 72l16-12 16 12" class="ev-net"/>'
        + '<circle cx="44" cy="48" r="5" class="ev-node"/><circle cx="76" cy="46" r="5" class="ev-node"/><circle cx="60" cy="60" r="6" class="ev-node"/>'
        + '<circle cx="44" cy="72" r="5" class="ev-node"/><circle cx="76" cy="72" r="5" class="ev-node"/>'
        + '<path d="M32 40a12 12 0 0 1 8-8" class="ev-spec"/>';
    },
    friendly: function (g) {
      return '<ellipse cx="60" cy="100" rx="30" ry="5" class="ev-sh"/>'
        + '<circle cx="60" cy="58" r="34" fill="url(#' + g + 'm)"/>'
        + '<path d="M60 44l12 9-4.6 14H52.6L48 53z" class="ev-panel"/>'
        + '<path d="M60 44V27M72 53l15-6M67.4 67l9 13M52.6 67l-9 13M48 53l-15-6" class="ev-seam"/>'
        + '<path d="M38 36a30 30 0 0 1 18-10" class="ev-spec"/>';
    },
    camp: function (g) {
      return '<ellipse cx="60" cy="100" rx="38" ry="5" class="ev-sh"/>'
        + '<path d="M60 22v-8l14 5-14 5" fill="url(#' + g + 'r)"/>'
        + '<path d="M60 24L98 94H22z" fill="url(#' + g + 'm)"/><path d="M60 24L22 94h10z" fill="url(#' + g + 'r)"/>'
        + '<path d="M60 52l14 42H46z" class="ev-door"/>'
        + '<path d="M58 30L32 82" class="ev-spec"/>';
    },
    offer: function (g) {
      return '<ellipse cx="60" cy="102" rx="30" ry="5" class="ev-sh"/>'
        + '<path d="M28 30h36l32 32-34 34-34-32z" fill="url(#' + g + 'm)"/><path d="M28 30h36l3 3H31z" fill="url(#' + g + 'r)"/>'
        + '<circle cx="44" cy="46" r="6" class="ev-hole"/>'
        + '<path d="M54 76l20-20" class="ev-hand"/><circle cx="56" cy="60" r="4" class="ev-em-fig"/><circle cx="72" cy="72" r="4" class="ev-em-fig"/>'
        + '<path d="M34 36v8" class="ev-spec"/>';
    },
    award: function (g) {
      return '<ellipse cx="60" cy="104" rx="26" ry="5" class="ev-sh"/>'
        + '<path d="M40 12h14l10 30H50zM80 12H66L56 42h14z" fill="url(#' + g + 'd)"/>'
        + '<circle cx="60" cy="68" r="28" fill="url(#' + g + 'm)"/><circle cx="60" cy="68" r="20" fill="url(#' + g + 'r)"/>'
        + '<path d="M60 54l4.1 8.4 9.2 1.3-6.7 6.5 1.6 9.2L60 75l-8.2 4.4 1.6-9.2-6.7-6.5 9.2-1.3z" class="ev-em-star"/>'
        + '<path d="M40 58a22 22 0 0 1 12-12" class="ev-spec"/>';
    },
    social: function (g) {
      return '<ellipse cx="60" cy="102" rx="32" ry="5" class="ev-sh"/>'
        + '<rect x="24" y="28" width="72" height="66" rx="12" fill="url(#' + g + 'm)"/><rect x="24" y="28" width="72" height="18" rx="9" fill="url(#' + g + 'r)"/>'
        + '<path d="M42 20v16M78 20v16" stroke="url(#' + g + 'd)" stroke-width="6" stroke-linecap="round"/>'
        + '<circle cx="48" cy="62" r="7" class="ev-em-fig"/><circle cx="72" cy="62" r="7" class="ev-em-fig"/>'
        + '<path d="M36 84c1-7 6-10 12-10s11 3 12 10M60 84c1-7 6-10 12-10s11 3 12 10" class="ev-em-fig"/>';
    },
    custom: function (g) {
      return '<ellipse cx="60" cy="102" rx="28" ry="5" class="ev-sh"/>'
        + '<path d="M60 14l13 27 30 4-22 21 5 30-26-14-26 14 5-30-22-21 30-4z" fill="url(#' + g + 'm)"/>'
        + '<path d="M60 14l13 27 30 4-22 21" fill="none" class="ev-rim"/><path d="M50 36l8-16" class="ev-spec"/>';
    },
  };
  /** The banner: floodlights, a pitch in perspective, a glow, and the emblem. Purely decorative. */
  function artwork(kind, accent, size) {
    var g = 'evg' + (++uid);
    var emblem = (EMBLEM[kind] || EMBLEM.custom)(g);
    var big = size !== 'sm';
    var defs = '<defs>'
      + '<linearGradient id="' + g + 'm" x1="0" y1="0" x2="1" y2="1"><stop offset="0" class="ev-s1"/><stop offset=".55" class="ev-s2"/><stop offset="1" class="ev-s3"/></linearGradient>'
      + '<linearGradient id="' + g + 'r" x1="0" y1="0" x2="0" y2="1"><stop offset="0" class="ev-s0"/><stop offset="1" class="ev-s1"/></linearGradient>'
      + '<linearGradient id="' + g + 'd" x1="0" y1="0" x2="1" y2="1"><stop offset="0" class="ev-s2"/><stop offset="1" class="ev-s3"/></linearGradient>'
      + '<radialGradient id="' + g + 'g" cx=".5" cy=".5" r=".5"><stop offset="0" class="ev-glow0"/><stop offset="1" class="ev-glow1"/></radialGradient>'
      + '<linearGradient id="' + g + 'b" x1="0" y1="0" x2="0" y2="1"><stop offset="0" class="ev-beam0"/><stop offset="1" class="ev-beam1"/></linearGradient>'
      + '<linearGradient id="' + g + 'k" x1="0" y1="0" x2="1" y2="1"><stop offset="0" class="ev-bg0"/><stop offset="1" class="ev-bg1"/></linearGradient>'
      + '</defs>';
    if (!big) {
      return '<svg class="ev-emblem ev-acc--' + acc(accent) + '" viewBox="0 0 120 120" aria-hidden="true" focusable="false">' + defs + emblem + '</svg>';
    }
    // The cinematic scene (public/events/events-art.js); the emblem banner below stays as the fallback.
    if (root.FamEventsArt && typeof root.FamEventsArt.scene === 'function') {
      return '<svg class="ev-art-svg ev-acc--' + acc(accent) + '" viewBox="0 0 320 180" preserveAspectRatio="xMidYMid slice" aria-hidden="true" focusable="false">'
        + root.FamEventsArt.scene(kind, g) + '</svg>';
    }
    return '<svg class="ev-art-svg ev-acc--' + acc(accent) + '" viewBox="0 0 320 180" preserveAspectRatio="xMidYMid slice" aria-hidden="true" focusable="false">' + defs
      + '<rect width="320" height="180" fill="url(#' + g + 'k)"/>'
      + '<path d="M20 0L70 0L150 180H60z" fill="url(#' + g + 'b)" class="ev-beam"/><path d="M300 0L250 0L170 180H260z" fill="url(#' + g + 'b)" class="ev-beam"/>'
      + '<g class="ev-pitch"><path d="M-40 180L96 96H224L360 180"/><path d="M160 96V180"/><path d="M118 180c4-26 22-38 42-38s38 12 42 38"/><path d="M40 140H280"/></g>'
      + '<circle cx="232" cy="84" r="78" fill="url(#' + g + 'g)"/>'
      + '<g transform="translate(176 26) scale(1.06)">' + emblem + '</g>'
      + '<g class="ev-spark"><circle cx="196" cy="26" r="1.6"/><circle cx="292" cy="44" r="1.2"/><circle cx="270" cy="132" r="1.4"/><circle cx="150" cy="58" r="1"/></g>'
      + '</svg>';
  }
  function emblem(ev) { return artwork(ev.artwork || ART_OF[ev.category] || 'custom', ev.accent, 'sm'); }

  // ── the card ───────────────────────────────────────────────────────────────
  function metaChips(ev) {
    var out = [];
    if (ev.ageLabel) out.push('<span class="ev-meta"><b data-no-i18n>' + esc(ev.ageLabel) + '</b></span>');
    var n = ev.registeredCount || 0;
    out.push('<span class="ev-meta"><b data-no-i18n>' + esc(num(n)) + (ev.capacity != null ? ' / ' + esc(num(ev.capacity)) : '') + '</b> <span>' + unit(ev.participation, ev.capacity != null ? ev.capacity : n) + '</span></span>');
    out.push('<span class="ev-meta ev-meta--date">' + range(ev.startsAt, ev.endsAt) + '</span>');
    if (ev.online) out.push('<span class="ev-meta">Held online</span>');
    else if (ev.location) out.push('<span class="ev-meta" data-user-content dir="auto">' + esc(ev.location) + '</span>');
    return out.join('');
  }
  /**
   * Whose event this is, and whom it reaches: "Global event · Familista Platform", "Targeted event · Familista
   * Platform" or "Club event · <club>". The club's name is data and is never translated.
   */
  function organiser(ev) {
    var aud = ev.audience || (ev.organiser && ev.organiser.type === 'PLATFORM' ? 'GLOBAL' : 'CLUB');
    var kind = aud === 'GLOBAL' ? 'Global event' : aud === 'TARGETED' ? 'Targeted event' : 'Club event';
    var c = ev.organiser && ev.organiser.club;
    var who = aud === 'CLUB'
      ? (c ? '<span class="ev-org-n" data-user-content dir="auto">' + esc(c.name) + '</span>' : '')
      : '<span class="ev-org-n">Familista Platform</span>';
    return '<span class="ev-org ev-org--' + aud.toLowerCase() + '" data-ev-aud="' + aud + '"><span class="ev-org-k">' + kind + '</span>' + (who ? '<span class="ev-org-d" aria-hidden="true">·</span>' + who : '') + '</span>';
  }
  /** For the club's organisers only: whether members can see the event yet. A draft already says so in its status. */
  function publishedChip(ev) {
    if (!ev.canManage || !('publishedAt' in ev) || ev.storedStatus === 'DRAFT') return '';
    var pending = !ev.publishedAt || (ev.serverNow && ev.publishedAt > ev.serverNow);
    return pending
      ? '<span class="lg-chip lg-chip--warn ev-pub" data-ev-pub="scheduled">Publishes ' + time(ev.publishedAt, dayTime(ev.publishedAt)) + '</span>'
      : '<span class="lg-chip ev-pub" data-ev-pub="published">Published</span>';
  }
  function primary(ev, canEnter) {
    if (ev.status === 'COMPLETED') return '<button class="lg-act ev-act" type="button" data-ev-open="' + esc(ev.id) + '" data-ev-tab="standings">View results</button>';
    if (ev.registrationOpen && canEnter) {
      var full = ev.spotsLeft === 0;
      if (full && !ev.waitlist) return '<button class="lg-act ev-act" type="button" data-ev-open="' + esc(ev.id) + '">Event full</button>';
      return '<button class="lg-act lg-act--primary ev-act" type="button" data-ev-open="' + esc(ev.id) + '" data-ev-tab="entries">' + (full ? 'Join the waiting list' : 'Register') + '</button>';
    }
    return '';
  }
  function card(ev, o) {
    o = o || {};
    var a = acc(ev.accent);
    return '<article class="ev-card ev-acc--' + a + (o.grid ? ' ev-card--grid' : '') + '" data-ev-card="' + esc(ev.id) + '" aria-labelledby="ev-t-' + esc(ev.id) + '">'
      + '<div class="ev-art">' + artwork(ev.artwork || ART_OF[ev.category], a) + '<span class="ev-art-cat">' + catName(ev.category) + '</span>' + countdownHtml(ev) + '</div>'
      + '<div class="ev-card-b">'
      + '<div class="ev-card-top">' + statusChip(ev.status) + publishedChip(ev) + (ev.isOwnClub ? '<span class="lg-chip ev-own">Your club</span>' : '') + organiser(ev) + '</div>'
      + '<h3 class="ev-card-t" id="ev-t-' + esc(ev.id) + '"><button type="button" class="ev-card-open" data-ev-open="' + esc(ev.id) + '" data-user-content dir="auto">' + esc(ev.title) + '</button></h3>'
      + (ev.subtitle ? '<p class="ev-card-s" data-user-content dir="auto">' + esc(ev.subtitle) + '</p>' : '')
      + (ev.description && !o.grid ? '<p class="ev-card-d" data-user-content dir="auto">' + esc(ev.description) + '</p>' : '')
      + '<div class="ev-metas">' + metaChips(ev) + '</div>'
      + '<div class="ev-card-f">' + closesHtml(ev) + '<span class="ev-sp"></span>' + primary(ev, o.canEnter)
      + '<button class="lg-act ev-act" type="button" data-ev-open="' + esc(ev.id) + '">Details</button></div>'
      + '</div></article>';
  }
  /** A skeleton the size of a card: the list does not move when the cards land. */
  function skeleton(grid) {
    return '<div class="ev-card ev-card--skel' + (grid ? ' ev-card--grid' : '') + '" aria-hidden="true"><div class="ev-art ev-skel"></div><div class="ev-card-b">'
      + '<span class="ev-skel ev-skel--chip"></span><span class="ev-skel ev-skel--t"></span><span class="ev-skel"></span><span class="ev-skel ev-skel--s"></span></div></div>';
  }
  function empty(title, sub) {
    var G = root._lgEmpty;
    return typeof G === 'function' ? G(title, sub) : '<div class="lg-empty"><div class="lg-empty-t">' + title + '</div>' + (sub ? '<div class="lg-empty-s">' + sub + '</div>' : '') + '</div>';
  }
  function metric(label, value, sub) {
    return '<div class="lg-metric"><div class="lg-metric-l">' + label + '</div><div class="lg-metric-v">' + dash(value) + '</div>' + (sub ? '<div class="lg-metric-s">' + sub + '</div>' : '') + '</div>';
  }
  /** A share as an SVG bar: a width attribute, not an inline style. */
  function bar(n, of, cls) {
    if (of == null || !(of > 0)) return '';
    var w = Math.max(0, Math.min(100, (n / of) * 100));
    return '<svg class="ev-meter ' + (cls || '') + '" viewBox="0 0 100 6" preserveAspectRatio="none" aria-hidden="true"><rect width="100" height="6" rx="3" class="ev-meter-bg"/><rect width="' + w.toFixed(1) + '" height="6" rx="3" class="ev-meter-v"/></svg>';
  }

  // ── the event form (create and edit) ───────────────────────────────────────
  function toLocal(iso) { if (!iso) return ''; var d = new Date(iso); return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + 'T' + pad(d.getHours()) + ':' + pad(d.getMinutes()); }
  function fromLocal(v) { if (!v) return null; var d = new Date(v); return isFinite(d.getTime()) ? d.toISOString() : null; }
  function field(name, label, input, hint) {
    return '<label class="ev-f"><span class="ev-f-l">' + label + '</span>' + input + (hint ? '<span class="ev-f-h">' + hint + '</span>' : '') + '<span class="ev-f-e" data-ev-err="' + name + '" role="alert"></span></label>';
  }
  function opts(list, cur) { return list.map(function (o) { return '<option value="' + esc(o[0]) + '"' + (o[0] === cur ? ' selected' : '') + '>' + o[1] + '</option>'; }).join(''); }
  /**
   * The form for one event. `o.scope` PLATFORM shows the audience the Owner targets (o.targets: { countries, clubs });
   * a club's form offers its own audience and says that leaving the club needs the Owner's approval.
   */
  function formHtml(ev, o) {
    o = o || {}; ev = ev || {};
    var platform = o.scope === 'PLATFORM';
    var cat = ev.category || 'TOURNAMENT';
    var vis = ev.visibility || (platform ? 'PUBLIC' : 'CLUB_INTERNAL');
    var rewards = (ev.rewards || []).map(function (r) { return r.label + (r.detail ? ' — ' + r.detail : ''); }).join('\n');
    var sec = function (t, body) { return '<fieldset class="ev-fs"><legend>' + t + '</legend><div class="ev-fs-b">' + body + '</div></fieldset>'; };
    var visOpts = platform
      ? [['PUBLIC', 'Every club'], ['TARGETED', 'Chosen clubs, countries or teams']]
      : [['CLUB_INTERNAL', 'This club only'], ['PUBLIC', 'Every club (after Familista approves it)']];
    var audience = '';
    if (platform) {
      var t = o.targets || { countries: [], clubs: [] };
      var have = function (list, v) { return (list || []).indexOf(v) >= 0; };
      audience = '<div class="ev-aud" data-ev-aud' + (vis === 'TARGETED' ? '' : ' hidden') + '>'
        + '<div class="ev-aud-h">Countries</div><div class="ev-checks">' + (t.countries.length ? t.countries.map(function (c) {
          var k = String(c.country).trim().toLowerCase();
          return '<label class="ev-check"><input type="checkbox" name="targetCountries" value="' + esc(k) + '"' + (have(ev.targetCountries, k) ? ' checked' : '') + '><span data-user-content dir="auto">' + esc(c.country) + '</span> <b data-no-i18n>' + esc(num(c.clubs)) + '</b></label>';
        }).join('') : '<span class="ev-na">—</span>') + '</div>'
        + '<div class="ev-aud-h">Clubs</div><input class="ev-in" type="search" data-ev-club-q placeholder="Search clubs" aria-label="Search clubs" autocomplete="off">'
        + '<div class="ev-checks ev-checks--clubs" data-ev-clubs>' + clubChecks(t.clubs, ev.targetClubIds) + '</div>'
        + '</div>';
    }
    return '<form class="ev-form" data-ev-form novalidate>'
      + sec('Event', field('title', 'Title', '<input class="ev-in" name="title" required maxlength="140" value="' + esc(ev.title || '') + '" data-user-content dir="auto">')
        + field('subtitle', 'Subtitle', '<input class="ev-in" name="subtitle" maxlength="200" value="' + esc(ev.subtitle || '') + '" data-user-content dir="auto">')
        + '<div class="ev-row">' + field('category', 'Type', '<select class="ev-in" name="category" data-ev-look>' + opts(CATEGORIES.map(function (c) { return [c[0], c[2]]; }), cat) + '</select>')
        + field('participation', 'Entered by', '<select class="ev-in" name="participation"' + (ev.registeredCount ? ' disabled' : '') + '>' + opts([['TEAM', 'Teams'], ['INDIVIDUAL', 'Players'], ['CLUB', 'Clubs']], ev.participation || 'TEAM') + '</select>') + '</div>'
        + field('description', 'Description', '<textarea class="ev-in" name="description" rows="4" maxlength="5000" data-user-content dir="auto">' + esc(ev.description || '') + '</textarea>'))
      + sec('When and where', '<div class="ev-row">' + field('startsAt', 'Starts', '<input class="ev-in" type="datetime-local" name="startsAt" required value="' + esc(toLocal(ev.startsAt)) + '">')
        + field('endsAt', 'Ends', '<input class="ev-in" type="datetime-local" name="endsAt" required value="' + esc(toLocal(ev.endsAt)) + '">') + '</div>'
        + '<div class="ev-row">' + field('registrationOpensAt', 'Registration opens', '<input class="ev-in" type="datetime-local" name="registrationOpensAt" value="' + esc(toLocal(ev.rawRegistrationOpensAt)) + '">', 'Empty: when it is published')
        + field('registrationClosesAt', 'Registration closes', '<input class="ev-in" type="datetime-local" name="registrationClosesAt" value="' + esc(toLocal(ev.rawRegistrationClosesAt)) + '">', 'Empty: when it starts') + '</div>'
        + '<div class="ev-row">' + field('location', 'Location', '<input class="ev-in" name="location" maxlength="160" value="' + esc(ev.location || '') + '" data-user-content dir="auto">')
        + '<label class="ev-check ev-check--line"><input type="checkbox" name="online"' + (ev.online ? ' checked' : '') + '><span>Held online</span></label></div>')
      + sec('Who can take part', '<div class="ev-row">' + field('ageMin', 'Youngest age group (U)', '<input class="ev-in" type="number" name="ageMin" min="5" max="99" value="' + esc(ev.ageMin == null ? '' : ev.ageMin) + '">')
        + field('ageMax', 'Oldest age group (U)', '<input class="ev-in" type="number" name="ageMax" min="5" max="99" value="' + esc(ev.ageMax == null ? '' : ev.ageMax) + '">') + '</div>'
        + '<div class="ev-row">' + field('capacity', 'Places', '<input class="ev-in" type="number" name="capacity" min="1" max="100000" value="' + esc(ev.capacity == null ? '' : ev.capacity) + '">', 'Empty: no limit')
        + field('maxPerClub', 'Entries per club', '<input class="ev-in" type="number" name="maxPerClub" min="1" max="1000" value="' + esc(ev.maxPerClub == null ? '' : ev.maxPerClub) + '">', 'Empty: no limit') + '</div>'
        + '<label class="ev-check ev-check--line"><input type="checkbox" name="waitlist"' + (ev.waitlist === false ? '' : ' checked') + '><span>Keep a waiting list when it is full</span></label>')
      + sec('Audience', field('visibility', 'Who sees it', '<select class="ev-in" name="visibility" data-ev-vis>' + opts(visOpts, vis) + '</select>') + audience)
      + sec('Banner', '<div class="ev-banner-pick">'
        + '<div class="ev-banner-prev" data-ev-prev>' + bannerPreview(cat, ev.rawAccent, ev.rawArtwork, o.design) + '</div>'
        + '<div class="ev-fs-b">' + field('artwork', 'Artwork', '<select class="ev-in" name="artwork" data-ev-look>' + opts([['', 'Platform style']].concat(ARTWORKS.map(function (a) { return [a, ARTWORK_NAMES[a]]; })), ev.rawArtwork || '') + '</select>')
        + field('accent', 'Colour', '<select class="ev-in" name="accent" data-ev-look>' + opts([['', 'Platform style']].concat(ACCENTS.map(function (a) { return [a, ACCENT_NAMES[a]]; })), ev.rawAccent || '') + '</select>', 'Platform style follows the Familista design for this type') + '</div></div>')
      + sec('Rewards', field('rewards', 'One reward per line', '<textarea class="ev-in" name="rewards" rows="3" data-user-content dir="auto">' + esc(rewards) + '</textarea>', 'Up to 10'))
      + '<p class="ev-form-err" data-ev-err="_" role="alert"></p>'
      + '</form>';
  }
  /** The banner an event of this kind will wear: the organiser's choice, else the platform design's. */
  function bannerPreview(category, accent, art, d) {
    var look = designLook(d, category);
    var a = accent && ACCENTS.indexOf(accent) >= 0 ? accent : look.accent;
    var w = art && ARTWORKS.indexOf(art) >= 0 ? art : look.artwork;
    return '<div class="ev-art ev-art--prev ev-acc--' + acc(a) + '">' + artwork(w, a) + '<span class="ev-art-cat">' + catName(category) + '</span></div>';
  }
  function clubChecks(clubs, chosen) {
    if (!clubs || !clubs.length) return '<span class="ev-na">—</span>';
    return clubs.map(function (c) {
      return '<label class="ev-check"><input type="checkbox" name="targetClubIds" value="' + esc(c.id) + '"' + ((chosen || []).indexOf(c.id) >= 0 ? ' checked' : '') + '><span data-user-content dir="auto">' + esc(c.name) + '</span></label>';
    }).join('');
  }
  /** Read the form into the API's shape; null fields are cleared. Returns { body, errors }. */
  function readForm(form, scope) {
    var v = function (n) { var el = form.elements[n]; return el ? String(el.value || '').trim() : ''; };
    var int = function (n) { var s = v(n); if (!s) return null; var x = Number(s); return isFinite(x) ? Math.round(x) : NaN; };
    var errors = {};
    var body = {
      title: v('title'), subtitle: v('subtitle') || null, category: v('category'), description: v('description') || null,
      startsAt: fromLocal(v('startsAt')), endsAt: fromLocal(v('endsAt')),
      registrationOpensAt: fromLocal(v('registrationOpensAt')), registrationClosesAt: fromLocal(v('registrationClosesAt')),
      location: v('location') || null, online: !!(form.elements.online && form.elements.online.checked),
      ageMin: int('ageMin'), ageMax: int('ageMax'), capacity: int('capacity'), maxPerClub: int('maxPerClub'),
      waitlist: !!(form.elements.waitlist && form.elements.waitlist.checked), visibility: v('visibility'),
      // Empty: follow the platform's design for the type.
      accent: v('accent') || null, artwork: v('artwork') || null,
    };
    if (form.elements.participation && !form.elements.participation.disabled) body.participation = v('participation');
    try { body.timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || null; } catch (e) { body.timezone = null; }
    var lines = v('rewards').split('\n').map(function (l) { return l.trim(); }).filter(Boolean).slice(0, 10);
    body.rewards = lines.map(function (l) { var p = l.split(/\s+[—-]\s+/); return { label: p[0].slice(0, 80), detail: p.length > 1 ? p.slice(1).join(' — ').slice(0, 160) : null }; });
    if (scope === 'PLATFORM') {
      var pick = function (n) { return Array.prototype.slice.call(form.querySelectorAll('input[name="' + n + '"]:checked')).map(function (i) { return i.value; }); };
      body.targetCountries = pick('targetCountries'); body.targetClubIds = pick('targetClubIds');
      if (body.visibility === 'TARGETED' && !body.targetCountries.length && !body.targetClubIds.length) errors.visibility = 'Choose at least one country or club';
    }
    if (body.title.length < 3) errors.title = 'At least 3 characters';
    if (!body.startsAt) errors.startsAt = 'Required';
    if (!body.endsAt) errors.endsAt = 'Required';
    if (body.startsAt && body.endsAt && Date.parse(body.endsAt) <= Date.parse(body.startsAt)) errors.endsAt = 'The event must end after it starts';
    ['ageMin', 'ageMax', 'capacity', 'maxPerClub'].forEach(function (k) { if (body[k] !== null && !isFinite(body[k])) errors[k] = 'A whole number'; });
    if (body.ageMin != null && body.ageMax != null && body.ageMin > body.ageMax) errors.ageMax = 'Not below the youngest';
    return { body: body, errors: errors };
  }
  function showErrors(form, errors, T) {
    var all = form.querySelectorAll('[data-ev-err]');
    for (var i = 0; i < all.length; i++) all[i].textContent = '';
    var first = null;
    for (var k in errors) {
      var slot = form.querySelector('[data-ev-err="' + k + '"]'); if (slot) slot.textContent = T(errors[k]);
      var el = form.elements[k]; if (el && el.setAttribute) { el.setAttribute('aria-invalid', 'true'); if (!first) first = el; }
    }
    if (first && first.focus) first.focus();
  }

  // ── the event detail ───────────────────────────────────────────────────────
  // A controller over one container: the club page puts it in a floating panel, the Owner beside the list.
  function Detail(ctx) {
    var S = { id: null, d: null, tab: 'overview', opts: null, board: null, parts: null, busy: false, err: null, form: false, targets: null, design: null };
    var T = ctx.T || function (s) { return s; };
    function el() { return ctx.el(); }
    function paint() {
      var host = el(); if (!host) return;
      host.innerHTML = html();
      if (ctx.translate) ctx.translate(host);
      if (ctx.onPaint) ctx.onPaint(S);
    }
    function tabs(ev, viewer) {
      var list = [['overview', 'Overview']];
      if (viewer && viewer.staff) list.push(['entries', 'Entries']);
      list.push(['standings', 'Standings']);
      if (ev.canManage) list.push(['organise', 'Organise']);
      return '<div class="ev-tabs" role="tablist" aria-label="Event">' + list.map(function (t) {
        var on = S.tab === t[0];
        return '<button type="button" role="tab" class="ev-tab" aria-selected="' + on + '" tabindex="' + (on ? 0 : -1) + '" data-ev-act="tab:' + t[0] + '">' + t[1] + '</button>';
      }).join('') + '</div>';
    }
    function head(ev) {
      return '<div class="ev-dh ev-acc--' + acc(ev.accent) + '"><div class="ev-dh-art">' + artwork(ev.artwork || ART_OF[ev.category], ev.accent) + countdownHtml(ev) + '</div>'
        + '<div class="ev-dh-b"><div class="ev-card-top">' + statusChip(ev.status) + publishedChip(ev) + '<span class="lg-chip">' + catName(ev.category) + '</span>' + organiser(ev) + '</div>'
        + '<h2 class="ev-dh-t" data-user-content dir="auto">' + esc(ev.title) + '</h2>' + (ev.subtitle ? '<p class="ev-card-s" data-user-content dir="auto">' + esc(ev.subtitle) + '</p>' : '')
        + '<div class="ev-metas">' + metaChips(ev) + '</div></div></div>';
    }
    function html() {
      if (S.form) return formView();
      if (S.err) return '<div class="ev-pad">' + empty('This event could not be opened', esc(T(S.err))) + '</div>';
      if (!S.d) return '<div class="ev-pad"><div class="ev-skel ev-skel--banner"></div><span class="ev-skel ev-skel--t"></span><span class="ev-skel"></span><span class="ev-skel ev-skel--s"></span></div>';
      var ev = S.d.event;
      var body = S.tab === 'entries' ? entries() : S.tab === 'standings' ? standings() : S.tab === 'organise' ? organise() : overview();
      return head(ev) + tabs(ev, S.d.viewer) + '<div class="ev-tabp" role="tabpanel">' + body + '</div>';
    }
    function overview() {
      var ev = S.d.event;
      var places = ev.capacity != null ? num(ev.registeredCount) + ' / ' + num(ev.capacity) : num(ev.registeredCount);
      var out = '<div class="ev-facts">'
        + metric('Starts', time(ev.startsAt, dayTime(ev.startsAt)))
        + metric('Ends', time(ev.endsAt, dayTime(ev.endsAt)))
        + metric('Registration closes', ev.registrationClosesAt ? time(ev.registrationClosesAt, dayTime(ev.registrationClosesAt)) : null, ev.registrationOpen ? 'Open now' : null)
        + metric('Entries', '<span data-no-i18n>' + esc(places) + '</span>', unit(ev.participation, 2))
        + metric('Waiting list', '<span data-no-i18n>' + esc(num(ev.waitlistCount || 0)) + '</span>')
        + metric('Age groups', ev.ageLabel ? '<span data-no-i18n>' + esc(ev.ageLabel) + '</span>' : 'All ages')
        + metric('Entries per club', ev.maxPerClub != null ? '<span data-no-i18n>' + esc(num(ev.maxPerClub)) + '</span>' : 'No limit')
        + metric('Location', ev.online ? 'Held online' : ev.location ? '<span data-user-content dir="auto">' + esc(ev.location) + '</span>' : null)
        + '</div>' + bar(ev.registeredCount, ev.capacity, 'ev-meter--places');
      out += '<section class="ev-sec"><h3>About</h3>' + (ev.description ? '<p class="ev-prose" data-user-content dir="auto">' + esc(ev.description) + '</p>' : '<p class="ev-na">The organiser has not described this event.</p>') + '</section>';
      out += '<section class="ev-sec"><h3>Rewards</h3>' + (ev.rewards && ev.rewards.length
        ? '<ul class="ev-rewards">' + ev.rewards.map(function (r) { return '<li>' + emblemSmall('award', ev.accent) + '<span><b data-user-content dir="auto">' + esc(r.label) + '</b>' + (r.detail ? '<i data-user-content dir="auto">' + esc(r.detail) + '</i>' : '') + '</span></li>'; }).join('') + '</ul>'
        : '<p class="ev-na">No rewards are listed for this event.</p>') + '</section>';
      if (ev.status === 'CANCELLED' && ev.cancelReason) out += '<section class="ev-sec"><h3>Why it was cancelled</h3><p class="ev-prose" data-user-content dir="auto">' + esc(ev.cancelReason) + '</p></section>';
      return out;
    }
    function emblemSmall(kind, a) { return '<span class="ev-mini">' + artwork(kind, a, 'sm') + '</span>'; }
    function entries() {
      var ev = S.d.event, v = S.d.viewer || {};
      var mine = S.d.entries || [];
      var out = '<section class="ev-sec"><h3>Your club\'s entries</h3>';
      out += mine.length ? '<ul class="ev-rows">' + mine.map(function (r) {
        var name = r.participantType === 'CLUB' ? 'The whole club' : '<span data-user-content dir="auto">' + esc(r.name || '—') + '</span>';
        var can = (r.status === 'REGISTERED' || r.status === 'WAITLISTED') && ev.status !== 'COMPLETED' && ev.status !== 'CANCELLED' && ev.status !== 'ARCHIVED';
        return '<li class="ev-row-i"><span class="ev-row-n">' + name + '</span>' + entryChip(r.status)
          + (r.result && r.result.rank != null ? '<span class="lg-chip">#<b data-no-i18n>' + esc(r.result.rank) + '</b></span>' : '')
          + (can ? '<button class="lg-act ev-act" type="button" data-ev-act="withdraw:' + esc(r.id) + '">Withdraw</button>' : '') + '</li>';
      }).join('') + '</ul>' : '<p class="ev-na">Your club has not entered this event.</p>';
      out += '</section>';
      if (!ev.registrationOpen) {
        out += '<section class="ev-sec"><h3>Enter</h3><p class="ev-na">' + (ev.status === 'SCHEDULED' ? 'Registration has not opened yet.' : 'Registration is closed.') + '</p></section>';
        return out;
      }
      if (!v.canEnter) return out + '<section class="ev-sec"><h3>Enter</h3><p class="ev-na">A club administrator or a team\'s coach enters this event.</p></section>';
      out += '<section class="ev-sec"><h3>Enter</h3>';
      if (!S.opts) return out + '<span class="ev-skel"></span><span class="ev-skel ev-skel--s"></span></section>';
      if (S.opts.error) return out + empty('The entry options could not be loaded', esc(T(S.opts.error))) + '</section>';
      var c = S.opts.candidates || [];
      if (!c.length) return out + '<p class="ev-na">Nothing in your club can be entered here.</p></section>';
      if (ev.participation === 'INDIVIDUAL') out += '<input class="ev-in" type="search" data-ev-opt-q placeholder="Search players" aria-label="Search players" autocomplete="off" value="' + esc(S.optQ || '') + '">';
      out += '<ul class="ev-rows">' + c.map(function (x) {
        var label = x.type === 'CLUB' ? 'The whole club' : '<span data-user-content dir="auto">' + esc(x.name) + '</span>';
        var right = x.entered ? '<span class="lg-chip lg-chip--live">Entered</span>'
          : x.eligible ? '<button class="lg-act lg-act--primary ev-act" type="button" data-ev-act="enter:' + esc(x.type) + ':' + esc(x.id) + '"' + (S.busy ? ' disabled' : '') + '>' + (ev.spotsLeft === 0 ? 'Join the waiting list' : 'Enter') + '</button>'
            : '<span class="ev-why">' + esc(x.reason || 'Not eligible') + '</span>';
        // What the team already has then, from Match Center and Training: named, never in the way of entering.
        var clash = !x.entered && x.clashes && x.clashes.length ? '<span class="ev-clash ev-why"><b>Clashes with</b> ' + x.clashes.map(function (k) {
          return '<span class="ev-clash-i">' + (k.kind === 'MATCH' ? 'Match' : 'Training') + ' · <span data-user-content dir="auto">' + esc(k.title) + '</span> · ' + time(k.startsAt, dayTime(k.startsAt)) + '</span>';
        }).join(' ') + '</span>' : '';
        return '<li class="ev-row-i"><span class="ev-row-n">' + label + (x.detail ? ' <i class="ev-row-d" data-no-i18n>' + esc(x.detail) + '</i>' : '') + clash + '</span>' + right + '</li>';
      }).join('') + '</ul></section>';
      return out;
    }
    function standings() {
      if (!S.board) return '<section class="ev-sec"><span class="ev-skel"></span><span class="ev-skel ev-skel--s"></span></section>';
      if (S.board.error) return empty('The standings could not be loaded', esc(T(S.board.error)));
      var rows = S.board.rows || [];
      if (!rows.length) return empty('No results yet', 'Results appear here once the organiser records them.');
      return '<table class="ev-table"><thead><tr><th scope="col">#</th><th scope="col">Entry</th><th scope="col">Club</th><th scope="col" class="ev-num">Score</th></tr></thead><tbody>'
        + rows.map(function (r) {
          return '<tr' + (r.ownClub ? ' class="is-own"' : '') + '><td class="ev-num" data-no-i18n>' + esc(r.position == null ? '—' : r.position) + '</td>'
            + '<td data-user-content dir="auto">' + esc(r.name || '—') + '</td><td data-user-content dir="auto">' + esc(r.club ? r.club.name : '—') + '</td>'
            + '<td class="ev-num" data-no-i18n>' + esc(r.score == null ? '—' : num(r.score) + (r.scoreUnit ? ' ' + r.scoreUnit : '')) + '</td></tr>';
        }).join('') + '</tbody></table>';
    }
    function organise() {
      var ev = S.d.event, a = ev.actions || {};
      var pub = { NONE: null, PENDING: 'Waiting for Familista\'s approval', APPROVED: 'Approved for other clubs', REJECTED: 'Not approved for other clubs' }[ev.publication];
      var out = '<div class="ev-facts">'
        + metric('State', (STATUS[ev.storedStatus] || STATUS.DRAFT)[0])
        + metric('Published', ev.publishedAt ? time(ev.publishedAt, dayTime(ev.publishedAt)) : null)
        + metric('Audience', ev.visibility === 'CLUB_INTERNAL' ? 'This club only' : ev.visibility === 'PUBLIC' ? 'Every club' : 'Chosen audience', pub)
        + '</div>';
      if (ev.publicationNote) out += '<p class="ev-note" data-user-content dir="auto">' + esc(ev.publicationNote) + '</p>';
      var btn = function (k, label, cls) { return '<button class="lg-act ev-act' + (cls ? ' ' + cls : '') + '" type="button" data-ev-act="' + k + '"' + (S.busy ? ' disabled' : '') + '>' + label + '</button>'; };
      var acts = [];
      if (a.publish) acts.push(btn('publish', 'Publish', 'lg-act--primary'));
      if (a.edit) acts.push(btn('edit', 'Edit'));
      if (ctx.owner && ev.scope === 'CLUB' && ev.publication === 'PENDING') { acts.push(btn('approve', 'Approve for other clubs', 'lg-act--primary')); acts.push(btn('reject', 'Do not approve')); }
      if (!ctx.owner && ev.scope === 'CLUB' && ev.visibility === 'CLUB_INTERNAL' && a.edit) acts.push(btn('request', 'Offer to other clubs'));
      if (a.results) { acts.push(btn('results', 'Record results')); acts.push(btn('awards', 'Issue certificates')); }
      if (a.complete) acts.push(btn('complete', 'Mark completed'));
      if (a.cancel) acts.push(btn('cancel', 'Cancel event', 'ev-act--danger'));
      if (a.archive) acts.push(btn('archive', 'Archive'));
      out += '<div class="ev-acts">' + (acts.length ? acts.join('') : '<span class="ev-na">Nothing can be changed in this state.</span>') + '</div>';
      out += '<section class="ev-sec"><h3>Participants</h3>';
      if (!S.parts) out += '<span class="ev-skel"></span><span class="ev-skel ev-skel--s"></span>';
      else if (S.parts.error) out += empty('The participants could not be loaded', esc(T(S.parts.error)));
      else if (!S.parts.rows.length) out += '<p class="ev-na">Nobody has entered yet.</p>';
      else out += '<table class="ev-table"><thead><tr><th scope="col">Entry</th><th scope="col">Club</th><th scope="col">State</th><th scope="col" class="ev-num">Result</th><th scope="col"><span class="ev-sr">Actions</span></th></tr></thead><tbody>'
        + S.parts.rows.map(function (r) {
          var name = r.participantType === 'CLUB' ? (r.club ? r.club.name : '—') : r.participantType === 'TEAM' ? (r.team ? r.team.name : '—') : (r.player ? r.player.name : '—');
          var live = r.status === 'REGISTERED' || r.status === 'WAITLISTED';
          return '<tr><td data-user-content dir="auto">' + esc(name) + '</td><td data-user-content dir="auto">' + esc(r.club ? r.club.name : '—') + '</td><td>' + entryChip(r.status) + '</td>'
            + '<td class="ev-num" data-no-i18n>' + esc(r.result && r.result.rank != null ? '#' + r.result.rank : '—') + '</td>'
            + '<td>' + (live && a.edit ? '<button class="lg-act ev-act" type="button" data-ev-act="decline:' + esc(r.id) + '">Decline</button>' : '') + '</td></tr>';
        }).join('') + '</tbody></table>';
      return out + '</section>';
    }
    function formView() {
      var ev = S.form.ev;
      return '<div class="ev-pad"><h2 class="ev-form-t">' + (ev && ev.id ? 'Edit event' : (S.form.scope === 'PLATFORM' ? 'New platform event' : 'New club event')) + '</h2>'
        + (S.form.scope === 'CLUB' ? '<p class="ev-note">A club event is seen by this club. To show it to other clubs, Familista approves it first.</p>' : '')
        + formHtml(ev, { scope: S.form.scope, targets: S.targets, design: S.design })
        + '<div class="ev-acts ev-acts--form"><button class="lg-act" type="button" data-ev-act="form-cancel">Cancel</button>'
        + '<button class="lg-act lg-act--primary" type="button" data-ev-act="form-save"' + (S.busy ? ' disabled' : '') + '>' + (ev && ev.id ? 'Save changes' : 'Create draft') + '</button></div></div>';
    }

    // ── loading ──
    // `soft` keeps the event on screen while it is read again, so an action does not flash the panel empty.
    function load(id, tab, soft) {
      S.id = id; S.tab = tab || 'overview'; S.err = null; S.opts = null; S.board = null; S.parts = null; S.form = false;
      if (!soft) { S.d = null; S.optQ = ''; paint(); }
      return get('/' + encodeURIComponent(id), null, true).then(function (d) {
        if (S.id !== id) return;
        S.d = d;
        if (S.tab === 'entries' && !(d.viewer && d.viewer.staff)) S.tab = 'overview';
        if (S.tab === 'organise' && !d.event.canManage) S.tab = 'overview';
        paint(); loadTab();
      }, function (e) { if (S.id === id) { S.err = errText(e); paint(); } });
    }
    function loadTab() {
      var id = S.id;
      if (S.tab === 'entries' && !S.opts && S.d.event.registrationOpen && S.d.viewer && S.d.viewer.canEnter) {
        get('/' + encodeURIComponent(id) + '/options', { q: S.optQ || null }, true).then(function (o) { if (S.id === id) { S.opts = o; paint(); } }, function (e) { if (S.id === id) { S.opts = { error: errText(e) }; paint(); } });
      }
      if (S.tab === 'standings' && !S.board) {
        get('/' + encodeURIComponent(id) + '/leaderboard', null, true).then(function (b) { if (S.id === id) { S.board = b; paint(); } }, function (e) { if (S.id === id) { S.board = { error: errText(e) }; paint(); } });
      }
      if (S.tab === 'organise' && !S.parts) {
        get('/manage/' + encodeURIComponent(id) + '/participants', { pageSize: 50 }, true).then(function (p) { if (S.id === id) { S.parts = p; paint(); } }, function (e) { if (S.id === id) { S.parts = { error: errText(e) }; paint(); } });
      }
    }
    function refresh(tab) { var t = tab || S.tab; var id = S.id; return load(id, t, true).then(function () { if (ctx.onChanged) ctx.onChanged(); }); }
    function fail(e) { S.busy = false; paint(); return root.famDialog.alert({ title: T('That did not work'), message: T(errText(e)) }); }
    function run(p, tab) { S.busy = true; paint(); return p.then(function () { S.busy = false; return refresh(tab); }, fail); }
    function reason(title, label, required) {
      return root.famDialog.form({ title: T(title), fields: [{ name: 'reason', label: T(label), type: 'textarea', required: !!required }], submitLabel: T('Confirm') })
        .then(function (r) { return r ? (r.reason || '').trim() : null; });
    }

    // ── actions ──
    function act(k) {
      var ev = S.d && S.d.event; var id = S.id; var p = k.split(':');
      var M = '/manage/' + encodeURIComponent(id);
      switch (p[0]) {
        case 'tab': S.tab = p[1]; paint(); loadTab(); focusTab(); return;
        case 'enter': return run(send('post', '/' + encodeURIComponent(id) + '/registrations', { participantType: p[1], teamId: p[1] === 'TEAM' ? p[2] : null, playerId: p[1] === 'INDIVIDUAL' ? p[2] : null }), 'entries');
        case 'withdraw':
          return root.famDialog.confirm({ title: T('Withdraw this entry?'), message: T('The place goes to the next entry on the waiting list.'), confirmLabel: T('Withdraw'), danger: true })
            .then(function (ok) { if (ok) return run(send('post', '/' + encodeURIComponent(id) + '/registrations/' + encodeURIComponent(p[1]) + '/withdraw', {}), 'entries'); });
        case 'publish':
          return root.famDialog.form({ title: T('Publish this event'), message: T('Leave the time empty to publish now.'), fields: [{ name: 'at', label: T('Publish at'), type: 'datetime-local' }], submitLabel: T('Publish') })
            .then(function (r) { if (r) return run(send('post', M + '/publish', { publishAt: fromLocal(r.at) })); });
        case 'cancel':
          return reason('Cancel this event', 'Why is it cancelled? Entrants are told.', true).then(function (r) { if (r) return run(send('post', M + '/cancel', { reason: r })); });
        case 'complete':
          return root.famDialog.confirm({ title: T('Mark this event completed?'), confirmLabel: T('Mark completed') }).then(function (ok) { if (ok) return run(send('post', M + '/complete', {})); });
        case 'archive':
          return root.famDialog.confirm({ title: T('Archive this event?'), message: T('It moves to the archive and stays readable.'), confirmLabel: T('Archive') }).then(function (ok) { if (ok) return run(send('post', M + '/archive', {})); });
        case 'request':
          return root.famDialog.form({ title: T('Offer to other clubs'), message: T('Familista reviews the event before other clubs see it.'), fields: [{ name: 'note', label: T('Note for Familista'), type: 'textarea' }], submitLabel: T('Send for approval') })
            .then(function (r) { if (r) return run(send('post', M + '/publication-request', { visibility: 'PUBLIC', note: (r.note || '').trim() || null })); });
        case 'approve': case 'reject':
          return root.famDialog.form({ title: T(p[0] === 'approve' ? 'Approve for other clubs' : 'Do not approve'), fields: [{ name: 'note', label: T('Note for the club'), type: 'textarea', required: p[0] === 'reject' }], submitLabel: T('Confirm') })
            .then(function (r) { if (r) return run(send('post', '/control/events/' + encodeURIComponent(id) + '/publication', { decision: p[0] === 'approve' ? 'APPROVED' : 'REJECTED', note: (r.note || '').trim() || null })); });
        case 'decline':
          return reason('Decline this entry', 'Why? The club is told.', true).then(function (r) { if (r) return run(send('post', M + '/entries/' + encodeURIComponent(p[1]) + '/decline', { reason: r })); });
        case 'results': return results();
        case 'awards': return awards();
        case 'edit': return openForm(ev.scope, ev);
        case 'form-cancel': if (S.form && S.form.ev && S.form.ev.id) { S.form = false; paint(); } else if (ctx.onClose) ctx.onClose(); return;
        case 'form-save': return save();
      }
    }
    function focusTab() { var host = el(); var t = host && host.querySelector('.ev-tab[aria-selected="true"]'); if (t) t.focus(); }
    function registered() { return (S.parts && S.parts.rows || []).filter(function (r) { return r.status === 'REGISTERED'; }); }
    function nameOf(r) { return r.participantType === 'CLUB' ? (r.club ? r.club.name : '—') : r.participantType === 'TEAM' ? (r.team ? r.team.name : '—') : (r.player ? r.player.name : '—'); }
    function results() {
      var rows = registered().slice(0, 40);
      if (!rows.length) return root.famDialog.alert({ title: T('Record results'), message: T('There are no registered entries to rank.') });
      return root.famDialog.form({
        title: T('Record results'), message: T('A position for each entry; leave it empty to keep it unranked.'),
        fields: rows.map(function (r) { return { name: r.id, label: nameOf(r), type: 'number', min: 1, max: 100000, value: r.result && r.result.rank != null ? String(r.result.rank) : '' }; }),
        submitLabel: T('Save results'),
      }).then(function (f) {
        if (!f) return;
        var entries = rows.map(function (r) { var v = String(f[r.id] || '').trim(); return { registrationId: r.id, rank: v ? Math.round(Number(v)) : null }; });
        return run(send('put', '/manage/' + encodeURIComponent(S.id) + '/results', { entries: entries }));
      });
    }
    function awards() {
      var rows = registered();
      if (!rows.length) return root.famDialog.alert({ title: T('Issue certificates'), message: T('There are no registered entries to issue to.') });
      return root.famDialog.form({
        title: T('Issue certificates'),
        fields: [
          { name: 'kind', label: T('Kind'), type: 'select', value: 'CERTIFICATE', options: [['CERTIFICATE', T('Certificate')], ['REWARD', T('Reward')]] },
          { name: 'title', label: T('Title'), type: 'text', required: true, value: T('Participation certificate') },
          { name: 'detail', label: T('Detail'), type: 'textarea' },
          { name: 'to', label: T('Issue to'), type: 'select', value: 'all', options: [['all', T('Every registered entry')], ['top3', T('The top three')]] },
        ],
        submitLabel: T('Issue'),
      }).then(function (f) {
        if (!f) return;
        var pick = f.to === 'top3' ? rows.filter(function (r) { return r.result && r.result.rank != null && r.result.rank <= 3; }) : rows;
        if (!pick.length) return root.famDialog.alert({ title: T('Issue certificates'), message: T('No entry is ranked in the top three yet.') });
        return run(send('post', '/manage/' + encodeURIComponent(S.id) + '/awards', { kind: f.kind, title: String(f.title || '').trim(), detail: (f.detail || '').trim() || null, registrationIds: pick.map(function (r) { return r.id; }) }));
      });
    }
    function openForm(scope, ev) {
      if (!ev) { S.id = null; S.d = null; }
      S.form = { scope: scope, ev: ev || null }; S.err = null;
      paint();
      if (!S.design) design().then(function (d) { S.design = d; if (S.form) syncLook(el() && el().querySelector('[data-ev-form]')); });
      if (scope === 'PLATFORM' && !S.targets) {
        get('/control/targets', null, true).then(function (t) { S.targets = t; if (S.form) { var keep = readKeep(); paint(); restore(keep); } }, function () { /* the form works without the list */ });
      }
    }
    // A repaint while the form is open keeps what was typed.
    function readKeep() { var f = el() && el().querySelector('[data-ev-form]'); if (!f) return null; var o = {}; Array.prototype.forEach.call(f.elements, function (x) { if (x.name && x.type !== 'checkbox') o[x.name] = x.value; }); return o; }
    function restore(o) { var f = el() && el().querySelector('[data-ev-form]'); if (!f || !o) return; for (var k in o) if (f.elements[k] && f.elements[k].type !== 'checkbox') f.elements[k].value = o[k]; syncVis(f); syncLook(f); }
    function syncVis(f) { var a = f.querySelector('[data-ev-aud]'); if (a) a.hidden = f.elements.visibility.value !== 'TARGETED'; }
    function syncLook(f) {
      var box = f && f.querySelector('[data-ev-prev]'); if (!box) return;
      box.innerHTML = bannerPreview(f.elements.category.value, f.elements.accent.value, f.elements.artwork.value, S.design);
      if (ctx.translate) ctx.translate(box);
    }
    function save() {
      var f = el().querySelector('[data-ev-form]'); if (!f) return;
      var ev = S.form.ev, scope = S.form.scope;
      var r = readForm(f, scope);
      if (Object.keys(r.errors).length) { showErrors(f, r.errors, T); return; }
      var body = r.body;
      if (!(ev && ev.id)) body.scope = scope;
      else body.version = ev.version;
      S.busy = true; f.querySelector('[data-ev-err="_"]').textContent = '';
      var p = ev && ev.id ? send('patch', '/manage/' + encodeURIComponent(ev.id), body) : send('post', '/manage', body);
      p.then(function (saved) {
        S.busy = false; S.form = false;
        if (ctx.onChanged) ctx.onChanged();
        load(saved.id, 'organise');
      }, function (e) {
        S.busy = false;
        var slot = el().querySelector('[data-ev-err="_"]'); if (slot) slot.textContent = T(errText(e));
        var btn = el().querySelector('[data-ev-act="form-save"]'); if (btn) btn.disabled = false;
      });
    }
    function onClick(e) {
      var t = e.target.closest ? e.target.closest('[data-ev-act]') : null;
      if (!t || !el() || !el().contains(t) || t.disabled) return;
      e.preventDefault(); act(t.getAttribute('data-ev-act'));
    }
    function onInput(e) {
      var t = e.target;
      if (t.matches && t.matches('[data-ev-opt-q]')) {
        S.optQ = t.value; clearTimeout(S.qt);
        S.qt = setTimeout(function () { S.opts = null; loadTab(); }, 300);
      } else if (t.matches && t.matches('[data-ev-club-q]')) {
        clearTimeout(S.qt); var q = t.value;
        S.qt = setTimeout(function () {
          get('/control/targets', { q: q || null }, true).then(function (res) {
            var box = el() && el().querySelector('[data-ev-clubs]'); if (!box) return;
            var chosen = Array.prototype.slice.call(box.querySelectorAll('input:checked')).map(function (i) { return i.value; });
            var keep = (S.targets && S.targets.clubs || []).filter(function (c) { return chosen.indexOf(c.id) >= 0; });
            var seen = {}; var list = keep.concat(res.clubs).filter(function (c) { if (seen[c.id]) return false; seen[c.id] = 1; return true; });
            box.innerHTML = clubChecks(list, chosen.concat((S.form.ev && S.form.ev.targetClubIds) || []));
            if (ctx.translate) ctx.translate(box);
          }, function () { /* keep the list there is */ });
        }, 300);
      } else if (t.matches && t.matches('[data-ev-vis]')) {
        syncVis(t.form);
      } else if (t.matches && t.matches('[data-ev-look]')) {
        syncLook(t.form);
      } else if (t.getAttribute && t.getAttribute('aria-invalid') === 'true') {
        t.removeAttribute('aria-invalid');
      }
    }
    function onKey(e) {
      var t = e.target; if (!t.classList || !t.classList.contains('ev-tab')) return;
      if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft' && e.key !== 'Home' && e.key !== 'End') return;
      var all = Array.prototype.slice.call(t.parentNode.querySelectorAll('.ev-tab')); var i = all.indexOf(t);
      var rtl = doc.documentElement.getAttribute('dir') === 'rtl';
      var step = (e.key === 'ArrowRight') !== rtl ? 1 : -1;
      var j = e.key === 'Home' ? 0 : e.key === 'End' ? all.length - 1 : (i + step + all.length) % all.length;
      e.preventDefault(); act(all[j].getAttribute('data-ev-act'));
    }
    return {
      load: load, refresh: function () { return S.id ? refresh() : Promise.resolve(); }, openForm: openForm,
      bind: function (host) { host.addEventListener('click', onClick); host.addEventListener('input', onInput); host.addEventListener('change', onInput); host.addEventListener('keydown', onKey); },
      state: function () { return S; },
      tick: function () { var host = el(); if (host && S.d) { var m = {}; m[S.d.event.id] = S.d.event; tick(host, m, ctx.translate); } },
    };
  }

  root.FamEventsKit = Object.freeze({
    esc: esc, num: num, dash: dash, get: get, send: send, now: now, errText: errText,
    CATEGORIES: CATEGORIES, catName: catName, statusChip: statusChip, entryChip: entryChip, unit: unit, organiser: organiser, publishedChip: publishedChip,
    day: day, dayTime: dayTime, time: time, range: range,
    countdown: countdown, countdownHtml: countdownHtml, tick: tick,
    artwork: artwork, emblem: emblem, ART_OF: ART_OF, ACCENTS: ACCENTS, ARTWORKS: ARTWORKS, ACCENT_NAMES: ACCENT_NAMES, ARTWORK_NAMES: ARTWORK_NAMES,
    design: design, designLook: designLook, forgetDesign: forgetDesign, bannerPreview: bannerPreview,
    card: card, skeleton: skeleton, empty: empty, metric: metric, bar: bar,
    formHtml: formHtml, readForm: readForm, Detail: Detail,
  });
})(typeof window !== 'undefined' ? window : globalThis);
