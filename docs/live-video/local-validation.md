# Live video — local validation (MediaMTX, controlled test stream)

Status: **validated locally with a test pattern. No production hosting, no real camera, no paid service.**
Everything below was measured on one host; nothing is estimated except where a line says *extrapolated*.

## What runs

| Piece | Where |
|---|---|
| Media server | MediaMTX v1.22.1, `infra/mediamtx/mediamtx.local.yml` (loopback HTTP listeners, no TLS, no TURN) |
| Who may do what | `POST /api/v1/live-video/mediamtx-auth` → `src/live-video/mediamtx-auth.ts` |
| Playback grant | `POST /api/v1/live-video/playback` → live-session rule (`src/realtime/live-access.ts`), 5-minute `playback` token bound to one session |
| Browser path | `/api/v1/live-video/play/<path>/…`: WHEP and LL-HLS proxied same-origin, so the page CSP stays `'self'` |
| Client | `public/live-video/live-video-client.js` (transport only, no UI) |
| Test stream | `scripts/live-video/test-pattern.sh`: labelled `TEST STREAM — NOT A CAMERA`, path ends in `/test`, reported as `TEST_PATTERN` |
| Reproduce | `MEDIAMTX_BIN=… HLS_JS=… tools/live-video/validate.sh` |

Path contract: `club/<clubId>/<match|training>/<sessionId>/<test|cam-<cameraId>>`.

## Measured (2026-12-08, 4 vCPU Xeon 2.3 GHz, 16 GB, loopback, headless Chromium 158)

The glass-to-glass figure is read from a wall-clock barcode in every frame, on the same clock at both ends. It covers encode, ingest, the media server, transport, decode and display. The test-pattern encoder is H.264 baseline, CBR, at 25 fps with a 1 s GOP.

| Run | Glass-to-glass p50 / p95 | Shown fps | Dropped | Ingest | Egress (total) | MediaMTX CPU* | Backend CPU* |
|---|---|---|---|---|---|---|---|
| WebRTC, 720p, 1 viewer, RTSP in | 39 / 46 ms | 25 | 0 | 2.53 Mb/s | 2.53 Mb/s | 2.1 % | 0 % |
| LL-HLS, 720p, 1 viewer, RTSP in | 611 / 618 ms | 25 | 0 | 2.53 Mb/s | 2.53 Mb/s | 1.7 % | 3.0 % |
| WebRTC, 720p, 5 viewers, RTSP in | 33 / 47 ms | 17.9† | 0 | 2.53 Mb/s | 15.2 Mb/s | 5.9 % | 0 % |
| WebRTC, 1080p, 1 viewer, RTSP in | 43 / 52 ms | 25 | 0 | 5.06 Mb/s | 5.06 Mb/s | 2.7 % | 0 % |
| WebRTC, 720p, training session, SRT in | 202 / 209 ms‡ | 25 | 0 | 2.53 Mb/s | 2.53 Mb/s | 5.3 % | 0 % |

\* CPU is the percentage of one core. Memory: MediaMTX 51–82 MB RSS, backend 110–127 MB. The test-pattern encoder used 26–27 % of one core at 720p and 40 % at 1080p; a real camera encodes on its own hardware.

† All five players ran in one headless page with software decode, and the measured element dropped to 17.9 fps. The server side held 25 fps for every viewer (WebRTC stats: 0 frames dropped, 0 packets lost). This is a limit of the test client, not of the media server.

‡ SRT carries a 120 ms receive-latency buffer for loss recovery, set by the publisher, plus MPEG-TS muxing.

The second independent run differed from the first by 1–20 ms on every row (first run: WebRTC 720p 36/43 ms, LL-HLS 592/599 ms).

## Interruption and recovery (WebRTC, publisher cut for 5 s)

- **Stalled at 3.1 s.** The client's frame watchdog marked the feed stalled 3.1 s after the cut. It never kept showing "live" while no frames arrived.
- **Reconnecting at 6.1 s.** On each attempt the client asks `/playback` again, so access is re-checked every time it reconnects.
- **Live again 4.1 s after the publisher returned.** Most of that delay is the 5 s poll while the server reports no feed (`NO_FEED`).

## Access, end to end against the real media server

- **Viewers.** Another team's coach got 403 from `/playback`, another club's coach got 403, and a request without a session got 401. Neither got a grant.
- **Direct reads.** A direct RTSP read with no grant was refused by the media server.
- **Proxy.** HLS through the proxy without a grant returned 401; with a grant for the session it returned 200.
- **Publishing.**
  - Wrong test-publisher key (RTSP and SRT): refused.
  - Into another club's session: refused.
  - A path outside the contract: refused (HTTP 400).
  - A camera signing the exact path with its registry key: published.
  - The same camera signing another path, or using the wrong key: refused.

## What this does not show yet

- **Not measured.**
  - A real network: WAN, packet loss, NAT/TURN. These runs used loopback only.
  - Real football footage. The bitrate is fixed by CBR, so bandwidth would be the same, but picture quality was not assessed.
  - More than five viewers.
- **No production pieces yet.** TLS, TURN, recording with synchronised replay through MediaMTX, and hosting are all still to do.
- **UI.** The Club Video Intelligence workspace UI is held for the owner's layout approval. The client module above is transport only.
- **RTSP reads.** ffmpeg's RTSP client truncates credentials at 128 bytes, so it cannot present a playback grant as a password. Browsers use WHEP or LL-HLS with a header, so they are not affected.
- **Rate limits.** The edge rate limit (1200 requests/min per identity) also applies to `/play`. One LL-HLS viewer makes about 5 requests/s. Several LL-HLS viewers behind one address, or the media server's own callbacks at scale, need a dedicated limit before production. WebRTC uses the proxy only for signalling.

## For a hosting decision (*extrapolated* linearly from the rows above, not measured at scale)

- **Egress.** About 2.5 Mb/s per 720p WebRTC viewer and about 5 Mb/s per 1080p viewer. For example, 20 viewers of one 720p match is about 50 Mb/s out.
- **Media server CPU.** About 2 % of a core per 720p ingest, plus about 1 % per extra WebRTC viewer.
- **Backend CPU.** About 3 % of a core per LL-HLS viewer, for the proxy. WebRTC is signalling only.
- **Memory.** Under 100 MB for the media server at these loads.
