#!/usr/bin/env bash
# Familista — local live-video validation (MediaMTX, controlled test stream).
#
# Runs the REAL live-video router, token signing, media-server decision, proxy
# and browser client against a real MediaMTX, with the database and the session
# middleware replaced by fixtures (tools/live-video/harness.ts). Publishes the
# labelled test pattern (scripts/live-video/test-pattern.sh), never a camera,
# and measures in headless Chromium:
#
#   glass-to-glass latency    from the wall-clock barcode in every frame
#   frame rate, drops         requestVideoFrameCallback and WebRTC stats
#   bandwidth                 MediaMTX's own inbound/outbound byte counters
#   CPU and memory            /proc of the media server, backend and encoder
#   interruption              publisher cut for 5 s, time back to a live frame
#   access                    wrong publish keys and camera signatures refused
#
# Needs: ffmpeg, a MediaMTX binary (MEDIAMTX_BIN), hls.js's hls.min.js (HLS_JS),
# and the repository's dev dependencies (tsx, playwright). Nothing is
# downloaded; no network beyond loopback. Results: $OUT/results.json.
#
# usage: MEDIAMTX_BIN=… HLS_JS=… tools/live-video/validate.sh [outdir]
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
repo="$(cd "$here/../.." && pwd)"
OUT="${1:-$(mktemp -d)}"; mkdir -p "$OUT"
: "${MEDIAMTX_BIN:?path to the mediamtx binary}" "${HLS_JS:?path to hls.min.js}"
rand() { head -c "$1" /dev/urandom | base64 -w0 | tr -d '+/='; }

export CLUB=11111111-1111-4111-8111-111111111111 CLUBB=11111111-1111-4111-8111-bbbbbbbbbbbb
export TEAM=33333333-3333-4333-8333-333333333331 TEAM2=33333333-3333-4333-8333-333333333332
export MATCH=22222222-2222-4222-8222-222222222221 TRAINING=44444444-4444-4444-8444-444444444441
export CAMERA=55555555-5555-4555-8555-555555555551 CAMKEY="$(head -c 32 /dev/urandom | base64 -w0)"
export MEDIAMTX_AUTH_KEY="$(rand 24)" LIVE_VIDEO_TEST_PUBLISH_KEY="$(rand 24)"
export JWT_ACCESS_SECRET="$(rand 32)" JWT_REFRESH_SECRET="$(rand 32)"
export DATABASE_URL=postgresql://unused:unused@127.0.0.1:1/unused NODE_ENV=development PORT=3900
export LIVE_VIDEO_API_URL=http://127.0.0.1:9997 LIVE_VIDEO_WEBRTC_URL=http://127.0.0.1:8889 LIVE_VIDEO_HLS_URL=http://127.0.0.1:8888
export HLS_JS LIVE_VALIDATION_DIR="$OUT"
export HARNESS_FIXTURE="{\"club\":\"$CLUB\",\"clubB\":\"$CLUBB\",\"team\":\"$TEAM\",\"team2\":\"$TEAM2\",\"match\":\"$MATCH\",\"training\":\"$TRAINING\",\"camera\":\"$CAMERA\",\"cameraKey\":\"$CAMKEY\"}"

pids=()
cleanup() { for p in "${pids[@]}"; do kill "$p" 2>/dev/null || true; done; pkill -f "tsx $here/harness.ts" 2>/dev/null || true; }
trap cleanup EXIT

(cd "$repo" && npx tsx "$here/harness.ts" > "$OUT/backend.log" 2>&1) & pids+=($!)
MTX_AUTHHTTPADDRESS="http://mediamtx:${MEDIAMTX_AUTH_KEY}@127.0.0.1:3900/api/v1/live-video/mediamtx-auth" \
  "$MEDIAMTX_BIN" "$repo/infra/mediamtx/mediamtx.local.yml" > "$OUT/mediamtx.log" 2>&1 & pids+=($!)
export MEDIAMTX_PID=$!

for _ in $(seq 1 60); do grep -q "^harness [0-9]* on" "$OUT/backend.log" 2>/dev/null && break; sleep 0.5; done
export BACKEND_PID="$(sed -n 's/^harness \([0-9]*\) on.*/\1/p' "$OUT/backend.log")"
[ -n "$BACKEND_PID" ] || { echo "backend did not start" >&2; cat "$OUT/backend.log" >&2; exit 1; }

node "$here/measure.cjs"
echo "results: $OUT/results.json"
