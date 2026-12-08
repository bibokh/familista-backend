/*
 * Familista — live video client (transport only; draws nothing)
 * ─────────────────────────────────────────────────────────────────────────
 * Opens one feed of a club's own live match or training session into a
 * <video> element, through the backend's same-origin proxy
 * (/api/v1/live-video/play), so the page's CSP stays 'self'.
 *
 *   transport   WebRTC (WHEP) first; LL-HLS when WebRTC cannot connect and
 *               hls.js is on the page (window.Hls). `transport: 'webrtc' |
 *               'll-hls'` pins one.
 *   honesty     the state is 'live' only once a frame has actually been
 *               drawn, and goes back to 'stalled' when frames stop; a feed the
 *               server does not report is 'unavailable', with its reason
 *   recovery    every reconnect asks /playback again, so a viewer whose
 *               access was withdrawn is not let back in; back-off with jitter
 *   health      stats(): round trip, jitter, jitter buffer, frame rate,
 *               dropped frames, received bitrate — as the browser measures them
 *
 *   const s = FamLiveVideo.open({ kind: 'match', id, video, request, onState });
 *   s.stats(); s.close();
 *
 * `request(path, body)` is the page's own authenticated POST: it resolves to
 * the response's `data` and rejects with an error carrying `status`. The
 * client holds no session credential, only the five-minute playback grant.
 */
