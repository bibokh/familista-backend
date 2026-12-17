/* ─────────────────────────────────────────────────────────────────────────────
   FAMILISTA SYSTEM — Platform Command & Control Center

   The platform owner's product. Not the club's: nothing in this file renders a
   squad, a fixture or a training session, and nothing in the club workspace
   renders a platform control. The two worlds share a codebase and no screens.

   Three rules this module keeps, and they are the reason it exists:

     1. Real or explicitly absent. A number the platform measures is shown; a
        number nothing measures renders as "—" with the reason underneath. There
        is no third option, and no placeholder that could be mistaken for truth.
     2. No dead controls. Every button either performs a real change through a
        real endpoint, or is disabled and labelled with why. A greyed control
        with a reason is information; an enabled control that does nothing is a
        lie the operator only discovers in an incident.
     3. The server decides. Every read and every action is authorised by the
        platform, and the interface merely reflects the answer. Hiding a button
        is a courtesy; /api/v1/system refuses a club owner whatever is drawn.
   ───────────────────────────────────────────────────────────────────────────── */

(function () {
  'use strict';

  var SY = {
    module: 'overview',
    /** The capability registry in 3D: off until the owner asks, and the capability it has selected. */
    cap3d: false,
    cap3dPick: null,
    loading: false,
    who: null,
    /** What the server said about this reader: see `whoami()` below. One answer per session, never a loop. */
    auth: 'unknown',
    /** Whose session `auth` describes: State.user's id, or 'anon' before the page knows (sessionKey()). */
    authKey: null,
    /** The one identity request in flight, shared by every caller that needs the answer. */
    whoPending: null,
    /** Bumped when the session SYSTEM knew ends: any answer that arrives for an older generation is dropped. */
    gen: 0,
    /** The protected reads in flight, by path: a second caller waits on the first request instead of sending another. */
    reading: {},
    overview: null,
    signals: null,
    capabilities: null,
    intelligence: null,
    innovation: null,
    clubs: null,
    clubSetup: null,
    platformAnalytics: null,
    productAnalytics: null,
    analyticsEnv: 'PRODUCTION',
    analyticsDays: 30,
    people: null,
    security: null,
    audit: null,
    approvals: null,
    error: null,
    search: '',
    drawer: null,
    created: null,
    /** Whether the language panel in the top bar is open. */
    langOpen: false,
  };

  // ── plumbing ──────────────────────────────────────────────────────────────
  function esc(v) {
    return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function num(n) {
    return typeof n === 'number' ? n.toLocaleString() : '—';
  }
  /** A metric is { value, unavailable }. Absent is never rendered as zero. */
  function metric(m) {
    if (!m || m.value == null) {
      return { text: '—', none: true, why: (m && m.unavailable) || 'Not instrumented yet.' };
    }
    return { text: num(m.value), none: false, why: '' };
  }
  // ── SYSTEM localisation — three languages, and only three ────────────────
  //
  // SYSTEM is the platform owner's workspace, not the platform. It is read by
  // one small group of people, so it carries English, German and Arabic and
  // nothing else — a deliberate boundary, kept in its own catalogue under
  // /system/i18n/ so that SYSTEM strings never enter the platform's 31-locale
  // catalogue and the club product's translations are never touched by
  // anything here.
  //
  // The mechanism is the house one: the English on screen IS the key, and a
  // run of digits becomes a %d slot so "3 clubs without a president" and
  // "17 clubs without a president" are one entry. A key with no translation
  // falls through to the English, which is a gap rather than a break.
  // Familista's official languages, from the locale registry (public/i18n/i18n.js, roomLocales):
  // [code, label, dir, tag], in the switch's order. This room holds no list of its own.
  var SY_LOCALES = window.I18N && typeof window.I18N.roomLocales === 'function' ? window.I18N.roomLocales() : [['en', 'English (UK)', 'ltr', 'en-GB']];
  var SY_DICT = {};
  var SY_LANG = 'en';
  var SY_DIR = 'ltr';

  function localeOf(tag) {
    for (var i = 0; i < SY_LOCALES.length; i++) if (SY_LOCALES[i][0] === tag) return SY_LOCALES[i];
    return SY_LOCALES[0];
  }

  /** The platform's language when it is an official one (public/i18n/i18n.js, roomLocale), else English. */
  function storedSystemLocale() {
    return window.I18N && typeof window.I18N.roomLocale === 'function' ? window.I18N.roomLocale() : 'en';
  }

  /** The dictionary, fetched once per language and kept for the session. */
  var SY_DICT_CACHE = {};
  function loadSystemDict(tag) {
    if (tag === 'en') { SY_DICT = {}; return Promise.resolve({}); }
    if (SY_DICT_CACHE[tag]) { SY_DICT = SY_DICT_CACHE[tag]; return Promise.resolve(SY_DICT); }
    return fetch('/system/i18n/' + tag + '.json')
      .then(function (r) { return r.ok ? r.json() : {}; })
      .catch(function () { return {}; })
      .then(function (d) { SY_DICT_CACHE[tag] = d || {}; SY_DICT = SY_DICT_CACHE[tag]; return SY_DICT; });
  }

  function setSystemLocale(tag) {
    var loc = localeOf(tag);
    SY_LANG = loc[0];
    SY_DIR = loc[2];
    return loadSystemDict(SY_LANG);
  }
  // The platform settles its language after the page starts (public/i18n/i18n.js reads the bundle, then its locale
  // changes), and a deep link draws SYSTEM before that, so the first render can read the fallback. Now that the first
  // whoami waits for the session restore, SYSTEM's last render can land on either side of that moment. SYSTEM
  // therefore follows the platform's language when it settles or is switched elsewhere (the top bar): the same
  // language rule as its own switch, applied to its mounted host only, and it asks the server for nothing.
  var followsPlatformLocale = false;
  function followPlatformLocale() {
    if (followsPlatformLocale || !window.I18N || typeof window.I18N.onChange !== 'function') return;
    followsPlatformLocale = true;
    window.I18N.onChange(function () {
      var tag = storedSystemLocale();
      if (localeOf(tag)[0] === SY_LANG) return;
      setSystemLocale(tag).then(function () {
        var host = document.getElementById('sy-root');
        if (!host || !host.__syBound || !host.isConnected) return;
        // Not while the reader is elsewhere: SYSTEM's next render reads the language anyway.
        var page = host.closest ? host.closest('.page') : null;
        if (page && !page.classList.contains('active')) return;
        paint(host);
      });
    });
  }
  /** This room's own switch: the room changes language, and the platform follows (public/i18n/i18n.js, roomChoose). */
  function chooseSetSystemLocale(code) {
    var ready = setSystemLocale(code);
    if (window.I18N && typeof window.I18N.roomChoose === 'function') window.I18N.roomChoose(localeOf(code)[0]);
    return ready;
  }

  /** One string, translated. Used for text JavaScript speaks — prompts, alerts. */
  function T(text) {
    if (SY_LANG === 'en') return text;
    var key = String(text == null ? '' : text);
    if (SY_DICT[key]) return SY_DICT[key];
    // Try the slotted form: digits become %d, and come back in order.
    var digits = [];
    var slotted = key.replace(/\d[\d,.]*/g, function (m) { digits.push(m); return '%d'; });
    var hit = SY_DICT[slotted];
    if (!hit) return key;
    var n = 0;
    return hit.replace(/%d/g, function () { return digits[n++] != null ? digits[n - 1] : '%d'; });
  }

  /**
   * Translate what has just been painted, and nothing else.
   *
   * Walks only inside the SYSTEM host, skips anything a person typed
   * (data-user-content), anything that is not language (data-no-i18n), and
   * never touches a script or style node. A club screen is not reachable from
   * here, by construction.
   */
  // Exposed at the bottom of this file as `window.sySyncTranslate` so a panel
  // mounted after paint uses this catalogue rather than growing its own.
  function syTranslate(root) {
    if (!root || SY_LANG === 'en') return;
    var skip = function (el) {
      for (var n = el; n && n !== root.parentNode; n = n.parentNode) {
        if (n.nodeType !== 1) continue;
        if (n.hasAttribute('data-user-content') || n.hasAttribute('data-no-i18n')) return true;
        var tag = n.nodeName;
        if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'CODE') return true;
      }
      return false;
    };
    var walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, null, false);
    var nodes = [];
    while (walker.nextNode()) nodes.push(walker.currentNode);
    for (var i = 0; i < nodes.length; i++) {
      var node = nodes[i];
      var raw = node.nodeValue;
      if (!raw || !/\S/.test(raw) || !node.parentNode || skip(node.parentNode)) continue;
      var trimmed = raw.trim();
      var out = T(trimmed);
      if (out !== trimmed) node.nodeValue = raw.replace(trimmed, out);
    }
    var attrs = ['placeholder', 'title', 'aria-label'];
    var all = root.querySelectorAll('[placeholder],[title],[aria-label]');
    for (var j = 0; j < all.length; j++) {
      if (skip(all[j])) continue;
      for (var k = 0; k < attrs.length; k++) {
        var v = all[j].getAttribute(attrs[k]);
        if (v && v.trim()) all[j].setAttribute(attrs[k], T(v.trim()));
      }
    }
  }

  /**
   * The language control.
   *
   * A pill naming the language the reader is in, and a panel holding the three
   * SYSTEM speaks. The choices are real buttons rather than a styled list, so
   * the control works from a keyboard and reads correctly to a screen reader —
   * and `data-sy-lang` is what the shell's one click handler acts on, exactly
   * as it did when this was a bare row of buttons.
   */
  function languageSwitchHtml() {
    var active = localeOf(SY_LANG);
    return '<div class="sy-langs' + (SY.langOpen ? ' is-open' : '') + '">'
      + '<button class="sy-lang-pick" type="button" data-sy-langs'
      + ' aria-expanded="' + (SY.langOpen ? 'true' : 'false') + '" aria-label="SYSTEM language">'
      + navIcon('__lang', '⊕')
      + '<span data-no-i18n>' + esc(active[1]) + '</span>'
      + '<span class="sy-lang-ch">' + navIcon('__chevron', '⌄') + '</span></button>'
      + '<div class="sy-lang-menu" role="group">'
      + SY_LOCALES.map(function (l) {
        return '<button class="sy-lang' + (l[0] === SY_LANG ? ' is-on' : '') + '" type="button"'
          + ' data-sy-lang="' + l[0] + '" lang="' + l[0] + '" data-no-i18n'
          + ' aria-pressed="' + (l[0] === SY_LANG ? 'true' : 'false') + '">' + esc(l[1]) + '</button>';
      }).join('')
      + '</div></div>';
  }

  function api(path, opts) {
    var base = (typeof FAM_CONFIG !== 'undefined' && FAM_CONFIG.API_BASE)
      ? FAM_CONFIG.API_BASE : '/api/v1';
    var token = '';
    try { token = (window.State && window.State.token) || localStorage.getItem('familista_token') || ''; } catch (_) {}
    return fetch(base + path, Object.assign({
      headers: Object.assign(
        { 'Content-Type': 'application/json' },
        token ? { Authorization: 'Bearer ' + token } : {},
      ),
      credentials: 'include',
    }, opts || {})).catch(function (e) {
      // The request never reached the server: said as such, not as a refusal or an unreadable answer.
      try { e.network = true; } catch (_) { /* a frozen error still rejects */ }
      throw e;
    }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (body) {
        if (!r.ok) {
          // The status travels with the error: 401 and 403 end a load, and nothing retries them on its own.
          var err = new Error((body && (body.message || body.error)) || ('HTTP ' + r.status));
          err.status = r.status;
          throw err;
        }
        return body && body.data != null ? body.data : body;
      });
    });
  }

  // ── the module list, mirroring the server's ───────────────────────────────
  // Icons and grouping are the interface's; readiness comes from the server, so
  // a module that stops being instrumented says so here without an edit.
  var MODULES = [
    ['infrastructure', 'Platform & Infrastructure', '▤', 'SYSTEM'],
    ['overview', 'Overview', '◎', 'SYSTEM'],
    ['clubs', 'Club Management', '⬢', 'SYSTEM'],
    ['people', 'People & Access', '⚇', 'SYSTEM'],
    ['events-control', 'Events Control Center', '◈', 'SYSTEM'],
    ['platform-analytics', 'Platform Analytics', '◫', 'INSIGHTS'],
    ['product-analytics', 'Product Analytics', '◪', 'INSIGHTS'],
    ['intelligence', 'Familista Intelligence', '✦', 'INTELLIGENCE'],
    ['agents', 'AI Agent Control', '⌬', 'INTELLIGENCE'],
    ['models', 'Model Management', '⚗', 'INTELLIGENCE'],
    ['governance', 'Global Governance', '⚖', 'GOVERNANCE'],
    ['approvals', 'Approval Center', '✓', 'GOVERNANCE'],
    ['data-pulse', 'Live Data Flow', '⇝', 'PLATFORM'],
    ['health', 'Platform Health', '♥', 'PLATFORM'],
    ['security', 'Security Center', '⛨', 'PLATFORM'],
    ['audit', 'Audit Center', '☰', 'PLATFORM'],
    ['data-archive', 'Data & Archive', '⛁', 'CONTINUITY'],
    ['backup', 'Backup & Recovery', '↻', 'CONTINUITY'],
    ['lab', 'Innovation Lab', '⚛', 'INNOVATION'],
    ['experiments', 'Experiments', '⚖', 'INNOVATION'],
    ['flags', 'Feature Flags', '⚑', 'INNOVATION'],
    ['releases', 'Release Management', '⇪', 'INNOVATION'],
    ['automation', 'Automation', '⚙', 'OPERATIONS'],
    ['notifications', 'Notifications', '◔', 'OPERATIONS'],
    ['integrations', 'Integrations', '⇄', 'OPERATIONS'],
    ['settings', 'Platform Settings', '⚙', 'OPERATIONS'],
  ];
  var GROUP_ORDER = ['SYSTEM', 'INSIGHTS', 'INTELLIGENCE', 'GOVERNANCE', 'PLATFORM',
    'CONTINUITY', 'INNOVATION', 'OPERATIONS'];
  var GROUP_LABEL = {
    SYSTEM: 'System', INSIGHTS: 'Insights', INTELLIGENCE: 'Intelligence',
    GOVERNANCE: 'Governance', PLATFORM: 'Platform', CONTINUITY: 'Continuity',
    INNOVATION: 'Innovation', OPERATIONS: 'Operations',
  };

  /**
   * The rail's drawing, per module.
   *
   * A name from `public/system/system-icons.js`, which the top bar and the Live
   * Data Flow board draw from as well — one icon set in SYSTEM, so a drawing
   * cannot mean one thing in the navigation and another on a board. The glyph
   * in the list above is the fallback for a browser that fails to load the set.
   */
  var NAV_ICON = {
    infrastructure: 'infrastructure', overview: 'overview', clubs: 'clubs', people: 'users', 'events-control': 'calendar',
    'platform-analytics': 'analytics', 'product-analytics': 'product',
    intelligence: 'ai', agents: 'agents', models: 'registry',
    governance: 'governance', approvals: 'approvals',
    'data-pulse': 'rate', health: 'health', security: 'security', audit: 'audit',
    'data-archive': 'database', backup: 'backup',
    lab: 'lab', experiments: 'experiments', flags: 'flags', releases: 'releases',
    automation: 'automation', notifications: 'notifications',
    integrations: 'integrations', settings: 'settings',
    __home: 'home', __search: 'search', __bell: 'notifications', __lang: 'globe',
    __trace: 'rate', __chevron: 'chevron',
  };

  /** The build, drawn at the foot of the rail. Never translated. */
  var SY_BUILD = 'v1.0.0 Enterprise';

  /** One icon, from the shared set, falling back to the list's own glyph. */
  function navIcon(key, glyph) {
    try {
      if (typeof window.syIcon === 'function') return window.syIcon(NAV_ICON[key] || 'system');
    } catch (_) { /* the set is optional */ }
    return glyph;
  }

  function readinessOf(key) {
    var list = (SY.overview && SY.overview.modules) || (SY.modules || []);
    var hit = list.filter(function (m) { return m.key === key; })[0];
    return hit || null;
  }

  // ── shell ─────────────────────────────────────────────────────────────────
  function railHtml() {
    var groups = GROUP_ORDER.map(function (g) {
      var items = MODULES.filter(function (m) { return m[3] === g; });
      if (!items.length) return '';
      return '<div class="sy-nav-group">' + esc(GROUP_LABEL[g]) + '</div>'
        + items.map(function (m) {
          var r = readinessOf(m[0]);
          var tag = '';
          if (r && r.readiness === 'PARTIAL') tag = '<span class="sy-nav-tag sy-nav-tag--partial">partial</span>';
          if (r && r.readiness === 'NOT_INSTRUMENTED') tag = '<span class="sy-nav-tag sy-nav-tag--none">no data</span>';
          return '<button class="sy-nav-item' + (SY.module === m[0] ? ' is-on' : '') + '" type="button"'
            + ' data-sy-go="' + esc(m[0]) + '" aria-current="' + (SY.module === m[0] ? 'page' : 'false') + '">'
            + '<span class="sy-nav-ic">' + navIcon(m[0], m[2]) + '</span><span>' + esc(m[1]) + '</span>' + tag
            + '</button>';
        }).join('');
    }).join('');

    return '<aside class="sy-rail">'
      + '<div class="sy-brand"><div class="sy-brand-mark">F</div>'
      + '<div class="sy-brand-txt"><b>FAMILISTA</b><span>Football connects the world</span></div></div>'
      + (window.famOwnerHome ? window.famOwnerHome({ hook: 'data-sy-home' }) : '')
      + '<nav class="sy-nav">' + groups + '</nav>'
      // The build, pinned to the bottom of the rail. An operator reading a
      // screen in an incident needs to know which build they are reading.
      + '<div class="sy-rail-foot"><div class="sy-brand-mark sy-brand-mark--sm">F</div>'
      + '<div class="sy-brand-txt"><b>FAMILISTA</b>'
      + '<span data-no-i18n>' + esc(SY_BUILD) + '</span></div></div>'
      + '</aside>';
  }

  /**
   * The platform's own state, in the top bar, derived from what SYSTEM knows.
   *
   * Not decoration and not a constant: it reads the platform signals — the same
   * rows the Overview lists — and says which of three things is true. Before
   * they have been read it says so rather than claiming everything is fine,
   * because a green light nobody measured is the most expensive kind of lie a
   * control surface can tell.
   */
  function platformStateHtml() {
    var list = SY.signals;
    if (!list) {
      return '<div class="sy-state sy-state--idle"><span class="sy-dot"></span>'
        + '<div class="sy-state-t"><b>Checking systems</b><i>Platform signals not read yet</i></div></div>';
    }
    var loud = list.filter(function (sig) { return sig.severity === 'WARNING' || sig.severity === 'ATTENTION'; });
    if (!loud.length) {
      return '<div class="sy-state sy-state--ok"><span class="sy-dot sy-dot--ok"></span>'
        + '<div class="sy-state-t"><b>System Operational</b><i>All systems running normally</i></div></div>';
    }
    // WARNING is red and ATTENTION is amber, the same two words the Overview's
    // signal list uses. A colour means the same thing on both screens or it
    // means nothing on either.
    var loudest = loud.filter(function (sig) { return sig.severity === 'WARNING'; }).length;
    return '<button class="sy-state sy-state--' + (loudest ? 'warn' : 'attn') + '" type="button"'
      + ' data-sy-go="overview">'
      + '<span class="sy-dot sy-dot--' + (loudest ? 'bad' : 'warn') + '"></span>'
      + '<div class="sy-state-t"><b>Attention required</b>'
      + '<i>' + esc(String(loud.length)) + ' open platform signals</i></div></button>';
  }

  function topHtml() {
    var who = SY.who || {};
    var name = '';
    try {
      var u = window.State && window.State.user;
      name = u ? ((u.firstName || '') + ' ' + (u.lastName || '')).trim() || u.email : '';
    } catch (_) {}
    // Two letters where there are two words, one where there is not. An avatar
    // is a handle on an account, so it is drawn from the account.
    var parts = String(name || 'Familista').trim().split(/\s+/);
    var initials = (parts.length > 1
      ? parts[0].charAt(0) + parts[parts.length - 1].charAt(0)
      : parts[0].slice(0, 2)).toUpperCase();
    // SYSTEM states platform authority and nothing else. A club role is not an
    // authority on this screen — a club owner reaches none of SYSTEM — so the
    // labels a club shell would draw ("Club Owner", "Club Staff") are never
    // drawn here. Either the account owns the platform or it does not.
    var level = who.isPlatformOwner ? 'Platform Owner' : 'No platform authority';
    var signals = (SY.signals || []).length;

    return '<header class="sy-top">'
      + '<div class="sy-search"><span class="sy-search-ic">' + navIcon('__search', '⌕') + '</span>'
      + '<input type="search" placeholder="Search anything in System…" value="' + esc(SY.search) + '" data-sy-search>'
      + '<span class="sy-kbd" data-no-i18n>⌘K</span></div>'
      + '<div class="sy-top-actions">'
      + languageSwitchHtml()
      // The live request trace. SYSTEM's, and drawn only inside a shell that
      // `paint` refuses to build for anybody without platform authority — and
      // behind that, every route it calls is refused by assertPlatformOwner, so
      // the control is a convenience and the server is the guard.
      + (who.isPlatformOwner
        ? '<button class="sy-icon-btn sy-trace-btn" type="button" data-sy-trace title="Live request trace">'
          + navIcon('__trace', '◉') + '</button>'
        : '')
      + '<button class="sy-icon-btn" type="button" data-sy-go="notifications" title="Signals">'
      + navIcon('__bell', '◔')
      + (signals ? '<span class="sy-badge" data-no-i18n>' + signals + '</span>' : '') + '</button>'
      + platformStateHtml()
      + '<div class="sy-user"><div class="sy-user-av" data-no-i18n>' + esc(initials) + '</div>'
      + '<div class="sy-user-t"><b data-user-content>' + esc(name || 'Familista') + '</b>'
      + '<span>' + esc(level) + '</span></div>'
      + '<span class="sy-user-ch">' + navIcon('__chevron', '⌄') + '</span></div>'
      + '</div></header>';
  }

  // ── overview ──────────────────────────────────────────────────────────────
  function greeting() {
    var h = new Date().getHours();
    return h < 12 ? 'Good Morning' : h < 18 ? 'Good Afternoon' : 'Good Evening';
  }

  // ── metrics ───────────────────────────────────────────────────────────────
  // Every figure carries where it came from. LIVE is one aggregate over one
  // table; DERIVED is a real count under a definition somebody chose; an
  // absent one renders as "—" and says what would measure it. The badge is
  // not decoration — an operator acting on "Active Today" needs to know it
  // counts sign-ins rather than live sessions before they act.
  function sourceChip(m) {
    if (!m || !m.source) return '';
    var label = m.source === 'NOT_INSTRUMENTED' ? 'no data' : m.source.toLowerCase();
    var cls = m.source === 'LIVE' ? 'live' : m.source === 'DERIVED' ? 'derived' : 'none';
    return '<span class="sy-src sy-src--' + cls + '" title="' + esc(m.how || '') + '">' + esc(label) + '</span>';
  }

  function kpiHtml(icon, label, m, note, go) {
    var v = metric(m);
    var tag = go ? 'button' : 'div';
    var attrs = go ? ' type="button" data-sy-go="' + esc(go) + '"' : '';
    return '<' + tag + ' class="sy-kpi' + (go ? ' is-live' : '') + '"' + attrs + '>'
      + '<div class="sy-kpi-h"><span class="sy-kpi-ic">' + icon + '</span>'
      + '<span>' + esc(label) + '</span>' + sourceChip(m) + '</div>'
      + '<b class="' + (v.none ? 'is-none' : '') + '">' + esc(v.text) + '</b>'
      + '<i>' + esc(v.none ? v.why : (note || (m && m.how) || '')) + '</i>'
      + (go ? '<span class="sy-kpi-go">→</span>' : '')
      + '</' + tag + '>';
  }

  // ── quick actions ─────────────────────────────────────────────────────────
  // The command area. Each entry names a real action or is disabled with the
  // reason it is not available — there is no third kind. `act` is either a
  // module to open (navigation is a real action) or a handler below.
  var QUICK_ACTIONS = [
    ['＋', 'Create Club', 'LIVE', 'create-club',
      'Creates the club with no owner and invites the president you name. You are never made its owner.'],
    ['✉', 'Invite President', 'LIVE', 'go:clubs',
      'A president is invited as part of creating a club, and re-invited from that club\'s setup panel.'],
    ['⚇', 'Manage People & Access', 'LIVE', 'go:people', 'Identity, memberships and invitations across every club.'],
    ['⬢', 'Clubs Management', 'LIVE', 'go:clubs', 'Every club, with what the platform can count about it.'],
    ['⚛', 'New Experiment', 'LIVE', 'new-experiment', 'Registers an experiment in this environment.'],
    ['⚑', 'Feature Flags', 'LIVE', 'go:flags', 'Enable, disable and target a flag. Takes effect immediately.'],
    ['⌬', 'Open AI Control', 'LIVE', 'go:agents', 'Agents, tools, autonomy and the global kill switch.'],
    ['✓', 'Pending Approvals', 'LIVE', 'go:approvals', 'High-risk agent actions waiting for a person.'],
    ['⛨', 'Security Center', 'LIVE', 'go:security', 'Access denials, sign-in failures and suspicious payloads.'],
    ['⚗', 'Innovation Lab', 'LIVE', 'go:lab', 'Test privately before anybody else sees it.'],
    ['⇪', 'Release Control', 'NOT_AVAILABLE', null,
      'Releases are deployed by the hosting platform. Familista has no promote or roll-back hook yet.'],
  ];

  function quickActionsHtml() {
    return '<section class="sy-panel sy-command">'
      + '<div class="sy-panel-h"><h2>Quick Actions</h2><span>every control here performs a real change</span></div>'
      + '<div class="sy-qa">' + QUICK_ACTIONS.map(function (a) {
        var live = a[2] === 'LIVE';
        return '<button class="sy-qa-btn' + (live ? '' : ' is-off') + '" type="button"'
          + (live ? ' data-sy-act="' + esc(a[3]) + '"' : ' disabled')
          + ' title="' + esc(a[4]) + '">'
          + '<span class="sy-qa-ic">' + a[0] + '</span>'
          + '<span class="sy-qa-txt"><b>' + esc(a[1]) + '</b>'
          + '<i class="sy-chip sy-chip--' + (live ? 'live' : 'none') + '">' + esc(live ? 'LIVE' : 'NOT AVAILABLE') + '</i></span>'
          + '</button>';
      }).join('') + '</div></section>';
  }

  // ── control widgets ───────────────────────────────────────────────────────
  // Compact operational state, each with the control that changes it. The
  // kill switch is a real switch: it is never drawn as decoration.
  function widgetsHtml(o) {
    var caps = SY.capabilities || {};
    var ks = caps.killSwitch || { engaged: false, reason: null };
    var env = o.environment || (caps.environment || 'PREVIEW');
    var envs = ['PRODUCTION', 'STAGING', 'LAB', 'PREVIEW'];

    var ai = '<div class="sy-widget"><div class="sy-widget-h"><b>Autonomous AI Actions</b>'
      + '<span class="sy-chip sy-chip--' + (ks.engaged ? 'none' : 'live') + '">' + (ks.engaged ? 'STOPPED' : 'RUNNING') + '</span></div>'
      + '<p>' + esc(ks.engaged ? (ks.reason || 'The kill switch is engaged. Reading and recommending continue.')
        : 'Agents may act within their autonomy level. Reading and recommending are never stopped.') + '</p>'
      + '<button class="sy-btn ' + (ks.engaged ? 'sy-btn--ok' : 'sy-btn--danger') + '" type="button"'
      + ' data-sy-kill="' + (ks.engaged ? 'release' : 'engage') + '">'
      + (ks.engaged ? 'Release the stop' : 'Stop autonomous actions') + '</button></div>';

    var envW = '<div class="sy-widget"><div class="sy-widget-h"><b>Environment</b></div>'
      + '<div class="sy-envs">' + envs.map(function (e) {
        return '<span class="sy-env' + (e === env ? ' is-on' : '') + '">' + esc(e) + '</span>';
      }).join('') + '</div>'
      + '<p>Flags, experiments and agent autonomy are evaluated against this environment.</p></div>';

    var wcount = function (title, m, note, go, cta) {
      var v = metric(m);
      return '<div class="sy-widget"><div class="sy-widget-h"><b>' + esc(title) + '</b>' + sourceChip(m) + '</div>'
        + '<div class="sy-widget-n' + (v.none ? ' is-none' : '') + '">' + esc(v.text) + '</div>'
        + '<p>' + esc(v.none ? v.why : note) + '</p>'
        + (go ? '<button class="sy-btn" type="button" data-sy-go="' + esc(go) + '">' + esc(cta) + '</button>' : '')
        + '</div>';
    };

    return '<div class="sy-widgets">' + ai + envW
      + wcount('Experiments running', o.innovation.experimentsRunning, 'Registered in this instance and in the RUNNING state.', 'experiments', 'Open experiments')
      + wcount('Feature flags on', o.innovation.flagsOn, 'Enabled and reaching this environment right now.', 'flags', 'Open flags')
      + wcount('Pending approvals', o.governance.pendingApprovals, 'High-risk agent actions queued for a person.', 'approvals', 'Review')
      + wcount('Security alerts · 24h', o.security.alertsToday, 'Severity WARN or CRITICAL.', 'security', 'Inspect')
      + '</div>';
  }

  /** An analytics panel with nothing behind it yet — and no invented curve. */
  function pendingAnalytics(title, span, m, module) {
    return '<section class="sy-panel"><div class="sy-panel-h"><h2>' + esc(title) + '</h2><span>' + esc(span) + '</span></div>'
      + '<div class="sy-pending">'
      + '<div class="sy-pending-bars">'
      + '<i></i><i></i><i></i><i></i><i></i><i></i><i></i>'
      + '</div>'
      + '<b>Analytics instrumentation pending</b>'
      + '<span>' + esc((m && m.unavailable) || 'No event stream is connected yet.')
      + ' Nothing is estimated here — an invented curve is worse than an empty panel.</span>'
      + '<button class="sy-btn" type="button" data-sy-go="' + esc(module) + '">Configure Analytics</button>'
      + '</div></section>';
  }

  // ── the create-club drawer ────────────────────────────────────────────────
  // A drawer rather than a page: creating a club is a platform action, and the
  // platform owner never leaves SYSTEM to perform it. It is `position: fixed`
  // and animates on opacity and transform only, so opening it moves nothing
  // underneath.
  function createClubDrawerHtml() {
    var field = function (name, label, type, required, hint) {
      return '<label class="sy-field"><span>' + esc(label) + (required ? ' *' : '') + '</span>'
        + '<input type="' + type + '" name="' + name + '"' + (required ? ' required' : '')
        + (hint ? ' placeholder="' + esc(hint) + '"' : '') + '></label>';
    };
    return '<div class="sy-scrim" data-sy-close></div>'
      + '<aside class="sy-drawer" role="dialog" aria-modal="true" aria-label="Create club">'
      + '<header class="sy-drawer-h"><div><b>Create Club</b>'
      + '<span>The club is created with no owner. You are not made its president.</span></div>'
      + '<button class="sy-icon-btn" type="button" data-sy-close aria-label="Close">✕</button></header>'
      + '<form class="sy-drawer-b" data-sy-create-club>'
      + '<div class="sy-fieldset"><h3>Club</h3>'
      + field('name', 'Club name', 'text', true, '')
      + field('shortName', 'Display / short name', 'text', false, '')
      + field('country', 'Country', 'text', false, 'Germany')
      + field('city', 'City', 'text', true, '')
      + field('timezone', 'Time zone', 'text', false, 'Europe/Berlin')
      + field('defaultLocale', 'Default locale', 'text', false, 'de-DE')
      + field('contactEmail', 'Contact email', 'email', false, '')
      + field('websiteUrl', 'Website', 'url', false, '')
      + '</div>'
      + '<div class="sy-fieldset"><h3>President</h3>'
      + '<p class="sy-note">They receive an invitation and set their own password. You will never see it, '
      + 'and you are not asked to create one.</p>'
      + field('firstName', 'First name', 'text', true, '')
      + field('lastName', 'Last name', 'text', true, '')
      + field('email', 'Email', 'email', true, '')
      + '</div>'
      + '<div class="sy-drawer-f">'
      + '<button class="sy-btn sy-btn--ghost" type="button" data-sy-close>Cancel</button>'
      + '<button class="sy-btn" type="submit">Create club and invite president</button>'
      + '</div></form></aside>';
  }

  /** SENT, FAILED, or nothing was configured. Three different answers. */
  function deliveryStatusChip(delivery) {
    var status = (delivery && delivery.status) || 'NOT_CONFIGURED';
    if (status === 'SENT') return '<span class="sy-chip sy-chip--live">SENT</span>';
    if (status === 'FAILED') return '<span class="sy-chip sy-chip--protected">DELIVERY FAILED</span>';
    return '<span class="sy-chip sy-chip--none">EMAIL DELIVERY NOT CONFIGURED</span>';
  }

  /** What the platform owner sees the moment a club is created. */
  function createdClubHtml(result) {
    var link = '';
    try {
      link = result.token
        ? (window.location.origin + '/invite?token=' + encodeURIComponent(result.token))
        : '';
    } catch (_) {}
    return '<div class="sy-scrim" data-sy-close></div>'
      + '<aside class="sy-drawer" role="dialog" aria-modal="true" aria-label="Club created">'
      + '<header class="sy-drawer-h"><div><b>Club created</b>'
      + '<span data-user-content>' + esc(result.setup && result.setup.name) + '</span></div>'
      + '<button class="sy-icon-btn" type="button" data-sy-close aria-label="Close">✕</button></header>'
      + '<div class="sy-drawer-b">'
      + setupSteps(result.setup)
      + '<div class="sy-fieldset"><h3>Delivery</h3>'
      + '<p class="sy-note">' + deliveryStatusChip(result.delivery) + '</p>'
      + '<p class="sy-note">' + esc(result.delivery && result.delivery.detail) + '</p>'
      // The token comes back only when the email did not carry it. A link that
      // reached the recipient's inbox does not also belong on this screen.
      + (link
        ? '<label class="sy-field"><span>Invitation link — shown once</span>'
          + '<input type="text" readonly value="' + esc(link) + '" data-sy-link data-no-i18n></label>'
          + '<div class="sy-row-btns"><button class="sy-btn" type="button" data-sy-copy>Copy link</button></div>'
        : '')
      + '</div>'
      + '<div class="sy-drawer-f">'
      + '<button class="sy-btn" type="button" data-sy-close>Done</button>'
      + '</div></div></aside>';
  }

  /**
   * Platform Activity — real sessions and events, or an honest "collecting".
   *
   * The hour bars are the last 24 hours of recorded events, bucketed in UTC.
   * When nothing has been recorded the panel keeps its shape and says so; it
   * never draws a curve it does not have.
   */
  function activityPanel(o) {
    var m = o.activity.sessionsToday;
    if (m.value == null) {
      return pendingAnalytics('Platform Activity', 'last 24 hours', m, 'platform-analytics');
    }
    return '<section class="sy-panel"><div class="sy-panel-h"><h2>Platform Activity</h2>'
      + '<span>last 24 hours</span></div>'
      + '<div class="sy-legend">'
      + '<div class="sy-legend-row"><span>Sessions today</span>' + sourceChip(m)
      + '<b data-no-i18n>' + num(m.value) + '</b></div>'
      + '<div class="sy-legend-row"><span>Active users today</span>' + sourceChip(o.activity.activeToday)
      + '<b data-no-i18n>' + num(o.activity.activeToday.value) + '</b></div>'
      + '<div class="sy-legend-row"><span>Signed in today</span>' + sourceChip(o.activity.signedInToday)
      + '<b data-no-i18n>' + num(o.activity.signedInToday.value) + '</b></div>'
      + '</div>'
      + '<button class="sy-btn" type="button" data-sy-go="platform-analytics">Open platform analytics</button>'
      + '</section>';
  }

  function topModulesPanel(o) {
    var rows = o.topModules || [];
    if (!rows.length) {
      return pendingAnalytics('Top Used Modules', 'today', o.activity.topModules, 'product-analytics');
    }
    return '<section class="sy-panel"><div class="sy-panel-h"><h2>Top Used Modules</h2>'
      + '<span>today · UTC</span></div>'
      + barsHtml(rows, function (r) { return r.module; }, function (r) { return r.opens; })
      + '<button class="sy-btn" type="button" data-sy-go="product-analytics">Open product analytics</button>'
      + '</section>';
  }

  function overviewHtml() {
    var o = SY.overview;
    if (!o) return skeleton();
    var name = '';
    try { var u = window.State && window.State.user; name = (u && u.firstName) || ''; } catch (_) {}

    var ownerless = (o.clubs.withoutOwner && o.clubs.withoutOwner.value) || 0;
    var healthy = ownerless === 0;
    var now = new Date();

    var kpis = [
      kpiHtml('⬢', 'Total Clubs', o.clubs.total, null, 'clubs'),
      kpiHtml('◉', 'Active Clubs', o.clubs.active, null, 'clubs'),
      kpiHtml('⚇', 'Total Users', o.people.users, null, 'people'),
      kpiHtml('◔', 'Active Today', o.activity.activeToday, null, 'people'),
      kpiHtml('♛', 'Presidents', o.people.owners, null, 'people'),
      kpiHtml('⚒', 'Staff', o.people.staff, null, 'people'),
      kpiHtml('⚽', 'Players', o.players.total, null, 'clubs'),
      kpiHtml('⚿', 'Memberships', o.access.activeMemberships, null, 'people'),
      kpiHtml('✉', 'Pending Invitations', o.access.pendingInvitations, null, 'people'),
      kpiHtml('⊘', 'Suspended Memberships', o.access.suspendedMemberships, null, 'people'),
      kpiHtml('✓', 'Pending Approvals', o.governance.pendingApprovals, null, 'approvals'),
      kpiHtml('⛨', 'Security Alerts · 7d', o.security.alertsThisWeek, null, 'security'),
    ].join('');

    // Users by role, from real membership counts. Every category is a counted
    // number; the percentage is arithmetic on those numbers and nothing else.
    var owners = (o.people.owners && o.people.owners.value) || 0;
    var staff = (o.people.staff && o.people.staff.value) || 0;
    var viewers = (o.people.viewers && o.people.viewers.value) || 0;
    var admins = (o.people.platformAdmins && o.people.platformAdmins.value) || 0;
    var totalRoles = owners + staff + viewers + admins;
    var roleRow = function (label, value, colour, how) {
      var pct = totalRoles ? Math.round((value / totalRoles) * 100) : 0;
      var w = totalRoles ? Math.max(2, Math.round((value / totalRoles) * 100)) : 0;
      return '<div class="sy-legend-row" title="' + esc(how) + '"><i data-fs="background:' + colour + '"></i>'
        + '<span>' + esc(label) + '</span>'
        + '<span class="sy-legend-bar"><b data-fs="width:' + w + '%;background:' + colour + '"></b></span>'
        + '<b>' + num(value) + (totalRoles ? ' (' + pct + '%)' : '') + '</b></div>';
    };

    var caps = SY.capabilities;
    var capStrip = caps
      ? '<span class="sy-chip sy-chip--live">' + caps.summary.LIVE + ' live</span> '
        + '<span class="sy-chip sy-chip--partial">' + caps.summary.PARTIAL + ' partial</span> '
        + '<span class="sy-chip sy-chip--none">' + caps.summary.NOT_AVAILABLE + ' not available</span>'
      : '';

    return '<div class="sy-crumb">SYSTEM / OVERVIEW</div>'
      + '<div class="sy-hero"><div class="sy-hero-txt">'
      + '<h1>' + esc(greeting()) + ', <em data-user-content>' + esc(name || 'Owner') + '</em></h1>'
      + '<p>Here\'s what\'s happening across Familista today.</p></div>'
      + '<div class="sy-hero-side">'
      + '<div class="sy-clock" data-no-i18n>' + esc(now.toDateString()) + '<br>' + esc(now.toLocaleTimeString()) + '</div>'
      + '<div class="sy-status"><span class="sy-dot ' + (healthy ? 'sy-dot--ok' : 'sy-dot--warn') + '"></span>'
      + '<div class="sy-status-txt"><span>Platform status</span><b>' + (healthy ? 'Healthy' : 'Attention') + '</b>'
      + '<i data-no-i18n>' + esc(o.environment) + ' · ' + esc(o.generatedAt.slice(11, 19)) + ' UTC</i></div>'
      + '<button class="sy-btn" type="button" data-sy-go="agents">Open Command Center →</button></div>'
      + '</div></div>'

      + quickActionsHtml()

      + '<div class="sy-kpis">' + kpis + '</div>'

      + widgetsHtml(o)

      + '<div class="sy-grid sy-grid--3">'
      + activityPanel(o)
      + topModulesPanel(o)
      + '<section class="sy-panel"><div class="sy-panel-h"><h2>Users by Role</h2><span>counted, not sampled</span></div>'
      + '<div class="sy-legend">'
      + roleRow('Platform Owners & Admins', admins, 'var(--sy-cyan)', 'COUNT(PlatformAdmin) where isActive')
      + roleRow('Presidents', owners, 'var(--sy-violet)', 'Active memberships with role CLUB_OWNER')
      + roleRow('Staff', staff, 'var(--sy-ok)', 'Active memberships with any other role')
      + roleRow('Normal Users — no membership', viewers, 'var(--sy-accent)', 'Active accounts with no active membership anywhere')
      + '</div>'
      + '<button class="sy-btn" type="button" data-sy-go="people">Open People &amp; Access</button>'
      + '</section>'
      + '</div>'

      + '<section class="sy-panel"><div class="sy-panel-h"><h2>What\'s happening now?</h2><span>' + capStrip + '</span></div>'
      + signalsHtml() + '</section>'

      + cap3dPanelHtml()

      + '<div class="sy-cards">'
      + cardHtml('clubs', '⬢', 'Clubs', 'Inspect every club', 'rgba(59,130,246,.16)')
      + cardHtml('people', '⚇', 'People & Access', 'Identity, memberships, invitations', 'rgba(167,139,250,.16)')
      + cardHtml('intelligence', '✦', 'Intelligence', 'Gateway, models, agents', 'rgba(248,113,113,.14)')
      + cardHtml('governance', '⚖', 'Governance', 'Policy, consent, retention', 'rgba(251,191,36,.14)')
      + cardHtml('lab', '⚛', 'Innovation Lab', 'Test privately', 'rgba(34,211,238,.14)')
      + cardHtml('audit', '☰', 'Audit Center', 'Who changed what', 'rgba(52,211,153,.14)')
      + '</div>';
  }

  // ── THE CAPABILITY REGISTRY in 3D (docs/experience-upgrade/ROADMAP.md, W7) ─
  //
  // What SYSTEM can do, as the capability registry the server serves declares it
  // (GET /system/capabilities), handed to the owner rooms' one district engine
  // (public/infrastructure-city/city-3d.js): a group of the rail is a plot, a
  // registered capability a tower on it. Colour is whether it is live, partial
  // or not available; height is the risk the registry declares (safe, sensitive,
  // critical, protected). Nothing is measured here and nothing is drawn that the
  // registry does not hold. No road: it declares no relationship between
  // capabilities. Off until the owner asks, so the Overview runs no canvas by
  // default; without WebGL the module pages' Controls tables say the same.

  var SY3D = { api: null, gen: 0 };
  var SY3D_KINDS = ['group', 'live', 'partial', 'none'];
  var RISK_RANK = { SAFE: 1, SENSITIVE: 2, CRITICAL: 3, PROTECTED: 4 };

  function moduleOf(key) { return MODULES.filter(function (m) { return m[0] === key; })[0] || null; }
  function cap3dKind(c) { return c.status === 'LIVE' ? 'live' : c.status === 'PARTIAL' ? 'partial' : 'none'; }
  /** Three units of plinth and four per declared risk tier; a tier the registry does not name is the plinth alone. */
  function cap3dHeight(c) { return 3 + (RISK_RANK[c && c.risk] || 0) * 4; }

  function cap3dData(list) {
    var by = {};
    list.forEach(function (c) { var m = moduleOf(c.module), g = m ? m[3] : 'OTHER'; (by[g] = by[g] || []).push(c); });
    return {
      districts: GROUP_ORDER.concat(['OTHER']).filter(function (g) { return by[g]; }).map(function (g) {
        return { id: 'group:' + g, name: T(GROUP_LABEL[g] || 'Other'), kind: 'group', futures: [],
          comps: by[g].map(function (c) { return { id: c.key, name: T(c.label), kind: cap3dKind(c), h: cap3dHeight(c) }; }) };
      }),
      roads: []
    };
  }

  function cap3dPanelHtml() {
    var caps = SY.capabilities;
    var list = caps && caps.capabilities || [];
    var head = '<div class="sy-panel-h"><h2>Capability registry</h2><span>what SYSTEM can do, as the registry declares it</span></div>';
    if (!caps) return '<section class="sy-panel">' + head + skeleton(90) + '</section>';
    if (!list.length) return '<section class="sy-panel">' + head + emptyState('No capability is registered', 'A capability appears here once the registry declares it.') + '</section>';
    var toggle = '<button class="sy-btn sy-btn--ghost" type="button" data-sy-cap3d aria-pressed="' + SY.cap3d + '">'
      + (SY.cap3d ? 'Hide the 3D view' : 'Show in 3D') + '</button>';
    if (!SY.cap3d) {
      return '<section class="sy-panel sy-cap3d">' + head
        + '<p class="sy-cap3d-intro">Each registered capability as a tower: colour for whether it is live, height for the risk the registry declares.</p>'
        + toggle + '</section>';
    }
    var tally = { live: 0, partial: 0, none: 0 };
    list.forEach(function (c) { tally[cap3dKind(c)]++; });
    var keys = [['live', 'LIVE'], ['partial', 'PARTIAL'], ['none', 'NOT AVAILABLE']].map(function (k) {
      return '<li class="sy-3d-legend-i"><i class="sy-3d-key sy-3d-sw--' + k[0] + '" aria-hidden="true"></i><span>' + k[1] + '</span>'
        + '<b data-no-i18n>' + num(tally[k[0]]) + '</b></li>';
    }).join('');
    return '<section class="sy-panel sy-cap3d">' + head + toggle
      + '<div class="sy-3d-slot"></div>'
      + '<p class="sy-3d-caption">Height: the risk the registry declares, from safe to protected. Colour: whether the capability is live. Each plot is a group of the rail.</p>'
      + '<ul class="sy-3d-legend" aria-label="What a tower’s colour means">' + keys + '</ul>'
      + '<div class="sy-3d-pick" aria-live="polite">' + cap3dPickHtml(list) + '</div>'
      + '</section>';
  }

  function cap3dPickHtml(list) {
    var c = (list || []).filter(function (x) { return x.key === SY.cap3dPick; })[0];
    if (!c) return emptyState('No capability selected', 'Select a tower to read what the registry says about that capability.');
    var m = moduleOf(c.module);
    return '<div class="sy-3d-card">'
      + '<div class="sy-3d-card-h"><b>' + esc(c.label) + '</b>'
      + '<span class="sy-chip sy-chip--' + cap3dKind(c) + '">' + esc(c.status.replace('_', ' ')) + '</span>'
      + '<span class="sy-chip sy-chip--' + esc(String(c.risk).toLowerCase()) + '">' + esc(c.risk) + '</span></div>'
      + '<p>' + esc(c.note || '') + '</p>'
      + (c.endpoint ? '<code class="sy-3d-ep" data-no-i18n>' + esc(c.endpoint) + '</code>' : '')
      + (m ? '<button class="sy-btn" type="button" data-sy-go="' + esc(m[0]) + '">Open this module</button>' : '')
      + '</div>';
  }

  /** Each kind's colour as this stylesheet resolves it, laid over the stage's own background. */
  function cap3dPalette(holder) {
    var out = {}, bg = [7, 11, 20];
    SY3D_KINDS.forEach(function (k) {
      var sw = document.createElement('i'); sw.className = 'sy-3d-sw sy-3d-sw--' + k; sw.setAttribute('aria-hidden', 'true'); holder.appendChild(sw);
      var m = /rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?/.exec(window.getComputedStyle(sw).color || '');
      holder.removeChild(sw);
      if (!m) return;
      var a = m[4] == null ? 1 : /%$/.test(m[4]) ? parseFloat(m[4]) / 100 : parseFloat(m[4]);
      out[k] = [1, 2, 3].map(function (i, j) { return Math.round(parseFloat(m[i]) * a + bg[j] * (1 - a)); });
    });
    return out;
  }

  function cap3dDispose() { SY3D.gen++; if (SY3D.api) { try { SY3D.api.dispose(); } catch (_) { /* already gone */ } SY3D.api = null; } }

  /** Put the stage in the slot the page just drew, keeping the one already running when the paint lifted it out. */
  function cap3dPlace(host, keep) {
    var slot = host.querySelector('.sy-3d-slot');
    var list = SY.capabilities && SY.capabilities.capabilities || [];
    if (!slot || SY.module !== 'overview' || !SY.cap3d || !list.length) { cap3dDispose(); return; }
    var holder = keep || document.createElement('div'); holder.className = 'sy-3d-host';
    slot.parentNode.replaceChild(holder, slot);
    if (SY3D.api && !SY3D.api.isDisposed() && holder.contains(SY3D.api.element)) { SY3D.api.setCity(cap3dData(list)); SY3D.api.select(SY.cap3dPick); return; }
    cap3dDispose();
    var tok = SY3D.gen;
    function go3(ok) {
      if (tok !== SY3D.gen || !document.body.contains(holder)) return;
      var api = ok && window.FamCity3D ? window.FamCity3D.mount(holder, {
        city: cap3dData(list), palette: cap3dPalette(holder),
        label: T('The capability registry in 3D: each group of the rail a plot, each capability a tower. Drag to orbit, scroll to zoom, select a tower to read what the registry says.'),
        provenance: T('From the capability registry the server serves; nothing here is measured'),
        onPick: function (id) { cap3dPick(host, id); }
      }) : null;
      if (!api) { holder.innerHTML = '<p class="sy-3d-none">' + esc(T('3D is not available on this device; each module’s Controls table lists the same capabilities.')) + '</p>'; return; }
      SY3D.api = api; holder.__sy3d = api; api.select(SY.cap3dPick);
    }
    var load = window._famLoad3DStage, script = window._famScript;
    if (typeof load !== 'function' || typeof script !== 'function') { go3(false); return; }
    load(function (ok) { if (!ok) { go3(false); return; } if (window.FamCity3D) { go3(true); return; } script('/infrastructure-city/city-3d.js', function (ok2) { go3(ok2); }); });
  }

  /** A tower was selected: the one region that changed is the card under the stage. */
  function cap3dPick(host, id) {
    var list = SY.capabilities && SY.capabilities.capabilities || [];
    if (!list.some(function (x) { return x.key === id; })) return;
    SY.cap3dPick = id;
    var region = host.querySelector('.sy-3d-pick');
    if (!region) return;
    region.innerHTML = cap3dPickHtml(list);
    try { syTranslate(region); } catch (_) {}
  }

  function cardHtml(key, icon, title, sub, bg) {
    return '<button class="sy-card" type="button" data-sy-go="' + esc(key) + '">'
      + '<span class="sy-card-ic" data-fs="background:' + bg + '">' + icon + '</span>'
      + '<b>' + esc(title) + '</b><span>' + esc(sub) + '</span>'
      + '<span class="sy-card-cta">Open →</span></button>';
  }

  function signalsHtml() {
    var list = SY.signals;
    if (!list) return skeleton(80);
    if (!list.length) {
      return emptyState('Nothing needs attention',
        'No club is without a president, no invitation is about to lapse, no approval is queued and autonomous AI actions are running normally.');
    }
    var icon = { INFO: '◔', ATTENTION: '⚠', WARNING: '⛨' };
    return '<div class="sy-signals">' + list.map(function (s) {
      var tone = s.severity.toLowerCase();
      // Every signal names what the reader does about it, and the button goes
      // there. A feed with no way to act on any row is a worry list.
      return '<div class="sy-signal sy-signal--' + tone + '">'
        + '<div class="sy-signal-h"><span class="sy-signal-ic sy-signal-ic--' + tone + '">' + (icon[s.severity] || '◔') + '</span>'
        + '<b>' + esc(s.title) + '</b></div><p>' + esc(s.detail) + '</p>'
        + '<button class="sy-btn sy-btn--sm" type="button" data-sy-go="' + esc(s.module) + '">'
        + esc(s.action || 'Open') + ' →</button></div>';
    }).join('') + '</div>';
  }

  function approvalsHtml() {
    var a = SY.approvals;
    if (!a) return moduleHeader('approvals') + skeleton(120);
    if (a.unavailable) {
      return moduleHeader('approvals')
        + '<section class="sy-panel">' + emptyState('Approval queue unavailable', a.unavailable) + '</section>'
        + capabilityTable('approvals');
    }
    if (!a.requests.length) {
      return moduleHeader('approvals')
        + '<section class="sy-panel">' + emptyState('Nothing is waiting for approval',
          'No high-risk agent action is queued. Requests appear here the moment an agent asks for one.') + '</section>'
        + capabilityTable('approvals');
    }
    return moduleHeader('approvals')
      + '<section class="sy-panel"><div class="sy-panel-h"><h2>Waiting for a person</h2>'
      + '<span>' + a.requests.length + ' request(s)</span></div>'
      + '<div class="sy-table-wrap"><table class="sy-table">'
      + '<thead><tr><th>Agent</th><th>Kind</th><th>Club</th><th>Requested</th><th>Expires</th></tr></thead><tbody>'
      + a.requests.map(function (r) {
        return '<tr><td><b>' + esc(r.agent) + '</b></td><td>' + esc(r.kind) + '</td>'
          + '<td data-user-content>' + esc(r.clubId) + '</td>'
          + '<td data-no-i18n>' + esc(String(r.createdAt).slice(0, 16).replace('T', ' ')) + '</td>'
          + '<td data-no-i18n>' + esc(String(r.expiresAt).slice(0, 16).replace('T', ' ')) + '</td></tr>';
      }).join('') + '</tbody></table></div></section>'
      + capabilityTable('approvals');
  }

  function emptyState(title, detail) {
    return '<div class="sy-empty"><b>' + esc(title) + '</b><span>' + esc(detail || '') + '</span></div>';
  }
  function skeleton(h) {
    return '<div class="sy-skel" data-fs="height:' + (h || 140) + 'px"></div>';
  }

  // ── module pages ──────────────────────────────────────────────────────────
  function capabilityTable(moduleKey) {
    var caps = SY.capabilities;
    if (!caps) return skeleton(90);
    var rows = caps.capabilities.filter(function (c) { return c.module === moduleKey; });
    if (!rows.length) return '';
    return '<section class="sy-panel"><div class="sy-panel-h"><h2>Controls</h2>'
      + '<span>what this module can actually do</span></div><div class="sy-table-wrap"><table class="sy-table">'
      + '<thead><tr><th>Action</th><th>Status</th><th>Risk</th><th>Detail</th></tr></thead><tbody>'
      + rows.map(function (c) {
        var chip = c.status === 'LIVE' ? 'live' : c.status === 'PARTIAL' ? 'partial' : 'none';
        return '<tr><td><b>' + esc(c.label) + '</b></td>'
          + '<td><span class="sy-chip sy-chip--' + chip + '">' + esc(c.status.replace('_', ' ')) + '</span></td>'
          + '<td><span class="sy-chip sy-chip--' + c.risk.toLowerCase() + '">' + esc(c.risk) + '</span></td>'
          + '<td>' + esc(c.note) + (c.endpoint ? ' <code data-fs="opacity:.6">' + esc(c.endpoint) + '</code>' : '') + '</td></tr>';
      }).join('') + '</tbody></table></div></section>';
  }

  function moduleHeader(key) {
    var m = MODULES.filter(function (x) { return x[0] === key; })[0] || [key, key, '◎'];
    var r = readinessOf(key);
    var chip = r ? (r.readiness === 'LIVE' ? 'live' : r.readiness === 'PARTIAL' ? 'partial' : 'none') : 'none';
    return '<div class="sy-crumb">SYSTEM / ' + esc(m[1].toUpperCase()) + '</div>'
      + '<div class="sy-hero"><div class="sy-hero-txt"><h1>' + esc(m[1]) + '</h1>'
      + '<p>' + esc((r && r.backing) || '') + '</p></div>'
      + '<div class="sy-hero-side">'
      + (r ? '<span class="sy-chip sy-chip--' + chip + '">' + esc(r.readiness.replace('_', ' ')) + '</span>' : '')
      + '</div></div>';
  }

  // ── club onboarding ───────────────────────────────────────────────────────
  // A club is created here and owned by somebody else. The four steps below
  // are the whole of it, and none of them is ticked because the previous one
  // was: each reads a fact the server checked.
  function setupSteps(setup) {
    if (!setup) return '';
    var st = setup.steps || {};
    var step = function (label, done, note) {
      return '<div class="sy-step' + (done ? ' is-done' : '') + '">'
        + '<span class="sy-step-tick">' + (done ? '✓' : '○') + '</span>'
        + '<span class="sy-step-txt"><b>' + esc(label) + '</b>'
        + '<i>' + esc(done ? 'Done' : (note || 'Pending')) + '</i></span></div>';
    };
    return '<div class="sy-steps">'
      + step('Club created', !!st.clubCreated, '')
      + step('President invited', !!st.presidentInvited, 'No invitation is out')
      + step('President accepted', !!st.presidentAccepted, 'The invited person has not accepted yet')
      + step('Club activation', !!st.clubActivated, 'A club activates when it has an active president')
      + '</div>';
  }

  /**
   * Whether the invitation email got out — a different fact from whether the
   * invitation is valid, and drawn as a different chip so the two can never be
   * read as one. A FAILED delivery next to a PENDING invitation is the normal,
   * correct state when a provider is down.
   */
  function deliveryChip(setup) {
    var p = (setup && setup.president) || {};
    var mail = (setup && setup.email) || {};
    if (!mail.configured) {
      return '<span class="sy-chip sy-chip--none" title="' + esc(mail.problem || '') + '">EMAIL DELIVERY NOT CONFIGURED</span>';
    }
    var d = p.deliveryState;
    if (!d || d === 'CREATED') return '<span class="sy-chip sy-chip--none">NOT SENT</span>';
    if (d === 'QUEUED') return '<span class="sy-chip sy-chip--partial">SENDING</span>';
    if (d === 'SENT') {
      return '<span class="sy-chip sy-chip--live" title="' + esc('Delivered through ' + (p.deliveryProvider || 'the configured provider')) + '">SENT</span>';
    }
    return '<span class="sy-chip sy-chip--protected" title="' + esc(p.deliveryFailureCode || '') + '">FAILED</span>';
  }

  function deliveryNote(setup) {
    var p = (setup && setup.president) || {};
    var mail = (setup && setup.email) || {};
    if (!mail.configured) {
      return '<p class="sy-note">' + esc(mail.problem || '')
        + ' The invitation is still valid, single-use and expiring — nothing was emailed, and nothing claims to have been.</p>';
    }
    if (p.deliveryState === 'SENT') {
      return '<p class="sy-note">Delivered through ' + esc(p.deliveryProvider || 'the configured provider')
        + '. The link is in their inbox and is not shown here — it is single-use, and it belongs to them.</p>';
    }
    if (p.deliveryState === 'FAILED') {
      return '<p class="sy-note">The provider did not accept the message'
        + (p.deliveryFailureCode ? ' (' + esc(p.deliveryFailureCode) + ')' : '')
        + '. The invitation is unaffected and still valid. Resending mints a new link and tries again.</p>';
    }
    return '';
  }

  /** The president panel for one club: pending controls, or the active person. */
  function presidentPanel(setup) {
    if (!setup) return '';
    var p = setup.president || {};
    var head = '<div class="sy-panel-h"><h2>President</h2>'
      + '<span class="sy-chip sy-chip--' + (p.state === 'ACTIVE' ? 'live' : p.state === 'INVITED' ? 'partial' : 'none') + '">'
      + esc(p.state === 'ACTIVE' ? 'ACTIVE' : p.state === 'INVITED' ? 'INVITATION PENDING' : 'NO PRESIDENT') + '</span></div>';

    if (p.state === 'ACTIVE') {
      return '<section class="sy-panel">' + head
        + '<div class="sy-pres"><b data-user-content>' + esc(p.name || p.email || '') + '</b>'
        + '<span data-user-content>' + esc(p.email || '') + '</span></div>'
        + '<p class="sy-note">This club has a president. Replacing an active president removes somebody\'s '
        + 'authority over their own club, so it is not a SYSTEM control — the club\'s own last-owner '
        + 'protection is the only path.</p>'
        + '<div class="sy-row-btns">'
        + '<button class="sy-btn" type="button" data-sy-go="people">Inspect president</button>'
        + '<button class="sy-btn sy-btn--ghost" type="button" data-sy-go="people">View membership</button>'
        + '<button class="sy-btn sy-btn--ghost" type="button" data-sy-go="audit">View audit</button>'
        + '</div></section>';
    }

    if (p.state === 'INVITED') {
      return '<section class="sy-panel">' + head
        + '<div class="sy-pres"><b data-user-content>' + esc(p.email || '') + '</b>'
        + '<span>Invitation pending' + (p.invitationExpiresAt
          ? ' · expires <span data-no-i18n>' + esc(String(p.invitationExpiresAt).slice(0, 10)) + '</span>' : '') + '</span>'
        + '<div class="sy-delivery">' + deliveryChip(setup)
        + (p.deliveryAttempts ? '<span class="sy-delivery-n" data-no-i18n>' + num(p.deliveryAttempts) + '×</span>' : '')
        + '</div></div>'
        + deliveryNote(setup)
        + '<div class="sy-row-btns">'
        + '<button class="sy-btn" type="button" data-sy-act="president-resend:' + esc(setup.clubId) + '">Resend invite</button>'
        + '<button class="sy-btn sy-btn--danger" type="button" data-sy-act="president-revoke:' + esc(setup.clubId) + '">Revoke invite</button>'
        + '<button class="sy-btn sy-btn--ghost" type="button" data-sy-act="president-replace:' + esc(setup.clubId) + '">Replace president invite</button>'
        + '</div></section>';
    }

    return '<section class="sy-panel">' + head
      + emptyState('No president has been invited',
        'This club cannot be run by anybody until a president accepts. It stays PENDING_SETUP until then.')
      + '<div class="sy-row-btns">'
      + '<button class="sy-btn" type="button" data-sy-act="president-replace:' + esc(setup.clubId) + '">Invite a president</button>'
      + '</div></section>';
  }

  /**
   * A club's lifecycle, exactly as the database holds it.
   *
   * This was a three-way ternary — ACTIVE, PRESIDENT_INVITED, and everything
   * else — written when those were the only three states there were. When
   * DEACTIVATED and ARCHIVED were added to `ClubLifecycle`, they fell into the
   * "everything else" arm and SYSTEM reported an archived club as PENDING
   * SETUP: not a stale read, not a cache, not a transformation on the server,
   * which returns `Club.lifecycle` verbatim — a display default that had
   * quietly become a lie.
   *
   * So the map is explicit, and there is NO catch-all that names a state. A
   * value this table does not know is shown as itself, which reads as odd and
   * is therefore fixed, rather than as a plausible state that is wrong. That is
   * the whole lesson of the bug: the safe fallback for a status chip is the raw
   * value, never a state somebody might believe.
   *
   * Lifecycle is the club's own operational state and nothing else. Whether it
   * has a president is a separate fact in a separate column — never inferred
   * from this, and this never inferred from it.
   */
  var LIFECYCLE_CHIPS = {
    ACTIVE:            { cls: 'live',      label: 'ACTIVE' },
    PRESIDENT_INVITED: { cls: 'partial',   label: 'PRESIDENT INVITED' },
    PENDING_SETUP:     { cls: 'none',      label: 'PENDING SETUP' },
    DEACTIVATED:       { cls: 'protected', label: 'DEACTIVATED' },
    ARCHIVED:          { cls: 'safe',      label: 'ARCHIVED' },
  };

  function lifecycleChip(life) {
    var key = String(life == null ? '' : life);
    var chip = LIFECYCLE_CHIPS[key];
    if (!chip) chip = { cls: 'none', label: key || '—' };
    return '<span class="sy-chip sy-chip--' + chip.cls + '">' + esc(chip.label) + '</span>';
  }

  // ── analytics ─────────────────────────────────────────────────────────────
  // Two pages over one pipeline. Everything drawn here is an aggregate the
  // server computed; nothing is estimated, and a figure with no data behind it
  // says "collecting" rather than showing a zero.
  function ms(v) {
    if (v == null) return '—';
    var s = Math.round(v / 1000);
    if (s < 60) return s + 's';
    var m = Math.floor(s / 60);
    if (m < 60) return m + 'm ' + (s % 60) + 's';
    return Math.floor(m / 60) + 'h ' + (m % 60) + 'm';
  }
  function delta(now_, before) {
    if (before == null || before === 0) return '';
    var pct = Math.round(((now_ - before) / before) * 100);
    var cls = pct > 0 ? 'up' : pct < 0 ? 'down' : '';
    return '<span class="sy-delta sy-delta--' + cls + '" data-no-i18n>'
      + (pct > 0 ? '+' : '') + pct + '%</span>';
  }

  /** A bar chart with no library: real values, one axis, honest zero. */
  function barsHtml(rows, labelOf, valueOf, note) {
    if (!rows || !rows.length) return emptyState('Collecting data', note || 'Nothing has been recorded for this window yet.');
    var max = 0;
    rows.forEach(function (r) { max = Math.max(max, valueOf(r)); });
    return '<div class="sy-bars">' + rows.map(function (r) {
      var v = valueOf(r);
      var w = max ? Math.max(1, Math.round((v / max) * 100)) : 0;
      return '<div class="sy-bar-row"><span data-user-content>' + esc(labelOf(r)) + '</span>'
        + '<span class="sy-bar"><i data-fs="width:' + w + '%"></i></span>'
        + '<b data-no-i18n>' + num(v) + '</b></div>';
    }).join('') + '</div>';
  }

  var WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

  /** Environment + window filters. Production is the default, always. */
  function analyticsFilters() {
    var envs = ['PRODUCTION', 'STAGING', 'LAB', 'PREVIEW'];
    var ranges = [[7, '7 days'], [30, '30 days'], [90, '90 days']];
    return '<div class="sy-filters">'
      + '<div class="sy-filter-group" role="group" aria-label="Environment">'
      + envs.map(function (e) {
        return '<button class="sy-filter' + (SY.analyticsEnv === e ? ' is-on' : '') + '" type="button"'
          + ' data-sy-aenv="' + e + '" data-no-i18n>' + e + '</button>';
      }).join('') + '</div>'
      + '<div class="sy-filter-group" role="group" aria-label="Range">'
      + ranges.map(function (r) {
        return '<button class="sy-filter' + (SY.analyticsDays === r[0] ? ' is-on' : '') + '" type="button"'
          + ' data-sy-adays="' + r[0] + '">' + esc(r[1]) + '</button>';
      }).join('') + '</div></div>';
  }

  function platformAnalyticsHtml() {
    var a = SY.platformAnalytics;
    if (!a) return moduleHeader('platform-analytics') + analyticsFilters() + skeleton(200);
    var act = a.active || {}, r = a.rhythm || {}, ret = a.retention || {}, cl = a.clubs || {}, ac = a.activity || {};

    var kpis = '<div class="sy-kpis">'
      + '<div class="sy-kpi"><div class="sy-kpi-h"><span class="sy-kpi-ic">◔</span><span>DAU</span>'
      + '<span class="sy-src sy-src--derived" title="' + esc(act.definitions && act.definitions.dau) + '">derived</span></div>'
      + '<b data-no-i18n>' + num(act.dau) + '</b><i>' + delta(act.dau, act.dauPrevious) + ' vs the previous day</i></div>'
      + '<div class="sy-kpi"><div class="sy-kpi-h"><span class="sy-kpi-ic">◑</span><span>WAU</span>'
      + '<span class="sy-src sy-src--derived" title="' + esc(act.definitions && act.definitions.wau) + '">derived</span></div>'
      + '<b data-no-i18n>' + num(act.wau) + '</b><i>' + delta(act.wau, act.wauPrevious) + ' vs the previous 7 days</i></div>'
      + '<div class="sy-kpi"><div class="sy-kpi-h"><span class="sy-kpi-ic">●</span><span>MAU</span>'
      + '<span class="sy-src sy-src--derived" title="' + esc(act.definitions && act.definitions.mau) + '">derived</span></div>'
      + '<b data-no-i18n>' + num(act.mau) + '</b><i>' + delta(act.mau, act.mauPrevious) + ' vs the previous 30 days</i></div>'
      + '<div class="sy-kpi"><div class="sy-kpi-h"><span class="sy-kpi-ic">⧗</span><span>Average session</span>'
      + '<span class="sy-src sy-src--live">live</span></div>'
      + '<b data-no-i18n>' + esc(ms(ac.averageSessionMs)) + '</b><i>Over the last 24 hours</i></div>'
      + '<div class="sy-kpi"><div class="sy-kpi-h"><span class="sy-kpi-ic">⬢</span><span>Active clubs today</span>'
      + '<span class="sy-src sy-src--derived">derived</span></div>'
      + '<b data-no-i18n>' + num(cl.activeToday) + '</b><i>Clubs with at least one event today</i></div>'
      + '<div class="sy-kpi"><div class="sy-kpi-h"><span class="sy-kpi-ic">◫</span><span>Sessions · 24h</span>'
      + '<span class="sy-src sy-src--live">live</span></div>'
      + '<b data-no-i18n>' + num(ac.sessions) + '</b><i>' + num(ac.events) + ' events recorded</i></div>'
      + '</div>';

    var retentionPanel = '<section class="sy-panel"><div class="sy-panel-h"><h2>Retention</h2>'
      + '<span>' + esc(ret.cohortDay ? 'cohort of ' + ret.cohortDay : 'no cohort yet') + '</span></div>'
      + (ret.collecting && ret.day1 == null
        ? emptyState('Collecting data', ret.collecting)
        : '<div class="sy-legend">'
          + '<div class="sy-legend-row"><span>Day 1</span><b data-no-i18n>' + (ret.day1 == null ? '—' : ret.day1 + '%') + '</b></div>'
          + '<div class="sy-legend-row"><span>Day 7</span><b data-no-i18n>' + (ret.day7 == null ? '—' : ret.day7 + '%') + '</b></div>'
          + '<div class="sy-legend-row"><span>Day 30</span><b data-no-i18n>' + (ret.day30 == null ? '—' : ret.day30 + '%') + '</b></div>'
          + '</div><p class="sy-note">Of the ' + num(ret.cohortSize) + ' user(s) first seen on that day, how many returned. '
          + (ret.collecting ? esc(ret.collecting) : '') + '</p>')
      + '</section>';

    return moduleHeader('platform-analytics') + analyticsFilters() + kpis
      + '<div class="sy-grid sy-grid--2">'
      + '<section class="sy-panel"><div class="sy-panel-h"><h2>Peak hours</h2><span>UTC</span></div>'
      + barsHtml(r.hours, function (h) { return String(h.hour).padStart(2, '0') + ':00'; }, function (h) { return h.events; })
      + '</section>'
      + '<section class="sy-panel"><div class="sy-panel-h"><h2>Peak days</h2><span>UTC</span></div>'
      + barsHtml(r.weekdays, function (d) { return WEEKDAYS[d.weekday] || String(d.weekday); }, function (d) { return d.events; })
      + '</section>'
      + '</div>'
      + '<div class="sy-grid sy-grid--2">'
      + '<section class="sy-panel"><div class="sy-panel-h"><h2>Daily active users</h2>'
      + '<span>' + esc((a.query && a.query.days) || 30) + ' days</span></div>'
      + barsHtml(r.daily, function (d) { return d.day; }, function (d) { return d.uniqueUsers; })
      + '</section>'
      + retentionPanel
      + '</div>'
      + '<div class="sy-grid sy-grid--2">'
      + '<section class="sy-panel"><div class="sy-panel-h"><h2>Usage by role</h2><span>events recorded</span></div>'
      + barsHtml(a.roles && a.roles.roles, function (x) { return x.dimension; }, function (x) { return x.events; },
        'Roles appear here once accounts in them use Familista.')
      + '</section>'
      + '<section class="sy-panel"><div class="sy-panel-h"><h2>Club activity</h2>'
      + '<span>' + num(cl.activeThisWeek) + ' active this week</span></div>'
      + barsHtml(cl.clubs, function (c) { return c.dimension; }, function (c) { return c.events; },
        'Counts and ids only. No club content is reachable through this surface.')
      + '</section>'
      + '</div>'
      + retentionNote(a.policy)
      + capabilityTable('platform-analytics');
  }

  function retentionNote(policy) {
    if (!policy) return '';
    return '<section class="sy-panel"><div class="sy-panel-h"><h2>Analytics retention</h2>'
      + '<span data-no-i18n>' + esc(policy.source && policy.source.raw) + '</span></div>'
      + '<div class="sy-legend">'
      + '<div class="sy-legend-row"><span>Raw events kept</span><b data-no-i18n>' + num(policy.rawDays) + ' days</b></div>'
      + '<div class="sy-legend-row"><span>Daily rollups kept</span><b data-no-i18n>' + num(policy.rollupDays) + ' days</b></div>'
      + '</div><p class="sy-note">' + esc(policy.note) + '</p></section>';
  }

  function productAnalyticsHtml() {
    var a = SY.productAnalytics;
    if (!a) return moduleHeader('product-analytics') + analyticsFilters() + skeleton(200);
    var mods = (a.modules && a.modules.modules) || [];
    var users = (a.modules && a.modules.activeUsers) || 0;

    var table = mods.length
      ? '<div class="sy-table-wrap"><table class="sy-table"><thead><tr>'
        + '<th>Module</th><th>Opens</th><th>Unique users</th><th>Total time</th><th>Average</th><th>Adoption</th><th>Trend</th>'
        + '</tr></thead><tbody>'
        + mods.map(function (m) {
          return '<tr><td><b data-user-content>' + esc(m.module) + '</b></td>'
            + '<td data-no-i18n>' + num(m.opens) + '</td>'
            + '<td data-no-i18n>' + num(m.uniqueUsers) + '</td>'
            + '<td data-no-i18n>' + esc(ms(m.totalDurationMs)) + '</td>'
            + '<td data-no-i18n>' + esc(ms(m.averageDurationMs)) + '</td>'
            + '<td data-no-i18n>' + (m.adoption == null ? '—' : m.adoption + '%') + '</td>'
            + '<td data-no-i18n>' + (m.trend == null ? '—' : (m.trend > 0 ? '+' : '') + m.trend + '%') + '</td></tr>';
        }).join('') + '</tbody></table></div>'
      : emptyState('Collecting data',
        'No module has been opened in this window yet. Usage appears here as soon as somebody uses Familista.');

    var least = mods.slice().sort(function (x, y) { return x.opens - y.opens; }).slice(0, 8);

    return moduleHeader('product-analytics') + analyticsFilters()
      + '<section class="sy-panel"><div class="sy-panel-h"><h2>Module usage</h2>'
      + '<span>' + num(users) + ' active user(s) in this window</span></div>' + table + '</section>'
      + '<div class="sy-grid sy-grid--2">'
      + '<section class="sy-panel"><div class="sy-panel-h"><h2>Most used</h2><span>by opens</span></div>'
      + barsHtml(mods.slice(0, 8), function (m) { return m.module; }, function (m) { return m.opens; })
      + '</section>'
      + '<section class="sy-panel"><div class="sy-panel-h"><h2>Least used</h2><span>by opens</span></div>'
      + barsHtml(least, function (m) { return m.module; }, function (m) { return m.opens; },
        'A module with no opens at all does not appear here — it appears nowhere, which is the finding.')
      + '</section>'
      + '</div>'
      + '<section class="sy-panel"><div class="sy-panel-h"><h2>User journeys</h2>'
      + '<span>first five modules of a session</span></div>'
      + ((a.journeys && a.journeys.paths && a.journeys.paths.length)
        ? '<div class="sy-journeys">' + a.journeys.paths.map(function (p) {
          return '<div class="sy-journey"><span data-user-content>' + esc(p.path) + '</span>'
            + '<b data-no-i18n>' + num(p.sessions) + '</b></div>';
        }).join('') + '</div>'
          + '<p class="sy-note">Built from module keys only. No page content, no ids and nothing anybody typed.</p>'
        : emptyState('Collecting data', 'A journey appears once a session has opened more than one module.'))
      + '</section>'
      + retentionNote(a.policy)
      + capabilityTable('product-analytics');
  }

  function clubsHtml() {
    if (!SY.clubs) return moduleHeader('clubs') + skeleton();

    // The club the reader opened, if any: its setup state and its president.
    var open = SY.clubSetup
      ? '<section class="sy-panel"><div class="sy-panel-h"><h2>Setup</h2>'
        + '<span data-user-content>' + esc(SY.clubSetup.name) + '</span></div>'
        + setupSteps(SY.clubSetup)
        + (SY.clubSetup.blocking ? '<p class="sy-note">' + esc(SY.clubSetup.blocking) + '</p>' : '')
        + '</section>' + presidentPanel(SY.clubSetup)
      : '';

    var rows = SY.clubs.length
      ? '<div class="sy-table-wrap"><table class="sy-table"><thead><tr>'
        + '<th>Club</th><th>Lifecycle</th><th>Teams</th><th>Players</th><th>Memberships</th><th>Ownership</th><th></th></tr></thead><tbody>'
        + SY.clubs.map(function (c) {
          return '<tr><td><b data-user-content>' + esc(c.name) + '</b>'
            + (c.pendingPresidentEmail
              ? '<br><span data-fs="opacity:.6" data-user-content>' + esc(c.pendingPresidentEmail) + '</span>' : '')
            + '</td>'
            + '<td>' + lifecycleChip(c.lifecycle) + '</td>'
            + '<td>' + num(c.teams) + '</td><td>' + num(c.players) + '</td><td>' + num(c.activeMemberships) + '</td>'
            + '<td>' + (c.hasOwner
              ? '<span class="sy-chip sy-chip--live">president active</span>'
              : '<span class="sy-chip sy-chip--protected">no president</span>') + '</td>'
            + '<td><button class="sy-btn sy-btn--sm" type="button" data-sy-act="club-setup:' + esc(c.id) + '">Open setup</button></td>'
            + '</tr>';
        }).join('') + '</tbody></table></div>'
      : emptyState('No clubs yet', 'A club appears here as soon as one exists.');

    return moduleHeader('clubs')
      + '<section class="sy-panel sy-command"><div class="sy-panel-h"><h2>Bring a club onto Familista</h2>'
      + '<span>the platform owner never becomes the club owner</span></div>'
      + '<p class="sy-note">A club is created with no owner and stays PENDING_SETUP until the person you name '
      + 'accepts their invitation and signs in with a password only they know. You are not made its president, '
      + 'not even temporarily.</p>'
      + '<div class="sy-row-btns"><button class="sy-btn" type="button" data-sy-act="create-club">＋ Create Club</button></div>'
      + '</section>'
      + open
      + '<section class="sy-panel"><div class="sy-panel-h"><h2>Every club</h2>'
      + '<span>' + SY.clubs.length + ' total</span></div>' + rows + '</section>'
      + capabilityTable('clubs');
  }

  // People & Access is its own workspace (public/system/people-center.js): it
  // keeps its own DOM, filters and page across SYSTEM repaints, and is handed
  // this host after every paint by syncPeopleCenter() below.
  function peopleHtml() {
    return moduleHeader('people') + '<div id="pc-host"></div>';
  }

  // The Events Control Center is a room of its own (public/events/events-control.js), handed this host after every
  // paint by syncEventsControl() below, as People & Access is.
  function eventsControlHtml() {
    return moduleHeader('events-control') + '<div id="evc-host"></div>';
  }

  /** The way into the AI Agents Operations Room: a room of its own, read-only, beside this one. */
  function agentsRoomLink() {
    return '<section class="sy-panel sy-room-link"><div class="sy-panel-h"><h2>AI Agents Operations Room</h2>'
      + '<span class="sy-chip sy-chip--safe">READ-ONLY</span></div>'
      + '<p class="sy-room-link-p">Every agent in the Agent Registry, by domain and scope: its manifest, what it may do and touch, '
      + 'who answers for it, and whether the registry still agrees with what runs.</p>'
      + '<button class="sy-btn" type="button" data-sy-room="agents-room">Open the Operations Room</button></section>';
  }

  // ── the emergency stop (FLEAO L1) ─────────────────────────────────────────
  // Global, per agent or per loop; "stop actions" refuses writes, "halt" stops agents at their next step. Every
  // process reads it from the database (GET /system/agents/stop), so what is drawn here is what every worker obeys.
  // Engaging needs a reason; so does releasing, and a release resumes nothing.
  function stopScopeHtml(scope, st) {
    if (scope === 'global') return '<b>Every agent</b>';
    var isAgent = scope.indexOf('agent:') === 0;
    var id = scope.slice(isAgent ? 6 : 5);
    var a = isAgent ? ((st && st.agents) || []).filter(function (x) { return x.id === id; })[0] : null;
    return '<span class="sy-stop-kind">' + (isAgent ? 'Agent' : 'Loop') + '</span> '
      + (a ? '<b data-user-content>' + esc(a.title) + '</b> ' : '') + '<code>' + esc(id) + '</code>';
  }
  function stopWhen(iso) {
    var d = iso ? new Date(iso) : null;
    if (!d || isNaN(d.getTime())) return '—';
    try { return d.toLocaleString(SY_LANG, { dateStyle: 'medium', timeStyle: 'short' }); } catch (_) { return d.toISOString().slice(0, 16).replace('T', ' '); }
  }
  function emergencyStopHtml() {
    var st = SY.stop;
    var head = '<div class="sy-panel-h"><h2>Emergency stop</h2><span class="sy-chip sy-chip--critical">CRITICAL</span></div>';
    if (!st) return '<section class="sy-panel sy-stop" aria-busy="true">' + head + skeleton(172) + '</section>';
    var active = st.active || [];
    var unknown = st.status !== 'KNOWN';
    var global = active.filter(function (a) { return a.scope === 'global'; })[0] || null;
    var state = unknown
      ? '<p class="sy-stop-state sy-stop-state--crit" role="status"><b>Every agent is stopped: the stop\'s state cannot be confirmed.</b>'
        + '<span>Fail-closed. Agents stay stopped until the record can be read and verified again; nothing resumes on its own.</span>'
        + '<code>' + esc(st.cause || 'UNAVAILABLE') + '</code></p>'
      : global
        ? '<p class="sy-stop-state sy-stop-state--crit" role="status"><b>' + (global.strength === 'HALT' ? 'Every agent is halted.' : 'Autonomous actions are stopped on every agent.') + '</b>'
          + '<span>' + (global.strength === 'HALT' ? 'Agents stop at their next step, reading and drafting included.' : 'Reading and drafting continue; nothing is written on an agent\'s behalf.') + '</span></p>'
        : active.length
          ? '<p class="sy-stop-state sy-stop-state--warn" role="status"><b>Some agents or loops are stopped.</b><span>Everything else acts within its permissions.</span></p>'
          : '<p class="sy-stop-state" role="status"><b>No stop is engaged.</b><span>Agents act within their permissions, and every action still waits for a person\'s approval.</span></p>';
    var rows = active.length
      ? '<div class="sy-table-wrap"><table class="sy-table sy-stop-table"><thead><tr><th>Scope</th><th>Strength</th><th>Reason</th><th>Engaged</th><th><span class="sy-sr">Release</span></th></tr></thead><tbody>'
        + active.map(function (a) {
          return '<tr><td>' + stopScopeHtml(a.scope, st) + '</td>'
            + '<td><span class="sy-chip ' + (a.strength === 'HALT' ? 'sy-chip--critical' : 'sy-chip--none') + '">' + (a.strength === 'HALT' ? 'Halt' : 'Stop actions') + '</span></td>'
            + '<td data-user-content>' + esc(a.reason) + '</td>'
            + '<td data-no-i18n>' + esc(stopWhen(a.engagedAt)) + '</td>'
            + '<td><button class="sy-btn sy-btn--sm" type="button" data-sy-stop-release="' + esc(a.scope) + '" aria-label="' + esc(T('Release this stop')) + '">Release</button></td></tr>';
        }).join('') + '</tbody></table></div>'
      : '';
    var controls = '<div class="sy-stop-actions">'
      + (global ? '' : '<button class="sy-btn sy-btn--danger" type="button" data-sy-kill="engage">Stop autonomous actions</button>')
      + (global && global.strength === 'HALT' ? '' : '<button class="sy-btn sy-btn--danger" type="button" data-sy-stop-halt>Halt every agent</button>')
      + '<button class="sy-btn" type="button" data-sy-stop-scoped>Stop one agent or loop</button></div>';
    var sync = '<p class="sy-stop-sync">'
      + '<span>' + (st.sync === 'REDIS_AND_POLL' ? 'Every process reads this from the database. Redis carries a change at once, and each process re-reads it on a timer.'
        : st.sync === 'POLL' ? 'Every process reads this from the database and re-reads it on a timer. Redis is not configured, so a change takes up to one timer to arrive.'
          : 'This process holds the stop in memory only.') + '</span>'
      + '<span class="sy-stop-meta" data-no-i18n>v' + esc(String(st.version)) + (st.head ? ' · ' + esc(String(st.head).slice(0, 12)) : '') + '</span></p>';
    return '<section class="sy-panel sy-stop" aria-labelledby="sy-stop-h">'
      + head.replace('<h2>', '<h2 id="sy-stop-h">') + state + rows + controls + sync + '</section>';
  }

  function agentsHtml() {
    var i = SY.intelligence;
    if (!i) return moduleHeader('agents') + agentsRoomLink() + emergencyStopHtml() + skeleton();
    var jobs = i.jobs;
    return moduleHeader('agents') + agentsRoomLink()
      + emergencyStopHtml()
      + '<div class="sy-grid sy-grid--2">'
      + '<section class="sy-panel"><div class="sy-panel-h"><h2>Agent work</h2><span>recorded jobs</span></div>'
      + (jobs
        ? '<div class="sy-legend">'
          + '<div class="sy-legend-row"><i data-fs="background:var(--sy-tx-3)"></i><span>Pending</span><b>' + num(jobs.pending) + '</b></div>'
          + '<div class="sy-legend-row"><i data-fs="background:var(--sy-accent)"></i><span>Running</span><b>' + num(jobs.running) + '</b></div>'
          + '<div class="sy-legend-row"><i data-fs="background:var(--sy-ok)"></i><span>Succeeded</span><b>' + num(jobs.succeeded) + '</b></div>'
          + '<div class="sy-legend-row"><i data-fs="background:var(--sy-danger)"></i><span>Failed</span><b>' + num(jobs.failed) + '</b></div>'
          + '</div>'
        : emptyState('No agent job history', i.unavailable || 'Nothing has run yet.'))
      + '</section>'
      + '<section class="sy-panel"><div class="sy-panel-h"><h2>Tool registry</h2><span>' + i.tools.length + ' tools</span></div>'
      + '<div class="sy-table-wrap"><table class="sy-table"><thead><tr><th>Tool</th><th>Effect</th><th>Min autonomy</th><th>Ceiling</th></tr></thead><tbody>'
      + i.tools.map(function (t) {
        var chip = t.effect === 'PROTECTED' ? 'protected' : t.effect === 'WRITE' ? 'critical' : 'safe';
        return '<tr><td><b>' + esc(t.key) + '</b></td>'
          + '<td><span class="sy-chip sy-chip--' + chip + '">' + esc(t.effect) + '</span></td>'
          + '<td>' + t.minAutonomy + '</td><td>' + esc(t.classification) + '</td></tr>';
      }).join('') + '</tbody></table></div></section>'
      + '</div>'
      + capabilityTable('agents');
  }

  function flagsHtml() {
    var inn = SY.innovation;
    if (!inn) return moduleHeader('flags') + skeleton();
    var rows = inn.flags.length
      ? '<div class="sy-table-wrap"><table class="sy-table"><thead><tr>'
        + '<th>Flag</th><th>Audience</th><th>Environments</th><th>State</th><th></th></tr></thead><tbody>'
        + inn.flags.map(function (f) {
          return '<tr><td><b>' + esc(f.key) + '</b></td>'
            + '<td><span class="sy-chip sy-chip--sensitive">' + esc(f.audience.replace(/_/g, ' ')) + '</span>'
            + (f.audience === 'PERCENTAGE_ROLLOUT' ? ' ' + (f.percentage || 0) + '%' : '') + '</td>'
            + '<td>' + esc((f.environments || []).join(', ')) + '</td>'
            + '<td>' + (f.enabled ? '<span class="sy-chip sy-chip--live">on</span>' : '<span class="sy-chip sy-chip--none">off</span>') + '</td>'
            + '<td><button class="sy-btn sy-btn--ghost" type="button" data-sy-flag="' + esc(f.key) + '"'
            + ' data-sy-enabled="' + (f.enabled ? '0' : '1') + '" data-sy-audience="' + esc(f.audience) + '">'
            + (f.enabled ? 'Disable' : 'Enable') + '</button></td></tr>';
        }).join('') + '</tbody></table></div>'
      : emptyState('No flags defined in this process',
        'A flag is defined by the platform owner and is OFF for everybody until an audience is chosen. '
        + 'Flags declared in code appear here once the process that defines them has started.');
    return moduleHeader('flags')
      + '<section class="sy-panel"><div class="sy-panel-h"><h2>Feature flags</h2>'
      + '<span>environment: ' + esc(inn.environment) + '</span></div>' + rows + '</section>'
      + capabilityTable('flags');
  }

  function experimentsHtml() {
    var inn = SY.innovation;
    if (!inn) return moduleHeader('experiments') + skeleton();
    var rows = inn.experiments.length
      ? '<div class="sy-table-wrap"><table class="sy-table"><thead><tr>'
        + '<th>Experiment</th><th>Environment</th><th>Status</th><th>Hypothesis</th><th></th></tr></thead><tbody>'
        + inn.experiments.map(function (e) {
          var next = e.status === 'DRAFT' ? 'RUNNING' : e.status === 'RUNNING' ? 'PAUSED' : e.status === 'PAUSED' ? 'RUNNING' : '';
          return '<tr><td><b>' + esc(e.title) + '</b></td><td>' + esc(e.environment) + '</td>'
            + '<td><span class="sy-chip sy-chip--sensitive">' + esc(e.status) + '</span></td>'
            + '<td>' + esc(e.hypothesis || '—') + '</td>'
            + '<td>' + (next
              ? '<button class="sy-btn sy-btn--ghost" type="button" data-sy-exp="' + esc(e.id) + '" data-sy-status="' + next + '">'
                + esc(next === 'RUNNING' ? 'Start' : 'Pause') + '</button>'
              : '') + '</td></tr>';
        }).join('') + '</tbody></table></div>'
      : emptyState('No experiments registered',
        'An experiment records a hypothesis, its metrics and its decision — and outlives the feature, '
        + 'so a rejected idea keeps the reason it was rejected.');
    return moduleHeader('experiments')
      + '<section class="sy-panel"><div class="sy-panel-h"><h2>Experiments</h2>'
      + '<span>environment: ' + esc(inn.environment) + '</span></div>' + rows + '</section>'
      + capabilityTable('experiments');
  }

  function labHtml() {
    var inn = SY.innovation;
    return moduleHeader('lab')
      + '<section class="sy-panel"><div class="sy-panel-h"><h2>Private development</h2>'
      + '<span>' + esc((inn && inn.environment) || '') + '</span></div>'
      + '<p data-fs="margin:0;font-size:12.5px;color:var(--sy-tx-2);line-height:1.6">'
      + 'A feature is hidden until somebody targets it. A flag scoped to <b>LAB</b> does not exist in production — '
      + 'not for a president, not for staff, not for a normal user, and not for you. A flag scoped to '
      + '<b>OWNER_ONLY</b> in production reaches the platform owner and nobody else. There is no path where '
      + 'forgetting to configure something turns a feature on.'
      + '</p></section>'
      + '<div class="sy-cards">'
      + cardHtml('flags', '⚑', 'Feature Flags', 'Target owner, users, clubs, percentage', 'rgba(34,211,238,.14)')
      + cardHtml('experiments', '⚖', 'Experiments', 'Hypothesis, metrics, decision', 'rgba(167,139,250,.16)')
      + cardHtml('releases', '⇪', 'Release Management', 'Stages and canary', 'rgba(59,130,246,.16)')
      + '</div>'
      + capabilityTable('lab');
  }

  function securityHtml() {
    if (!SY.security) return moduleHeader('security') + skeleton();
    var ev = SY.security.events || [];
    return moduleHeader('security')
      + '<section class="sy-panel"><div class="sy-panel-h"><h2>Security events</h2><span>' + ev.length + ' most recent</span></div>'
      + (ev.length
        ? '<div class="sy-table-wrap"><table class="sy-table"><thead><tr><th>Kind</th><th>Severity</th><th>Club</th><th>When</th></tr></thead><tbody>'
          + ev.map(function (e) {
            var chip = e.severity === 'CRITICAL' ? 'protected' : e.severity === 'HIGH' ? 'critical' : 'safe';
            return '<tr><td><b>' + esc(e.kind) + '</b></td>'
              + '<td><span class="sy-chip sy-chip--' + chip + '">' + esc(e.severity) + '</span></td>'
              + '<td>' + esc(e.clubId || '—') + '</td><td>' + esc(String(e.createdAt).slice(0, 19).replace('T', ' ')) + '</td></tr>';
          }).join('') + '</tbody></table></div>'
        : emptyState('No security events recorded', 'Tenant mismatches, failed logins and suspicious payloads appear here.'))
      + '</section>' + capabilityTable('security');
  }

  function auditHtml() {
    if (!SY.audit) return moduleHeader('audit') + skeleton();
    var rows = SY.audit.rows || [];
    return moduleHeader('audit')
      + '<section class="sy-panel"><div class="sy-panel-h"><h2>Audit trail</h2><span>' + rows.length + ' most recent</span></div>'
      + (rows.length
        ? '<div class="sy-table-wrap"><table class="sy-table"><thead><tr><th>Action</th><th>Club</th><th>Actor</th><th>Reason</th><th>When</th></tr></thead><tbody>'
          + rows.map(function (r) {
            return '<tr><td><b>' + esc(r.action) + '</b></td><td>' + esc(r.clubId || '—') + '</td>'
              + '<td>' + esc(r.actorUserId || 'system') + '</td><td>' + esc(r.reason || '—') + '</td>'
              + '<td>' + esc(String(r.createdAt).slice(0, 19).replace('T', ' ')) + '</td></tr>';
          }).join('') + '</tbody></table></div>'
        : emptyState('Nothing audited yet', 'Membership and invitation changes appear here with actor, before and after.'))
      + '</section>' + capabilityTable('audit');
  }

  /** Any module with no page of its own: its readiness, its controls, honestly. */
  function genericHtml(key) {
    var r = readinessOf(key);
    return moduleHeader(key)
      + (r && r.readiness === 'NOT_INSTRUMENTED'
        ? '<section class="sy-panel">' + emptyState('Not instrumented yet', r.backing) + '</section>'
        : '')
      + (capabilityTable(key) || (r && r.readiness !== 'NOT_INSTRUMENTED'
        ? '<section class="sy-panel">' + emptyState('No controls yet', (r && r.backing) || '') + '</section>' : ''));
  }

  function contentHtml() {
    if (SY.error) {
      return '<section class="sy-panel">' + emptyState('SYSTEM is the platform owner\'s', SY.error) + '</section>';
    }
    switch (SY.module) {
      case 'overview': return overviewHtml();
      case 'platform-analytics': return platformAnalyticsHtml();
      case 'product-analytics': return productAnalyticsHtml();
      case 'clubs': return clubsHtml();
      case 'people': return peopleHtml();
      case 'events-control': return eventsControlHtml();
      case 'agents': case 'intelligence': case 'models': return agentsHtml();
      case 'flags': return flagsHtml();
      case 'experiments': return experimentsHtml();
      case 'lab': return labHtml();
      case 'approvals': return approvalsHtml();
      case 'security': return securityHtml();
      case 'audit': return auditHtml();
      case 'data-pulse': return dataPulseHtml();
      default: return genericHtml(SY.module);
    }
  }

  /**
   * Live Data Flow.
   *
   * The panel itself lives in `data-pulse.js`, which owns its own stream,
   * buffer and animation. This returns the host it mounts into and nothing
   * else — a live view that repainted whenever SYSTEM repainted would cancel
   * every dot in flight.
   */
  function dataPulseHtml() {
    return '<div id="dp-host" class="sy-panel-plain"></div>';
  }

  /**
   * Hand the panel its host once the markup is actually in the document, and
   * take the stream down when the owner navigates away.
   *
   * Called from the render path below. Unmounting matters: an SSE connection
   * left open for a screen nobody is looking at is a connection the server is
   * holding for nothing.
   */
  function syncDataPulse() {
    var mounting = SY.module === 'data-pulse';
    try {
      if (mounting && typeof window.dpMount === 'function') window.dpMount('dp-host');
      else if (!mounting && typeof window.dpUnmount === 'function') window.dpUnmount();
    } catch (_) { /* the panel is optional; SYSTEM still works without it */ }
  }

  /** The same hand-over for People & Access: mounted while it is the module, released otherwise. */
  function syncPeopleCenter() {
    try {
      if (SY.module === 'people' && typeof window.pcMount === 'function') window.pcMount('pc-host');
      else if (typeof window.pcUnmount === 'function') window.pcUnmount();
    } catch (_) { /* the workspace is optional; SYSTEM still works without it */ }
  }

  /** And for the Events Control Center. */
  function syncEventsControl() {
    try {
      if (SY.module === 'events-control' && typeof window.evcMount === 'function') window.evcMount('evc-host');
      else if (typeof window.evcUnmount === 'function') window.evcUnmount();
    } catch (_) { /* the room is optional; SYSTEM still works without it */ }
  }

  // ── who is asking ─────────────────────────────────────────────────────────
  // SYSTEM asks the server who the reader is once per session, and nothing else
  // is requested until the answer is an explicit yes. `SY.auth` is one of:
  //   unknown    — not asked yet in this session
  //   checking   — asked; one request, shared by every caller that is waiting
  //   owner      — isPlatformOwner === true: the shell, and the reads behind it
  //   denied     — isPlatformOwner === false
  //   refused    — the server refused the question itself (403)
  //   signed-out — the server does not know this session (401)
  //   offline    — the request never reached the server
  //   failed     — the server answered with an error
  //   invalid    — the server answered without a boolean isPlatformOwner
  // Every answer but `checking` holds for the session: nothing asks again until
  // the reader presses Try again, signs out, or somebody else signs in. A failed
  // answer used to send load() round again, which from an anonymous page meant
  // thousands of whoami requests a minute (tools/components/system-auth-proof.cjs, P38).
  // The server refuses every SYSTEM read regardless; this is what keeps the page
  // from asking for them.
  var SESSION_DATA = ['overview', 'signals', 'capabilities', 'intelligence', 'innovation', 'clubs', 'clubSetup',
    'platformAnalytics', 'productAnalytics', 'people', 'security', 'audit', 'approvals'];
  function sessionKey() {
    try { var u = window.State && window.State.user; return u && u.id ? 'u:' + u.id : 'anon'; } catch (_) { return 'anon'; }
  }
  /** Forget the session: its answer, its question in flight, and everything it was allowed to read. */
  function resetSession() {
    SY.gen++;
    SY.who = null; SY.auth = 'unknown'; SY.whoPending = null; SY.error = null; SY.reading = {};
    SESSION_DATA.forEach(function (k) { SY[k] = null; });
    SY.drawer = null; SY.created = null; SY.cap3dPick = null;
  }
  /** Bind what SYSTEM knows to the person the page is signed in as, and forget it when that changes. */
  function settleSession() {
    var key = sessionKey();
    if (SY.authKey === key) return;
    // Asked before the page learnt whose cookie it was (a deep link opens SYSTEM before the session is
    // restored): the same session, so its answer stands. A failure does not: the sign-in asks afresh.
    if (SY.authKey === 'anon' && (SY.auth === 'checking' || SY.auth === 'owner' || SY.auth === 'denied')) { SY.authKey = key; return; }
    resetSession();
    SY.authKey = key;
  }
  // A deep link draws SYSTEM at DOMContentLoaded, before app.js has restored the session from its cookie
  // (tryAutoLogin). Asked then, whoami was about "nobody yet", and a failed answer is not carried to the restored
  // session, so the restore asked a second time (P38, 2026-12-16). The one question therefore waits until the
  // restore has decided (window.famSessionRestored, which app.js settles) and never longer than RESTORE_WAIT_MS:
  // a restore that does not answer cannot hold SYSTEM on "checking". A page without app.js has nothing to wait for.
  var RESTORE_WAIT_MS = 4000;
  function sessionRestored() {
    var restore = window.famSessionRestored;
    if (!restore || typeof restore.then !== 'function') return Promise.resolve();
    return new Promise(function (done) {
      var bound = setTimeout(done, RESTORE_WAIT_MS);
      var settled = function () { clearTimeout(bound); done(); };
      restore.then(settled, settled);
    });
  }
  function whoami() {
    if (SY.auth !== 'unknown') return SY.whoPending || Promise.resolve();
    var gen = SY.gen;
    SY.auth = 'checking';
    SY.whoPending = sessionRestored().then(function () {
      if (gen !== SY.gen) return;
      // Bound to the session the restore decided on before it is sent, so the answer belongs to that session: a
      // question still checking is carried across the restore (settleSession); a different person ends it unsent.
      settleSession();
      if (gen !== SY.gen) return;
      return api('/system/whoami').then(function (d) {
        if (gen !== SY.gen) return;
        // A yes or a no, stated as a boolean. Anything else is not an answer, and is not taken as one.
        if (!d || typeof d !== 'object' || typeof d.isPlatformOwner !== 'boolean') { SY.auth = 'invalid'; return; }
        SY.who = d;
        SY.auth = d.isPlatformOwner === true ? 'owner' : 'denied';
      }, function (e) {
        if (gen !== SY.gen) return;
        var status = e && e.status;
        SY.auth = status === 401 ? 'signed-out' : status === 403 ? 'refused' : typeof status === 'number' ? 'failed'
          : e && e.network ? 'offline' : 'invalid';
      });
    }).then(function () { if (gen === SY.gen) SY.whoPending = null; });
    return SY.whoPending;
  }

  // ── data ──────────────────────────────────────────────────────────────────
  function load(module) {
    // Whoami decides WHICH screen is drawn, so it is settled before anything
    // else is requested. Only an explicit isPlatformOwner === true goes on: a
    // refused, signed-out, unreachable or unreadable answer asks the server for
    // nothing else at all — not the overview, not the capabilities, not the signals.
    settleSession();
    if (SY.auth === 'unknown' || SY.auth === 'checking') {
      return whoami().then(function () { return SY.auth === 'owner' ? loadModule(module) : undefined; });
    }
    return SY.auth === 'owner' ? loadModule(module) : Promise.resolve();
  }

  function loadModule(module) {
    var gen = SY.gen;
    var jobs = [];
    // One request per path at a time: callers that arrive while it is in flight (several renders waiting on the same
    // whoami, a deep link repaired during startup) wait on it. A read that lands after the session ended belongs to
    // nobody on screen, and is dropped.
    function read(path, keep) {
      var pending = SY.reading[path];
      if (!pending) {
        var reading = SY.reading;
        pending = reading[path] = api(path);
        var done = function () { if (reading[path] === pending) delete reading[path]; };
        pending.then(done, done);
      }
      jobs.push(pending.then(function (d) { if (gen === SY.gen) keep(d); }));
    }
    if (!SY.capabilities) read('/system/capabilities', function (d) { SY.capabilities = d; });
    if (module === 'overview' && !SY.overview) {
      read('/system/overview', function (d) { SY.overview = d; });
    }
    // The top bar states whether the platform is healthy, on every screen, so
    // the signals behind that claim are read on every screen. One request per
    // session — they are cached on SY exactly like everything else here.
    if (!SY.signals) read('/system/signals', function (d) { SY.signals = d.signals; });
    var aq = '?environment=' + encodeURIComponent(SY.analyticsEnv) + '&days=' + encodeURIComponent(SY.analyticsDays);
    if (module === 'platform-analytics' && !SY.platformAnalytics) {
      read('/system/analytics/platform' + aq, function (d) { SY.platformAnalytics = d; });
    }
    if (module === 'product-analytics' && !SY.productAnalytics) {
      read('/system/analytics/product' + aq, function (d) { SY.productAnalytics = d; });
    }
    if (module === 'clubs' && !SY.clubs) read('/system/clubs', function (d) { SY.clubs = d.clubs; });
    if ((module === 'agents' || module === 'intelligence' || module === 'models') && !SY.intelligence) {
      read('/system/intelligence', function (d) { SY.intelligence = d; });
    }
    if ((module === 'agents' || module === 'intelligence' || module === 'models') && !SY.stop) {
      read('/system/agents/stop', function (d) { SY.stop = d; });
    }
    if ((module === 'flags' || module === 'experiments' || module === 'lab') && !SY.innovation) {
      read('/system/innovation', function (d) { SY.innovation = d; });
    }
    if (module === 'approvals' && !SY.approvals) read('/system/approvals', function (d) { SY.approvals = d; });
    if (module === 'security' && !SY.security) read('/system/security', function (d) { SY.security = d; });
    if (module === 'audit' && !SY.audit) read('/system/audit', function (d) { SY.audit = d; });

    if (!jobs.length) return Promise.resolve();
    return Promise.all(jobs).catch(function (e) {
      if (gen !== SY.gen) return;
      // The session ended while SYSTEM was open: say so, and ask for nothing more.
      if (e && e.status === 401) { SY.auth = 'signed-out'; return; }
      SY.error = (e && e.message) || 'This area is refused to accounts that do not own the platform.';
    });
  }

  // ── render ────────────────────────────────────────────────────────────────
  /**
   * The refusal, drawn as its own screen.
   *
   * Not the command centre with an empty middle: an account without platform
   * authority must not be shown a rail full of modules it cannot open, a search
   * box that searches nothing and a top bar that implies a workspace. It gets
   * one page that says what its account is, what is missing, and the way back.
   *
   * The server refuses every SYSTEM read regardless. This is the honest face of
   * that refusal, not the enforcement of it.
   */
  function deniedHtml() {
    var who = SY.who || {};
    var d = who.platformAuthority || {};
    var row = function (label, value, ok) {
      return '<div class="sy-diag-row"><span>' + esc(label) + '</span>'
        + '<b class="' + (ok === true ? 'is-ok' : ok === false ? 'is-no' : '') + '" data-no-i18n>'
        + esc(value) + '</b></div>';
    };
    return '<div class="sy-denied">'
      + '<div class="sy-denied-card">'
      + '<div class="sy-denied-ic">⛨</div>'
      + '<h1>SYSTEM is the platform owner\'s</h1>'
      + '<p>This account holds no platform authority. Owning or administering a club never grants it — '
      + 'platform ownership is a separate assignment, made at the platform level.</p>'
      + '<div class="sy-diag">'
      + row('Access level', String(who.level || 'VIEWER'), false)
      + row('Account role', String(d.accountRole || '—'), !!d.accountRoleGrants)
      + row('Platform assignment', String(d.platformAdminRow || 'NONE'), d.platformAdminRow === 'ACTIVE')
      + '</div>'
      + (d.remedy ? '<p class="sy-denied-fix">' + esc(d.remedy) + '</p>' : '')
      + '<button class="sy-btn" type="button" data-sy-home>' + backArrow() + 'Back to Home</button>'
      + '</div></div>';
  }

  /** A back control's arrow, written once and mirrored by the stylesheet right to left (CLAUDE.md). */
  function backArrow() {
    return typeof window.famDirArrow === 'function' ? window.famDirArrow() + ' ' : '<span class="fam-dir-ic" aria-hidden="true">←</span> ';
  }

  /**
   * Every answer that is not "this is the Owner" and not "this account is not",
   * drawn as its own card in the refusal's place: what happened, that nothing
   * was opened, and — where asking again could help — one button that asks
   * again, once. No rail, no modules, no top bar, exactly as for a refusal.
   */
  var GATE = {
    checking: ['◌', 'Confirming access', 'SYSTEM is checking this account\'s platform authority.', false],
    'signed-out': ['⏻', 'Your session has ended', 'Sign in again to open SYSTEM.', true],
    refused: ['⛨', 'SYSTEM is the platform owner\'s', 'The server refused this session, so nothing was opened.', true],
    offline: ['⇋', 'SYSTEM could not reach the server', 'Check the connection, then try again. Nothing was opened.', true],
    failed: ['!', 'SYSTEM could not confirm this account\'s authority', 'The server did not answer as expected, so nothing was opened. Try again in a moment.', true],
    invalid: ['!', 'SYSTEM could not confirm this account\'s authority', 'The server\'s answer was incomplete, so nothing was opened. Try again in a moment.', true],
  };
  function gateHtml(state) {
    var g = GATE[state] || GATE.checking;
    return '<div class="sy-denied">'
      + '<div class="sy-denied-card sy-gate sy-gate--' + esc(state) + '">'
      + '<div class="sy-denied-ic sy-gate-ic" aria-hidden="true">' + g[0] + '</div>'
      + '<div class="sy-gate-say" role="status"' + (state === 'checking' ? ' aria-busy="true"' : '') + '>'
      + '<h1>' + esc(g[1]) + '</h1><p>' + esc(g[2]) + '</p></div>'
      + (g[3]
        ? '<div class="sy-gate-acts">'
          + '<button class="sy-btn" type="button" data-sy-retry>Try again</button>'
          + '<button class="sy-btn sy-btn--ghost" type="button" data-sy-home>' + backArrow() + 'Back to Home</button></div>'
        : '')
      + '</div></div>';
  }

  /** The rooms SYSTEM hosts hold streams and timers of their own; a screen without the shell holds none. */
  function releaseRooms() {
    try { if (typeof window.dpUnmount === 'function') window.dpUnmount(); } catch (_) { /* optional room */ }
    try { if (typeof window.pcUnmount === 'function') window.pcUnmount(); } catch (_) { /* optional room */ }
    try { if (typeof window.evcUnmount === 'function') window.evcUnmount(); } catch (_) { /* optional room */ }
    cap3dDispose();
  }

  function drawerHtml() {
    if (SY.drawer === 'create-club') return createClubDrawerHtml();
    if (SY.drawer === 'created' && SY.created) return createdClubHtml(SY.created);
    return '';
  }

  // The page can be drawn again while SYSTEM is open (app.js re-renders it), and SYSTEM is then mounted into a new
  // #sy-root. An answer that arrives afterwards (an action's, a load's) still holds the element it started from, now
  // detached: it paints the host in the document instead, so what the Owner changed is what the Owner sees.
  function liveHost(host) {
    if (host && host.isConnected) return host;
    var current = document.getElementById('sy-root');
    return current && current.__syBound ? current : host;
  }

  function paint(host) {
    host = liveHost(host);
    // Only a confirmed Owner sees the shell. Everybody else — refused, signed
    // out, unreachable, unreadable, or not answered yet — gets one card, drawn
    // before anything else so that no rail, no module list and no search box is
    // ever built for somebody who cannot use one.
    if (SY.auth !== 'owner') {
      var state = SY.auth === 'unknown' ? 'checking' : SY.auth;
      releaseRooms();
      host.innerHTML = '<div class="sy-shell sy-shell--denied" data-sy-auth="' + esc(state) + '" dir="' + SY_DIR + '" lang="' + SY_LANG + '">'
        + (state === 'denied' ? deniedHtml() : gateHtml(state)) + '</div>';
      try { syTranslate(host); } catch (_) {}
      try { document.documentElement.setAttribute('data-sy-dir', SY_DIR); } catch (_) {}
      return;
    }
    var keep3d = host.querySelector('.sy-3d-host');
    if (keep3d && keep3d.parentNode) keep3d.parentNode.removeChild(keep3d);
    host.innerHTML = '<div class="sy-shell" data-sy-auth="owner" dir="' + SY_DIR + '" lang="' + SY_LANG + '">' + railHtml()
      + '<div class="sy-main">' + topHtml()
      + '<div class="sy-body' + (SY.module === 'data-pulse' ? ' sy-body--flow' : SY.module === 'people' ? ' sy-body--pc' : SY.module === 'events-control' ? ' sy-body--evc' : '')
      + '" id="sy-body">' + contentHtml() + '</div></div>'
      + drawerHtml() + '</div>';
    // SYSTEM translates itself, from its own three-language catalogue. The
    // platform's 31-locale catalogue is deliberately NOT applied here: the two
    // are separate products and separate string sets, and neither may reach
    // into the other's.
    try { syTranslate(host); } catch (_) {}
    try { document.documentElement.setAttribute('data-sy-dir', SY_DIR); } catch (_) {}
    // After the markup is in the document: the live panel positions its dots
    // from measured node geometry, and measuring before layout reads a stale
    // box. Also what takes the stream down when the owner navigates away.
    try { syncDataPulse(); } catch (_) {}
    try { syncPeopleCenter(); } catch (_) {}
    try { syncEventsControl(); } catch (_) {}
    cap3dPlace(host, keep3d);
  }

  function go(host, module) {
    SY.module = module;
    SY.error = null;
    settleSession();
    paint(host);
    load(module).then(function () { paint(host); });
  }

  function retryIdentity(host) {
    if (SY.auth === 'checking') return;   // one question at a time
    var key = SY.authKey;
    resetSession();
    SY.authKey = key;
    paint(host);
    load(SY.module).then(function () {
      paint(host);
      // Focus lands where the answer left the reader: on Try again, or in the shell that opened.
      var f = host.querySelector('[data-sy-retry]') || host.querySelector('.sy-nav-item.is-on');
      if (f) { try { f.focus(); } catch (_) {} }
    });
  }

  // ── actions ───────────────────────────────────────────────────────────────
  // A critical action asks once, in words that say what it does, in the platform's own dialog
  // (public/ui/fam-dialog.js): modal, focus starting on Cancel, the action named on its own button, Escape and the
  // backdrop cancelling. That is the bar the browser's confirm() was kept for — nothing a stray click can slip past —
  // and unlike it, the question is in the reader's language. Without the dialog, the answer is no.
  function confirmCritical(title, message, confirmLabel, subject) {
    if (!window.famDialog) return Promise.resolve(false);
    return window.famDialog.confirm({ title: title, subject: subject || null, message: message || null, confirmLabel: confirmLabel, danger: true });
  }
  function askForm(opts) {
    if (!window.famDialog) return Promise.resolve(null);
    return window.famDialog.form(opts);
  }
  // What the server answered when an action failed, said in a dialog rather than the browser's alert().
  function failed(e) {
    if (window.famDialog) window.famDialog.alert({ title: T('The action did not complete'), message: (e && e.message) || '' });
  }

  function bind(host) {
    if (host.__syBound) return;
    host.__syBound = true;

    // A club's lifecycle can be changed from the Clubs page, which is a
    // different surface with its own state. `SY.clubs` is read once per SYSTEM
    // session and reused, so without this a club deactivated a moment ago
    // still reads here as whatever it was when this list was first fetched —
    // a stale row rather than a wrong one, but indistinguishable from the
    // outside and just as misleading. The lifecycle controls announce every
    // change; SYSTEM drops the answers that the change invalidates and asks
    // again the next time the module is opened.
    document.addEventListener('familista:club-lifecycle-changed', function () {
      SY.clubs = null;
      SY.clubSetup = null;
      SY.overview = null;
      SY.signals = null;
      if (SY.module === 'clubs' && host.isConnected) go(host, 'clubs');
    });

    host.addEventListener('click', function (ev) {
      // The live request trace opens as a drawer over whatever is on screen.
      // It navigates nowhere and repaints nothing here — a panel that perturbs
      // the thing it measures is measuring itself.
      var tr = ev.target.closest('[data-sy-trace]');
      if (tr) {
        ev.preventDefault();
        try { if (typeof window.openOwnerTrace === 'function') window.openOwnerTrace(); } catch (_) {}
        return;
      }

      var go_ = ev.target.closest('[data-sy-go]');
      if (go_) { ev.preventDefault(); go(host, go_.getAttribute('data-sy-go')); return; }

      if (ev.target.closest('[data-sy-cap3d]')) { SY.cap3d = !SY.cap3d; paint(host); return; }

      // Quick actions. "go:<module>" is navigation, which is a real action;
      // anything else is a handler that performs a real change below.
      var act = ev.target.closest('[data-sy-act]');
      if (act) {
        ev.preventDefault();
        var key = act.getAttribute('data-sy-act') || '';
        if (key.indexOf('go:') === 0) { go(host, key.slice(3)); return; }
        if (key === 'create-club') { SY.drawer = 'create-club'; paint(host); return; }

        // ── the president's pending invitation ─────────────────────────────
        // Every one of these performs a real change through a real endpoint,
        // and every one refuses on the server if the club already has an
        // active president — the button is a convenience, not the guard.
        if (key.indexOf('club-setup:') === 0) {
          SY.clubSetup = null;
          paint(host);
          api('/system/clubs/' + encodeURIComponent(key.slice(11)) + '/setup')
            .then(function (d) { SY.clubSetup = d; paint(host); })
            .catch(failed);
          return;
        }
        if (key.indexOf('president-resend:') === 0) {
          var rid = key.slice(17);
          confirmCritical(T('Send a new invitation link?'), T('The current link stops working immediately.'), T('Resend invite')).then(function (ok) {
          if (!ok) return;
          act.disabled = true;
          api('/system/clubs/' + encodeURIComponent(rid) + '/president/resend', { method: 'POST', body: '{}' })
            .then(function (d) {
              SY.created = { setup: null, token: d.token, delivery: d.delivery };
              return api('/system/clubs/' + encodeURIComponent(rid) + '/setup');
            })
            .then(function (setup) {
              SY.clubSetup = setup;
              SY.created.setup = setup;
              SY.drawer = 'created';
              SY.clubs = null;
              paint(host);
            })
            .catch(function (e) { failed(e); act.disabled = false; });
          });
          return;
        }
        if (key.indexOf('president-revoke:') === 0) {
          var vid = key.slice(17);
          // one question, with the recorded reason in it, in place of a confirm followed by a prompt
          askForm({ title: T('Withdraw this invitation?'), message: T('The link stops working immediately and the club returns to PENDING_SETUP.'),
            submitLabel: T('Withdraw invitation'), danger: true,
            fields: [{ name: 'why', label: T('Why is the invitation being withdrawn? (recorded)'), type: 'textarea' }] }).then(function (v) {
            if (!v) return;
            act.disabled = true;
            api('/system/clubs/' + encodeURIComponent(vid) + '/president/revoke', {
              method: 'POST', body: JSON.stringify({ reason: v.why || undefined }),
            }).then(function (setup) { SY.clubSetup = setup; SY.clubs = null; go(host, 'clubs'); })
              .catch(function (e) { failed(e); act.disabled = false; });
          });
          return;
        }
        if (key.indexOf('president-replace:') === 0) {
          var pid = key.slice(18);
          // one form in place of three prompts; the address is checked before anything is sent
          askForm({ title: T('Replace president invite'), submitLabel: T('Replace president invite'), fields: [
            { name: 'first', label: T("The new president's first name"), required: true },
            { name: 'last', label: T("The new president's last name"), required: true },
            { name: 'mail', label: T("The new president's email address"), type: 'email', required: true },
          ] }).then(function (v) {
            if (!v) return;
            act.disabled = true;
            api('/system/clubs/' + encodeURIComponent(pid) + '/president/replace', {
              method: 'POST',
              body: JSON.stringify({ president: { firstName: v.first, lastName: v.last, email: v.mail } }),
            }).then(function (d) {
              SY.created = d; SY.clubSetup = d.setup; SY.drawer = 'created'; SY.clubs = null;
              paint(host);
            }).catch(function (e) { failed(e); act.disabled = false; });
          });
          return;
        }
        if (key === 'new-experiment') {
          askForm({ title: T('Register experiment'), submitLabel: T('Register experiment'), fields: [
            { name: 'title', label: T('Name the experiment. It is registered in this environment and starts as a draft.'), required: true },
            { name: 'hypothesis', label: T('What do you expect to happen? (optional)'), type: 'textarea' },
          ] }).then(function (v) {
            if (!v) return;
            act.disabled = true;
            api('/system/experiments', {
              method: 'POST',
              body: JSON.stringify({ title: v.title, hypothesis: v.hypothesis || '' }),
            }).then(function () {
              SY.innovation = null; SY.overview = null; SY.signals = null;
              go(host, 'experiments');
            }).catch(function (e) { failed(e); act.disabled = false; });
          });
        }
        return;
      }

      var close = ev.target.closest('[data-sy-close]');
      if (close) {
        ev.preventDefault();
        SY.drawer = null; SY.created = null;
        // The list is stale after a creation, so it is refetched rather than
        // patched: the server is the only thing that knows what exists.
        if (SY.module === 'clubs' && !SY.clubs) { go(host, 'clubs'); } else { paint(host); }
        return;
      }

      var copy = ev.target.closest('[data-sy-copy]');
      if (copy) {
        ev.preventDefault();
        var input = host.querySelector('[data-sy-link]');
        if (!input) return;
        input.select();
        try { document.execCommand('copy'); } catch (_) {}
        try {
          if (navigator.clipboard) navigator.clipboard.writeText(input.value);
        } catch (_) {}
        copy.textContent = T('Copied');
        return;
      }

      // Changing a filter discards the cached answer and asks again. The
      // environment is a server-side filter, not a client-side one: Lab traffic
      // is excluded by the query, never hidden after it arrives.
      var aenv = ev.target.closest('[data-sy-aenv]');
      if (aenv) {
        ev.preventDefault();
        SY.analyticsEnv = aenv.getAttribute('data-sy-aenv');
        SY.platformAnalytics = null; SY.productAnalytics = null;
        go(host, SY.module);
        return;
      }
      var adays = ev.target.closest('[data-sy-adays]');
      if (adays) {
        ev.preventDefault();
        SY.analyticsDays = Number(adays.getAttribute('data-sy-adays')) || 30;
        SY.platformAnalytics = null; SY.productAnalytics = null;
        go(host, SY.module);
        return;
      }

      // The language panel. Opening it repaints the top bar and nothing else
      // moves: the panel is absolutely positioned, so the row underneath it is
      // exactly where it was.
      var langs = ev.target.closest('[data-sy-langs]');
      if (langs) { ev.preventDefault(); SY.langOpen = !SY.langOpen; paint(host); return; }
      if (SY.langOpen && !ev.target.closest('.sy-langs')) { SY.langOpen = false; paint(host); }

      var lang = ev.target.closest('[data-sy-lang]');
      if (lang) {
        ev.preventDefault();
        SY.langOpen = false;
        var ready = chooseSetSystemLocale(lang.getAttribute('data-sy-lang'));
        paint(host);
        // The catalogue is fetched once per language, and the paint above
        // happens while that request is still in flight. Repainting when it
        // lands is what stops the first switch leaving the screen in English
        // until something else happens to repaint it.
        ready.then(function () { paint(host); });
        return;
      }

      // Asks the server once more, once: the only way an answer other than yes or no is asked again.
      var retry = ev.target.closest('[data-sy-retry]');
      if (retry) { ev.preventDefault(); retryIdentity(host); return; }

      var home = ev.target.closest('[data-sy-home]');
      if (home) { ev.preventDefault(); try { navTo('owner-home'); } catch (_) {} return; }

      // A room of its own beside SYSTEM; navTo's allow-list and owner gate decide whether it opens.
      var room = ev.target.closest('[data-sy-room]');
      if (room) { ev.preventDefault(); try { navTo(room.getAttribute('data-sy-room')); } catch (_) {} return; }

      var kill = ev.target.closest('[data-sy-kill]');
      if (kill) {
        ev.preventDefault();
        var engage = kill.getAttribute('data-sy-kill') === 'engage';
        // A release states its reason too, and resumes nothing: work the stop covered stays stopped.
        var asked = engage
          ? askForm({ title: T('Stop autonomous actions'), message: T('The reason is shown to anyone who finds an agent refused, and is recorded.'),
              submitLabel: T('Stop autonomous actions'), danger: true,
              fields: [{ name: 'reason', label: T('Why are autonomous AI actions being stopped?'), type: 'textarea', required: true }] })
          : askForm({ title: T('Release the emergency stop'), message: T('Releasing resumes nothing: work the stop covered stays stopped. The reason is recorded with your name.'),
              submitLabel: T('Release the stop'),
              fields: [{ name: 'reason', label: T('Why may it be released?'), type: 'textarea', required: true }] });
        asked.then(function (v) {
          var reason = v ? String(v.reason || '').trim() : '';
          if (!reason) return; // the form requires it; nothing is sent without a reason
          kill.disabled = true;
          api('/system/agents/kill-switch', {
            method: 'POST', body: JSON.stringify({ engage: engage, reason: reason }),
          }).then(function (d) { SY.intelligence = d; SY.stop = null; SY.capabilities = null; go(host, SY.module); })
            .catch(function (e) { failed(e); kill.disabled = false; });
        });
        return;
      }

      // The emergency stop, scoped (FLEAO L1). Each change is the Platform Owner's, with a reason, and recorded.
      var stopRelease = ev.target.closest('[data-sy-stop-release]');
      var stopHalt = ev.target.closest('[data-sy-stop-halt]');
      var stopScoped = ev.target.closest('[data-sy-stop-scoped]');
      if (stopRelease || stopHalt || stopScoped) {
        ev.preventDefault();
        var stopBtn = stopRelease || stopHalt || stopScoped;
        var stopAgents = (SY.stop && SY.stop.agents) || [];
        var stopAsk = stopRelease
          ? askForm({ title: T('Release this stop'), subject: stopRelease.getAttribute('data-sy-stop-release'),
              message: T('Releasing resumes nothing: work the stop covered stays stopped. The reason is recorded with your name.'),
              submitLabel: T('Release the stop'),
              fields: [{ name: 'reason', label: T('Why may it be released?'), type: 'textarea', required: true }] })
              .then(function (v) { return v ? { action: 'RELEASE', scope: stopRelease.getAttribute('data-sy-stop-release'), reason: v.reason } : null; })
          : stopHalt
            ? askForm({ title: T('Halt every agent'), message: T('Every agent stops at its next step, reading and drafting included. Work it stops is never resumed.'),
                submitLabel: T('Halt every agent'), danger: true,
                fields: [{ name: 'reason', label: T('Why are the agents being halted?'), type: 'textarea', required: true }] })
                .then(function (v) { return v ? { action: 'ENGAGE', scope: 'global', strength: 'HALT', reason: v.reason } : null; })
            : askForm({ title: T('Stop one agent or loop'), message: T('Only what you name is stopped; a wider stop already engaged still applies.'),
                submitLabel: T('Engage the stop'), danger: true,
                fields: [
                  { name: 'target', label: T('What to stop'), type: 'select', required: true,
                    options: stopAgents.map(function (a) { return ['agent:' + a.id, a.title + ' · ' + a.id, true]; }).concat([['loop', T('A loop, named below')]]) },
                  { name: 'loop', label: T('Loop id, when stopping a loop'), type: 'text' },
                  { name: 'strength', label: T('Strength'), type: 'select', required: true,
                    options: [['ACTIONS', T('Stop actions: writes are refused')], ['HALT', T('Halt: the agent stops at its next step')]] },
                  { name: 'reason', label: T('Why is it being stopped?'), type: 'textarea', required: true },
                ] })
                .then(function (v) {
                  if (!v) return null;
                  var scope = v.target === 'loop' ? 'loop:' + String(v.loop || '').trim() : v.target;
                  return { action: 'ENGAGE', scope: scope, strength: v.strength, reason: v.reason };
                });
        stopAsk.then(function (change) {
          if (!change || !String(change.reason || '').trim()) return;
          change.reason = String(change.reason).trim();
          stopBtn.disabled = true;
          api('/system/agents/stop', { method: 'POST', body: JSON.stringify(change) })
            .then(function (d) { SY.stop = d.stop; SY.intelligence = null; SY.capabilities = null; go(host, SY.module); })
            .catch(function (e) { failed(e); stopBtn.disabled = false; });
        });
        return;
      }

      var flag = ev.target.closest('[data-sy-flag]');
      if (flag) {
        ev.preventDefault();
        var key = flag.getAttribute('data-sy-flag');
        var enabled = flag.getAttribute('data-sy-enabled') === '1';
        (enabled ? confirmCritical(T('Enable this flag?'), T('It reaches its configured audience immediately.'), T('Enable'), key) : Promise.resolve(true)).then(function (ok) {
          if (!ok) return;
          flag.disabled = true;
          api('/system/flags/' + encodeURIComponent(key), {
            method: 'POST',
            body: JSON.stringify({ enabled: enabled, audience: flag.getAttribute('data-sy-audience') || 'OWNER_ONLY' }),
          }).then(function () { SY.innovation = null; go(host, SY.module); })
            .catch(function (e) { failed(e); flag.disabled = false; });
        });
        return;
      }

      var exp = ev.target.closest('[data-sy-exp]');
      if (exp) {
        ev.preventDefault();
        exp.disabled = true;
        api('/system/experiments/' + encodeURIComponent(exp.getAttribute('data-sy-exp')) + '/decide', {
          method: 'POST', body: JSON.stringify({ status: exp.getAttribute('data-sy-status') }),
        }).then(function () { SY.innovation = null; go(host, SY.module); })
          .catch(function (e) { failed(e); exp.disabled = false; });
      }
    });

    host.addEventListener('submit', function (ev) {
      var form = ev.target.closest('[data-sy-create-club]');
      if (!form) return;
      ev.preventDefault();
      var value = function (n) { var el = form.elements[n]; return el && el.value ? el.value.trim() : ''; };
      var btn = form.querySelector('button[type="submit"]');
      if (btn) btn.disabled = true;
      api('/system/clubs', {
        method: 'POST',
        body: JSON.stringify({
          name: value('name'),
          shortName: value('shortName'),
          country: value('country'),
          city: value('city'),
          timezone: value('timezone'),
          defaultLocale: value('defaultLocale'),
          contactEmail: value('contactEmail'),
          websiteUrl: value('websiteUrl'),
          president: {
            firstName: value('firstName'),
            lastName: value('lastName'),
            email: value('email'),
          },
        }),
      }).then(function (d) {
        SY.created = d;
        SY.clubSetup = d.setup;
        SY.drawer = 'created';
        SY.clubs = null;
        SY.overview = null;
        SY.signals = null;
        paint(host);
      }).catch(function (e) {
        failed(e);
        if (btn) btn.disabled = false;
      });
    });

    host.addEventListener('input', function (ev) {
      var search = ev.target.closest('[data-sy-search]');
      if (!search) return;
      SY.search = search.value;
      // Repaint the body only: retyping must not rebuild the rail or steal focus.
      var body = host.querySelector('#sy-body');
      if (body) { body.innerHTML = contentHtml(); try { syTranslate(body); } catch (_) {} }
    });
  }

  /** Mount point. app.js calls this with the page's host element. */
  window.renderFamilistaSystem = function (host) {
    host = host || document.getElementById('sy-root');
    if (!host) return;
    bind(host);
    // Another room may ask SYSTEM to open on one of its modules (Events design → the Events Control Center), once,
    // and only on a module SYSTEM has.
    var want = window.__famSystemModule; window.__famSystemModule = null;
    if (want && MODULES.some(function (m) { return m[0] === want; })) { SY.module = want; SY.error = null; }
    // The language is settled before the first paint, so a German or Arabic
    // owner never sees a flash of English, and followed if the platform settles later.
    followPlatformLocale();
    setSystemLocale(storedSystemLocale()).then(function () {
      settleSession();
      paint(host);
      return load(SY.module);
    }).then(function () { paint(host); });
  };

  /** Torn down when the reader leaves SYSTEM, so no 3D stage outlives the page. */
  window.teardownFamilistaSystem = function () { cap3dDispose(); };

  /**
   * The page's one question about platform authority. app.js asks it for the club shell's owner controls
   * (_isPlatformOwner), so a signed-in page sends one whoami, not one per consumer, and every consumer reads the
   * answer as SYSTEM does: the identity when the server said isPlatformOwner as a boolean, otherwise null.
   * `again` asks once more after a failure (unreachable, error, unreadable) — never after a yes, a no or a 401.
   */
  window.famPlatformIdentity = function (again) {
    settleSession();
    if (again && (SY.auth === 'offline' || SY.auth === 'failed' || SY.auth === 'invalid')) SY.auth = 'unknown';
    return whoami().then(function () { return SY.auth === 'owner' || SY.auth === 'denied' ? SY.who : null; });
  };

  /**
   * Sign-in and sign-out (app.js) end the session SYSTEM knew. Its answer, the
   * question in flight and everything it read go with it, and so does the
   * markup it drew: the next person in this tab is asked about afresh and is
   * shown nothing the last one was.
   */
  window.resetFamilistaSystem = function () {
    resetSession();
    SY.authKey = null;
    releaseRooms();
    var host = document.getElementById('sy-root');
    if (host) host.innerHTML = '';
  };

  // One catalogue, two mount points.
  try { window.sySyncTranslate = syTranslate; } catch (_) {}
  // What a SYSTEM workspace module needs from the shell: its catalogue, its
  // authenticated client and its language. Nothing else is shared.
  try {
    window.syT = T;
    window.syApi = api;
    window.syLang = function () { return SY_LANG; };
  } catch (_) {}
  try { window.__familistaSystem3d = { data: cap3dData, height: cap3dHeight }; } catch (_) {}
}());
