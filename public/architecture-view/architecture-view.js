/* ─────────────────────────────────────────────────────────────────────────────
   FAMILISTA — ARCHITECTURE VIEW (Owner room; docs/ARCHITECTURE_VIEW_PROPOSAL.md, Phase 1)

   How the whole platform fits together, by band and system, and how sure we are
   of each part. It reads one thing, GET /system/architecture: a projection of the
   Neural Digital Twin's graph (src/platform/architecture/view.ts), composed at
   build time from the repository's own authorities. It writes nothing and
   invents nothing: every part carries the evidence the composer recorded, and
   what is not known is said, never drawn as if it were.

   Three ways to read the same graph: a 3D stack of six layers (architecture-3d.js,
   on the shared rendering standards); an outline, which is also the keyboard and
   screen-reader path and the whole room when WebGL is not there; and an
   explorer with search and filters beside both. Selecting a part opens a
   floating inspector (the shared glass workspace) with its three status
   dimensions kept apart: maturity, runtime health and evidence.

   It is not Infrastructure City (components and their live health), not the
   Neural Digital Twin (the code itself, file by file) and not the Owner Control
   map (where to go): it links into each of them for what they own.

   Loaded on demand by public/app.js for the platform owner only, behind the
   same data-no-i18n boundary as every owner room, with its own catalogue under
   /architecture-view/i18n/. Names (systems, components, routers, files, agents)
   are data and are never translated.
   ───────────────────────────────────────────────────────────────────────────── */
