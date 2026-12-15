/* ============================================================================
   Familista — Events Center banner artwork (the cinematic scenes)

   One stadium at night, drawn in SVG and graded by the event's accent: a roof, a
   tier of crowd lights and camera flashes, two floodlight towers whose beams fall
   on a pitch in perspective, haze, and a vignette. On it, each of the ten artwork
   templates sets its own hero: a lit trophy, a sprinter, a scouted dribbler, a
   tactical network, a handshake, a camp at dusk, a kit on offer, a podium, a team
   and a ball in flight.

   These are the templates the Owner assigns to each event type in Design System
   Control → Events design, and an organiser may pick for one event. The keys are
   the server's (src/events-center/rules.ts, ARTWORKS); nothing new is stored.

   Every colour of the accent comes through the existing gradient classes
   (.ev-s0…s3, .ev-bg0/1, .ev-glow0/1, .ev-beam0/1 in events.css), so the Owner's
   palette grades the whole scene. White and black light and shade are written
   into the drawing itself. The scenes are illustrations: they show no real person,
   club or place, and are drawn the same for every reader (a fixed seed per
   template), so a banner never changes between visits.

   Decorative: every scene is aria-hidden, and nothing in it moves.
   ============================================================================ */
(function (root) {
  'use strict';

  // ── small helpers ──────────────────────────────────────────────────────────
  function f(n) { return Math.round(n * 10) / 10; }
  /** A fixed sequence per template: the crowd is the same crowd every time. */
  function rng(seed) {
    var s = 0;
    for (var i = 0; i < seed.length; i++) s = (s * 31 + seed.charCodeAt(i)) >>> 0;
    return function () { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
  }
  var W = '#fff', K = '#04060b';
  function grad(id, stops, x2, y2) {
    return '<linearGradient id="' + id + '" x1="0" y1="0" x2="' + (x2 == null ? 0 : x2) + '" y2="' + (y2 == null ? 1 : y2) + '">'
      + stops.map(function (s) { return '<stop offset="' + s[0] + '"' + (s[1].charAt(0) === '#' ? ' stop-color="' + s[1] + '"' : ' class="' + s[1] + '"') + (s[2] != null ? ' stop-opacity="' + s[2] + '"' : '') + '/>'; }).join('')
      + '</linearGradient>';
  }
  function radial(id, stops) {
    return '<radialGradient id="' + id + '" cx=".5" cy=".5" r=".5">'
      + stops.map(function (s) { return '<stop offset="' + s[0] + '"' + (s[1].charAt(0) === '#' ? ' stop-color="' + s[1] + '"' : ' class="' + s[1] + '"') + (s[2] != null ? ' stop-opacity="' + s[2] + '"' : '') + '/>'; }).join('')
      + '</radialGradient>';
  }

  // ── the stadium every scene stands in ──────────────────────────────────────
  function defs(g) {
    return '<defs>'
      + grad(g + 'sky', [[0, 'ev-bg1'], [0.55, 'ev-bg0'], [1, 'ev-bg1']])
      + grad(g + 'grass', [[0, 'ev-s3', 0.95], [0.45, 'ev-bg0'], [1, 'ev-bg1']])
      + grad(g + 'beam', [[0, '#fff', 0.34], [0.55, '#fff', 0.07], [1, '#fff', 0]])
      + grad(g + 'tint', [[0, 'ev-s1', 0.32], [1, 'ev-s2', 0]])
      + grad(g + 'metal', [[0, 'ev-s3'], [0.22, 'ev-s1'], [0.42, 'ev-s0'], [0.6, 'ev-s2'], [1, 'ev-s3']], 1, 0)
      + grad(g + 'metalv', [[0, 'ev-s0'], [0.5, 'ev-s1'], [1, 'ev-s3']])
      + grad(g + 'haze', [[0, '#fff', 0], [0.5, '#fff', 0.07], [1, '#fff', 0]])
      + grad(g + 'kit', [[0, 'ev-s1'], [0.6, 'ev-s2'], [1, 'ev-s3']], 1, 1)
      + radial(g + 'glow', [[0, 'ev-glow0'], [1, 'ev-glow1']])
      + radial(g + 'flare', [[0, '#fff', 0.95], [0.25, '#fff', 0.4], [1, '#fff', 0]])
      + radial(g + 'vig', [[0.55, '#000', 0], [1, '#000', 0.62]])
      + radial(g + 'spot', [[0, '#fff', 0.22], [1, '#fff', 0]])
      + radial(g + 'ball', [[0, '#fff'], [0.7, '#e6eaf2'], [1, '#9aa3b5']])
      + '<clipPath id="' + g + 'pc"><path d="M-70 180L74 99H246L390 180z"/></clipPath>'
      + '</defs>';
  }
  function crowd(r) {
    var out = '';
    for (var i = 0; i < 120; i++) {
      var x = r() * 330 - 5;
      var t = r();                         // depth within the tier: 0 at the back row
      var y = 52 + t * 42 + Math.pow((x - 160) / 160, 2) * -8;
      var big = r() > 0.94;
      var rad = big ? 1.4 + r() * 0.8 : 0.35 + r() * 0.75;
      var o = big ? 0.85 : 0.12 + r() * 0.42;
      out += r() > 0.78
        ? '<circle cx="' + f(x) + '" cy="' + f(y) + '" r="' + f(rad) + '" fill="url(#G_glow)" opacity="' + f(o + 0.3) + '"/>'
        : '<circle cx="' + f(x) + '" cy="' + f(y) + '" r="' + f(rad) + '" fill="' + W + '" fill-opacity="' + f(o) + '"/>';
    }
    return out;
  }
  function tower(x, flip) {
    var dx = flip ? -1 : 1, bank = '';
    for (var row = 0; row < 3; row++) for (var col = 0; col < 5; col++) {
      bank += '<rect x="' + f(x - 12 + col * 5) + '" y="' + f(5 + row * 3.4) + '" width="3.6" height="2.4" rx=".6" fill="' + W + '" fill-opacity="' + (0.75 + ((row + col) % 3) * 0.08) + '"/>';
    }
    return '<path d="M' + x + ' 16L' + f(x + dx * 5) + ' 70" stroke="' + K + '" stroke-opacity=".85" stroke-width="2.2"/>'
      + '<rect x="' + (x - 14) + '" y="3" width="28" height="13" rx="2" fill="' + K + '" fill-opacity=".9"/>' + bank
      + '<circle cx="' + x + '" cy="10" r="30" fill="url(#G_flare)" opacity=".55"/>';
  }
  function stadium(seed) {
    var r = rng(seed), bands = '', ys = [99, 102.5, 106.5, 111.5, 117.5, 125, 134, 145.5, 159.5, 176, 196];
    for (var i = 0; i + 1 < ys.length; i += 2) bands += '<path d="M-90 ' + ys[i] + 'H410V' + ys[i + 1] + 'H-90z" fill="' + W + '" fill-opacity=".045"/>';
    return '<rect width="320" height="180" fill="url(#G_sky)"/>'
      + '<ellipse cx="160" cy="86" rx="230" ry="54" fill="url(#G_glow)" opacity=".75"/>'
      // the tier and its crowd, under the roof
      + '<path d="M-10 48Q160 64 330 48V100Q160 108 -10 100z" fill="' + K + '" fill-opacity=".55"/>'
      + crowd(r)
      + '<path d="M-10 62Q160 77 330 62M-10 76Q160 90 330 76M-10 89Q160 101 330 89" fill="none" stroke="' + W + '" stroke-opacity=".05"/>'
      + '<path d="M-10 -2H330V26Q160 46 -10 26z" fill="' + K + '" fill-opacity=".78"/>'
      + '<path d="M-10 26Q160 46 330 26" fill="none" stroke="url(#G_tint)" stroke-width="1.4"/>'
      + tower(30, false) + tower(290, true)
      // the beams, the pitch they light and the haze over it
      + '<path d="M18 12L44 12L132 180H-24z" fill="url(#G_beam)"/><path d="M302 12L276 12L188 180H344z" fill="url(#G_beam)"/>'
      + '<path d="M-70 180L74 99H246L390 180z" fill="url(#G_grass)"/>'
      + '<g clip-path="url(#G_pc)">' + bands + '</g>'
      + '<g fill="none" stroke="' + W + '" stroke-opacity=".16" stroke-width=".9">'
      + '<path d="M-70 180L74 99H246L390 180"/><path d="M160 99V180"/><ellipse cx="160" cy="128" rx="46" ry="11"/>'
      + '<path d="M96 99L84 110H236L224 99"/></g>'
      + '<rect y="90" width="320" height="26" fill="url(#G_haze)"/>';
  }
  function finish() {
    return '<rect width="320" height="180" fill="url(#G_vig)"/>';
  }

  // ── people: a footballer as a silhouette, rim-lit by the floodlights ───────
  // A pose is a set of joints around the hip (0,0), y downwards, in a figure about 52 units tall.
  var POSES = {
    shoot:   { head: [3, -33], neck: [2, -26], la: [[-6, -27], [-13, -23]], ra: [[9, -19], [13, -12]], ll: [[-2, 11], [-1, 23], [-5, 24]], rl: [[10, 8], [19, 3], [22, 1]] },
    sprint:  { head: [9, -30], neck: [6, -24], la: [[-2, -17], [-9, -22]], ra: [[13, -16], [12, -8]], ll: [[-9, 9], [-17, 16], [-20, 14]], rl: [[9, 5], [5, 17], [9, 19]] },
    dribble: { head: [5, -32], neck: [4, -25], la: [[-5, -18], [-9, -11]], ra: [[11, -19], [16, -14]], ll: [[-5, 11], [-8, 22], [-12, 23]], rl: [[7, 10], [11, 19], [15, 21]] },
    stand:   { head: [0, -33], neck: [0, -26], la: [[-6, -16], [-7, -6]], ra: [[6, -16], [7, -6]], ll: [[-3, 12], [-3, 24], [-6, 25]], rl: [[3, 12], [3, 24], [6, 25]] },
    shake:   { head: [1, -33], neck: [1, -26], la: [[-5, -16], [-6, -6]], ra: [[8, -17], [15, -14]], ll: [[-3, 12], [-3, 24], [-6, 25]], rl: [[3, 12], [4, 24], [7, 25]] },
    cheer:   { head: [0, -33], neck: [0, -26], la: [[-8, -32], [-11, -41]], ra: [[8, -32], [11, -41]], ll: [[-4, 12], [-5, 24], [-8, 25]], rl: [[4, 12], [5, 24], [8, 25]] },
    jog:     { head: [3, -33], neck: [2, -26], la: [[-4, -19], [-6, -11]], ra: [[8, -20], [12, -14]], ll: [[-4, 11], [-9, 21], [-12, 20]], rl: [[6, 9], [7, 21], [10, 23]] },
  };
  function limb(p0, pts, w, color, op) {
    var d = 'M' + f(p0[0]) + ' ' + f(p0[1]) + pts.map(function (p) { return 'L' + f(p[0]) + ' ' + f(p[1]); }).join('');
    return '<path d="' + d + '" fill="none" stroke="' + color + '" stroke-opacity="' + op + '" stroke-width="' + w + '" stroke-linecap="round" stroke-linejoin="round"/>';
  }
  function figure(pose, color, op, grow) {
    var p = POSES[pose], k = grow || 0, sh = [p.neck[0], p.neck[1] + 2];
    return limb([0, 0], [p.neck], 8.5 + k, color, op)
      + limb([0, 1], p.ll, 4.6 + k, color, op) + limb([0, 1], p.rl, 4.6 + k, color, op)
      + limb(sh, p.la, 3.4 + k, color, op) + limb(sh, p.ra, 3.4 + k, color, op)
      + '<circle cx="' + p.head[0] + '" cy="' + p.head[1] + '" r="' + f(4.4 + k / 2) + '" fill="' + color + '" fill-opacity="' + op + '"/>';
  }
  /** A footballer at (x, y) (the feet's line), facing right unless `left`, `s` times the base size. */
  function player(pose, x, y, s, left) {
    var t = 'translate(' + x + ' ' + y + ') scale(' + (left ? -s : s) + ' ' + s + ') translate(0 -25)';
    return '<ellipse cx="' + x + '" cy="' + f(y + 1) + '" rx="' + f(16 * s) + '" ry="' + f(2.6 * s) + '" fill="#000" fill-opacity=".45"/>'
      + '<g transform="' + t + '">'
      + '<g transform="translate(-.9 -.7)">' + figure(pose, 'url(#G_tint)', 1, 1.6) + '</g>'   // the rim the floodlights draw
      + figure(pose, K, 0.97) + '</g>';
  }
  function ball(x, y, rad) {
    return '<circle cx="' + x + '" cy="' + y + '" r="' + rad + '" fill="url(#G_ball)"/>'
      + '<path d="M' + f(x) + ' ' + f(y - rad * 0.38) + 'l' + f(rad * 0.36) + ' ' + f(rad * 0.26) + 'l' + f(-rad * 0.14) + ' ' + f(rad * 0.42) + 'h' + f(-rad * 0.44) + 'l' + f(-rad * 0.14) + ' ' + f(-rad * 0.42) + 'z" fill="#1b2130"/>'
      + '<circle cx="' + f(x - rad * 0.35) + '" cy="' + f(y - rad * 0.4) + '" r="' + f(rad * 0.28) + '" fill="#fff" fill-opacity=".8"/>';
  }
  function spot(x, y, rx, ry) { return '<ellipse cx="' + x + '" cy="' + y + '" rx="' + rx + '" ry="' + ry + '" fill="url(#G_spot)"/>'; }
  function cone(x, y, h) { return '<path d="M' + f(x - h * 0.35) + ' ' + f(y) + 'L' + x + ' ' + f(y - h) + 'L' + f(x + h * 0.35) + ' ' + f(y) + 'z" fill="url(#G_kit)"/>'; }
  function confetti(seed, n, x0, x1, y0, y1) {
    var r = rng(seed), out = '';
    for (var i = 0; i < n; i++) {
      var x = x0 + r() * (x1 - x0), y = y0 + r() * (y1 - y0), a = Math.round(r() * 180);
      out += '<rect x="' + f(x) + '" y="' + f(y) + '" width="' + f(1.4 + r() * 1.6) + '" height="' + f(0.8 + r()) + '" transform="rotate(' + a + ' ' + f(x) + ' ' + f(y) + ')"'
        + (r() > 0.5 ? ' fill="url(#G_kit)"' : ' fill="#fff" fill-opacity=".8"') + '/>';
    }
    return out;
  }
  function trophy(x, y, s) {
    var t = 'translate(' + x + ' ' + y + ') scale(' + s + ')';
    return '<g transform="' + t + '">'
      + '<ellipse cx="0" cy="2" rx="30" ry="5" fill="#000" fill-opacity=".5"/>'
      + '<path d="M-20 0h40l-4-12h-32z" fill="url(#G_metalv)"/><path d="M-14 -12h28v-6h-28z" fill="' + K + '" fill-opacity=".85"/>'
      + '<path d="M-5 -18c0-8 2-12 5-16 3 4 5 8 5 16z" fill="url(#G_metal)"/>'
      + '<path d="M-26 -70c-12 0-15 16-4 24 5 4 11 6 15 9M26 -70c12 0 15 16 4 24-5 4-11 6-15 9" fill="none" stroke="url(#G_metal)" stroke-width="5" stroke-linecap="round"/>'
      + '<path d="M-28 -82h56c0 26-9 44-28 48-19-4-28-22-28-48z" fill="url(#G_metal)"/>'
      + '<path d="M-28 -82h56v4h-56z" fill="url(#G_metalv)"/>'
      + '<path d="M-18 -74c1 14 5 26 12 32" fill="none" stroke="#fff" stroke-opacity=".75" stroke-width="3" stroke-linecap="round"/>'
      + '<path d="M0 -66l3 6.4 7 1-5 4.9 1.2 7L0 -50l-6.2 3.3 1.2-7-5-4.9 7-1z" fill="#fff" fill-opacity=".55"/>'
      + '</g>';
  }
  function sparkle(x, y, s) {
    return '<path d="M' + x + ' ' + f(y - s) + 'L' + f(x + s * 0.18) + ' ' + f(y - s * 0.18) + 'L' + f(x + s) + ' ' + y + 'L' + f(x + s * 0.18) + ' ' + f(y + s * 0.18) + 'L' + x + ' ' + f(y + s) + 'L' + f(x - s * 0.18) + ' ' + f(y + s * 0.18) + 'L' + f(x - s) + ' ' + y + 'L' + f(x - s * 0.18) + ' ' + f(y - s * 0.18) + 'z" fill="#fff" fill-opacity=".85"/>';
  }

  // ── the ten templates ──────────────────────────────────────────────────────
  var HERO = {
    trophy: function () {
      return '<path d="M214 0L250 0L282 150H186z" fill="url(#G_beam)"/>' + spot(236, 154, 70, 14)
        + trophy(236, 152, 1.15) + sparkle(205, 62, 6) + sparkle(270, 48, 4) + confetti('trophy', 36, 170, 310, 18, 140);
    },
    sprint: function () {
      var trail = '';
      for (var i = 0; i < 6; i++) trail += '<path d="M' + (150 + i * 8) + ' ' + (110 + i * 6) + 'H' + (196 + i * 4) + '" stroke="url(#G_tint)" stroke-width="' + (2.4 - i * 0.3) + '" stroke-linecap="round"/>';
      return trail + cone(176, 160, 10) + cone(206, 152, 8) + cone(268, 160, 10) + cone(292, 150, 8)
        + player('sprint', 236, 156, 1.5);
    },
    scout: function () {
      var dots = '';
      for (var i = 0; i < 9; i++) dots += '<circle cx="' + (150 + i * 9) + '" cy="' + f(170 - i * 2.2) + '" r="1.1" fill="#fff" fill-opacity="' + f(0.2 + i * 0.06) + '"/>';
      var b = function (x, y, dx, dy) { return '<path d="M' + x + ' ' + (y + dy * 8) + 'V' + y + 'H' + (x + dx * 8) + '" fill="none" stroke="url(#G_metalv)" stroke-width="2"/>'; };
      return '<path d="M222 0L250 0L276 160H196z" fill="url(#G_beam)"/>' + spot(236, 158, 52, 11) + dots
        + player('dribble', 232, 158, 1.45) + ball(258, 154, 4.6)
        + b(192, 70, 1, 1) + b(284, 70, -1, 1) + b(192, 166, 1, -1) + b(284, 166, -1, -1);
    },
    ai: function () {
      var nodes = [[160, 168], [112, 150], [146, 146], [174, 146], [208, 150], [128, 128], [160, 126], [192, 128], [124, 110], [160, 106], [196, 110]];
      var links = [[0, 2], [0, 3], [1, 5], [2, 6], [3, 6], [4, 7], [5, 8], [6, 9], [7, 10], [5, 6], [6, 7], [8, 9], [9, 10]];
      var out = '<g transform="translate(76 0)">';
      links.forEach(function (l, i) {
        var a = nodes[l[0]], c = nodes[l[1]];
        out += '<path d="M' + a[0] + ' ' + a[1] + 'L' + c[0] + ' ' + c[1] + '" stroke="url(#G_tint)" stroke-width="1.6"' + (i % 3 === 0 ? ' stroke-dasharray="3 2"' : '') + '/>';
      });
      nodes.forEach(function (n, i) {
        var big = i === 6;
        out += '<circle cx="' + n[0] + '" cy="' + n[1] + '" r="' + (big ? 12 : 8) + '" fill="url(#G_glow)"/>'
          + '<circle cx="' + n[0] + '" cy="' + n[1] + '" r="' + (big ? 3.6 : 2.6) + '" fill="#fff"/>';
      });
      return out + '<ellipse cx="160" cy="126" rx="40" ry="12" fill="none" stroke="#fff" stroke-opacity=".35" stroke-dasharray="2 3"/></g>';
    },
    friendly: function () {
      return '<path d="M226 0L250 0L272 150H204z" fill="url(#G_beam)"/>' + spot(238, 156, 64, 12)
        + player('shake', 222, 156, 1.4) + player('shake', 254, 156, 1.4, true) + ball(238, 160, 4.2);
    },
    camp: function () {
      var stars = '', r = rng('camp-stars');
      for (var i = 0; i < 26; i++) stars += '<circle cx="' + f(r() * 320) + '" cy="' + f(r() * 40) + '" r="' + f(0.3 + r() * 0.7) + '" fill="#fff" fill-opacity="' + f(0.4 + r() * 0.5) + '"/>';
      var ladder = '';
      for (var j = 0; j < 7; j++) ladder += '<path d="M' + (182 + j * 3) + ' ' + (170 - j * 7) + 'h' + (34 - j * 2.4) + '" stroke="url(#G_tint)" stroke-width="1.4"/>';
      return stars + '<circle cx="268" cy="22" r="9" fill="url(#G_metalv)"/><circle cx="272" cy="19" r="8" fill="url(#G_sky)"/>'
        + ladder + cone(150, 150, 8) + cone(170, 138, 6)
        + player('jog', 236, 150, 1.15) + player('jog', 270, 160, 1.3);
    },
    offer: function () {
      return '<path d="M214 0L250 0L282 150H186z" fill="url(#G_beam)"/>' + spot(234, 150, 60, 11)
        + '<g transform="translate(234 92)"><path d="M-30 -30l14-8h32l14 8 14 22-14 7-6-9v58h-46v-58l-6 9-14-7z" fill="url(#G_kit)"/>'
        + '<path d="M-12 -38c4 6 20 6 24 0" fill="none" stroke="#fff" stroke-opacity=".7" stroke-width="2"/>'
        + '<path d="M-16 -4h32M-16 4h32" stroke="url(#G_metalv)" stroke-width="3"/></g>'
        + ball(270, 148, 6) + sparkle(196, 60, 5);
    },
    award: function () {
      return '<path d="M222 0L250 0L276 112H196z" fill="url(#G_beam)"/>'
        + '<path d="M196 162h28v-26h-28zM224 162h28v-38h-28zM252 162h28v-20h-28z" fill="url(#G_metalv)"/>'
        + '<path d="M196 136h28M224 124h28M252 142h28" stroke="#fff" stroke-opacity=".6"/>'
        + sparkle(238, 142, 5)
        + player('cheer', 238, 124, 1.05) + confetti('award', 40, 176, 300, 14, 120) + sparkle(206, 40, 5) + sparkle(276, 56, 4);
    },
    social: function () {
      return spot(236, 158, 92, 14)
        + player('cheer', 190, 160, 1.05) + player('stand', 212, 156, 1.12) + player('cheer', 236, 158, 1.22)
        + player('stand', 260, 156, 1.12, true) + player('cheer', 282, 160, 1.05, true)
        + confetti('social', 24, 170, 310, 20, 90);
    },
    custom: function () {
      return '<path d="M120 150Q190 120 252 70" fill="none" stroke="url(#G_tint)" stroke-width="5" stroke-linecap="round" opacity=".7"/>'
        + '<path d="M132 152Q196 126 250 78" fill="none" stroke="#fff" stroke-opacity=".35" stroke-width="1.6" stroke-linecap="round"/>'
        + '<circle cx="258" cy="64" r="24" fill="url(#G_glow)"/>' + ball(258, 64, 9)
        + sparkle(222, 46, 6) + sparkle(292, 92, 4.5) + sparkle(286, 30, 3.5) + player('shoot', 132, 162, 1.25);
    },
  };

  /** The whole banner for one template, its gradient ids namespaced by `g` so many can share a page. */
  function scene(kind, g) {
    var hero = HERO[kind] || HERO.custom;
    var body = defs('G_') + stadium(kind) + hero() + finish();
    return body.replace(/G_/g, g);
  }

  root.FamEventsArt = Object.freeze({ scene: scene, TEMPLATES: Object.keys(HERO) });
})(typeof window !== 'undefined' ? window : globalThis);