(function (root) {
  'use strict';

  var BACKOFF_MS = [500, 1000, 2000, 4000, 8000, 10000];
  var STALL_MS = 3000;
  var RECONNECT_AFTER_STALL_MS = 6000;
  var ICE_GATHER_MS = 2000;
  var UNAVAILABLE_POLL_MS = 5000;
  var WHEP_FAILURES_BEFORE_HLS = 2;

  function now() { return Date.now(); }
  function delayFor(attempt) {
    var base = BACKOFF_MS[Math.min(attempt, BACKOFF_MS.length - 1)];
    return Math.round(base * (0.8 + Math.random() * 0.4));
  }
  function waitIce(pc) {
    if (pc.iceGatheringState === 'complete') return Promise.resolve();
    return new Promise(function (resolve) {
      var t = setTimeout(done, ICE_GATHER_MS);
      function done() { clearTimeout(t); pc.removeEventListener('icegatheringstatechange', check); resolve(); }
      function check() { if (pc.iceGatheringState === 'complete') done(); }
      pc.addEventListener('icegatheringstatechange', check);
    });
  }

  function open(opts) {
    var video = opts.video;
    var request = opts.request;
    var onState = typeof opts.onState === 'function' ? opts.onState : function () {};
    var wantFeed = opts.feed || null;
    var closed = false;
    var attempt = 0;
    var whepFailures = 0;
    var pc = null, hls = null, sessionUrl = null, token = null, grantExpires = 0;
    var feed = null, transport = null, state = null;
    var lastFrameAt = 0, frameCount = 0, watchdog = null, retryTimer = null, refreshTimer = null;
    var lastBytes = null;

    function emit(next, extra) {
      state = next;
      var info = { state: next, transport: transport, feed: feed && { feed: feed.feed, origin: feed.origin }, at: now() };
      if (extra) for (var k in extra) info[k] = extra[k];
      onState(info);
    }

    function teardown() {
      clearInterval(watchdog); watchdog = null;
      clearTimeout(refreshTimer); refreshTimer = null;
      if (pc) { try { pc.close(); } catch (e) { /* closing */ } pc = null; }
      if (hls) { try { hls.destroy(); } catch (e) { /* closing */ } hls = null; }
      if (sessionUrl && token) {
        fetch(sessionUrl, { method: 'DELETE', headers: { Authorization: 'Bearer ' + token }, keepalive: true }).catch(function () {});
      }
      sessionUrl = null;
      try { video.srcObject = null; } catch (e) { /* not a stream */ }
      video.removeAttribute('src');
      lastBytes = null;
    }

    function schedule(ms, reason, as) {
      if (closed) return;
      clearTimeout(retryTimer);
      retryTimer = setTimeout(connect, ms);
      emit(as || 'reconnecting', { retryInMs: ms, reason: reason });
    }

    function onFrame() {
      lastFrameAt = now();
      frameCount++;
      if (state !== 'live') { attempt = 0; emit('live'); }
      if (video.requestVideoFrameCallback && !closed) video.requestVideoFrameCallback(onFrame);
    }

    function watch() {
      lastFrameAt = now();
      if (video.requestVideoFrameCallback) video.requestVideoFrameCallback(onFrame);
      else video.addEventListener('timeupdate', onFrame);
      watchdog = setInterval(function () {
        var idle = now() - lastFrameAt;
        if (state === 'live' && idle > STALL_MS) emit('stalled', { idleMs: idle });
        if (idle > RECONNECT_AFTER_STALL_MS) { teardown(); schedule(delayFor(attempt++), 'stalled'); }
      }, 500);
    }

    function startWhep() {
      pc = new RTCPeerConnection();
      pc.addTransceiver('video', { direction: 'recvonly' });
      pc.addTransceiver('audio', { direction: 'recvonly' });
      pc.ontrack = function (ev) {
        if (ev.track.kind !== 'video') return;
        if (opts.jitterBufferTargetMs != null && 'jitterBufferTarget' in ev.receiver) ev.receiver.jitterBufferTarget = opts.jitterBufferTargetMs;
        video.srcObject = ev.streams[0] || new MediaStream([ev.track]);
        var p = video.play(); if (p && p.catch) p.catch(function () {});
      };
      pc.onconnectionstatechange = function () {
        if (!pc) return;
        if (pc.connectionState === 'failed' || pc.connectionState === 'closed') { teardown(); schedule(delayFor(attempt++), 'connection ' + pc.connectionState); }
      };
      return pc.createOffer()
        .then(function (offer) { return pc.setLocalDescription(offer); })
        .then(function () { return waitIce(pc); })
        .then(function () {
          return fetch(feed.whep, { method: 'POST', headers: { 'Content-Type': 'application/sdp', Authorization: 'Bearer ' + token }, body: pc.localDescription.sdp });
        })
        .then(function (res) {
          if (res.status !== 201) throw new Error('whep ' + res.status);
          sessionUrl = res.headers.get('Location');
          return res.text();
        })
        .then(function (sdp) { return pc.setRemoteDescription({ type: 'answer', sdp: sdp }); });
    }

    function startHls() {
      var Hls = root.Hls;
      hls = new Hls({
        lowLatencyMode: true,
        xhrSetup: function (xhr) { xhr.setRequestHeader('Authorization', 'Bearer ' + token); },
      });
      hls.on(Hls.Events.ERROR, function (_e, data) {
        if (data && data.fatal) { teardown(); schedule(delayFor(attempt++), 'hls ' + data.details); }
      });
      hls.loadSource(feed.hls);
      hls.attachMedia(video);
      var p = video.play(); if (p && p.catch) p.catch(function () {});
      // An HLS player keeps asking; give it a fresh grant before this one lapses.
      refreshTimer = setTimeout(function refresh() {
        describe().then(function () { refreshTimer = setTimeout(refresh, Math.max(30000, (grantExpires - now()) * 0.8)); })
          .catch(function () { refreshTimer = setTimeout(refresh, 5000); });
      }, Math.max(30000, (grantExpires - now()) * 0.8));
      return Promise.resolve();
    }

    function describe() {
      return Promise.resolve(request('/api/v1/live-video/playback', { kind: opts.kind, id: opts.id })).then(function (d) {
        if (!d || !d.available) return d || { available: false, reason: 'MEDIA_SERVER_UNREACHABLE' };
        token = d.token;
        grantExpires = Date.parse(d.expiresAt) || now() + 240000;
        return d;
      });
    }

    function connect() {
      if (closed) return;
      teardown();
      emit('connecting');
      var tryingWhep = false;
      describe().then(function (d) {
        if (closed) return;
        if (!d.available) { schedule(UNAVAILABLE_POLL_MS, d.reason, 'unavailable'); return; }
        var online = (d.feeds || []).filter(function (f) { return f.online; });
        feed = online.filter(function (f) { return f.feed === wantFeed; })[0] || online[0];
        var hlsReady = typeof root.Hls === 'function' && root.Hls.isSupported();
        var useHls = hlsReady && (opts.transport === 'll-hls' || (opts.transport !== 'webrtc' && whepFailures >= WHEP_FAILURES_BEFORE_HLS));
        transport = useHls ? 'll-hls' : 'webrtc';
        tryingWhep = !useHls;
        return (useHls ? startHls() : startWhep()).then(watch);
      }).catch(function (err) {
        if (closed) return;
        if (tryingWhep) whepFailures++;
        var status = err && err.status;
        if (status === 403 || status === 404) { teardown(); closed = true; emit('closed', { reason: status === 403 ? 'FORBIDDEN' : 'NOT_FOUND' }); return; }
        teardown();
        schedule(delayFor(attempt++), String(err && err.message || err));
      });
    }

    function stats() {
      if (!pc) {
        var q = video.getVideoPlaybackQuality ? video.getVideoPlaybackQuality() : null;
        return Promise.resolve({ transport: transport, state: state, framesDecoded: q ? q.totalVideoFrames : null, framesDropped: q ? q.droppedVideoFrames : null });
      }
      return pc.getStats().then(function (report) {
        var out = { transport: transport, state: state };
        report.forEach(function (s) {
          if (s.type === 'inbound-rtp' && s.kind === 'video') {
            out.fps = s.framesPerSecond != null ? s.framesPerSecond : null;
            out.framesDecoded = s.framesDecoded;
            out.framesDropped = s.framesDropped;
            out.packetsLost = s.packetsLost;
            out.jitterMs = s.jitter != null ? s.jitter * 1000 : null;
            out.jitterBufferMs = s.jitterBufferEmittedCount ? (s.jitterBufferDelay / s.jitterBufferEmittedCount) * 1000 : null;
            out.width = s.frameWidth; out.height = s.frameHeight;
            var t = s.timestamp, b = s.bytesReceived;
            out.bitrateKbps = lastBytes ? Math.round(((b - lastBytes.b) * 8) / (t - lastBytes.t)) : null;
            lastBytes = { b: b, t: t };
          }
          if (s.type === 'candidate-pair' && s.nominated && s.currentRoundTripTime != null) out.rttMs = s.currentRoundTripTime * 1000;
        });
        return out;
      });
    }

    connect();
    return {
      stats: stats,
      state: function () { return state; },
      close: function () { closed = true; clearTimeout(retryTimer); teardown(); emit('closed'); },
    };
  }

  root.FamLiveVideo = { open: open };
})(typeof window !== 'undefined' ? window : this);
