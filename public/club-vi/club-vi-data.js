/* ════════════════════════════════════════════════════════════════════════════
   Familista — Club Video Intelligence: data (reads and indexes; draws nothing)

   Every figure the workspace shows is read here from the club's own, authorized
   endpoints, or counted from what those endpoints return:

     recorded   GET  /familista-vision/sessions            (team-scoped list)
                GET  /familista-vision/sessions/:id/{summary,tracks,ball,events,evidence,media}
                GET  /phase-q/video/assets/:id/stream      (a recording the club filed)
     live       GET  /matches?status=LIVE, GET /training   (the club's own sessions)
                POST /live-video/playback                  (a five-minute grant, or the reason there is none)

   Nothing is estimated to fill a gap. A metric the tracks cannot support is null, and the workspace renders null
   as "—" (CLAUDE.md: a figure the platform does not keep is not a zero). No speed or distance is derived: the
   engine's evidence bundle marks physical metrics as not validated, and this surface does not overrule it.
   ════════════════════════════════════════════════════════════════════════════ */
(function (root) {
  'use strict';

  function api() { return root.FamilistaAPI; }
  function body(r) { return r && (r.data !== undefined && r.success !== undefined ? r.data : r); }
  function list(r) {
    var b = body(r);
    if (Array.isArray(b)) return b;
    if (b && Array.isArray(b.items)) return b.items;
    if (b && Array.isArray(b.sessions)) return b.sessions;
    if (b && Array.isArray(b.matches)) return b.matches;
    return [];
  }
  function get(path) { return api().get(path); }
  function enc(id) { return encodeURIComponent(String(id)); }

  /** The sessions this reader may open, newest first. Resolves { sessions } or { error, status }. */
  function sessions() {
    return get('/familista-vision/sessions').then(function (r) {
      var rows = (r && r.sessions) || [];
      rows.sort(function (a, b) { return String(b.generatedAt || b.importedAt || '').localeCompare(String(a.generatedAt || a.importedAt || '')); });
      return { sessions: rows };
    }, function (e) { return { sessions: null, error: (e && (e.userMessage || e.message)) || 'unavailable', status: e && e.status }; });
  }

  /** One session's evidence, read in parallel. A part that fails is null with its reason; the rest still opens. */
  function session(ref) {
    var base = '/familista-vision/sessions/' + enc(ref);
    function part(p, key) {
      return get(base + p).then(function (r) { return { v: r && r[key] !== undefined ? r[key] : null, roles: r && r.roles }; },
        function (e) { return { v: null, err: (e && (e.userMessage || e.message)) || 'unavailable', status: e && e.status }; });
    }
    return Promise.all([part('/summary', 'summary'), part('/tracks', 'tracks'), part('/ball', 'ball'), part('/events', 'events'),
      part('/evidence', 'evidence'), get(base + '/media').then(function (r) { return { v: r || null }; }, function () { return { v: null }; })])
      .then(function (p) {
        if (!p[0].v) return { error: p[0].err || 'unavailable', status: p[0].status };
        return { summary: p[0].v, tracks: p[1].v || [], roles: p[1].roles || [], ball: p[2].v || [], events: p[3].v || [],
          evidence: p[4].v, media: p[5].v, missing: { tracks: p[1].err || null, ball: p[2].err || null, events: p[3].err || null, evidence: p[4].err || null } };
      });
  }

  /** The recording's HLS address, through the platform's own stream endpoint. */
  function streamOf(assetId) {
    return get('/phase-q/video/assets/' + enc(assetId) + '/stream').then(function (r) {
      var b = body(r) || {}; return { hlsUrl: b.hlsUrl || null, thumbUrl: b.thumbUrl || null };
    });
  }

  /** The club's live and today's sessions a live feed could belong to. Either list may be refused on its own. */
  function liveTargets() {
    var today = new Date(); today.setHours(0, 0, 0, 0);
    var end = today.getTime() + 86400000;
    var matches = get('/matches?status=LIVE&limit=10').then(function (r) {
      return list(r).map(function (m) {
        var home = m.homeTeamName || (m.homeTeam && m.homeTeam.name) || m.homeName || '';
        var away = m.awayTeamName || (m.awayTeam && m.awayTeam.name) || m.opponentName || m.opponent || '';
        return { kind: 'match', id: m.id, title: home && away ? home + ' – ' + away : (m.title || m.name || home || away || m.id),
          at: m.kickoffAt || m.matchDate || m.date || null, status: m.status || 'LIVE' };
      });
    }, function (e) { return { error: (e && e.status) || 'unavailable' }; });
    var training = get('/training?limit=30').then(function (r) {
      return list(r).filter(function (s) {
        var t = Date.parse(s.date || s.scheduledAt || s.startTime || s.startsAt || '');
        return isFinite(t) && t >= today.getTime() && t < end;
      }).map(function (s) {
        return { kind: 'training', id: s.id, title: s.title || s.name || s.focus || '', at: s.date || s.scheduledAt || s.startTime || null, status: s.status || null };
      });
    }, function (e) { return { error: (e && e.status) || 'unavailable' }; });
    return Promise.all([matches, training]).then(function (p) {
      return { matches: Array.isArray(p[0]) ? p[0] : null, training: Array.isArray(p[1]) ? p[1] : null,
        refused: { matches: Array.isArray(p[0]) ? null : p[0].error, training: Array.isArray(p[1]) ? null : p[1].error } };
    });
  }

  /** POST /live-video/playback → the descriptor (available, reason, feeds, token). */
  function playback(kind, id) { return api().post('/live-video/playback', { kind: kind, id: id }).then(body); }
  /** The request the live client uses: resolves to `data`, rejects with `.status`. */
  // The live client names its endpoints in full (/api/v1/live-video/…); the API wrapper adds the base itself.
  function liveRequest(path, payload) { return api().post(String(path).replace(/^\/api\/v1(?=\/)/, ''), payload).then(body); }

  // ── indexes over one session ────────────────────────────────────────────────

  function bsearch(arr, v) {          // index of the last element <= v (0 when v is before the first)
    var lo = 0, hi = arr.length - 1, ans = 0;
    while (lo <= hi) { var mid = (lo + hi) >> 1; if (arr[mid] <= v) { ans = mid; lo = mid + 1; } else hi = mid - 1; }
    return ans;
  }

  /**
   * Frames, the time of each, rows by frame, and per-identity and per-team counts. Built once per session.
   * Time is the engine's own timestamp (seconds from the start of the processed source).
   */
  function index(s) {
    var byFrame = {}, frameSet = {}, timeOf = {};
    function slot(f) { return byFrame[f] || (byFrame[f] = { tracks: [], ball: [] }); }
    s.tracks.forEach(function (t) { slot(t.frameNumber).tracks.push(t); frameSet[t.frameNumber] = 1; if (timeOf[t.frameNumber] == null) timeOf[t.frameNumber] = t.timestamp; });
    s.ball.forEach(function (b) { slot(b.frameNumber).ball.push(b); frameSet[b.frameNumber] = 1; if (timeOf[b.frameNumber] == null) timeOf[b.frameNumber] = b.timestamp; });
    var frames = Object.keys(frameSet).map(Number).sort(function (a, b) { return a - b; });
    var fps = (s.summary.source && s.summary.source.fps) || null;
    var times = frames.map(function (f) { return typeof timeOf[f] === 'number' ? timeOf[f] : (fps ? f / fps : 0); });
    for (var i = 1; i < times.length; i++) if (times[i] < times[i - 1]) times[i] = times[i - 1];   // monotone for the search
    var t0 = times.length ? times[0] : 0, t1 = times.length ? times[times.length - 1] : 0;

    var kit = root.FamVisionKit;
    var people = kit ? kit.trackIndex(s) : [];
    var byId = {};
    var involved = {};
    s.events.forEach(function (e) { (e.trackIds || []).forEach(function (id) { involved[id] = (involved[id] || 0) + 1; }); });
    people.forEach(function (p) {
      var errSum = 0, errN = 0;
      p.path.forEach(function (o) { if (o.calibrationErrorM != null) { errSum += o.calibrationErrorM; errN += 1; } });
      var ft = timeOf[p.first], lt = timeOf[p.last];
      p.trackedSec = (typeof ft === 'number' && typeof lt === 'number') ? Math.max(0, lt - ft) : null;
      p.meanErrorM = errN ? errSum / errN : null;
      p.calibratedShare = p.obs ? p.withCoords / p.obs : null;
      p.findings = involved[p.identity] || 0;
      byId[p.identity] = p;
    });

    var teams = {};
    people.forEach(function (p) {
      var k = p.team || 'UNASSIGNED';
      var row = teams[k] || (teams[k] = { teamId: k, identities: 0, observations: 0, calibrated: 0, events: 0 });
      row.identities += 1; row.observations += p.obs; row.calibrated += p.withCoords;
    });
    var types = {};
    s.events.forEach(function (e) {
      types[e.type] = (types[e.type] || 0) + 1;
      var k = e.teamId || null; if (k && teams[k]) teams[k].events += 1;
    });
    return {
      frames: frames, times: times, byFrame: byFrame, t0: t0, t1: t1, duration: Math.max(0, t1 - t0), fps: fps,
      people: people, byId: byId, teams: Object.keys(teams).map(function (k) { return teams[k]; }), eventTypes: types,
      ballObserved: s.ball.some(function (b) { return b.state === 'OBSERVED'; }),
      frameAt: function (t) { return frames.length ? frames[bsearch(times, t)] : null; },
      timeAt: function (f) { var i = bsearch(frames, f); return times.length ? times[i] : 0; },
      step: function (f, d) { var i = bsearch(frames, f) + d; return frames[Math.max(0, Math.min(frames.length - 1, i))]; },
    };
  }

  /** A heat grid of one identity's (or a team's, or everyone's) calibrated positions, from the engine's own rule. */
  function heat(s, ix, who) {
    var kit = root.FamVisionKit; if (!kit) return null;
    var pool = [];
    ix.people.forEach(function (p) {
      if (!who || (who.identity && p.identity === who.identity) || (who.team && (p.team || 'UNASSIGNED') === who.team)) pool = pool.concat(p.path);
    });
    if (!pool.length) return { grid: null, n: 0 };
    var g = kit.heatGrid(pool); g.n = pool.length; return g;
  }

  // How much of the session the engine could place on the pitch, give to a team and see the ball in: shares of its
  // own counts, or null where it kept no count. Coverage, never a performance score.
  function coverage(s, ix) {
    var c = (s && s.evidence && s.evidence.coverage) || {}, obs = 0, teamed = 0;
    ((ix && ix.teams) || []).forEach(function (t) { obs += t.observations || 0; if (t.teamId === 'team_a' || t.teamId === 'team_b') teamed += t.observations || 0; });
    var share = function (v) { return typeof v === 'number' && isFinite(v) ? Math.max(0, Math.min(1, v)) : null; };
    return { calibrated: share(c.calibrationCoverage), ball: share(c.ballObservedCoverage), team: obs ? teamed / obs : null };
  }

  root.FamClubVIData = Object.freeze({ sessions: sessions, session: session, streamOf: streamOf, liveTargets: liveTargets,
    playback: playback, liveRequest: liveRequest, index: index, heat: heat, coverage: coverage });
})(typeof window !== 'undefined' ? window : globalThis);
