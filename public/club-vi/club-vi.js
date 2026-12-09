/* ════════════════════════════════════════════════════════════════════════════
   Familista — Club Video Intelligence workspace

   The club's authorized window onto Familista Vision. It runs no engine of its own: it reads the sessions the
   engine produced (public/club-vi/club-vi-data.js), draws a frame with the Vision module's own reading rules
   (window.FamVisionKit), puts it on the platform's one 3D stage (window.FamTactical3D), plays a club's live feed
   through the shared live client (window.FamLiveVideo) and lays its panels out with the shared glass workspace
   (window.FamGlassWorkspace). Owner administration (models, sources, calibration, devices) stays in the Owner's
   Vision room; nothing here can start, stop or configure the engine.

   One clock. The recording's own playhead drives the frame when the recording is provably the file the engine
   processed (synchronised: declared or checksum-equal); otherwise the timeline drives it at the engine's
   timestamps and the main view shows the detections in camera space, labelled as such. Video, overlay, 3D,
   metrics and timeline all read the same frame.

   Honesty. A capability this deployment does not have (recording, live media) is shown disabled with its reason.
   A test pattern is labelled TEST STREAM wherever it appears. A figure the evidence does not support is "—".
   ════════════════════════════════════════════════════════════════════════════ */
(function (root) {
  'use strict';
  var doc = root.document;
  var D = function () { return root.FamClubVIData; };
  var STORE = 'fam.cvi.panels.v2', PREFS = 'fam.cvi.prefs';

  var VI = {
    root: null, bound: false, mode: 'recorded',
    sessions: null, sessionsErr: null, ref: null, s: null, ix: null, loading: false, loadErr: null,
    frame: null, t: 0, playing: false, speed: 1, lastTs: 0, raf: 0, last3d: 0,
    selected: null, team: null,
    layers: { players: true, labels: true, ball: true, trails: false, draw: true, only: false },
    tool: 'select', drawings: [], redo: [], draft: null, filter: null, view: 'broadcast', folded: false, ro: null, roTimer: 0,
    zoom: { s: 1, x: 0, y: 0 }, pointers: {}, pinch: null, pan: null,
    media: null, asset: null, synced: false, hls: null, videoErr: null,
    stage: null, stageToken: 0, stageErr: null,
    live: { targets: null, target: null, desc: null, conn: null, state: null, info: null, es: null, packets: 0, kinds: {}, insights: [], lastAt: null, chan: 'closed', stats: null, statsTimer: 0, err: null },
    ws: null, compact: false, mq: null, z: 10, max: null, resizeTimer: 0,
  };

  // ── small helpers ────────────────────────────────────────────────────────────
  function esc(v) { return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function $(sel) { return VI.root ? VI.root.querySelector(sel) : null; }
  function $all(sel) { return VI.root ? Array.prototype.slice.call(VI.root.querySelectorAll(sel)) : []; }
  function lang() { return (doc.documentElement.getAttribute('lang') || 'en-GB'); }
  function num(v, d) { if (v == null || !isFinite(v)) return null; try { return new Intl.NumberFormat(lang(), { maximumFractionDigits: d || 0, minimumFractionDigits: d || 0 }).format(v); } catch (e) { return Number(v).toFixed(d || 0); } }
  function pct(v) { return v == null ? null : num(v * 100, 0) + '%'; }
  function clock(t) { if (t == null || !isFinite(t)) return '—'; t = Math.max(0, t); var m = Math.floor(t / 60), s = t - m * 60; return (m < 10 ? '0' : '') + m + ':' + (s < 10 ? '0' : '') + s.toFixed(1); }
  // dom.js does not watch attribute changes: an attribute set after paint is translated here.
  function attr(el, a, v) { if (!el) return; if (v) el.setAttribute(a, v); else el.removeAttribute(a); try { if (root.I18N_DOM) root.I18N_DOM.translateTree(el); } catch (e) { /* stays English */ } }
  function dash(v) { return v == null || v === '' ? '<span class="cvi-na">—</span>' : v; }
  function prefs(patch) { var o = {}; try { o = JSON.parse(root.localStorage.getItem(PREFS) || '{}') || {}; } catch (e) { o = {}; } if (patch) { for (var k in patch) o[k] = patch[k]; try { root.localStorage.setItem(PREFS, JSON.stringify(o)); } catch (e) { /* not kept */ } } return o; }
  function coarse() { return !!(root.matchMedia && root.matchMedia('(pointer: coarse)').matches); }
  function reduced() { return root.matchMedia && root.matchMedia('(prefers-reduced-motion: reduce)').matches; }
  function load(src, cb) { if (typeof root._famScript === 'function') root._famScript(src, cb); else { var s = doc.createElement('script'); s.src = src; s.onload = function () { cb(true); }; s.onerror = function () { cb(false); }; doc.head.appendChild(s); } }
  var TEAM = { team_a: 'Team A', team_b: 'Team B', UNASSIGNED: 'No team' };
  var ROLE = { PLAYER: 'Player', GOALKEEPER: 'Goalkeeper', REFEREE: 'Referee', UNKNOWN: 'Role unknown' };
  var UNAV = {
    playerRatings: ['Player ratings', 'Not produced. The engine measures observations, not attributes.'],
    mentalAttributes: ['Mental attributes', 'Not produced, and not derivable from this evidence.'],
    tacticalRecommendations: ['Tactical recommendations', 'Not produced. No formation, shape, pressing or space result is in the validated engine.'],
    physicalMetrics: ['Physical metrics', 'Not validated. Speed and distance are not published as player measurements.'],
    metricPositions: ['Pitch positions', 'Calibration published no coordinates for this session.'],
    findings: ['Findings', 'No football event was confirmed in this session.'],
  };
  var EVENT = { PROXIMITY: 'Player near the ball', CONTROL: 'Ball control', POSSESSION_TRANSITION: 'Possession change', PASS_CANDIDATE: 'Pass candidate' };
  function sideOf(t) { var team = t.role !== 'REFEREE' && t.role !== 'UNKNOWN' ? t.teamId : null; return team === 'team_a' ? 'a' : team === 'team_b' ? 'b' : 'o'; }

  // ── icons (one stroke family, 20 × 20) ──────────────────────────────────────
  var IC = {
    cam: 'M3 6.5A1.5 1.5 0 014.5 5h7A1.5 1.5 0 0113 6.5v7a1.5 1.5 0 01-1.5 1.5h-7A1.5 1.5 0 013 13.5zM13 9l4-2.5v7L13 11',
    layers: 'M10 3l7 3.5-7 3.5-7-3.5zM3 10l7 3.5 7-3.5M3 13.5L10 17l7-3.5',
    pen: 'M4 16l1-4 8.5-8.5a1.4 1.4 0 012 2L7 14l-3 2z',
    select: 'M5 3l10 6-4.5 1.2L8.8 15z', arrow: 'M4 16L15 5M9 5h6v6', line: 'M4 16L16 4', zone: 'M4 5h12v10H4z',
    free: 'M3 13c2-5 4 1 6-3s3-5 5-3 2 4 3 3', spot: 'M10 4a6 6 0 100 12 6 6 0 000-12zM10 8a2 2 0 100 4 2 2 0 000-4z',
    undo: 'M7 6L3 10l4 4M3 10h9a4 4 0 010 8h-2', redo: 'M13 6l4 4-4 4M17 10H8a4 4 0 000 8h2', clear: 'M5 6h10M8 6V4h4v2M6.5 6l.7 10h5.6l.7-10',
    max: 'M4 8V4h4M16 8V4h-4M4 12v4h4M16 12v4h-4', min: 'M8 4v4H4M12 4v4h4M8 16v-4H4M12 16v-4h4',
    full: 'M3 7V3h4M17 7V3h-4M3 13v4h4M17 13v4h-4', play: 'M6 4l10 6-10 6z', pause: 'M6 4h3v12H6zM11 4h3v12h-3z',
    prev: 'M14 5l-6 5 6 5M6 5v10', next: 'M6 5l6 5-6 5M14 5v10', rec: 'M10 5a5 5 0 100 10 5 5 0 000-10z',
    brain: 'M7 4a3 3 0 00-3 3v.5A2.5 2.5 0 003 12a2.5 2.5 0 002.5 3H7a2 2 0 002-2V6a2 2 0 00-2-2zM13 4a3 3 0 013 3v.5a2.5 2.5 0 011 4.5 2.5 2.5 0 01-2.5 3H13a2 2 0 01-2-2V6a2 2 0 012-2z',
    pulse: 'M3 10h3l2-5 4 10 2-5h3', info: 'M10 3a7 7 0 100 14 7 7 0 000-14zM10 9v4M10 6.5v.01', pitch: 'M3 5h14v10H3zM10 5v10M10 8.2a1.8 1.8 0 100 3.6 1.8 1.8 0 000-3.6z',
    chart: 'M4 16V9M8 16V5M12 16v-6M16 16V7', zin: 'M9 4a5 5 0 100 10A5 5 0 009 4zM16 16l-3.5-3.5M9 7v4M7 9h4', zout: 'M9 4a5 5 0 100 10A5 5 0 009 4zM16 16l-3.5-3.5M7 9h4', reset: 'M4 10a6 6 0 1010.2-4.2M14 3v3h-3',
    live: 'M7 7a4.2 4.2 0 000 6M13 7a4.2 4.2 0 010 6M4.5 4.5a7.8 7.8 0 000 11M15.5 4.5a7.8 7.8 0 010 11M10 9.2a.8.8 0 100 1.6.8.8 0 000-1.6z',
    user: 'M10 4a3 3 0 100 6 3 3 0 000-6zM4.5 16.5a5.5 5.5 0 0111 0', ball: 'M10 3a7 7 0 100 14 7 7 0 000-14zM10 7.2l2.7 2-1 3.2H8.3l-1-3.2z',
    tag: 'M4 4h6.5l5.5 5.5-6.5 6.5L4 10.5zM7.5 7.5v.01', path: 'M4 15c3 0 3-4 6-4s3-5 6-6', target: 'M10 3a7 7 0 100 14 7 7 0 000-14zM10 7a3 3 0 100 6 3 3 0 000-6z',
    vol: 'M4 8h3l4-3v10l-4-3H4zM14 7.5a3.5 3.5 0 010 5', mute: 'M4 8h3l4-3v10l-4-3H4zM14 8l4 4M18 8l-4 4',
    cube: 'M10 3l6 3.5v7L10 17l-6-3.5v-7zM10 10l6-3.5M10 10v7M10 10L4 6.5', tactical: 'M3 15l3-10h8l3 10zM10 5v10', top: 'M4 4h12v12H4zM4 10h12M10 4v12',
    goal: 'M5 15V6h10v9M3 15h14M7.5 6v9M12.5 6v9', heat: 'M10 3c3 3 4 5 4 7.5a4 4 0 01-8 0C6 8 8 7 8 5c1.2.8 2 1.6 2 3', gauge: 'M3.5 13a6.5 6.5 0 1113 0M10 13l3-4',
    team: 'M7 5a2.5 2.5 0 100 5 2.5 2.5 0 000-5zM2.5 15.5a4.5 4.5 0 019 0M13.5 6a2 2 0 110 4M13 12.5a4 4 0 014.5 3', tl: 'M3 10h14M6 7v6M11 6v8M15 8v4',
  };
  function ic(k) { return '<svg class="cvi-ic" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="' + IC[k] + '"/></svg>'; }

  // ── the shell ───────────────────────────────────────────────────────────────
  // Every region of the approved layout is its own glass panel: it moves, sizes and expands on its own.
  var PANELS = 'sources layers tools video pitch stats player heat cover timeline brain stream session'.split(' ');
  function panel(id, icon, title, body, o) {
    o = o || {};
    return '<section class="cvi-p cvi-p--' + id + '" data-cvi-panel="' + id + '" aria-labelledby="cvi-h-' + id + '">'
      + '<header class="cvi-ph" data-cvi-drag="1"><span class="cvi-ph-ic">' + ic(icon) + '</span><h2 id="cvi-h-' + id + '">' + title + '</h2>'
      + (o.extra || '')
      + '<button class="cvi-ib" type="button" data-cvi-max="' + id + '" aria-label="Expand panel" title="Expand panel" aria-pressed="false">' + ic('max') + '</button>'
      + '</header><div class="cvi-pb' + (o.flush ? ' cvi-pb--flush' : '') + '"' + (o.scroll ? ' data-cvi-scroll tabindex="0"' : '') + '>' + body + '</div></section>';
  }

  function toolBtn(k, label, key) {
    return '<button class="cvi-tool" type="button" data-cvi-tool="' + k + '" aria-pressed="false" aria-label="' + label + '" title="' + label + ' (' + key + ')">' + ic(k) + '</button>';
  }
  function layerBtn(k, icon, label) {
    return '<label class="cvi-layer"><span class="cvi-layer-ic">' + ic(icon) + '</span><span class="cvi-layer-l">' + label + '</span><input type="checkbox" data-cvi-layer="' + k + '"><span class="cvi-sw" aria-hidden="true"></span></label>';
  }
  // The camera presets are the shared stage's own (t3d-seg / t3d-btn, the labels Squad's dock uses), stood on end.
  function viewBtn(k, icon, label) { return '<button class="t3d-btn" type="button" data-cvi-view="' + k + '" aria-pressed="false" aria-label="' + label + '" title="' + label + '">' + ic(icon) + '</button>'; }

  function html() {
    var sources = '<div data-cvi-slot="sources">' + skel(3) + '</div>';
    var layers = '<div class="cvi-layers" data-cvi-slot="layers">'
      + layerBtn('players', 'user', 'Players') + layerBtn('ball', 'ball', 'Ball') + layerBtn('labels', 'tag', 'Track labels') + layerBtn('trails', 'path', 'Trails')
      + layerBtn('only', 'target', 'Selected player only') + layerBtn('draw', 'pen', 'Drawings') + '</div>';
    var tools = '<div class="cvi-tools" role="toolbar" aria-label="Drawing tools">'
      + toolBtn('select', 'Select', 'V') + toolBtn('arrow', 'Arrow', 'A') + toolBtn('line', 'Line', 'L') + toolBtn('zone', 'Zone', 'Z') + toolBtn('free', 'Freehand', 'F') + toolBtn('spot', 'Spotlight', 'S')
      + '</div><div class="cvi-tools-row">'
      + '<button class="cvi-ib cvi-ib--box" type="button" data-cvi-cmd="undo" aria-label="Undo" title="Undo (Ctrl+Z)">' + ic('undo') + '</button>'
      + '<button class="cvi-ib cvi-ib--box" type="button" data-cvi-cmd="redo" aria-label="Redo" title="Redo (Ctrl+Y)">' + ic('redo') + '</button>'
      + '<button class="cvi-ib cvi-ib--box" type="button" data-cvi-cmd="clear" aria-label="Clear" title="Clear">' + ic('clear') + '</button></div>'
      + '<p class="cvi-note">Drawings stay in this tab and are not saved.</p>';

    var video = '<div class="cvi-stage" data-cvi-stage tabindex="0" aria-label="Video. Plus and minus zoom, arrow keys pan when zoomed.">'
      + '<div class="cvi-zoom" data-cvi-zoom>'
      + '<video class="cvi-video" data-cvi-video playsinline muted preload="metadata" aria-label="Session video"></video>'
      + '<svg class="cvi-ov" data-cvi-ov aria-hidden="true" preserveAspectRatio="xMidYMid meet"></svg>'
      + '<svg class="cvi-draw" data-cvi-draw aria-hidden="true" preserveAspectRatio="xMidYMid meet"></svg>'
      + '</div>'
      + '<div class="cvi-vtags" data-cvi-slot="vtags"></div>'
      + '<div class="cvi-vmsg" data-cvi-slot="vmsg" hidden></div>'
      + '<div class="cvi-vbar" role="group" aria-label="Video controls">'
      + '<button class="cvi-ib" type="button" data-cvi-cmd="vplay" aria-label="Play">' + ic('play') + '</button>'
      + '<button class="cvi-ib" type="button" data-cvi-cmd="mute" aria-label="Mute" aria-pressed="true">' + ic('mute') + '</button>'
      + '<span class="cvi-vbar-sp"></span><span class="cvi-vres" data-cvi-slot="vres" data-no-i18n></span>'
      + '<span class="cvi-zctl" role="group" aria-label="Zoom"><button class="cvi-ib" type="button" data-cvi-zoom-by="-1" aria-label="Zoom out">' + ic('zout') + '</button>'
      + '<span class="cvi-zv" data-cvi-slot="zoom" data-no-i18n>100%</span><button class="cvi-ib" type="button" data-cvi-zoom-by="1" aria-label="Zoom in">' + ic('zin') + '</button>'
      + '<button class="cvi-ib" type="button" data-cvi-zoom-by="0" aria-label="Reset zoom">' + ic('reset') + '</button></span>'
      + '<button class="cvi-ib" type="button" data-cvi-full="video" aria-label="Fullscreen" title="Fullscreen">' + ic('full') + '</button>'
      + '</div></div>';

    var pitch = '<div class="cvi-3d" data-cvi-3d></div><div class="cvi-3d-msg" data-cvi-slot="3dmsg" hidden></div>'
      + '<div class="t3d-seg cvi-3dbar" role="group" aria-label="Camera">'
      + viewBtn('broadcast', 'cube', 'Broadcast') + viewBtn('tactical', 'tactical', 'Tactical') + viewBtn('top', 'top', 'Top view') + viewBtn('behind', 'goal', 'Behind goal')
      + '<button class="t3d-btn" type="button" data-cvi-view="reset" aria-label="Reset view" title="Reset view">' + ic('reset') + '</button>'
      + '<button class="t3d-btn" type="button" data-cvi-full="pitch" aria-label="Fullscreen" title="Fullscreen">' + ic('full') + '</button></div>';

    var brain = '<p class="cvi-brain-sub">Findings from the engine’s evidence</p><div data-cvi-slot="brain">' + skel(4) + '</div>';
    var session = '<div data-cvi-slot="session">' + skel(3) + '</div>'
      + '<div class="cvi-recrow"><button class="cvi-btn cvi-rec" type="button" data-cvi-cmd="record" aria-disabled="true" title="Recording is not enabled on this deployment">' + ic('rec') + '<span>Start recording</span></button></div>';

    var timeline = '<div class="cvi-tl-track"><div class="cvi-tl-marks" data-cvi-slot="marks"></div>'
      + '<span class="cvi-tl-bubble" data-cvi-slot="bubble" data-no-i18n hidden></span>'
      + '<input class="cvi-scrub" type="range" min="0" max="1000" step="1" value="0" data-cvi-scrub aria-label="Timeline position">'
      + '<div class="cvi-tl-scale" data-cvi-slot="scale" aria-hidden="true"></div></div>'
      + '<div class="cvi-tl">'
      + '<div class="cvi-tl-time" data-no-i18n><b data-cvi-slot="now">—</b><span> / </span><span data-cvi-slot="dur">—</span></div>'
      + '<div class="cvi-tl-ctl" role="group" aria-label="Playback">'
      + '<button class="cvi-ib" type="button" data-cvi-cmd="prev" aria-label="Previous frame" title="Previous frame (,)">' + ic('prev') + '</button>'
      + '<button class="cvi-skip" type="button" data-cvi-cmd="back10" title="Back 10 seconds"><span data-no-i18n>−10s</span></button>'
      + '<button class="cvi-play" type="button" data-cvi-cmd="play" aria-label="Play" title="Play or pause (Space)">' + ic('play') + '</button>'
      + '<button class="cvi-skip" type="button" data-cvi-cmd="fwd10" title="Forward 10 seconds"><span data-no-i18n>+10s</span></button>'
      + '<button class="cvi-ib" type="button" data-cvi-cmd="next" aria-label="Next frame" title="Next frame (.)">' + ic('next') + '</button>'
      + '</div>'
      + '<div class="cvi-tl-end"><label class="cvi-speed"><span class="fam-sr-only">Speed</span><select data-cvi-speed aria-label="Playback speed"><option value="0.25">0.25×</option><option value="0.5">0.5×</option><option value="1" selected>1×</option><option value="2">2×</option></select></label>'
      + '<button class="cvi-ib" type="button" data-cvi-cmd="wsfull" aria-label="Fullscreen workspace" title="Fullscreen workspace">' + ic('full') + '</button></div>'
      + '</div><div class="cvi-tl-note" data-cvi-slot="legend"></div>';

    return '<div class="cvi" data-cvi-root>'
      + '<div class="cvi-bar">'
      + '<div class="cvi-title"><span class="cvi-title-ic">' + ic('cam') + '</span><div><h1>Video Intelligence</h1><span class="cvi-sub">Familista Vision · your club’s sessions</span></div></div>'
      + '<div class="cvi-modes" role="tablist" aria-label="Source">'
      + '<button class="cvi-mode" role="tab" type="button" data-cvi-mode="live" aria-selected="false" tabindex="-1">' + ic('live') + '<span>Live</span></button>'
      + '<button class="cvi-mode" role="tab" type="button" data-cvi-mode="recorded" aria-selected="true">' + ic('chart') + '<span>Recorded</span></button></div>'
      + '<label class="cvi-sess"><span class="fam-sr-only">Session</span><select data-cvi-session aria-label="Session"><option value="">Loading sessions…</option></select></label>'
      + '<button class="cvi-btn" type="button" data-cvi-cmd="layout" title="Put every panel back where it started">' + ic('reset') + '<span>Reset layout</span></button>'
      + '</div>'
      + '<div class="cvi-ws" data-cvi-ws>'
      + panel('sources', 'cam', 'Camera sources', sources, { scroll: true })
      + panel('layers', 'layers', 'Tracking layers', layers, { scroll: true })
      + panel('tools', 'pen', 'Drawing tools', tools, { scroll: true })
      + panel('video', 'cam', 'Video', video, { flush: true, extra: '<span class="cvi-ph-meta" data-cvi-slot="vmeta"></span>' })
      + panel('pitch', 'cube', '3D pitch', pitch, { flush: true, extra: '<span class="cvi-ph-meta" data-cvi-slot="3dmeta"></span>' })
      + panel('stats', 'team', 'Team analytics', '<div data-cvi-slot="teams"></div>', { scroll: true })
      + panel('player', 'user', 'Player metrics', '<div class="cvi-pickrow"><label class="cvi-pick"><span class="fam-sr-only">Player</span><select data-cvi-player aria-label="Selected player"><option value="">None</option></select></label></div><div data-cvi-slot="metrics"></div>', { scroll: true })
      + panel('heat', 'heat', 'Heatmap', '<div class="cvi-heatbox" data-cvi-slot="heat"></div>')
      + panel('cover', 'gauge', 'Tracking coverage', '<div data-cvi-slot="cover"></div>')
      + panel('timeline', 'tl', 'Event timeline', timeline, { extra: '<div class="cvi-tlf" data-cvi-slot="tlf" role="group" aria-label="Show events"></div>' })
      + panel('brain', 'brain', 'AI Tactical Brain', brain, { scroll: true })
      + panel('stream', 'pulse', 'Stream health', '<div data-cvi-slot="health">' + skel(3) + '</div>', { scroll: true })
      + panel('session', 'info', 'Session', session, { scroll: true })
      + '</div><div class="fam-sr-only" aria-live="polite" data-cvi-slot="say"></div></div>';
  }

  function skel(n) { var s = ''; for (var i = 0; i < n; i++) s += '<span class="cvi-skel"></span>'; return '<div class="cvi-skels" aria-hidden="true">' + s + '</div>'; }
  function empty(title, why) { return '<div class="cvi-empty"><b>' + title + '</b>' + (why ? '<span>' + why + '</span>' : '') + '</div>'; }
  // Positions and widths go in through the CSSOM after the markup lands: the page's CSP refuses inline style attributes.
  function slot(k, h) {
    var el = $('[data-cvi-slot="' + k + '"]'); if (!el) return el;
    el.innerHTML = h;
    Array.prototype.forEach.call(el.querySelectorAll('[data-cvi-x],[data-cvi-w]'), function (n) {
      if (n.hasAttribute('data-cvi-x')) n.style.insetInlineStart = n.getAttribute('data-cvi-x') + '%';
      if (n.hasAttribute('data-cvi-w')) n.style.width = n.getAttribute('data-cvi-w') + '%';
    });
    return el;
  }
  function say(text) { var el = $('[data-cvi-slot="say"]'); if (el) el.textContent = text; }

  // ── layout: glass panels in a fixed-height workspace, or a plain column below the escape hatch ───────────────
  function wsBox() { var b = VI.ws.getBoundingClientRect(); return { left: b.left, top: b.top, right: b.right, bottom: b.bottom, w: b.width, h: b.height }; }
  function defaults() {
    var b = wsBox(), W = b.w, H = b.h, g = 8, cl = function (v, lo, hi) { return Math.round(Math.max(lo, Math.min(hi, v))); };
    var lw = cl(W * 0.145, 184, 236), rw = cl(W * 0.185, 236, 300), cx = lw + g, cw = W - lw - rw - 2 * g;
    var tl = H < 760 ? 156 : 172, ch = cl(H * 0.27, 150, 250), top = H - tl - ch - 2 * g, base = {};
    // the reading start: sources, layers, tools
    var s1 = cl(H * 0.27, 150, 260), s2 = cl(H * 0.36, 200, 300);
    base.sources = { x: 0, y: 0, w: lw, h: s1 }; base.layers = { x: 0, y: s1 + g, w: lw, h: s2 }; base.tools = { x: 0, y: s1 + s2 + 2 * g, w: lw, h: H - s1 - s2 - 2 * g };
    // the reading end: intelligence, stream health, session
    var r1 = cl(H * 0.42, 220, 440), r2 = cl(H * 0.3, 170, 300);
    base.brain = { x: W - rw, y: 0, w: rw, h: r1 }; base.stream = { x: W - rw, y: r1 + g, w: rw, h: r2 }; base.session = { x: W - rw, y: r1 + r2 + 2 * g, w: rw, h: H - r1 - r2 - 2 * g };
    // the centre: video beside the 3D pitch, four analytics cards, the timeline
    var vw = Math.round((cw - g) * 0.56), cards = ['stats', 'player', 'heat', 'cover'], cwid = (cw - 3 * g) / 4;
    base.video = { x: cx, y: 0, w: vw, h: top }; base.pitch = { x: cx + vw + g, y: 0, w: cw - vw - g, h: top };
    cards.forEach(function (k, i) { base[k] = { x: Math.round(cx + i * (cwid + g)), y: top + g, w: Math.round(cwid), h: ch }; });
    base.timeline = { x: cx, y: H - tl, w: cw, h: tl };
    if (doc.documentElement.dir === 'rtl') for (var k in base) base[k].x = W - base[k].x - base[k].w;   // the reading start holds the sources
    return base;
  }
  function putLocal(p, r) { p.style.left = r.x + 'px'; p.style.top = r.y + 'px'; p.style.width = r.w + 'px'; p.style.height = r.h + 'px'; }
  function placeAll(reset) {
    if (VI.compact || !VI.ws) return;
    var b = wsBox(); if (b.w < 10 || b.h < 10) return;
    if (reset && VI.glass) VI.glass.forget();
    var d = defaults();
    $all('.cvi-p').forEach(function (p) {
      var id = p.getAttribute('data-cvi-panel');
      if (p.classList.contains('is-max')) { putLocal(p, { x: 0, y: 0, w: b.w, h: b.h }); return; }
      if (VI.glass && !reset) VI.glass.place(p, function () { putLocal(p, d[id]); }); else putLocal(p, d[id]);
    });
  }
  function bindGlass() {
    if (VI.glass || !root.FamGlassWorkspace) return;
    VI.glass = root.FamGlassWorkspace.bind({
      panel: '.cvi.is-free .cvi-p:not(.is-max)', handle: '[data-cvi-drag]', idAttr: 'data-cvi-panel', storage: STORE, minW: 220, minH: 120,
      front: function (p) { p.style.zIndex = String(++VI.z); },
      bounds: function () { var b = wsBox(); return { left: b.left, top: b.top, right: b.right, bottom: b.bottom }; },
      origin: function () { var b = wsBox(); return { x: b.left, y: b.top }; },
      onChange: function () { applyZoom(); },
    });
  }
  function setCompact() {
    var c = !!(VI.mq && VI.mq.matches);
    VI.compact = c;
    var r = $('[data-cvi-root]'); if (!r) return;
    r.classList.toggle('is-free', !c); r.classList.toggle('is-compact', c);
    if (c) $all('.cvi-p').forEach(function (p) { p.style.left = p.style.top = p.style.width = p.style.height = ''; p.style.zIndex = ''; p.classList.remove('is-max'); });
    else root.requestAnimationFrame(function () { placeAll(false); });
  }
  function toggleMax(id) {
    var p = $('[data-cvi-panel="' + id + '"]'); if (!p || VI.compact) return;
    var on = !p.classList.contains('is-max');
    $all('.cvi-p.is-max').forEach(function (q) { if (q !== p) unmax(q); });
    if (on) { p.__rect = { left: p.style.left, top: p.style.top, width: p.style.width, height: p.style.height }; p.classList.add('is-max'); p.style.zIndex = String(++VI.z); var b = wsBox(); putLocal(p, { x: 0, y: 0, w: b.w, h: b.h }); }
    else unmax(p);
    var btn = p.querySelector('[data-cvi-max]'); if (btn) { btn.setAttribute('aria-pressed', on ? 'true' : 'false'); btn.innerHTML = ic(on ? 'min' : 'max'); attr(btn, 'aria-label', on ? 'Restore panel' : 'Expand panel'); }
    applyZoom();
  }
  function unmax(p) { p.classList.remove('is-max'); var r = p.__rect || {}; p.style.left = r.left || ''; p.style.top = r.top || ''; p.style.width = r.width || ''; p.style.height = r.height || ''; var btn = p.querySelector('[data-cvi-max]'); if (btn) { btn.setAttribute('aria-pressed', 'false'); btn.innerHTML = ic('max'); attr(btn, 'aria-label', 'Expand panel'); } }
  function fullscreen(id) {
    var p = $('[data-cvi-panel="' + id + '"]'); if (!p) return;
    if (doc.fullscreenElement) { doc.exitFullscreen().catch(function () {}); return; }
    if (p.requestFullscreen) p.requestFullscreen().catch(function () { say('Fullscreen is not available in this browser.'); });
  }

  // ── modes ───────────────────────────────────────────────────────────────────
  function setMode(m) {
    if (m !== 'recorded' && m !== 'live') return;
    VI.mode = m; prefs({ mode: m });
    $all('[data-cvi-mode]').forEach(function (b) { var on = b.getAttribute('data-cvi-mode') === m; b.setAttribute('aria-selected', on ? 'true' : 'false'); b.tabIndex = on ? 0 : -1; });
    $('[data-cvi-root]').setAttribute('data-mode', m);
    pause();
    if (m === 'live') { releaseRecording(); paintSessionSelect(); loadLive(); }
    else { closeLive(); paintSessionSelect(); if (VI.ref && !VI.s) openSession(VI.ref); else paintAll(); }
  }

  // ── recorded sessions ───────────────────────────────────────────────────────
  function loadSessions() {
    D().sessions().then(function (r) {
      VI.sessions = r.sessions; VI.sessionsErr = r.error || null;
      paintSessionSelect();
      if (VI.mode !== 'recorded') return;
      var want = prefs().ref;
      var pick = VI.sessions && VI.sessions.length ? ((VI.sessions.filter(function (x) { return x.sessionRef === want; })[0]) || VI.sessions[0]).sessionRef : null;
      if (pick) openSession(pick); else paintAll();
    });
  }
  function paintSessionSelect() {
    var sel = $('[data-cvi-session]'); if (!sel) return;
    if (VI.mode === 'live') {
      var L = VI.live.targets, opts = '';
      if (!L) opts = '<option value="">Loading live sessions…</option>';
      else {
        var all = (L.matches || []).concat(L.training || []);
        opts = all.length ? all.map(function (t) { var v = t.kind + ':' + t.id; return '<option data-user-content value="' + esc(v) + '"' + (VI.live.target && VI.live.target.kind + ':' + VI.live.target.id === v ? ' selected' : '') + '>' + esc(t.title || t.id) + '</option>'; }).join('')
          : '<option value="">No live or scheduled session today</option>';
      }
      sel.innerHTML = opts; sel.disabled = !L || !((L.matches || []).length + (L.training || []).length);
      return;
    }
    if (!VI.sessions) { sel.innerHTML = '<option value="">' + (VI.sessionsErr ? 'Sessions unavailable' : 'Loading sessions…') + '</option>'; sel.disabled = true; return; }
    if (!VI.sessions.length) { sel.innerHTML = '<option value="">No sessions for your teams</option>'; sel.disabled = true; return; }
    sel.disabled = false;
    sel.innerHTML = VI.sessions.map(function (x) {
      var label = (x.source && x.source.displayName) || x.sessionRef;
      return '<option data-user-content value="' + esc(x.sessionRef) + '"' + (x.sessionRef === VI.ref ? ' selected' : '') + '>' + esc(label) + '</option>';
    }).join('');
  }
  function openSession(ref) {
    VI.ref = ref; prefs({ ref: ref }); VI.loading = true; VI.loadErr = null; VI.s = null; VI.ix = null; VI.selected = null; VI.drawings = [];
    releaseRecording(); paintAll();
    D().session(ref).then(function (s) {
      if (VI.ref !== ref) return;
      VI.loading = false;
      if (s.error) { VI.loadErr = s.status === 404 ? 'This session is not shared with your teams.' : 'The session could not be read. Try again in a moment.'; paintAll(); return; }
      VI.s = s; VI.ix = D().index(s);
      // Open on the first frame the calibration could place on the pitch, so both views show the same moment.
      var first = VI.ix.frames.filter(function (f) { return VI.ix.byFrame[f].tracks.some(function (t) { return t.pitchXM !== null; }); })[0];
      VI.frame = first != null ? first : (VI.ix.frames.length ? VI.ix.frames[0] : null); VI.t = VI.frame != null ? VI.ix.timeAt(VI.frame) : VI.ix.t0;
      chooseRecording(); paintAll(); paintFrame(true);
    });
  }
  function chooseRecording() {
    var assets = (VI.s && VI.s.media && VI.s.media.assets) || [];
    var best = assets.filter(function (a) { return a.playable && a.synchronised; })[0] || assets.filter(function (a) { return a.playable; })[0] || null;
    VI.asset = best; VI.synced = !!(best && best.synchronised); VI.videoErr = null;
    if (best) attachRecording(best);
  }
  function attachRecording(a) {
    var v = $('[data-cvi-video]'); if (!v) return;
    D().streamOf(a.id).then(function (st) {
      if (VI.asset !== a) return;
      if (!st.hlsUrl) { VI.videoErr = 'The recording has no stream address yet.'; paintVideoState(); return; }
      var sameOrigin = st.hlsUrl.indexOf('/') === 0 || st.hlsUrl.indexOf(root.location.origin) === 0;
      if (v.canPlayType && v.canPlayType('application/vnd.apple.mpegurl')) { v.src = st.hlsUrl; paintVideoState(); return; }
      if (!sameOrigin) { VI.videoErr = 'This browser plays this recording only through native HLS.'; paintVideoState(); return; }
      load('/vendor/hls.light.min.js', function (ok) {
        if (!ok || !root.Hls || !root.Hls.isSupported() || VI.asset !== a) { VI.videoErr = 'This browser cannot play the recording.'; paintVideoState(); return; }
        VI.hls = new root.Hls({ enableWorker: false }); VI.hls.loadSource(st.hlsUrl); VI.hls.attachMedia(v); paintVideoState();
      });
    }, function () { VI.videoErr = 'The recording could not be opened.'; paintVideoState(); });
  }
  function releaseRecording() {
    if (VI.hls) { try { VI.hls.destroy(); } catch (e) { /* gone */ } VI.hls = null; }
    var v = $('[data-cvi-video]'); if (v && !VI.live.conn) { v.pause(); v.removeAttribute('src'); try { v.load(); } catch (e) { /* empty */ } }
    VI.asset = null; VI.synced = false;
  }
  function videoDrives() { var v = $('[data-cvi-video]'); return VI.mode === 'recorded' && VI.synced && v && v.readyState >= 1 && !VI.videoErr; }

  // ── the clock ───────────────────────────────────────────────────────────────
  function play() {
    if (!VI.ix || !VI.ix.frames.length || VI.mode !== 'recorded') return;
    if (VI.t >= VI.ix.t1) seekTime(VI.ix.t0);
    VI.playing = true; VI.lastTs = 0;
    var v = $('[data-cvi-video]'); if (videoDrives()) { v.playbackRate = VI.speed; v.play().catch(function () { /* the timeline keeps time */ }); }
    paintPlay(); VI.raf = root.requestAnimationFrame(tick);
  }
  function pause() {
    VI.playing = false; if (VI.raf) root.cancelAnimationFrame(VI.raf); VI.raf = 0;
    var v = $('[data-cvi-video]'); if (v && VI.mode === 'recorded' && !v.paused) v.pause();
    paintPlay(); if (VI.ix) paintFrame(true);
  }
  function tick(ts) {
    if (!VI.playing) return;
    if (videoDrives()) VI.t = VI.ix.t0 + $('[data-cvi-video]').currentTime;
    else { if (VI.lastTs) VI.t += (ts - VI.lastTs) / 1000 * VI.speed; VI.lastTs = ts; }
    if (VI.t >= VI.ix.t1) { VI.t = VI.ix.t1; paintFrame(true); pause(); return; }
    var f = VI.ix.frameAt(VI.t);
    if (f !== VI.frame) { VI.frame = f; paintFrame(false); } else paintTime();
    VI.raf = root.requestAnimationFrame(tick);
  }
  function seekTime(t) {
    if (!VI.ix) return;
    VI.t = Math.max(VI.ix.t0, Math.min(VI.ix.t1, t)); VI.frame = VI.ix.frameAt(VI.t);
    var v = $('[data-cvi-video]'); if (videoDrives()) { try { v.currentTime = VI.t - VI.ix.t0; } catch (e) { /* not seekable yet */ } }
    paintFrame(true);
  }
  function stepFrame(d) { if (!VI.ix || VI.frame == null) return; pause(); VI.frame = VI.ix.step(VI.frame, d); seekTime(VI.ix.timeAt(VI.frame)); }

  // ── painting ────────────────────────────────────────────────────────────────
  function paintAll() {
    paintSources(); paintLayers(); paintTools(); paintBrain(); paintHealth(); paintSession(); paintPlayers(); paintMetrics(); paintHeat(); paintTeams(); paintCover();
    paintTimeline(); paintVideoState(); ensure3D(); paintPlay();
  }
  function paintPlay() {
    var can = VI.mode === 'recorded' && VI.ix && VI.ix.frames.length;
    var b = $('[data-cvi-cmd="play"]'); if (!b) return;
    b.innerHTML = ic(VI.playing ? 'pause' : 'play'); attr(b, 'aria-label', VI.playing ? 'Pause' : 'Play');
    'play prev next back10 fwd10'.split(' ').forEach(function (k) { var x = $('[data-cvi-cmd="' + k + '"]'); if (x) x.disabled = !can; });
    var sc = $('[data-cvi-scrub]'); if (sc) sc.disabled = !can;
    paintVBar();
  }
  // The control bar on the picture: play follows the timeline for a recording and the video element for live.
  function paintVBar() {
    var v = $('[data-cvi-video]'), vp = $('[data-cvi-cmd="vplay"]'), mu = $('[data-cvi-cmd="mute"]'); if (!vp || !v) return;
    var live = VI.mode === 'live', on = live ? !!(VI.live.conn && !v.paused) : VI.playing;
    vp.disabled = live ? !VI.live.conn : !(VI.ix && VI.ix.frames.length);
    vp.innerHTML = ic(on ? 'pause' : 'play'); attr(vp, 'aria-label', on ? 'Pause' : 'Play');
    if (mu) { mu.innerHTML = ic(v.muted ? 'mute' : 'vol'); mu.setAttribute('aria-pressed', v.muted ? 'true' : 'false'); mu.disabled = v.hidden; }
    var res = live ? (v.videoHeight ? v.videoHeight + 'p' : '') : (VI.s && VI.s.summary.source && VI.s.summary.source.height ? VI.s.summary.source.height + 'p' : '');
    var r = $('[data-cvi-slot="vres"]'); if (r) { r.textContent = res; r.hidden = !res; }
  }
  function paintFrame(force) {
    if (!VI.ix) { paintOverlay(); return; }
    paintOverlay(); paintTime();
    var now = root.performance.now();
    if (force || !VI.playing || now - VI.last3d > 160) { VI.last3d = now; paint3D(); }
  }
  function paintTime() {
    var ix = VI.mode === 'recorded' ? VI.ix : null;
    var n = $('[data-cvi-slot="now"]'); if (n) n.textContent = ix ? clock(VI.t - ix.t0) : '—';
    var sc = $('[data-cvi-scrub]'), bub = $('[data-cvi-slot="bubble"]');
    if (sc && !ix) { sc.value = '0'; sc.removeAttribute('aria-valuetext'); }
    var f = ix && ix.duration > 0 ? Math.max(0, Math.min(1, (VI.t - ix.t0) / ix.duration)) : null;
    if (sc && f != null && doc.activeElement !== sc) sc.value = String(Math.round(f * 1000));
    if (sc && ix) sc.setAttribute('aria-valuetext', clock(VI.t - ix.t0) + ' / ' + clock(ix.duration));
    if (bub) { bub.hidden = f == null; if (f != null) { bub.textContent = clock(VI.t - ix.t0); bub.style.left = 'calc(9px + (100% - 18px) * ' + f.toFixed(4) + ')'; } }
  }

  function paintSources() {
    if (VI.mode === 'live') return paintLiveSources();
    if (VI.loadErr) return slot('sources', empty('Session unavailable', esc(VI.loadErr)));
    if (VI.sessionsErr) return slot('sources', empty('Sessions unavailable', 'Familista Vision did not answer. Try again in a moment.'));
    if (VI.sessions && !VI.sessions.length) return slot('sources', empty('No sessions yet', 'A session appears here when Familista Vision has processed footage filed against one of your teams.'));
    if (!VI.s) return slot('sources', skel(3));
    var src = VI.s.summary.source || {}, assets = (VI.s.media && VI.s.media.assets) || [];
    var h = '<ul class="cvi-cams">'
      + '<li><button type="button" class="cvi-cam' + (!VI.asset ? ' is-on' : '') + '" data-cvi-cam="" aria-pressed="' + (!VI.asset) + '"><span class="cvi-cam-dot cvi-cam-dot--trk" aria-hidden="true"></span><span class="cvi-cam-t"><b dir="auto" data-user-content>' + esc(src.displayName || VI.ref) + '</b><i><span>Engine detections</span> · ' + ltr(esc(src.width && src.height ? src.width + '×' + src.height : '—')) + '</i></span></button></li>';
    assets.forEach(function (a) {
      var tag = a.synchronised ? 'In sync with tracking' : a.playable ? 'Same fixture, not in sync' : 'Not ready to play';
      h += '<li><button type="button" class="cvi-cam' + (VI.asset && VI.asset.id === a.id ? ' is-on' : '') + '" data-cvi-cam="' + esc(a.id) + '"' + (a.playable ? '' : ' disabled') + ' aria-pressed="' + !!(VI.asset && VI.asset.id === a.id) + '">'
        + '<span class="cvi-cam-dot' + (a.synchronised ? ' cvi-cam-dot--sync' : '') + '" aria-hidden="true"></span><span class="cvi-cam-t"><b dir="auto" data-user-content>' + esc(a.title || a.id) + '</b><i>' + tag + '</i></span></button></li>';
    });
    h += '</ul>';
    if (!assets.length) h += '<p class="cvi-note">No recording is filed against this session.</p>';
    slot('sources', h);
  }
  function paintLayers() {
    $all('[data-cvi-layer]').forEach(function (i) {
      var k = i.getAttribute('data-cvi-layer'); i.checked = !!VI.layers[k];
      var off = (k === 'ball' && VI.ix && !VI.s.ball.length) || (k === 'only' && !VI.selected);
      i.disabled = !!off; i.closest('.cvi-layer').classList.toggle('is-off', !!off);
      attr(i.closest('.cvi-layer'), 'title', k === 'ball' && off ? 'This session has no ball samples' : k === 'only' && off ? 'Select a player first' : '');
    });
  }
  function paintTools() {
    $all('[data-cvi-tool]').forEach(function (b) { b.setAttribute('aria-pressed', b.getAttribute('data-cvi-tool') === VI.tool ? 'true' : 'false'); });
    var st = $('[data-cvi-stage]'); if (st) st.setAttribute('data-tool', VI.tool);
  }

  function paintVideoState() {
    var v = $('[data-cvi-video]'), tags = [], msg = '';
    if (VI.mode === 'live') {
      var L = VI.live, o = L.info && L.info.feed && L.info.feed.origin;
      if (o === 'TEST_PATTERN') tags.push('<span class="cvi-tag cvi-tag--test">TEST STREAM — NOT A CAMERA</span>');
      if (L.state === 'live') tags.push('<span class="cvi-tag cvi-tag--live"><i aria-hidden="true"></i>LIVE</span>');
      else if (L.state) tags.push('<span class="cvi-tag">' + esc(stateWord(L.state)) + '</span>');
      if (!L.target) msg = empty('Choose a live session', 'Pick one of your club’s live matches or today’s training sessions above.');
      else if (L.desc && !L.desc.available) msg = empty(liveReason(L.desc.reason).t, liveReason(L.desc.reason).s);
      else if (L.err) msg = empty('Live video unavailable', esc(L.err));
      if (v) v.hidden = !(L.conn && !msg);
    } else {
      if (VI.loadErr) msg = empty('Session unavailable', esc(VI.loadErr));
      else if (VI.loading || (!VI.s && !VI.sessionsErr && !(VI.sessions && !VI.sessions.length))) msg = '';
      else if (!VI.s) msg = empty('Nothing to show yet', 'Familista Vision has no session for your teams.');
      if (VI.s) {
        if (VI.asset && !VI.videoErr) tags.push('<span class="cvi-tag">' + (VI.synced ? 'RECORDED · IN SYNC' : 'RECORDED · NOT IN SYNC') + '</span>');
        else tags.push('<span class="cvi-tag cvi-tag--trk">DETECTIONS · CAMERA SPACE</span>');
        if (VI.videoErr) tags.push('<span class="cvi-tag">' + esc(VI.videoErr) + '</span>');
      }
      if (v) v.hidden = !(VI.asset && !VI.videoErr);
    }
    slot('vtags', tags.join(''));
    var m = $('[data-cvi-slot="vmsg"]'); if (m) { m.innerHTML = msg; m.hidden = !msg; }
    var src = VI.s && VI.s.summary.source, meta = VI.mode === 'live' ? (VI.live.target ? esc(VI.live.target.title || '') : '') : src ? esc(src.displayName || '') : '';
    slot('vmeta', '<span data-user-content>' + meta + '</span>');
    var loading = VI.mode === 'recorded' && VI.loading; var st = $('[data-cvi-stage]'); if (st) st.classList.toggle('is-loading', !!loading);
  }

  // The frame in camera space: each detection where the camera saw it, the ball where it was observed. No video
  // is needed for this: the engine kept image coordinates for every observation.
  function paintOverlay() {
    var ov = $('[data-cvi-ov]'), dr = $('[data-cvi-draw]'); if (!ov) return;
    var src = VI.s && VI.s.summary.source, W = (src && src.width) || 1920, H = (src && src.height) || 1080;
    var vb = '0 0 ' + W + ' ' + H; if (ov.getAttribute('viewBox') !== vb) { ov.setAttribute('viewBox', vb); if (dr) dr.setAttribute('viewBox', vb); }
    if (VI.mode !== 'recorded' || !VI.ix || VI.frame == null) { ov.innerHTML = ''; paintDrawings(); return; }
    var rows = (VI.ix.byFrame[VI.frame] || { tracks: [], ball: [] }), out = [];
    var k = W / Math.max(1, ov.clientWidth) / VI.zoom.s;            // source pixels per screen pixel: marks keep a readable size
    var fs = (11 * k).toFixed(1), minR = 9 * k, br = (4.5 * k).toFixed(1);
    if (!VI.asset || VI.videoErr || !VI.synced) out.push('<rect class="cvi-ov-bg" x="0" y="0" width="' + W + '" height="' + H + '"/>' + gridLines(W, H));
    var showVideoMarks = !VI.asset || VI.synced;   // a file that is not the processed one gets no marks: they would not line up
    if (showVideoMarks && VI.layers.trails) out.push(trails(rows.tracks));
    if (showVideoMarks && VI.layers.players) rows.tracks.forEach(function (t) {
      if (VI.layers.only && VI.selected && t.identity !== VI.selected) return;
      var b = t.box, sel = t.identity === VI.selected, side = sideOf(t), cx = (b.x1 + b.x2) / 2, w = Math.max(minR, (b.x2 - b.x1) * 0.62);
      out.push('<g class="cvi-pl cvi-pl--' + side + (sel ? ' is-sel' : '') + '" data-cvi-id="' + esc(t.identity) + '">'
        + '<rect class="cvi-pl-hit" x="' + b.x1 + '" y="' + b.y1 + '" width="' + (b.x2 - b.x1) + '" height="' + (b.y2 - b.y1) + '"/>'
        + (sel ? '<rect class="cvi-pl-box" x="' + b.x1 + '" y="' + b.y1 + '" width="' + (b.x2 - b.x1) + '" height="' + (b.y2 - b.y1) + '" rx="6"/>' : '')
        + '<ellipse class="cvi-pl-ring" cx="' + cx + '" cy="' + b.y2 + '" rx="' + w + '" ry="' + (w * 0.32) + '"/>'
        + (VI.layers.labels ? '<text class="cvi-pl-l" x="' + cx + '" y="' + (b.y1 - 3 * k).toFixed(1) + '" font-size="' + fs + '">' + esc(t.identity) + '</text>' : '')
        + '</g>');
    });
    if (showVideoMarks && VI.layers.ball) rows.ball.forEach(function (bl) {
      if (bl.imageX == null || bl.imageY == null || (bl.state !== 'OBSERVED' && bl.state !== 'PROPAGATED')) return;
      out.push('<circle class="cvi-ball' + (bl.state === 'PROPAGATED' ? ' cvi-ball--prop' : '') + '" cx="' + bl.imageX + '" cy="' + bl.imageY + '" r="' + br + '"/>');
    });
    ov.innerHTML = out.join('');
    paintDrawings();
  }
  function gridLines(W, H) { var s = ''; for (var i = 1; i < 8; i++) s += '<line class="cvi-ov-grid" x1="' + (W * i / 8) + '" y1="0" x2="' + (W * i / 8) + '" y2="' + H + '"/>'; for (var j = 1; j < 5; j++) s += '<line class="cvi-ov-grid" x1="0" y1="' + (H * j / 5) + '" x2="' + W + '" y2="' + (H * j / 5) + '"/>'; return s; }
  function trails(rows) {
    if (!VI.ix.img) { VI.ix.img = {}; VI.s.tracks.forEach(function (t) { (VI.ix.img[t.identity] || (VI.ix.img[t.identity] = [])).push(t); }); }
    var out = '';
    rows.forEach(function (t) {
      if (VI.layers.only && VI.selected && t.identity !== VI.selected) return;
      var path = VI.ix.img[t.identity] || [], pts = [];
      for (var i = path.length - 1; i >= 0 && pts.length < 40; i--) { var o = path[i]; if (o.frameNumber > VI.frame) continue; if (VI.frame - o.frameNumber > 45) break; pts.push(((o.box.x1 + o.box.x2) / 2).toFixed(1) + ',' + o.box.y2.toFixed(1)); }
      if (pts.length > 1) out += '<polyline class="cvi-trail cvi-trail--' + sideOf(t) + '" points="' + pts.join(' ') + '"/>';
    });
    return out;
  }

  // ── the 3D pitch ────────────────────────────────────────────────────────────
  function boardNow() {
    if (!VI.ix || VI.frame == null || !root.FamVisionKit) return null;
    var rows = VI.ix.byFrame[VI.frame] || { tracks: [], ball: [] };
    var b = root.FamVisionKit.board({ tracks: rows.tracks, ball: rows.ball }, VI.frame);
    if (VI.layers.only && VI.selected) b.players = b.players.filter(function (p) { return p.num === VI.selected; });
    if (!VI.layers.ball) b.ball = null;
    b.players.forEach(function (p) { p.hl = p.num === VI.selected; });
    return b;
  }
  function ensure3D() {
    var host = $('[data-cvi-3d]'), msg = $('[data-cvi-slot="3dmsg"]'); if (!host) return;
    var why = VI.mode === 'live' ? 'Live calibrated positions are not published on this channel yet. The pitch shows recorded sessions.'
      : !VI.s ? '' : !VI.ix.people.some(function (p) { return p.withCoords; }) ? 'This session has no calibrated pitch positions, so nothing can be placed on the pitch.' : '';
    if (msg) { msg.innerHTML = why ? empty('No positions to place', why) : ''; msg.hidden = !why; }
    var rows = VI.ix && VI.frame != null ? (VI.ix.byFrame[VI.frame] || { tracks: [] }).tracks : [];
    var placed = rows.filter(function (t) { return t.pitchXM !== null; }).length;
    slot('3dmeta', VI.s && VI.mode === 'recorded' ? '<span class="cvi-count" title="Players placed on the pitch in this frame"><b data-no-i18n>' + esc(num(placed)) + '</b> <span>placed</span></span>' : '');
    // Live: the pitch is drawn with nobody on it — recorded positions are never shown beside live video.
    var canMount = VI.mode === 'live' || (VI.s && !why);
    if (!canMount || VI.stage || VI.stageErr) { if (VI.stage) paint3D(); return; }
    var tok = ++VI.stageToken;
    host.innerHTML = '<div class="cvi-skel cvi-skel--block" aria-hidden="true"></div>';
    var go = function (ok) {
      if (tok !== VI.stageToken || !doc.body.contains(host)) return;
      host.innerHTML = '';
      var css = root.getComputedStyle(host);
      var api = ok && root.FamTactical3D ? root.FamTactical3D.mount(host, {
        board: (VI.mode === 'live' ? null : boardNow()) || { players: [] }, view: VI.view,
        colors: { home: css.getPropertyValue('--cvi-a').trim() || '#38bdf8', away: css.getPropertyValue('--cvi-b').trim() || '#f472b6', accent: css.getPropertyValue('--cvi-sel').trim() || '#a78bfa' },
        labels: { home: 'Team A', away: 'Team B', other: 'No team or official' },
        provenance: 'Tracking data · calibrated positions',
        onSelect: function (hit) { select(hit && hit.player ? hit.player.num : null, '3d'); },
      }) : null;
      if (!api) { VI.stageErr = true; host.innerHTML = empty('3D is not available on this device', 'The video view shows the same frame.'); return; }
      VI.stage = api; paint3D(); paint3DBar();
    };
    if (typeof root._famLoad3DStage === 'function') root._famLoad3DStage(go); else go(false);
  }
  function paint3D() {
    if (!VI.stage || VI.stage.isDisposed()) return;
    var b = VI.mode === 'live' ? { players: [] } : boardNow(); if (!b) return;
    VI.stage.setBoard(b, { animate: false });
    var i = -1; b.players.forEach(function (p, k) { if (p.num === VI.selected) i = k; });
    VI.stage.select(i);
    var meta = $('[data-cvi-slot="3dmeta"] [data-no-i18n]'); if (meta) meta.textContent = num(b.players.length);
  }
  function paint3DBar() {
    $all('[data-cvi-view]').forEach(function (b) { var k = b.getAttribute('data-cvi-view'); b.disabled = !VI.stage; if (k !== 'reset') b.setAttribute('aria-pressed', VI.stage && VI.view === k ? 'true' : 'false'); });
  }
  function setView(k) {
    if (!VI.stage || VI.stage.isDisposed()) return;
    if (k === 'reset') { VI.stage.setView(VI.view); return; }
    VI.view = k; prefs({ view: k }); VI.stage.setView(k); paint3DBar();
  }
  function dispose3D() { VI.stageToken++; if (VI.stage) { try { VI.stage.dispose(); } catch (e) { /* gone */ } VI.stage = null; } VI.stageErr = null; }

  // ── selection ───────────────────────────────────────────────────────────────
  function select(id, from) {
    VI.selected = id || null;
    var sel = $('[data-cvi-player]'); if (sel && from !== 'list') sel.value = VI.selected || '';
    paintOverlay(); if (from !== '3d') paint3D(); paintLayers(); paintMetrics(); paintHeat();
    say(VI.selected ? 'Player selected' : 'No player selected');
  }
  function paintPlayers() {
    var sel = $('[data-cvi-player]'); if (!sel) return;
    var people = VI.ix ? VI.ix.people.filter(function (p) { return p.role !== 'REFEREE'; }) : [];
    sel.innerHTML = '<option value="">None</option>' + people.map(function (p) {
      return '<option value="' + esc(p.identity) + '"' + (p.identity === VI.selected ? ' selected' : '') + ' data-user-content>' + esc(p.identity) + '</option>';
    }).join('');
    sel.disabled = !people.length;
  }
  function cycle(d) {
    if (!VI.ix || VI.frame == null) return;
    var ids = (VI.ix.byFrame[VI.frame] || { tracks: [] }).tracks.map(function (t) { return t.identity; });
    if (!ids.length) return;
    var i = ids.indexOf(VI.selected); select(ids[(i + d + ids.length) % ids.length]);
  }

  // ── right column: intelligence, stream health, session ─────────────────────
  // A measurement written left to right in every language: dimensions, rates and units keep their order inside Arabic text.
  function ltr(s) { return '<bdi dir="ltr" data-no-i18n>' + s + '</bdi>'; }
  function band(b) { var w = { HIGH: 'High', MEDIUM: 'Medium', LOW: 'Low' }[String(b).toUpperCase()]; return w ? '<span>' + w + '</span>' : ltr(esc(String(b).replace(/_/g, ' '))); }
  function kv(k, v, cls) { return '<div class="cvi-kv' + (cls ? ' ' + cls : '') + '"><span>' + k + '</span><b>' + dash(v) + '</b></div>'; }
  // A state row carries its word and a dot; the dot repeats the word, it never replaces it.
  function kvState(k, word, level) { return kv(k, word ? '<i class="cvi-sd cvi-sd--' + level + '" aria-hidden="true"></i>' + word : null); }
  function paintBrain() {
    if (VI.mode === 'live') {
      var L = VI.live;
      if (!L.target) return slot('brain', empty('No live session open', 'Insights appear as the live channel publishes them.'));
      var rows = L.insights.slice(-6).reverse();
      return slot('brain', rows.length ? '<ul class="cvi-ins">' + rows.map(function (x) { return '<li><span class="cvi-ins-ic" aria-hidden="true">' + ic(x.kind === 'AI_RECOMMENDATION' ? 'tactical' : 'brain') + '</span><b>' + esc(x.kind === 'AI_RECOMMENDATION' ? 'Recommendation' : 'Insight') + '</b><span data-user-content>' + esc(x.text) + '</span><time data-no-i18n>' + esc(x.at) + '</time></li>'; }).join('') + '</ul>'
        : empty('No insight published yet', L.chan === 'open' ? 'The live channel is connected. Insights appear here as Familista Intelligence publishes them.' : 'The live channel is not connected yet. Insights appear here as Familista Intelligence publishes them.'));
    }
    if (!VI.s) return slot('brain', VI.loading ? skel(4) : empty('No session open', 'Open a session to read its findings.'));
    var ev = VI.s.evidence, types = VI.ix.eventTypes, keys = Object.keys(types);
    var h = '<div class="cvi-bsec"><h3>Findings</h3>';
    h += keys.length ? '<ul class="cvi-find">' + keys.map(function (k) { return '<li><span class="cvi-find-ic cvi-mark-key cvi-mark--' + esc(k.toLowerCase()) + '" aria-hidden="true"></span><span>' + esc(EVENT[k] || k) + '</span><b data-no-i18n>' + esc(num(types[k])) + '</b></li>'; }).join('') + '</ul>'
      : '<p class="cvi-note">The engine recorded no football event in this session.</p>';
    h += '</div>';
    if (ev && ev.coverage) {
      h += '<div class="cvi-bsec"><h3>What the evidence covers</h3>'
        + kv('Frames processed', num(ev.coverage.framesProcessed)) + kv('Observations', num(ev.coverage.observationsTotal))
        + kv('With a pitch position', num(ev.coverage.observationsWithMetricPosition)) + kv('Calibration coverage', pct(ev.coverage.calibrationCoverage))
        + kv('Ball observed', pct(ev.coverage.ballObservedCoverage)) + '</div>';
    }
    var un = ev && ev.unavailable ? Object.keys(ev.unavailable) : [];
    if (un.length) h += '<div class="cvi-bsec"><h3>What this session cannot answer</h3><ul class="cvi-unav">' + un.map(function (k) { var u = UNAV[k] || [k.replace(/([a-z])([A-Z])/g, '$1 $2'), ev.unavailable[k]]; return '<li><b>' + esc(u[0]) + '</b><span>' + esc(u[1]) + '</span></li>'; }).join('') + '</ul></div>';
    h += '<p class="cvi-note">Recommendations are not generated for recorded sessions yet. Findings above are the engine’s own, with no estimate added.</p>';
    slot('brain', h);
  }
  function stateWord(s) { return { connecting: 'Connecting', live: 'Live', stalled: 'Stalled', reconnecting: 'Reconnecting', unavailable: 'Unavailable', closed: 'Closed' }[s] || s; }
  function stateLevel(s) { return s === 'live' ? 'ok' : s === 'connecting' || s === 'stalled' || s === 'reconnecting' ? 'warn' : 'off'; }
  function liveReason(r) {
    return {
      NOT_CONFIGURED: { t: 'Live video is not set up on this deployment', s: 'The media server has not been connected. Recorded sessions remain available.' },
      MEDIA_SERVER_UNREACHABLE: { t: 'The media server is not answering', s: 'Live video will return when it is reachable again.' },
      NO_FEED: { t: 'No camera is sending to this session', s: 'A feed appears as soon as a camera starts publishing to it.' },
    }[r] || { t: 'Live video unavailable', s: esc(r || '') };
  }
  function paintHealth() {
    if (VI.mode === 'live') {
      var L = VI.live, st = L.stats || {}, v = $('[data-cvi-video]');
      if (!L.target) return slot('health', empty('No stream open', 'Choose a live session to see its connection.'));
      var res = v && v.videoWidth ? v.videoWidth + '×' + v.videoHeight : null;
      slot('health', kvState('Video', L.state ? esc(stateWord(L.state)) : (L.desc && !L.desc.available ? 'Unavailable' : null), L.state ? stateLevel(L.state) : 'off')
        + kv('Transport', st.transport === 'webrtc' ? ltr('WebRTC') : st.transport === 'll-hls' ? ltr('LL-HLS') : null)
        + kv('Resolution', res ? ltr(res) : null) + kv('Frame rate', st.fps != null ? ltr(num(st.fps) + ' fps') : null)
        + kv('Round trip', st.rttMs != null ? ltr(num(st.rttMs) + ' ms') : null) + kv('Jitter', st.jitterMs != null ? ltr(num(st.jitterMs, 1) + ' ms') : null)
        + kv('Jitter buffer', st.jitterBufferMs != null ? ltr(num(st.jitterBufferMs) + ' ms') : null)
        + kv('Dropped frames', st.framesDropped != null ? num(st.framesDropped) : null) + kv('Bitrate', st.bitrateKbps != null ? ltr(num(st.bitrateKbps) + ' kb/s') : null)
        + kvState('Telemetry channel', L.chan === 'open' ? 'Connected' : L.chan === 'error' ? 'Reconnecting' : 'Not connected', L.chan === 'open' ? 'ok' : L.chan === 'error' ? 'warn' : 'off')
        + kv('Sensor packets', num(L.packets)));
      paintVBar(); return;
    }
    if (!VI.s) return slot('health', VI.loading ? skel(3) : empty('No session open', ''));
    var src = VI.s.summary.source || {}, a = VI.asset;
    slot('health', kv('Source', src.width && src.height ? ltr(esc(src.width + '×' + src.height)) : null) + kv('Frame rate', src.fps ? ltr(num(src.fps, 1) + ' fps') : null)
      + kv('Source quality', src.qualityBand ? band(src.qualityBand) : null)
      + kvState('Recording', a ? (a.synchronised ? (a.syncBasis === 'DECLARED' ? 'Declared as the processed file' : 'Checksum matches the processed file') : 'Not the processed file') : 'None filed', a ? (a.synchronised ? 'ok' : 'warn') : 'off')
      + kv('Frames with detections', num(VI.ix.frames.length)));
  }
  function paintSession() {
    var rec = $('[data-cvi-cmd="record"]'); attr(rec, 'title', VI.mode === 'live' ? 'Recording is not enabled on this deployment' : 'Recording applies to live sessions');
    if (VI.mode === 'live') {
      var t = VI.live.target;
      return slot('session', t ? kv('Kind', t.kind === 'match' ? 'Match' : 'Training') + kv('Session', '<span data-user-content>' + esc(t.title || t.id) + '</span>')
        + kv('Feeds', VI.live.desc ? num((VI.live.desc.feeds || []).length) : null) + kv('Access', VI.live.desc && VI.live.desc.available ? 'Five-minute playback grant' : null)
        : empty('No live session open', ''));
    }
    if (!VI.s) return slot('session', VI.loading ? skel(3) : empty('No session open', ''));
    var s = VI.s.summary;
    slot('session', kv('Reference', '<span data-user-content>' + esc(s.sessionRef) + '</span>') + kv('Processed', s.generatedAt ? esc(new Date(s.generatedAt).toLocaleString(lang())) : null)
      + kv('Pipeline version', s.pipelineVersion ? '<span data-no-i18n>' + esc(s.pipelineVersion) + '</span>' : null)
      + kv('Models', s.models && s.models.length ? '<span data-no-i18n>' + esc(s.models.map(function (m) { return m.modelId; }).join(', ')) + '</span>' : null)
      + kv('Tracked identities', num(s.identities)) + kv('Source checksum', s.source && s.source.sha256 ? '<span data-no-i18n>' + esc(String(s.source.sha256).slice(0, 12)) + '…</span>' : null));
  }

  // ── analytics cards: team comparison, player, heatmap, tracking coverage ────
  function sideKey(team) { return team === 'team_a' ? 'a' : team === 'team_b' ? 'b' : 'o'; }
  function paintMetrics() {
    if (VI.mode === 'live') return slot('metrics', empty('Metrics come from recorded sessions', 'Live player metrics need calibrated live positions, which this channel does not publish yet.'));
    if (!VI.s) return slot('metrics', VI.loading ? skel(3) : empty('No session open', ''));
    var p = VI.selected && VI.ix.byId[VI.selected];
    if (!p) return slot('metrics', empty('Select a player', 'Tap a player in the video or on the 3D pitch, or choose one from the list.'));
    slot('metrics', '<div class="cvi-mhead"><span class="cvi-avatar cvi-pl--' + sideKey(p.team) + '" aria-hidden="true">' + ic('user') + '<b data-user-content>' + esc(String(p.identity).split('#')[0]) + '</b></span>'
      + '<div><b data-user-content>' + esc(p.identity) + '</b><i><span>' + esc(TEAM[p.team || 'UNASSIGNED'] || p.team) + '</span> · <span>' + esc(ROLE[p.role] || ROLE.UNKNOWN) + '</span></i></div></div>'
      + '<div class="cvi-mlist">'
      + kv('Time tracked', p.trackedSec != null ? clock(p.trackedSec) : null) + kv('Observations', num(p.obs))
      + kv('With a pitch position', pct(p.calibratedShare)) + kv('Mean position error', p.meanErrorM != null ? '±' + num(p.meanErrorM, 1) + ' m' : null)
      + kv('Findings involving this player', num(p.findings)) + kv('Identity confidence', p.conf ? pct(p.conf) : null)
      + '</div><p class="cvi-note">Speed and distance are not shown: the engine marks physical metrics as not validated.</p>');
  }
  function paintHeat() {
    if (VI.mode === 'live' || !VI.s) return slot('heat', VI.mode === 'live' ? empty('Heatmaps come from recorded sessions', '') : (VI.loading ? skel(2) : empty('No session open', '')));
    var who = VI.selected ? { identity: VI.selected } : VI.team ? { team: VI.team } : null;
    var g = D().heat(VI.s, VI.ix, who), K = root.FamVisionKit, size = K.heatSize, P = K.pitch;
    var chips = '<div class="cvi-heat-who" role="group" aria-label="Heatmap for"><button type="button" class="cvi-chip" data-cvi-heat="" aria-pressed="' + (!who) + '">Everyone</button>'
      + VI.ix.teams.filter(function (t) { return t.teamId !== 'UNASSIGNED'; }).sort(function (a, b) { return a.teamId < b.teamId ? -1 : 1; }).map(function (t) { return '<button type="button" class="cvi-chip" data-cvi-heat="' + esc(t.teamId) + '" aria-pressed="' + (!VI.selected && VI.team === t.teamId) + '">' + esc(TEAM[t.teamId] || t.teamId) + '</button>'; }).join('')
      + '</div>';
    if (!g || !g.grid) return slot('heat', chips + empty('No calibrated positions', 'A heatmap needs positions on the pitch, and these tracks have none.'));
    var cw = P.lengthM / size.cx, ch = P.widthM / size.cy, cells = '';
    for (var y = 0; y < size.cy; y++) for (var x = 0; x < size.cx; x++) {
      var v = g.grid[y * size.cx + x]; if (!v) continue;
      var f = Math.pow(v / g.max, 0.58), band = f > 0.75 ? 4 : f > 0.5 ? 3 : f > 0.25 ? 2 : 1;
      cells += '<rect class="cvi-hc' + band + '" x="' + (x * cw).toFixed(2) + '" y="' + (y * ch).toFixed(2) + '" width="' + cw.toFixed(2) + '" height="' + ch.toFixed(2) + '" fill-opacity="' + (0.35 + 0.65 * f).toFixed(3) + '"/>';
    }
    slot('heat', chips + '<figure class="cvi-heat" aria-label="Heatmap of calibrated positions"><svg viewBox="-2 -2 109 72" preserveAspectRatio="xMidYMid meet" aria-hidden="true" focusable="false"><rect class="cvi-heat-pitch" x="0" y="0" width="105" height="68" rx="1"/>'
      + '<g class="cvi-heat-cells">' + cells + '</g>' + pitchLines() + '</svg><figcaption>' + (VI.selected ? '<span>Track</span> <span data-user-content>' + esc(VI.selected) + '</span> · ' : '') + '<span data-no-i18n>' + esc(num(g.n)) + '</span> <span>calibrated positions</span></figcaption></figure>');
  }
  function pitchLines() { return '<g class="cvi-heat-lines"><rect x="0" y="0" width="105" height="68"/><line x1="52.5" y1="0" x2="52.5" y2="68"/><circle cx="52.5" cy="34" r="9.15"/><rect x="0" y="13.84" width="16.5" height="40.32"/><rect x="88.5" y="13.84" width="16.5" height="40.32"/></g>'; }
  // Team A against Team B, row by row, from what tracking counted. A bar is the share of the two counts, nothing more.
  function paintTeams() {
    if (VI.mode === 'live' || !VI.s) return slot('teams', VI.mode === 'live' ? empty('Team analytics come from recorded sessions', '') : (VI.loading ? skel(3) : empty('No session open', '')));
    var by = {}; VI.ix.teams.forEach(function (t) { by[t.teamId] = t; });
    var A = by.team_a, B = by.team_b;
    if (!A && !B) return slot('teams', empty('No team split', 'The engine did not separate the players into two teams in this session.'));
    var rows = [['Identities', 'identities'], ['Observations', 'observations'], ['Findings', 'events']];
    var h = '<div class="cvi-vs-h"><span><i class="cvi-dot cvi-dot--a" aria-hidden="true"></i>' + esc(TEAM.team_a) + '</span><span>' + esc(TEAM.team_b) + '<i class="cvi-dot cvi-dot--b" aria-hidden="true"></i></span></div>';
    h += '<dl class="cvi-vs">' + rows.map(function (r) {
      var a = A ? A[r[1]] || 0 : 0, b = B ? B[r[1]] || 0 : 0, tot = a + b, sa = tot ? Math.round(a / tot * 100) : 50;
      return '<div class="cvi-vs-r"><dt>' + r[0] + '</dt><dd><b data-no-i18n>' + esc(num(a)) + '</b><span class="cvi-vs-bar" aria-hidden="true"><i class="cvi-vs-a" data-cvi-w="' + sa + '"></i><i class="cvi-vs-b" data-cvi-w="' + (100 - sa) + '"></i></span><b data-no-i18n>' + esc(num(b)) + '</b></dd></div>';
    }).join('') + '</dl><p class="cvi-note">Team A and Team B are the engine’s own split by kit colour. They are not matched to a club until the owner files the session against a team.</p>';
    slot('teams', h);
  }
  // Three rings: how much of this session the engine could place, attribute and see. Coverage, not performance.
  function paintCover() {
    if (VI.mode === 'live' || !VI.s) return slot('cover', VI.mode === 'live' ? empty('Tracking coverage comes from recorded sessions', '') : (VI.loading ? skel(3) : empty('No session open', '')));
    var c = D().coverage(VI.s, VI.ix);
    var ring = function (v, label, cls) {
      var pctTxt = v == null ? '—' : num(v * 100, 0) + '%', d = v == null ? 0 : Math.max(0, Math.min(100, v * 100));
      return '<div class="cvi-ring ' + cls + '"><svg viewBox="0 0 44 44" aria-hidden="true" focusable="false"><circle class="cvi-ring-bg" cx="22" cy="22" r="18"/><circle class="cvi-ring-fg" cx="22" cy="22" r="18" pathLength="100" stroke-dasharray="' + d.toFixed(1) + ' 100"/></svg>'
        + '<b data-no-i18n>' + pctTxt + '</b><span>' + label + '</span></div>';
    };
    slot('cover', '<div class="cvi-rings">' + ring(c.calibrated, 'Calibrated', 'cvi-ring--cal') + ring(c.team, 'Assigned to a team', 'cvi-ring--team') + ring(c.ball, 'Ball observed', 'cvi-ring--ball') + '</div>');
  }

  // ── timeline ────────────────────────────────────────────────────────────────
  function tickStep(d, w) { var want = Math.max(2, Math.floor(w / 72)), steps = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800]; for (var i = 0; i < steps.length; i++) if (d / steps[i] <= want) return steps[i]; return 3600; }
  function tickLabel(t, step) { if (step >= 60) return Math.round(t / 60) + '′'; var m = Math.floor(t / 60), sec = Math.round(t - m * 60); return m + ':' + (sec < 10 ? '0' : '') + sec; }
  function paintTimeline() {
    var dur = $('[data-cvi-slot="dur"]'); if (dur) dur.textContent = VI.ix && VI.mode === 'recorded' ? clock(VI.ix.duration) : '—';
    if (!VI.ix || VI.mode !== 'recorded') { slot('marks', ''); slot('scale', ''); slot('tlf', ''); slot('legend', VI.mode === 'live' ? '<span>Live video has no replay buffer on this deployment.</span>' : ''); paintTime(); return; }
    var d = VI.ix.duration || 1, types = {};
    VI.s.events.forEach(function (e) { types[e.type] = (types[e.type] || 0) + 1; });
    if (VI.filter && !types[VI.filter]) VI.filter = null;
    slot('tlf', '<button type="button" class="cvi-chip" data-cvi-filter="" aria-pressed="' + !VI.filter + '">All</button>'
      + Object.keys(types).map(function (k) { return '<button type="button" class="cvi-chip" data-cvi-filter="' + esc(k) + '" aria-pressed="' + (VI.filter === k) + '"><i class="cvi-mark-key cvi-mark--' + esc(k.toLowerCase()) + '" aria-hidden="true"></i>' + esc(EVENT[k] || k) + '</button>'; }).join(''));
    // One target per finding, unless findings fall closer than a target's width: then they share one mark, which
    // seeks to the first of them. Every finding stays listed in the AI Tactical Brain.
    var lane = $('[data-cvi-slot="marks"]'), tw = (lane && lane.clientWidth) || 600, gap = coarse() ? 46 : 26, lastPx = -1e9, marks = [];
    VI.s.events.slice().sort(function (a, b) { return a.timestamp - b.timestamp; }).forEach(function (e) {
      if (VI.filter && e.type !== VI.filter) return;
      var x = Math.max(0, Math.min(100, (e.timestamp - VI.ix.t0) / d * 100)), px = x / 100 * tw;
      if (marks.length && px - lastPx < gap) { marks[marks.length - 1].n += 1; return; }
      lastPx = px; marks.push({ e: e, x: x, n: 1 });
    });
    slot('marks', marks.map(function (m) {
      var e = m.e, x = m.x;
      return '<button type="button" class="cvi-mark cvi-mark--' + esc(String(e.type).toLowerCase()) + (m.n > 1 ? ' is-group' : '') + '" data-cvi-x="' + x.toFixed(2) + '" data-cvi-seek="' + e.timestamp + '" aria-label="' + esc((EVENT[e.type] || e.type) + ' at ' + clock(e.timestamp - VI.ix.t0)) + '" title="' + esc(EVENT[e.type] || e.type) + '"></button>';
    }).join(''));
    var step = tickStep(d, tw), sc = '';
    for (var t = 0; t <= d + 1e-6; t += step) sc += '<span data-cvi-x="' + (t / d * 100).toFixed(2) + '" data-no-i18n>' + tickLabel(t, step) + '</span>';
    slot('scale', sc);
    slot('legend', '<span>' + (VI.synced ? 'Video, tracking and timeline share one clock.' : 'Timeline at the engine’s timestamps.') + '</span>');
    paintTime();
  }

  // ── drawing ─────────────────────────────────────────────────────────────────
  function svgPoint(svg, e) { var pt = svg.createSVGPoint(); pt.x = e.clientX; pt.y = e.clientY; var m = svg.getScreenCTM(); if (!m) return { x: 0, y: 0 }; var p = pt.matrixTransform(m.inverse()); return { x: p.x, y: p.y }; }
  function shape(d, draft) {
    var c = 'cvi-dw cvi-dw--' + d.k + (draft ? ' is-draft' : ''), p = d.p, a = p[0], b = p[p.length - 1];
    if (d.k === 'line' || d.k === 'arrow') return '<line class="' + c + '" x1="' + a.x + '" y1="' + a.y + '" x2="' + b.x + '" y2="' + b.y + '"' + (d.k === 'arrow' ? ' marker-end="url(#cvi-ah)"' : '') + '/>';
    if (d.k === 'zone') return '<rect class="' + c + '" x="' + Math.min(a.x, b.x) + '" y="' + Math.min(a.y, b.y) + '" width="' + Math.abs(b.x - a.x) + '" height="' + Math.abs(b.y - a.y) + '" rx="8"/>';
    if (d.k === 'spot') return '<ellipse class="' + c + '" cx="' + a.x + '" cy="' + a.y + '" rx="' + Math.max(12, Math.abs(b.x - a.x)) + '" ry="' + Math.max(6, Math.abs(b.x - a.x) * 0.36) + '"/>';
    return '<polyline class="' + c + '" points="' + p.map(function (q) { return q.x.toFixed(1) + ',' + q.y.toFixed(1); }).join(' ') + '"/>';
  }
  function paintDrawings() {
    var dr = $('[data-cvi-draw]'); if (!dr) return;
    var defs = '<defs><marker id="cvi-ah" viewBox="0 0 10 10" refX="7" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse"><path d="M0 0L10 5L0 10z" class="cvi-ah"/></marker></defs>';
    dr.innerHTML = defs + (VI.layers.draw ? VI.drawings.map(function (d) { return shape(d); }).join('') + (VI.draft ? shape(VI.draft, true) : '') : '');
  }

  // ── zoom and pan (the video view) ───────────────────────────────────────────
  function applyZoom() {
    var before = VI.zoom.s;
    var z = VI.zoom, el = $('[data-cvi-zoom]'), st = $('[data-cvi-stage]'); if (!el || !st) return;
    var w = st.clientWidth, h = st.clientHeight;
    z.s = Math.max(1, Math.min(5, z.s)); z.x = Math.min(0, Math.max(w - w * z.s, z.x)); z.y = Math.min(0, Math.max(h - h * z.s, z.y));
    el.style.transform = 'translate(' + z.x + 'px,' + z.y + 'px) scale(' + z.s + ')';
    var v = $('[data-cvi-slot="zoom"]'); if (v) v.textContent = Math.round(z.s * 100) + '%';
    st.classList.toggle('is-zoomed', z.s > 1.001);
    if (Math.abs(before - z.s) > 1e-6 || !applyZoom.k || applyZoom.k !== st.clientWidth * z.s) { applyZoom.k = st.clientWidth * z.s; paintOverlay(); }
  }
  function zoomAt(f, cx, cy) {
    var z = VI.zoom, st = $('[data-cvi-stage]'); if (!st) return;
    if (cx == null) { cx = st.clientWidth / 2; cy = st.clientHeight / 2; }
    var ns = Math.max(1, Math.min(5, z.s * f)), k = ns / z.s;
    z.x = cx - (cx - z.x) * k; z.y = cy - (cy - z.y) * k; z.s = ns; applyZoom();
  }

  // ── live ────────────────────────────────────────────────────────────────────
  function loadLive() {
    VI.live.targets = null; paintAll();
    load('/vendor/hls.light.min.js', function () { /* LL-HLS fallback for the live client */ });
    D().liveTargets().then(function (r) {
      if (VI.mode !== 'live') return;
      VI.live.targets = r; paintSessionSelect();
      var all = (r.matches || []).concat(r.training || []);
      if (all.length === 1 && !VI.live.target) openLive(all[0]); else paintAll();
    });
  }
  function paintLiveSources() {
    var L = VI.live;
    if (!L.targets) return slot('sources', skel(3));
    var feeds = (L.desc && L.desc.feeds) || [];
    var h = '';
    if (!L.target) h = empty('No live session open', (L.targets.matches || []).length + (L.targets.training || []).length ? 'Choose one above.' : 'There is no live match or training session for your club today.');
    else if (!feeds.length) h = empty('No camera feeds', L.desc && L.desc.reason ? liveReason(L.desc.reason).t : 'Waiting for the media server.');
    else h = '<ul class="cvi-cams">' + feeds.map(function (f) {
      var on = L.info && L.info.feed && L.info.feed.feed === f.feed;
      return '<li><button type="button" class="cvi-cam' + (on ? ' is-on' : '') + '" data-cvi-feed="' + esc(f.feed) + '"' + (f.online ? '' : ' disabled') + ' aria-pressed="' + !!on + '"><span class="cvi-cam-dot' + (f.online ? ' cvi-cam-dot--live' : '') + '" aria-hidden="true"></span>'
        + '<span class="cvi-cam-t"><b>' + (f.origin === 'TEST_PATTERN' ? 'TEST STREAM — NOT A CAMERA' : 'Camera <span data-user-content>' + esc(f.feed.replace(/^cam-/, '')) + '</span>') + '</b><i>' + (f.online ? 'Online' : 'Offline') + (f.codecs && f.codecs.length ? ' · <span data-no-i18n>' + esc(f.codecs.join(', ')) + '</span>' : '') + '</i></span></button></li>';
    }).join('') + '</ul>';
    if ((L.targets.refused || {}).matches || (L.targets.refused || {}).training) h += '<p class="cvi-note">Some of your club’s sessions could not be listed for your role.</p>';
    slot('sources', h);
  }
  function openLive(t, feed) {
    closeLive(); VI.live.target = t; VI.live.err = null; VI.live.desc = null; paintAll(); paintSessionSelect();
    D().playback(t.kind, t.id).then(function (desc) {
      if (VI.live.target !== t) return;
      VI.live.desc = desc; paintAll();
      if (desc.available) startFeed(feed);
    }, function (e) { if (VI.live.target !== t) return; VI.live.err = e && e.status === 403 ? 'Your role cannot watch this session live.' : 'Live access could not be checked.'; paintAll(); });
    openTelemetry(t);
  }
  function startFeed(feed) {
    var v = $('[data-cvi-video]'), t = VI.live.target; if (!v || !t) return;
    if (VI.live.conn) { try { VI.live.conn.close(); } catch (e) { /* closed */ } VI.live.conn = null; }
    var go = function () {
      if (!root.FamLiveVideo || VI.live.target !== t) { VI.live.err = 'The live player could not load.'; paintAll(); return; }
      VI.live.conn = root.FamLiveVideo.open({ kind: t.kind, id: t.id, video: v, feed: feed || undefined, request: D().liveRequest,
        onState: function (info) { if (VI.live.target !== t) return; VI.live.state = info.state; VI.live.info = info; paintVideoState(); paintHealth(); paintLiveSources(); } });
      clearInterval(VI.live.statsTimer);
      VI.live.statsTimer = setInterval(function () { if (!VI.live.conn) return; VI.live.conn.stats().then(function (s) { VI.live.stats = s; paintHealth(); }, function () {}); }, 1000);
    };
    if (root.FamLiveVideo) go(); else load('/live-video/live-video-client.js', go);
  }
  function openTelemetry(t) {
    var tok = (typeof State !== 'undefined' && State && State.token) || null;   // eslint-disable-line no-undef
    var base = (root.FAM_CONFIG && root.FAM_CONFIG.API_BASE) || '/api/v1';
    var url = base.replace(/\/$/, '') + (t.kind === 'match' ? '/matches/' : '/training/') + encodeURIComponent(t.id) + '/live' + (tok ? '?token=' + encodeURIComponent(tok) : '');
    var es; try { es = new root.EventSource(url, { withCredentials: true }); } catch (e) { VI.live.chan = 'error'; return; }
    VI.live.es = es;
    es.addEventListener('hello', function () { VI.live.chan = 'open'; paintHealth(); paintBrain(); });
    es.onerror = function () { VI.live.chan = 'error'; paintHealth(); };
    function insight(kind) {
      return function (m) {
        var d = {}; try { d = JSON.parse(m.data) || {}; } catch (e) { return; }
        var p = d.payload || {};
        if (p.what === 'SENSOR_PACKET' || p.what === 'SENSOR_BATCH') { VI.live.packets += p.n || 1; VI.live.lastAt = p.capturedAt || p.lastAt || null; paintHealth(); return; }
        var text = p.text || p.message || p.title || p.summary || p.recommendation;
        if (typeof text !== 'string' || !text) return;
        VI.live.insights.push({ kind: kind, text: text.slice(0, 280), at: new Date().toLocaleTimeString(lang(), { hour: '2-digit', minute: '2-digit' }) });
        if (VI.live.insights.length > 30) VI.live.insights.shift();
        paintBrain();
      };
    }
    es.addEventListener('AI_INSIGHT', insight('AI_INSIGHT'));
    es.addEventListener('AI_RECOMMENDATION', insight('AI_RECOMMENDATION'));
  }
  function closeLive() {
    var L = VI.live;
    if (L.conn) { try { L.conn.close(); } catch (e) { /* closed */ } }
    if (L.es) { try { L.es.close(); } catch (e) { /* closed */ } }
    clearInterval(L.statsTimer);
    L.conn = null; L.es = null; L.state = null; L.info = null; L.stats = null; L.packets = 0; L.insights = []; L.chan = 'closed'; L.desc = null; L.target = null; L.err = null;
    var v = $('[data-cvi-video]'); if (v && VI.mode === 'live') { v.pause(); v.srcObject = null; v.removeAttribute('src'); }
  }

  // ── events ──────────────────────────────────────────────────────────────────
  function bind() {
    var r = VI.root;
    r.addEventListener('click', function (e) {
      var t = e.target.closest('button, [data-cvi-id]'); if (!t || !r.contains(t)) return;
      if (t.hasAttribute('data-cvi-mode')) return setMode(t.getAttribute('data-cvi-mode'));
      if (t.hasAttribute('data-cvi-max')) return toggleMax(t.getAttribute('data-cvi-max'));
      if (t.hasAttribute('data-cvi-full')) return fullscreen(t.getAttribute('data-cvi-full'));
      if (t.hasAttribute('data-cvi-tool')) { VI.tool = t.getAttribute('data-cvi-tool'); paintTools(); return; }
      if (t.hasAttribute('data-cvi-zoom-by')) { var k = +t.getAttribute('data-cvi-zoom-by'); if (!k) { VI.zoom = { s: 1, x: 0, y: 0 }; applyZoom(); } else zoomAt(k > 0 ? 1.25 : 0.8); return; }
      if (t.hasAttribute('data-cvi-seek')) { pause(); seekTime(+t.getAttribute('data-cvi-seek')); return; }
      if (t.hasAttribute('data-cvi-cam')) { var id = t.getAttribute('data-cvi-cam'); pause(); releaseRecording(); if (id) { var a = ((VI.s.media && VI.s.media.assets) || []).filter(function (x) { return x.id === id; })[0]; if (a) { VI.asset = a; VI.synced = !!a.synchronised; attachRecording(a); } } paintSources(); paintVideoState(); paintHealth(); paintOverlay(); return; }
      if (t.hasAttribute('data-cvi-feed')) { startFeed(t.getAttribute('data-cvi-feed')); return; }
      if (t.hasAttribute('data-cvi-heat')) { VI.team = t.getAttribute('data-cvi-heat') || null; if (VI.selected) select(null); else paintHeat(); return; }
      if (t.hasAttribute('data-cvi-filter')) { VI.filter = t.getAttribute('data-cvi-filter') || null; paintTimeline(); return; }
      if (t.hasAttribute('data-cvi-view')) return setView(t.getAttribute('data-cvi-view'));
      if (t.hasAttribute('data-cvi-id')) { if (VI.tool === 'select') select(t.getAttribute('data-cvi-id') === VI.selected ? null : t.getAttribute('data-cvi-id'), 'video'); return; }
      var c = t.getAttribute('data-cvi-cmd');
      if (c === 'play') return VI.playing ? pause() : play();
      if (c === 'prev') return stepFrame(-1);
      if (c === 'next') return stepFrame(1);
      if (c === 'back10' || c === 'fwd10') { seekTime(VI.t + (c === 'fwd10' ? 10 : -10)); return; }
      if (c === 'vplay') { if (VI.mode === 'live') { var lv = $('[data-cvi-video]'); if (lv.paused) lv.play().catch(function () {}); else lv.pause(); paintVBar(); return; } return VI.playing ? pause() : play(); }
      if (c === 'mute') { var mv = $('[data-cvi-video]'); mv.muted = !mv.muted; paintVBar(); return; }
      if (c === 'wsfull') { if (doc.fullscreenElement) doc.exitFullscreen().catch(function () {}); else if (VI.root.requestFullscreen) VI.root.requestFullscreen().catch(function () { say('Fullscreen is not available in this browser.'); }); return; }
      if (c === 'undo') return undo();
      if (c === 'redo') return redo();
      if (c === 'clear') { if (VI.drawings.length) { VI.redo = VI.drawings.slice().reverse(); VI.drawings = []; paintDrawings(); } return; }
      if (c === 'layout') { $all('.cvi-p.is-max').forEach(unmax); placeAll(true); say('Layout reset'); return; }
      if (c === 'record') { say(t.title); return; }
    });
    r.addEventListener('change', function (e) {
      var t = e.target;
      if (t.matches('[data-cvi-layer]')) { VI.layers[t.getAttribute('data-cvi-layer')] = t.checked; prefs({ layers: VI.layers }); paintOverlay(); paint3D(); return; }
      if (t.matches('[data-cvi-session]')) { if (!t.value) return; if (VI.mode === 'live') { var p = t.value.split(':'), L = VI.live.targets, all = (L.matches || []).concat(L.training || []); var tg = all.filter(function (x) { return x.kind === p[0] && String(x.id) === p.slice(1).join(':'); })[0]; if (tg) openLive(tg); } else openSession(t.value); return; }
      if (t.matches('[data-cvi-player]')) { select(t.value || null, 'list'); return; }
      if (t.matches('[data-cvi-speed]')) { VI.speed = +t.value || 1; var v = $('[data-cvi-video]'); if (v) v.playbackRate = VI.speed; return; }
    });
    r.addEventListener('input', function (e) { if (e.target.matches('[data-cvi-scrub]') && VI.ix) seekTime(VI.ix.t0 + (+e.target.value / 1000) * VI.ix.duration); });
    r.addEventListener('keydown', onKey);
    var st = r.querySelector('[data-cvi-stage]');
    st.addEventListener('wheel', function (e) { if (!e.ctrlKey && VI.zoom.s === 1 && e.deltaY > 0) return; e.preventDefault(); var b = st.getBoundingClientRect(); zoomAt(e.deltaY < 0 ? 1.12 : 1 / 1.12, e.clientX - b.left, e.clientY - b.top); }, { passive: false });
    st.addEventListener('pointerdown', onStageDown);
    st.addEventListener('pointermove', onStageMove);
    st.addEventListener('pointerup', onStageUp);
    st.addEventListener('pointercancel', onStageUp);
    var v = r.querySelector('[data-cvi-video]');
    v.addEventListener('loadedmetadata', function () { if (VI.mode === 'recorded' && VI.synced && VI.ix) { try { v.currentTime = VI.t - VI.ix.t0; } catch (e) { /* later */ } } paintVideoState(); });
    'play pause volumechange resize loadeddata'.split(' ').forEach(function (n) { v.addEventListener(n, paintVBar); });
    v.addEventListener('error', function () { if (VI.mode === 'recorded' && VI.asset) { VI.videoErr = 'The recording could not be played.'; paintVideoState(); paintOverlay(); } });
    doc.addEventListener('fullscreenchange', function () { root.setTimeout(applyZoom, 60); });   // the 3D stage resizes itself (ResizeObserver)
  }
  function undo() { if (!VI.drawings.length) return; VI.redo.push(VI.drawings.pop()); paintDrawings(); }
  function redo() { if (!VI.redo.length) return; VI.drawings.push(VI.redo.pop()); paintDrawings(); }
  function onKey(e) {
    var t = e.target, typing = t && (t.isContentEditable || /^(INPUT|SELECT|TEXTAREA)$/.test(t.tagName) && !(t.type === 'range' || t.type === 'checkbox'));
    if (t && t.matches && t.matches('[role="tab"]') && (e.key === 'ArrowRight' || e.key === 'ArrowLeft')) {
      var list = Array.prototype.slice.call(t.parentNode.querySelectorAll('[role="tab"]')), i = list.indexOf(t), d = (e.key === 'ArrowRight') !== (doc.documentElement.dir === 'rtl') ? 1 : -1;
      var nx = list[(i + d + list.length) % list.length]; nx.focus(); nx.click(); e.preventDefault(); return;
    }
    if (typing || e.ctrlKey && !/^[zZy]$/.test(e.key) || e.metaKey || e.altKey) return;
    if (t && t.closest && t.closest('.glass-handle')) return;
    var k = e.key;
    if (e.ctrlKey) { if (k === 'y' || k === 'Z') redo(); else undo(); e.preventDefault(); return; }
    if (t && t.type === 'range' && (k === 'ArrowLeft' || k === 'ArrowRight')) return;
    if (t && t.closest && t.closest('[data-cvi-stage]') && VI.zoom.s > 1 && /^Arrow/.test(k)) { var m = { ArrowLeft: [40, 0], ArrowRight: [-40, 0], ArrowUp: [0, 40], ArrowDown: [0, -40] }[k]; VI.zoom.x += m[0]; VI.zoom.y += m[1]; applyZoom(); e.preventDefault(); return; }
    var map = {}; [['v', 'select'], ['a', 'arrow'], ['l', 'line'], ['z', 'zone'], ['f', 'free'], ['s', 'spot']].forEach(function (x) { map[x[0]] = x[1]; });
    if (k === ' ' && !(t && t.tagName === 'BUTTON')) { VI.playing ? pause() : play(); e.preventDefault(); }
    else if (k === ',') stepFrame(-1); else if (k === '.') stepFrame(1);
    else if (k === 'n') cycle(1); else if (k === 'p') cycle(-1);
    else if (k === '+' || k === '=') zoomAt(1.25); else if (k === '-') zoomAt(0.8);
    else if (k === 'Escape') { if (VI.draft) { VI.draft = null; paintDrawings(); } else if (VI.tool !== 'select') { VI.tool = 'select'; paintTools(); } else if (VI.selected) select(null); }
    else if (map[k.toLowerCase()] && !e.shiftKey) { VI.tool = map[k.toLowerCase()]; paintTools(); }
  }
  function onStageDown(e) {
    if (e.target.closest('button, select, input, .cvi-vbar, .cvi-vmsg')) return;   // the stage's own controls, not the picture
    var st = e.currentTarget; VI.pointers[e.pointerId] = { x: e.clientX, y: e.clientY };
    var ids = Object.keys(VI.pointers);
    if (ids.length === 2) {                       // pinch: zoom about the midpoint, whatever the tool
      VI.draft = null; var a = VI.pointers[ids[0]], b = VI.pointers[ids[1]], bx = st.getBoundingClientRect();
      VI.pinch = { d: Math.hypot(a.x - b.x, a.y - b.y), s: VI.zoom.s, cx: (a.x + b.x) / 2 - bx.left, cy: (a.y + b.y) / 2 - bx.top }; VI.pan = null; return;
    }
    if (e.button != null && e.button !== 0) return;
    if (VI.tool !== 'select') {
      var dr = $('[data-cvi-draw]'), p = svgPoint(dr, e); VI.draft = { k: VI.tool, p: [p, p] };
      try { st.setPointerCapture(e.pointerId); } catch (x) { /* synthetic */ }
      e.preventDefault(); paintDrawings(); return;
    }
    if (VI.zoom.s > 1 && !e.target.closest('[data-cvi-id], button')) { VI.pan = { x: e.clientX, y: e.clientY, zx: VI.zoom.x, zy: VI.zoom.y, moved: false }; try { st.setPointerCapture(e.pointerId); } catch (x) { /* synthetic */ } }
  }
  function onStageMove(e) {
    if (!VI.pointers[e.pointerId]) return;
    VI.pointers[e.pointerId] = { x: e.clientX, y: e.clientY };
    var ids = Object.keys(VI.pointers);
    if (VI.pinch && ids.length === 2) { var a = VI.pointers[ids[0]], b = VI.pointers[ids[1]], d = Math.hypot(a.x - b.x, a.y - b.y); zoomAt((VI.pinch.s * d / VI.pinch.d) / VI.zoom.s, VI.pinch.cx, VI.pinch.cy); return; }
    if (VI.draft) { var p = svgPoint($('[data-cvi-draw]'), e); if (VI.draft.k === 'free') VI.draft.p.push(p); else VI.draft.p[1] = p; paintDrawings(); return; }
    if (VI.pan) { VI.zoom.x = VI.pan.zx + (e.clientX - VI.pan.x); VI.zoom.y = VI.pan.zy + (e.clientY - VI.pan.y); applyZoom(); }
  }
  function onStageUp(e) {
    delete VI.pointers[e.pointerId];
    if (Object.keys(VI.pointers).length < 2) VI.pinch = null;
    if (VI.draft) { var p = VI.draft.p, a = p[0], b = p[p.length - 1]; if (VI.draft.k === 'free' ? p.length > 2 : Math.hypot(b.x - a.x, b.y - a.y) > 6) { VI.drawings.push(VI.draft); VI.redo = []; } VI.draft = null; paintDrawings(); }
    VI.pan = null;
  }

  // ── lifecycle ───────────────────────────────────────────────────────────────
  function mount(host) {
    host = host || doc.getElementById('cvi-root'); if (!host) return;
    if (VI.root !== host) {
      VI.root = host; VI.bound = false; VI.stage = null; VI.stageErr = null;
      host.innerHTML = html();
    }
    VI.ws = host.querySelector('[data-cvi-ws]');
    var p = prefs(); if (p.layers) for (var k in VI.layers) if (typeof p.layers[k] === 'boolean') VI.layers[k] = p.layers[k];
    VI.layers.only = false;
    if (!VI.bound) {
      VI.bound = true; bind(); bindGlass();
      VI.mq = root.matchMedia ? root.matchMedia('(max-width: 980px), (max-height: 620px)') : null;
      if (VI.mq) { var on = function () { setCompact(); }; if (VI.mq.addEventListener) VI.mq.addEventListener('change', on); else VI.mq.addListener(on); }
      if (root.ResizeObserver) { VI.ro = new root.ResizeObserver(function () { clearTimeout(VI.roTimer); VI.roTimer = setTimeout(function () { if (!VI.compact) { placeAll(false); applyZoom(); paintTimeline(); } }, 90); }); VI.ro.observe(VI.ws); }
      root.addEventListener('resize', function () { clearTimeout(VI.resizeTimer); VI.resizeTimer = setTimeout(function () { $all('.cvi-p.is-max').forEach(function (q) { var b = wsBox(); putLocal(q, { x: 0, y: 0, w: b.w, h: b.h }); }); applyZoom(); paintTimeline(); }, 120); });
    }
    if (p.view && /^(broadcast|tactical|top|behind)$/.test(p.view)) VI.view = p.view;
    foldSidebar(true);
    setCompact();
    VI.mode = p.mode === 'live' ? 'live' : 'recorded';
    $all('[data-cvi-mode]').forEach(function (b) { var on = b.getAttribute('data-cvi-mode') === VI.mode; b.setAttribute('aria-selected', on ? 'true' : 'false'); b.tabIndex = on ? 0 : -1; });
    $('[data-cvi-root]').setAttribute('data-mode', VI.mode);
    paintAll();
    if (VI.mode === 'live') loadLive();
    else if (VI.s && VI.ref) { paintFrame(true); }
    else loadSessions();
    if (VI.mode === 'live' && !VI.sessions) D().sessions().then(function (r) { VI.sessions = r.sessions; VI.sessionsErr = r.error || null; });
  }
  // The approved workspace is full width: the app's sidebar folds to its icon rail while it is open, and comes back
  // on leaving — unless the reader opened or closed it in the meantime, which is theirs to keep.
  /* global State, toggleSidebar */
  function foldSidebar(on) {
    try {
      if (typeof State === 'undefined' || typeof toggleSidebar !== 'function') return;
      if (on && !State.sidebarCollapsed && root.innerWidth > 1100) { toggleSidebar(); VI.folded = true; }
      else if (!on && VI.folded) { if (State.sidebarCollapsed) toggleSidebar(); VI.folded = false; }
    } catch (e) { /* the shell keeps its own state */ }
  }
  function teardown() {
    foldSidebar(false);
    pause(); closeLive(); releaseRecording(); dispose3D();
    VI.s = null; VI.ix = null; VI.draft = null; VI.pointers = {};
    var dr = VI.root && VI.root.querySelector('[data-cvi-3d]'); if (dr) dr.innerHTML = '';
  }

  root.FamClubVI = Object.freeze({ html: function () { return '<div id="cvi-root" class="cvi-host"></div>'; }, mount: mount, teardown: teardown,
    state: function () { return { mode: VI.mode, ref: VI.ref, frame: VI.frame, t: VI.t, playing: VI.playing, selected: VI.selected, tool: VI.tool, drawings: VI.drawings.length, zoom: VI.zoom.s, compact: VI.compact, stage: !!VI.stage, synced: VI.synced, asset: VI.asset && VI.asset.id, live: { state: VI.live.state, chan: VI.live.chan, reason: VI.live.desc && VI.live.desc.reason, feed: VI.live.info && VI.live.info.feed } }; } });
})(typeof window !== 'undefined' ? window : globalThis);