(function () {
  'use strict';

  // ── localisation ──────────────────────────────────────────────────────────
  // Familista's official languages, from the locale registry (public/i18n/i18n.js, roomLocales). No list of its own.
  var AV_LOCALES = window.I18N && typeof window.I18N.roomLocales === 'function' ? window.I18N.roomLocales() : [['en', 'English (UK)', 'ltr', 'en-GB']];
  var AV_DICT = {}, AV_LANG = 'en', AV_DIR = 'ltr', AV_SEEN = {};
  function localeOf(tag) {
    for (var i = 0; i < AV_LOCALES.length; i++) if (AV_LOCALES[i][0] === tag) return AV_LOCALES[i];
    return AV_LOCALES[0];
  }
  function initialLocale() { return window.I18N && typeof window.I18N.roomLocale === 'function' ? window.I18N.roomLocale() : 'en'; }
  function loadDict(tag) {
    if (tag === 'en') { AV_DICT = {}; return Promise.resolve(); }
    return fetch('/architecture-view/i18n/' + tag + '.json')
      .then(function (r) { return r.ok ? r.json() : {}; })
      .then(function (d) { AV_DICT = d || {}; }, function () { AV_DICT = {}; });
  }
  function setLocale(tag) { var l = localeOf(tag); AV_LANG = l[0]; AV_DIR = l[2]; return loadDict(AV_LANG); }
  function hasKey(k) { return Object.prototype.hasOwnProperty.call(AV_DICT, k); }
  /** One string. A missing key falls through to English, never to a key path. */
  function T(text) {
    var s = String(text == null ? '' : text);
    if (!s) return s;
    AV_SEEN[s] = 1;
    if (AV_LANG === 'en') return s;
    return hasKey(s) ? AV_DICT[s] : s;
  }
  function num(n) {
    if (typeof n !== 'number' || !isFinite(n)) return '—';
    try { return n.toLocaleString(AV_LANG); } catch (_) { return String(n); }
  }
  /** A sentence with numbers in it: the key holds %d, the numbers are localised. */
  function tf(key) {
    var args = Array.prototype.slice.call(arguments, 1), i = 0;
    return T(key).replace(/%d/g, function () { var v = args[i++]; return v == null ? '—' : num(v); });
  }
  function esc(v) {
    return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; });
  }
  /** Data: a name, a path, an identifier. Kept as written, in its own direction. */
  function data(v) { return '<bdi dir="ltr" data-user-content>' + esc(v) + '</bdi>'; }
  function code(v) { return '<code dir="ltr" data-user-content>' + esc(v) + '</code>'; }
  /** Text the composer wrote, in English: shown as English, and marked so, when the room reads another language. */
  function english(v) { return AV_LANG === 'en' ? esc(v) : '<span lang="en" dir="ltr">' + esc(v) + '</span>'; }
  function dirArrow() { return typeof window.famDirArrow === 'function' ? window.famDirArrow() : '<span class="fam-dir-ic" aria-hidden="true">←</span>'; }

  // ── vocabulary ────────────────────────────────────────────────────────────
  var KIND = { system: 'System', component: 'Component', api: 'API router', model: 'Data model', agent: 'AI agent', sysmodule: 'SYSTEM module', boundary: 'Trust boundary', planned: 'Planned' };
  var KIND_PLURAL = { component: 'Components', api: 'API routers', model: 'Data models', agent: 'AI agents', sysmodule: 'SYSTEM modules', boundary: 'Trust boundaries', planned: 'Planned' };
  var MATURITY = { IMPLEMENTED: 'Implemented', PARTIAL: 'Partial', PLANNED: 'Planned', UNVERIFIED: 'Unverified' };
  var MATURITY_SAYS = {
    IMPLEMENTED: 'Its authority records it as built. This is not a statement that it is running.',
    PARTIAL: 'Its authority records it as partly built, not configured or partly covered.',
    PLANNED: 'Declared and not built.',
    UNVERIFIED: 'No authority places or confirms it.',
  };
  var EVIDENCE = { VERIFIED: 'Verified source', REFERENCE: 'Source reference', MISSING: 'Missing' };
  var EVIDENCE_SAYS = {
    VERIFIED: 'At least one fact comes from an authority the repository keeps and CI checks.',
    REFERENCE: 'Only the composer’s own rule places it; no authority records it.',
    MISSING: 'No evidence at all.',
  };
  var EDGE = { IMPORTS: 'Imports', DATA: 'Reads or writes data', DEPENDS_ON: 'Depends on', INFRA: 'Infrastructure relationship', IMPLEMENTED_BY: 'Implemented by', IN_BOUNDARY: 'In trust boundary', USES_TOOLS: 'Uses tools' };
  // Where a part is owned and measured: the room the composer recorded for it (node.room). A whole sentence each, so every
  // language orders its own words.
  var ROOMS = { 'infrastructure-city': 'Open in Infrastructure City', 'agents-room': 'Open in the AI Agents Operations Room', cybersecurity: 'Open in Cybersecurity', system: 'Open in SYSTEM' };
  var BAND_LABEL = { experience: 'Experience', governance: 'Governance & Control', application: 'Application', intelligence: 'Intelligence', data: 'Data', platform: 'Platform & Delivery' };
  var ORDER = ['component', 'api', 'sysmodule', 'model', 'agent', 'boundary', 'planned'];

  // ── state ─────────────────────────────────────────────────────────────────
  var AV = {
    root: null, boundRoot: null, state: 'idle', error: '', view: null, byId: {}, sysOf: {}, kids: {}, token: 0,
    mode: '3d', q: '', bandOff: {}, matOff: {}, open: {}, sel: null, opener: null, discOpen: false, stage: null, stageToken: 0, no3d: false, ws: null,
  };

  function apiBase() { return (typeof window.FAM_CONFIG !== 'undefined' && window.FAM_CONFIG.API_BASE) ? window.FAM_CONFIG.API_BASE : '/api/v1'; }
  function token() { try { return (window.State && window.State.token) || localStorage.getItem('familista_token') || ''; } catch (_) { return ''; } }
  /** GET only: the room has no other verb to call. */
  function api(path) {
    var t = token();
    return fetch(apiBase() + path, { method: 'GET', headers: t ? { Authorization: 'Bearer ' + t } : {}, credentials: 'include', cache: 'no-store' })
      .then(function (r) {
        if (r.status === 401 || r.status === 403) throw new Error(T('Only the platform owner can open the Architecture View.'));
        if (r.status === 503) throw new Error(T('The architecture graph is not available on this server.'));
        if (!r.ok) throw new Error(tf('The platform answered HTTP %d.', r.status));
        return r.json();
      }).then(function (b) { return (b && b.data) || b; });
  }
  /** The fields this screen cannot draw without. An absent field is reported, never drawn as empty. */
  var SCHEMA = 1;
  var REQUIRED = ['schemaVersion', 'source', 'bands', 'counts', 'nodes', 'edges', 'discrepancies', 'commit'];

  function index(v) {
    AV.byId = {}; AV.kids = {}; AV.sysOf = {};
    v.nodes.forEach(function (n) { AV.byId[n.id] = n; });
    v.nodes.forEach(function (n) {
      if (n.parent) (AV.kids[n.parent] = AV.kids[n.parent] || []).push(n);
      var cur = n, g = 0; while (cur.parent && g++ < 16) cur = AV.byId[cur.parent];
      AV.sysOf[n.id] = cur.id;
    });
    Object.keys(AV.kids).forEach(function (k) {
      AV.kids[k].sort(function (a, b) { return ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind) || (a.label < b.label ? -1 : a.label > b.label ? 1 : 0); });
    });
  }
  function load() {
    var my = ++AV.token;
    AV.state = AV.view ? 'refreshing' : 'loading'; paintBody();
    return api('/system/architecture').then(function (v) {
      if (my !== AV.token) return;
      var missing = REQUIRED.filter(function (k) { return !v || v[k] === undefined; });
      if (missing.length) throw new Error(T('CONTRACT ERROR') + ' · /system/architecture · ' + T('the response did not carry:') + ' ' + missing.join(', '));
      // a screen built for one version of the view never draws another as if it were the same
      if (v.schemaVersion !== SCHEMA) throw new Error(T('CONTRACT ERROR') + ' · /system/architecture · ' + tf('This screen reads version %d of the view; the platform sent version %d.', SCHEMA, v.schemaVersion));
      AV.view = v; index(v); AV.state = 'ready'; paintAll();
    }).catch(function (e) {
      if (my !== AV.token) return;
      AV.state = 'error'; AV.error = e && e.message ? e.message : String(e); paintBody();
    });
  }

  // ── filters ───────────────────────────────────────────────────────────────
  function visible(n) {
    if (AV.bandOff[n.band]) return false;
    if (n.kind !== 'system' && AV.matOff[n.maturity]) return false;
    return true;
  }
  function matches(n) {
    if (!AV.q) return true;
    var q = AV.q.toLowerCase();
    return n.label.toLowerCase().indexOf(q) >= 0 || n.id.toLowerCase().indexOf(q) >= 0;
  }
  /** The view the stage draws: the bands and maturities switched off are left out, everything else as it came. */
  function filteredView() {
    var v = AV.view, keep = {};
    v.nodes.forEach(function (n) { if (visible(n)) keep[n.id] = 1; });
    return {
      bands: v.bands.map(function (b) { return { id: b.id, label: b.label, systems: b.systems.filter(function (s) { return keep[s]; }) }; }),
      nodes: v.nodes.filter(function (n) { return keep[n.id] && (!n.parent || keep[n.parent]); }),
      edges: v.edges.filter(function (e) { return keep[e.from] && keep[e.to]; }),
    };
  }

  // ── drawing ───────────────────────────────────────────────────────────────
  function ownerNav() {
    if (typeof window.famOwnerNav !== 'function') return '';
    return '<nav class="av-ownernav" aria-label="' + esc(T('Platform owner')) + '">' + window.famOwnerNav('architecture', T, 'av-ownernav') + '</nav>';
  }
  function icon(d) { return '<svg viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">' + d + '</svg>'; }
  var IC = {
    zin: '<circle cx="9" cy="9" r="5.5"/><path d="M13 13l4 4M6.5 9h5M9 6.5v5"/>', zout: '<circle cx="9" cy="9" r="5.5"/><path d="M13 13l4 4M6.5 9h5"/>',
    left: '<path d="M4 10a6 6 0 1 0 2-4.5M4 3.5V7h3.5"/>', right: '<path d="M16 10a6 6 0 1 1-2-4.5M16 3.5V7h-3.5"/>',
    up: '<path d="M10 15V5M6 9l4-4 4 4"/>', down: '<path d="M10 5v10M6 11l4 4 4-4"/>',
    reset: '<path d="M3.5 10a6.5 6.5 0 1 0 1.9-4.6M3.5 3.5V7H7"/>', close: '<path d="M5 5l10 10M15 5 5 15"/>',
  };
  function shell() {
    var langs = AV_LOCALES.map(function (l) {
      return '<button type="button" class="av-lang' + (l[0] === AV_LANG ? ' is-on' : '') + '" data-av-lang="' + l[0] + '" lang="' + l[0] + '" aria-pressed="' + (l[0] === AV_LANG) + '" title="' + esc(l[1]) + '">' + l[0].toUpperCase() + '</button>';
    }).join('');
    var mark = typeof window.famOwnerNavIcon === 'function' ? window.famOwnerNavIcon('architecture', 'av-mark-ico') : '';
    return '<div class="av-shell">'
      + '<header class="av-top">'
      + '<div class="av-top-l"><div class="av-rail"><button type="button" class="av-back" data-av-action="back">' + dirArrow() + ' ' + esc(T('Owner Control')) + '</button>' + ownerNav() + '</div>'
      + '<div class="av-brand"><span class="av-mark" aria-hidden="true">' + mark + '</span><div class="av-brand-t">'
      + '<div class="av-eyebrow">' + esc(T('Familista · Platform owner')) + '</div>'
      + '<h1 class="av-title">' + esc(T('Architecture View')) + '</h1>'
      + '<p class="av-sub">' + esc(T('How the platform fits together, by band and system, and how sure we are of each part. Read-only.')) + '</p></div></div></div>'
      + '<div class="av-top-r"><div class="av-langs" role="group" aria-label="' + esc(T('Language')) + '">' + langs + '</div>'
      + '<button type="button" class="av-btn" data-av-action="reload" id="av-reload">' + esc(T('Refresh')) + '</button></div>'
      + '</header>'
      + '<div class="av-work" id="av-work"></div>'
      + '<section class="av-insp" id="av-insp" role="dialog" aria-modal="false" aria-labelledby="av-insp-h" hidden></section>'
      + '<section class="av-disc" id="av-disc" role="dialog" aria-modal="false" aria-labelledby="av-disc-h" hidden></section>'
      + '<div class="av-sr" id="av-live" role="status" aria-live="polite"></div>'
      + '</div>';
  }

  function skeleton() {
    return '<div class="av-skel" role="status" aria-label="' + esc(T('Reading the architecture…')) + '"><div class="av-skel-side"></div><div class="av-skel-main"></div></div>';
  }

  function explorer() {
    var v = AV.view, c = v.counts;
    var bands = v.bands.map(function (b) {
      var n = v.nodes.filter(function (x) { return x.band === b.id && x.kind !== 'system'; }).length;
      var on = !AV.bandOff[b.id];
      return '<li><button type="button" class="av-chip' + (on ? ' is-on' : '') + '" data-av-band="' + b.id + '" aria-pressed="' + on + '">'
        + '<span class="av-chip-l">' + esc(T(BAND_LABEL[b.id] || b.label)) + '</span><span class="av-chip-n">' + num(n) + '</span></button></li>';
    }).join('');
    var mats = Object.keys(MATURITY).map(function (m) {
      var on = !AV.matOff[m];
      return '<li><button type="button" class="av-chip av-chip--m' + (on ? ' is-on' : '') + '" data-av-mat="' + m + '" aria-pressed="' + on + '">'
        + glyph(m) + '<span class="av-chip-l">' + esc(T(MATURITY[m])) + '</span><span class="av-chip-n">' + num(c.maturity[m] || 0) + '</span></button></li>';
    }).join('');
    return '<aside class="av-side" aria-label="' + esc(T('Explorer')) + '">'
      + '<div class="av-search"><label class="av-sr" for="av-q">' + esc(T('Search systems and parts')) + '</label>'
      + '<input id="av-q" class="av-input" type="search" autocomplete="off" spellcheck="false" placeholder="' + esc(T('Search systems and parts')) + '" value="' + esc(AV.q) + '" data-av-q></div>'
      + '<div class="av-side-scroll" tabindex="0" role="region" aria-label="' + esc(T('Explorer')) + '">'
      + '<h2 class="av-h">' + esc(T('Bands')) + '</h2><ul class="av-chips" role="list">' + bands + '</ul>'
      + '<h2 class="av-h">' + esc(T('Maturity')) + '</h2><ul class="av-chips" role="list">' + mats + '</ul>'
      + '<h2 class="av-h" id="av-tree-h">' + esc(T('Systems')) + '</h2><div id="av-tree">' + tree() + '</div>'
      + '</div></aside>';
  }
  function glyph(m) {
    return '<span class="av-glyph av-glyph--' + String(m).toLowerCase() + '" aria-hidden="true"></span>';
  }
  function nodeBtn(n, extra) {
    return '<button type="button" class="av-node' + (AV.sel === n.id ? ' is-sel' : '') + '" data-av-node="' + esc(n.id) + '"' + (AV.sel === n.id ? ' aria-current="true"' : '') + '>'
      + glyph(n.maturity) + '<span class="av-node-l">' + data(n.label) + '</span>'
      + '<span class="av-node-k">' + esc(T(KIND[n.kind] || n.kind)) + '</span>' + (extra || '') + '</button>';
  }
  function tree() {
    var v = AV.view;
    if (AV.q) {
      var hits = v.nodes.filter(function (n) { return visible(n) && matches(n); });
      if (!hits.length) return '<p class="av-empty">' + esc(T('Nothing in the architecture matches this search.')) + '</p>';
      return '<p class="av-note">' + esc(tf('%d matches', hits.length)) + '</p><ul class="av-list" role="list">' + hits.slice(0, 120).map(function (n) { return '<li>' + nodeBtn(n) + '</li>'; }).join('') + '</ul>'
        + (hits.length > 120 ? '<p class="av-note">' + esc(tf('Showing the first %d. Narrow the search to see the rest.', 120)) + '</p>' : '');
    }
    return v.bands.map(function (b) {
      if (AV.bandOff[b.id]) return '';
      var systems = b.systems.map(function (sid) { return AV.byId[sid]; }).filter(Boolean);
      return '<section class="av-tband"><h3 class="av-tband-h">' + esc(T(BAND_LABEL[b.id] || b.label)) + '</h3><ul class="av-list" role="list">'
        + systems.map(function (s) {
          var parts = partsOf(s.id).filter(visible), open = !!AV.open[s.id];
          return '<li class="av-tsys"><div class="av-tsys-row">'
            + '<button type="button" class="av-twist" data-av-open="' + esc(s.id) + '" aria-expanded="' + open + '" aria-label="' + esc(s.label + ' · ' + tf('show or hide its %d parts', parts.length)) + '"><span aria-hidden="true">' + (open ? '▾' : '▸') + '</span></button>'
            + nodeBtn(s, '<span class="av-node-n">' + num(parts.length) + '</span>') + '</div>'
            + (open ? '<ul class="av-list av-list--in" role="list">' + parts.map(function (n) { return '<li>' + nodeBtn(n) + '</li>'; }).join('') + '</ul>' : '')
            + '</li>';
        }).join('') + '</ul></section>';
    }).join('');
  }
  function partsOf(sid) {
    return AV.view.nodes.filter(function (n) { return n.kind !== 'system' && AV.sysOf[n.id] === sid; })
      .sort(function (a, b) { return ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind) || (a.label < b.label ? -1 : a.label > b.label ? 1 : 0); });
  }

  function main() {
    var v = AV.view, c = v.counts, nodes = v.nodes.length, rels = v.edges.length;
    var modes = [['3d', '3D'], ['outline', 'Outline']].map(function (m) {
      var on = AV.mode === m[0], off = m[0] === '3d' && AV.no3d;
      return '<button type="button" class="av-seg' + (on ? ' is-on' : '') + '" data-av-mode="' + m[0] + '" aria-pressed="' + on + '"' + (off ? ' disabled' : '') + '>' + esc(T(m[1])) + '</button>';
    }).join('');
    var cam = AV.mode === '3d' && !AV.no3d ? '<div class="av-cam" role="group" aria-label="' + esc(T('Camera')) + '">'
      + camBtn('zin', 'Zoom in') + camBtn('zout', 'Zoom out') + camBtn('left', 'Rotate left') + camBtn('right', 'Rotate right')
      + camBtn('up', 'Tilt up') + camBtn('down', 'Tilt down') + camBtn('reset', 'Show the whole stack') + '</div>' : '';
    var disc = v.discrepancies.length;
    return '<main class="av-main" id="av-main">'
      + '<div class="av-toolbar">'
      + '<div class="av-segs" role="group" aria-label="' + esc(T('View')) + '">' + modes + '</div>' + cam
      + '<p class="av-count">' + esc(tf('%d parts · %d relationships', nodes - (c.nodes.system || 0), rels)) + '</p>'
      + '<button type="button" class="av-btn av-btn--disc" data-av-action="disc" aria-haspopup="dialog" aria-expanded="' + AV.discOpen + '">'
      + esc(disc === 1 ? T('1 discrepancy') : tf('%d discrepancies', disc)) + '</button>'
      + '</div>'
      + '<div class="av-stage-wrap"><div class="av-bands" role="group" aria-label="' + esc(T('Bands')) + '"' + (AV.mode === '3d' && !AV.no3d ? '' : ' hidden') + '>'
      + v.bands.map(function (b) { return '<button type="button" class="av-band' + (AV.bandOff[b.id] ? ' is-off' : '') + '" data-av-layer="' + b.id + '"' + (AV.bandOff[b.id] ? ' disabled' : '') + '>' + esc(T(BAND_LABEL[b.id] || b.label)) + '</button>'; }).join('')
      + '</div>'
      + '<div class="av-stage" id="av-stage">' + (AV.mode === 'outline' || AV.no3d ? outline() : '<div class="av-3d-host" id="av-3d"></div>') + '</div></div>'
      + legend()
      + '</main>';
  }
  function camBtn(k, label) { return '<button type="button" class="av-camb" data-av-cam="' + k + '" aria-label="' + esc(T(label)) + '" title="' + esc(T(label)) + '">' + icon(IC[k]) + '</button>'; }

  function legend() {
    var kinds = ORDER.map(function (k) { return '<li><span class="av-sw av-sw--' + k + '" aria-hidden="true"></span>' + esc(T(KIND_PLURAL[k])) + '</li>'; }).join('');
    var fills = [['IMPLEMENTED', 'Solid: implemented'], ['PARTIAL', 'Translucent: partial'], ['PLANNED', 'Wire frame: planned'], ['UNVERIFIED', 'Violet wire frame: unverified']]
      .map(function (m) { return '<li>' + glyph(m[0]) + esc(T(m[1])) + '</li>'; }).join('');
    var src = AV.view.source, prov = AV.view.commit ? T('Composed from the build') + ' ' + code(String(AV.view.commit).slice(0, 12)) : esc(T('Composed from this server’s source'));
    return '<footer class="av-legend">'
      + '<ul class="av-key" role="list" aria-label="' + esc(T('Colour is the kind of part')) + '">' + kinds + '</ul>'
      + '<ul class="av-key" role="list" aria-label="' + esc(T('The fill is the maturity')) + '">' + fills + '</ul>'
      + '<p class="av-prov">' + prov + ' · ' + esc(tf('projected from the Neural Digital Twin’s %d nodes and %d relationships', src.nodes, src.edges)) + ' · '
      + esc(T('No runtime health is drawn: the graph is built from the source, not measured.')) + '</p>'
      + '</footer>';
  }

  function outline() {
    var v = AV.view;
    var html = v.bands.map(function (b) {
      if (AV.bandOff[b.id]) return '';
      var systems = b.systems.map(function (s) { return AV.byId[s]; }).filter(Boolean);
      return '<section class="av-oband" aria-labelledby="av-ob-' + b.id + '"><h2 class="av-oband-h" id="av-ob-' + b.id + '">' + esc(T(BAND_LABEL[b.id] || b.label)) + '</h2>'
        + '<div class="av-osys-grid">' + systems.map(function (s) {
          var parts = partsOf(s.id).filter(visible), groups = {};
          parts.forEach(function (p) { (groups[p.kind] = groups[p.kind] || []).push(p); });
          return '<article class="av-osys' + (AV.sel === s.id ? ' is-sel' : '') + '"><h3 class="av-osys-h">' + nodeBtn(s) + '</h3>'
            + (s.rolled ? '<p class="av-note">' + esc(tf('%d code modules · %d source files', s.rolled.modules, s.rolled.files)) + '</p>' : '')
            + (parts.length ? ORDER.filter(function (k) { return groups[k]; }).map(function (k) {
              return '<h4 class="av-okind">' + esc(T(KIND_PLURAL[k])) + ' <span class="av-okind-n">' + num(groups[k].length) + '</span></h4>'
                + '<ul class="av-list" role="list">' + groups[k].map(function (n) { return '<li>' + nodeBtn(n) + '</li>'; }).join('') + '</ul>';
            }).join('') : '<p class="av-empty">' + esc(T('No part of this system is in the view with the filters set.')) + '</p>')
            + '</article>';
        }).join('') + '</div></section>';
    }).join('');
    return '<div class="av-outline" tabindex="0" role="region" aria-label="' + esc(T('Outline of the architecture')) + '">'
      + (AV.no3d ? '<p class="av-note av-note--box">' + esc(T('3D is not available on this device. The outline shows the same architecture.')) + '</p>' : '')
      + (html || '<p class="av-empty">' + esc(T('Every band is switched off. Switch one on in the explorer.')) + '</p>') + '</div>';
  }

  // ── the inspector ────────────────────────────────────────────────────────
  function inspector(n) {
    var out = AV.view.edges.filter(function (e) { return e.from === n.id; }), inc = AV.view.edges.filter(function (e) { return e.to === n.id; });
    var sys = AV.byId[AV.sysOf[n.id]], par = n.parent ? AV.byId[n.parent] : null;
    var runtime = n.kind === 'component'
      ? (n.facts && n.facts.healthSignal === true
        ? '<p>' + esc(T('Measured live in Infrastructure City, not in this view.')) + '</p>' + roomLink('infrastructure-city')
        : '<p>' + esc(T('Not monitored: no health signal is registered for this component.')) + '</p>')
      : '<p>' + esc(T('Runtime health is measured for components only.')) + '</p>';
    var refs = (n.refs || []).map(function (r) {
      return '<li>' + code(r.p + (r.l ? ':' + r.l : '')) + ' <span class="av-auth">' + data(r.a) + '</span></li>';
    }).join('');
    var facts = n.facts ? Object.keys(n.facts).sort().map(function (k) {
      var val = n.facts[k], shown = Array.isArray(val) ? val.join(', ') : String(val);
      return '<div class="av-fact"><dt>' + code(k) + '</dt><dd>' + data(shown) + '</dd></div>';
    }).join('') : '';
    var kids = AV.kids[n.id] || [];
    return '<header class="av-insp-head" data-av-handle>'
      + '<div class="av-insp-t"><div class="av-eyebrow">' + esc(T(KIND[n.kind] || n.kind)) + ' · ' + esc(T(BAND_LABEL[n.band])) + '</div>'
      + '<h2 class="av-insp-h" id="av-insp-h">' + data(n.label) + '</h2>'
      + '<p class="av-insp-id">' + code(n.id) + '</p></div>'
      + '<button type="button" class="av-iconbtn" data-av-action="close" aria-label="' + esc(T('Close the inspector')) + '">' + icon(IC.close) + '</button>'
      + '</header>'
      + '<div class="av-insp-body" tabindex="0" role="region" aria-label="' + esc(T('Details')) + '">'
      + (n.summary ? '<p class="av-summary">' + english(n.summary) + '</p>' : '')
      + '<dl class="av-dims">'
      + '<div class="av-dim"><dt>' + esc(T('Maturity')) + '</dt><dd>' + glyph(n.maturity) + '<strong>' + esc(T(MATURITY[n.maturity])) + '</strong><p>' + esc(T(MATURITY_SAYS[n.maturity])) + '</p></dd></div>'
      + '<div class="av-dim"><dt>' + esc(T('Runtime health')) + '</dt><dd>' + runtime + '</dd></div>'
      + '<div class="av-dim"><dt>' + esc(T('Evidence')) + '</dt><dd><strong>' + esc(T(EVIDENCE[n.evidence])) + '</strong><p>' + esc(T(EVIDENCE_SAYS[n.evidence])) + '</p>'
      + (refs ? '<ul class="av-refs" role="list">' + refs + '</ul>' : '') + '</dd></div>'
      + '</dl>'
      + (n.unknown && n.unknown.length ? '<h3 class="av-h">' + esc(T('What is not known')) + '</h3><ul class="av-unknown" role="list">' + n.unknown.map(function (u) { return '<li>' + english(u) + '</li>'; }).join('') + '</ul>' : '')
      + '<h3 class="av-h">' + esc(T('Where it sits')) + '</h3><p class="av-where">'
      + esc(T(BAND_LABEL[n.band])) + (sys && sys.id !== n.id ? ' › ' + jump(sys) : '') + (par && par.id !== (sys && sys.id) ? ' › ' + jump(par) : '') + '</p>'
      + (n.kind === 'system' && n.rolled ? '<p class="av-note">' + esc(tf('%d code modules · %d source files', n.rolled.modules, n.rolled.files)) + ' · ' + esc(T('the files themselves are in the Neural Digital Twin.')) + '</p>' : '')
      + (n.bandBasis === 'none' ? '<p class="av-note av-note--box">' + esc(T('No district evidence: no category places this system, so it sits with the application code it is made of.')) + '</p>' : '')
      + (kids.length ? '<h3 class="av-h">' + esc(tf('Contains %d', kids.length)) + '</h3><ul class="av-list" role="list">' + kids.slice(0, 40).map(function (k) { return '<li>' + nodeBtn(k) + '</li>'; }).join('') + '</ul>'
        + (kids.length > 40 ? '<p class="av-note">' + esc(tf('and %d more in the explorer', kids.length - 40)) + '</p>' : '') : '')
      + rels(T('Relationships out'), out, 'to') + rels(T('Relationships in'), inc, 'from')
      + (facts ? '<h3 class="av-h">' + esc(T('Recorded facts')) + '</h3><dl class="av-facts">' + facts + '</dl>' : '')
      + '<div class="av-go">' + (n.room ? roomLink(n.room) : '') + '<button type="button" class="av-btn" data-av-room="neural-twin">' + esc(T('Open the Neural Digital Twin')) + '</button></div>'
      + '</div>';
  }
  function jump(n) { return '<button type="button" class="av-link" data-av-node="' + esc(n.id) + '">' + data(n.label) + '</button>'; }
  function roomLink(room) {
    if (!ROOMS[room]) return '';
    return '<button type="button" class="av-btn av-btn--go" data-av-room="' + esc(room) + '">' + esc(T(ROOMS[room])) + '</button>';
  }
  function rels(title, list, side) {
    if (!list.length) return '<h3 class="av-h">' + esc(title) + '</h3><p class="av-empty">' + esc(T('None recorded.')) + '</p>';
    var by = {};
    list.forEach(function (e) { (by[e.kind] = by[e.kind] || []).push(e); });
    return '<h3 class="av-h">' + esc(title) + ' <span class="av-okind-n">' + num(list.length) + '</span></h3>'
      + Object.keys(by).sort().map(function (k) {
        var es = by[k].slice().sort(function (a, b) { return b.via - a.via; });
        return '<h4 class="av-okind">' + esc(T(EDGE[k] || k)) + '</h4><ul class="av-rels" role="list">' + es.slice(0, 12).map(function (e) {
          var o = AV.byId[side === 'to' ? e.to : e.from];
          return '<li>' + (o ? jump(o) : code(side === 'to' ? e.to : e.from)) + (e.sub ? ' ' + code(e.sub) : '')
            + ' <span class="av-via">' + esc(e.via === 1 ? T('1 relationship') : tf('%d relationships', e.via)) + '</span></li>';
        }).join('') + '</ul>' + (es.length > 12 ? '<p class="av-note">' + esc(tf('and %d more', es.length - 12)) + '</p>' : '');
      }).join('');
  }
  function discPanel() {
    var d = AV.view.discrepancies;
    return '<header class="av-insp-head" data-av-handle><div class="av-insp-t"><div class="av-eyebrow">' + esc(T('Where the authorities disagree')) + '</div>'
      + '<h2 class="av-insp-h" id="av-disc-h">' + esc(T('Discrepancies')) + '</h2></div>'
      + '<button type="button" class="av-iconbtn" data-av-action="disc-close" aria-label="' + esc(T('Close')) + '">' + icon(IC.close) + '</button></header>'
      + '<div class="av-insp-body" tabindex="0" role="region" aria-label="' + esc(T('Discrepancies')) + '">'
      + '<p class="av-note">' + esc(T('Both claims are shown. The composer resolves no conflict between authorities.')) + '</p>'
      + (d.length ? '<ul class="av-dlist" role="list">' + d.map(function (x) {
        return '<li><h3 class="av-dsub">' + english(x.subject) + '</h3><p>' + english(x.detail) + '</p><ul class="av-refs" role="list">'
          + x.evidence.map(function (r) { return '<li>' + code(r.p + (r.l ? ':' + r.l : '')) + ' <span class="av-auth">' + data(r.a) + '</span></li>'; }).join('') + '</ul></li>';
      }).join('') + '</ul>' : '<p class="av-empty">' + esc(T('The authorities agree: no discrepancy is recorded.')) + '</p>')
      + '</div>';
  }

  function paintBody() {
    var work = AV.root && AV.root.querySelector('#av-work');
    if (!work) return;
    var btn = AV.root.querySelector('#av-reload'); if (btn) btn.disabled = AV.state === 'loading' || AV.state === 'refreshing';
    if (AV.state === 'loading') { work.setAttribute('aria-busy', 'true'); work.innerHTML = skeleton(); return; }
    if (AV.state === 'refreshing') { work.setAttribute('aria-busy', 'true'); return; }
    work.setAttribute('aria-busy', 'false');
    if (AV.state === 'error') {
      stageDispose();
      work.innerHTML = '<section class="av-error" role="alert"><h2 class="av-h">' + esc(T('The Architecture View could not be read')) + '</h2><p>' + esc(AV.error) + '</p>'
        + '<p><button type="button" class="av-btn" data-av-action="reload">' + esc(T('Try again')) + '</button></p></section>';
      return;
    }
    if (!AV.view) return;
    var keep = work.querySelector('.av-3d-host');
    if (keep) keep.parentNode.removeChild(keep);
    work.innerHTML = explorer() + main();
    place(keep);
  }
  function paintAll() {
    var root = AV.root; if (!root) return;
    root.setAttribute('dir', AV_DIR); root.setAttribute('lang', AV_LANG);
    var keep = root.querySelector('.av-3d-host');
    if (keep) keep.parentNode.removeChild(keep);
    root.innerHTML = shell();
    paintBody();
    if (keep) place(keep);
    paintPanels();
  }
  function paintTree() { var t = AV.root && AV.root.querySelector('#av-tree'); if (t) t.innerHTML = tree(); }
  function paintPanels() {
    var p = AV.root && AV.root.querySelector('#av-insp'), d = AV.root && AV.root.querySelector('#av-disc');
    var n = AV.sel && AV.byId[AV.sel];
    if (p) { if (n) { p.innerHTML = inspector(n); p.hidden = false; glass(p); } else { p.hidden = true; p.innerHTML = ''; } }
    if (d) { if (AV.discOpen && AV.view) { d.innerHTML = discPanel(); d.hidden = false; glass(d); } else { d.hidden = true; d.innerHTML = ''; } }
  }

  // ── the 3D stage ─────────────────────────────────────────────────────────
  function stageDispose() { if (AV.stage) { try { AV.stage.dispose(); } catch (_) {} AV.stage = null; } }
  function kindPalette() {
    var host = AV.root && AV.root.querySelector('.av-legend'), pal = {};
    if (!host || !window.getComputedStyle) return pal;
    ORDER.forEach(function (k) {
      var sw = host.querySelector('.av-sw--' + k); if (!sw) return;
      var m = /rgba?\(([^)]+)\)/.exec(getComputedStyle(sw).backgroundColor || '');
      if (m) { var p = m[1].split(',').map(function (x) { return parseFloat(x); }); if (p.length >= 3) pal[k] = [p[0], p[1], p[2]]; }
    });
    return pal;
  }
  /** Mount the stage in its slot, or move the one already mounted back into it. */
  function place(keep) {
    var slot = AV.root && AV.root.querySelector('#av-3d');
    if (!slot) { if (AV.mode !== '3d') stageDispose(); return; }
    if (keep && AV.stage && !AV.stage.isDisposed()) {
      slot.parentNode.replaceChild(keep, slot); keep.id = 'av-3d';
      AV.stage.setView(filteredView()); AV.stage.select(AV.sel);
      return;
    }
    var my = ++AV.stageToken;
    slot.innerHTML = '<p class="av-note av-note--load">' + esc(T('Loading the 3D stage…')) + '</p>';
    var go = function (ok) {
      if (my !== AV.stageToken || !AV.root) return;
      var host = AV.root.querySelector('#av-3d'); if (!host) return;
      host.innerHTML = '';
      var mounted = ok && window.FamArchitecture3D ? window.FamArchitecture3D.mount(host, {
        view: filteredView(), palette: kindPalette(),
        label: T('The platform architecture in 3D: six layers, one per band. Drag or use the arrow keys to rotate, scroll or + and − to zoom, select a part to inspect it.'),
        onPick: function (id) { if (id) select(id, null, true); },
        onEscape: function () { if (AV.sel) closeInspector(); },
      }) : null;
      if (!mounted) { AV.no3d = true; AV.mode = 'outline'; paintBody(); return; }
      AV.stage = mounted; host.__avx3d = mounted;
      if (AV.sel) mounted.select(AV.sel);
    };
    if (typeof window._famLoad3DStage === 'function') window._famLoad3DStage(go); else go(!!window.BABYLON);
  }

  // ── selection ────────────────────────────────────────────────────────────
  function say(text) { var l = AV.root && AV.root.querySelector('#av-live'); if (l) l.textContent = text; }
  function select(id, opener, fromStage) {
    var n = AV.byId[id]; if (!n) return;
    AV.sel = id; AV.opener = opener || (fromStage && AV.root ? AV.root.querySelector('.avx3d-canvas') : null);
    if (AV.stage) { AV.stage.select(id); if (!fromStage) AV.stage.focusNode(id); }
    // the explorer opens the system that holds it, so the selection is visible there too
    var sid = AV.sysOf[id]; if (sid && sid !== id) AV.open[sid] = true;
    paintTree(); markSelection(); paintPanels();
    say(T(KIND[n.kind] || n.kind) + ' · ' + n.label);
    var h = AV.root && AV.root.querySelector('#av-insp-h'); if (h) { h.setAttribute('tabindex', '-1'); h.focus(); }
  }
  function markSelection() {
    if (!AV.root) return;
    AV.root.querySelectorAll('.av-osys').forEach(function (el) {
      var b = el.querySelector('.av-osys-h [data-av-node]'); el.classList.toggle('is-sel', !!b && b.getAttribute('data-av-node') === AV.sel);
    });
    AV.root.querySelectorAll('#av-main .av-node').forEach(function (b) {
      var on = b.getAttribute('data-av-node') === AV.sel; b.classList.toggle('is-sel', on);
      if (on) b.setAttribute('aria-current', 'true'); else b.removeAttribute('aria-current');
    });
  }
  function closeInspector() {
    var back = AV.opener; AV.sel = null; AV.opener = null;
    if (AV.stage) AV.stage.select(null);
    paintTree(); markSelection(); paintPanels();
    if (back && back.isConnected) back.focus();
  }

  // ── the floating panels: the shared glass workspace (public/ui/glass-workspace.js) ──
  /** Where a panel first opens on a wide layout: inside the stage, below the toolbar, so it covers no control. The
   *  inspector takes the inline end and the discrepancies the inline start. A narrow layout keeps the stylesheet's sheet. */
  function inStage(el) {
    var wrap = AV.root && AV.root.querySelector('.av-stage-wrap');
    if (!wrap || window.innerWidth <= 980 || window.innerHeight <= 620) return;
    var r = wrap.getBoundingClientRect(), gap = 12, disc = el.classList.contains('av-disc');
    var w = Math.min(disc ? 460 : 400, r.width - 2 * gap), atEnd = !disc;
    el.style.top = Math.round(r.top + gap) + 'px';
    var room = Math.max(240, Math.min(r.height, window.innerHeight - r.top) - 2 * gap);
    // the discrepancies are a short list: the panel is as tall as they are, up to the stage
    if (disc) { var hd = el.querySelector('.av-insp-head'), bd = el.querySelector('.av-insp-body'); if (hd && bd) room = Math.min(room, Math.max(240, hd.offsetHeight + bd.scrollHeight + 4)); }
    el.style.height = Math.round(room) + 'px';
    el.style.width = Math.round(w) + 'px';
    el.style.left = Math.round(atEnd !== (AV_DIR === 'rtl') ? r.right - gap - w : r.left + gap) + 'px';
  }
  // Moved by the header, resized from the corner, from a mouse, a finger or the keyboard; the last rectangle is kept per
  // panel in this browser and clamped back into the viewport. One controller for the page, released on teardown.
  function glass(panel) {
    if (!window.FamGlassWorkspace) return;
    if (!AV.ws) AV.ws = window.FamGlassWorkspace.bind({ panel: '.av-insp, .av-disc', handle: '[data-av-handle]', idAttr: 'id', storage: 'familista.architecture.panels', minW: 300, minH: 240 });
    AV.ws.place(panel, inStage);
    // a rectangle was applied (remembered, or the stage's own): it is physical, so the logical inset the stylesheet set
    // for the first opening must not also pull at it, in either direction of writing
    if (panel.style.left) { panel.style.right = 'auto'; panel.style.bottom = 'auto'; }
    var h = panel.querySelector('[data-av-handle]');
    if (h) { h.setAttribute('title', T('Drag or use the arrow keys to move')); h.setAttribute('aria-label', T('Move the panel: drag, or use the arrow keys')); }
  }

  // ── events: delegated from the root, once per root ELEMENT (a rebuilt page gets its own) ──
  function onClick(e) {
    var t = e.target, q; if (!t || !t.closest) return;
    if ((q = t.closest('[data-av-lang]'))) { changeLang(q.getAttribute('data-av-lang')); return; }
    if ((q = t.closest('[data-av-node]'))) { select(q.getAttribute('data-av-node'), q); return; }
    if ((q = t.closest('[data-av-open]'))) {
      var sid = q.getAttribute('data-av-open'); AV.open[sid] = !AV.open[sid]; paintTree();
      var again = AV.root.querySelector('[data-av-open="' + sid + '"]'); if (again) again.focus(); return;
    }
    if ((q = t.closest('[data-av-band]'))) { var b = q.getAttribute('data-av-band'); AV.bandOff[b] = !AV.bandOff[b]; refilter('[data-av-band="' + b + '"]'); return; }
    if ((q = t.closest('[data-av-mat]'))) { var m = q.getAttribute('data-av-mat'); AV.matOff[m] = !AV.matOff[m]; refilter('[data-av-mat="' + m + '"]'); return; }
    if ((q = t.closest('[data-av-mode]'))) { if (q.disabled) return; AV.mode = q.getAttribute('data-av-mode'); if (AV.mode !== '3d') stageDispose(); paintBody(); var f = AV.root.querySelector('[data-av-mode="' + AV.mode + '"]'); if (f) f.focus(); return; }
    if ((q = t.closest('[data-av-layer]'))) { if (AV.stage) AV.stage.focusLayer(q.getAttribute('data-av-layer')); return; }
    if ((q = t.closest('[data-av-cam]'))) { cam(q.getAttribute('data-av-cam')); return; }
    if ((q = t.closest('[data-av-room]'))) { go(q.getAttribute('data-av-room')); return; }
    if ((q = t.closest('[data-av-action]'))) {
      var a = q.getAttribute('data-av-action');
      if (a === 'back') go('owner-home');
      else if (a === 'reload') load();
      else if (a === 'close') closeInspector();
      else if (a === 'disc') { AV.discOpen = !AV.discOpen; paintPanels(); syncDisc(); }
      else if (a === 'disc-close') { AV.discOpen = false; paintPanels(); syncDisc(); var o = AV.root.querySelector('[data-av-action="disc"]'); if (o) o.focus(); }
    }
  }
  function syncDisc() { var b = AV.root && AV.root.querySelector('[data-av-action="disc"]'); if (b) b.setAttribute('aria-expanded', String(AV.discOpen)); }
  function refilter(sel) {
    if (AV.sel && AV.byId[AV.sel] && !visible(AV.byId[AV.sel])) { AV.sel = null; paintPanels(); }
    paintBody();
    var f = AV.root.querySelector(sel); if (f) f.focus();
  }
  function cam(k) {
    var s = AV.stage; if (!s) return;
    if (k === 'zin') s.zoom(0.8); else if (k === 'zout') s.zoom(1.25); else if (k === 'left') s.rotate(-Math.PI / 12); else if (k === 'right') s.rotate(Math.PI / 12);
    else if (k === 'up') s.tilt(-0.12); else if (k === 'down') s.tilt(0.12); else if (k === 'reset') s.reset();
  }
  function go(page) { try { window.navTo(page, null); } catch (_) {} }
  var qTimer = null;
  function onInput(e) {
    var t = e.target; if (!t || !t.hasAttribute || !t.hasAttribute('data-av-q')) return;
    clearTimeout(qTimer);
    qTimer = setTimeout(function () { AV.q = String(t.value || '').trim(); paintTree(); }, 120);
  }
  function onKey(e) {
    if (e.key === 'Escape') {
      if (AV.discOpen) { AV.discOpen = false; paintPanels(); syncDisc(); var o = AV.root.querySelector('[data-av-action="disc"]'); if (o) o.focus(); e.preventDefault(); return; }
      if (AV.sel && !(e.target && e.target.classList && e.target.classList.contains('avx3d-canvas'))) { closeInspector(); e.preventDefault(); }
      return;
    }
    if ((e.ctrlKey || e.metaKey) && (e.key === 'k' || e.key === 'K')) { var q = AV.root.querySelector('#av-q'); if (q) { q.focus(); q.select(); e.preventDefault(); } }
  }
  function changeLang(tag) {
    var l = localeOf(tag);
    var apply = (window.I18N_APPLY && typeof window.I18N_APPLY.change === 'function') ? window.I18N_APPLY.change(l[3]) : Promise.resolve();
    Promise.resolve(apply).catch(function () {}).then(function () { return setLocale(l[0]); }).then(function () {
      paintAll();
      if (AV.stage && AV.stage.canvas) AV.stage.canvas.setAttribute('aria-label', T('The platform architecture in 3D: six layers, one per band. Drag or use the arrow keys to rotate, scroll or + and − to zoom, select a part to inspect it.'));
      var f = AV.root && AV.root.querySelector('[data-av-lang="' + l[0] + '"]'); if (f) f.focus();
    });
  }
  function bind(root) {
    if (AV.boundRoot === root) return;
    root.addEventListener('click', onClick);
    root.addEventListener('input', onInput);
    root.addEventListener('keydown', onKey);
    AV.boundRoot = root;
  }

  // ── mount ─────────────────────────────────────────────────────────────────
  window.renderFamilistaArchitectureView = function (host) {
    host = host || document.getElementById('av-root');
    if (!host) return;
    AV.root = host; host.classList.add('av-root');
    bind(host);
    setLocale(initialLocale()).then(function () {
      paintAll();
      return load();
    });
  };
  window.teardownFamilistaArchitectureView = function () {
    // No stream or timer of its own beyond the search debounce. The stage releases its WebGL context; the selection,
    // filters and panels are dropped so the room opens clean next time; the read view is kept.
    clearTimeout(qTimer);
    stageDispose(); AV.stageToken++;
    if (AV.ws) { AV.ws.destroy(); AV.ws = null; }
    AV.sel = null; AV.opener = null; AV.discOpen = false; AV.q = ''; AV.bandOff = {}; AV.matOff = {}; AV.open = {}; AV.mode = '3d';
  };
  // Exposed for the test suite and the browser proof: the vocabulary, and the stage.
  window.__familistaArchitectureSeen = function () { return Object.keys(AV_SEEN).sort(); };
  window.__familistaArchitectureMissing = function () { return AV_LANG === 'en' ? [] : Object.keys(AV_SEEN).filter(function (k) { return !hasKey(k); }).sort(); };
  window.__AV_STATE = function () { return { state: AV.state, mode: AV.mode, sel: AV.sel, no3d: AV.no3d, stage: AV.stage ? AV.stage.stats() : null, nodes: AV.view ? AV.view.nodes.length : 0 }; };
})();
