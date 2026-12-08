#!/usr/bin/env bash
# Familista — controlled test stream for local live-video validation.
#
# Publishes a synthetic pattern, never a camera, to one session's `test` feed.
# Every frame says so in the picture ("TEST STREAM — NOT A CAMERA"), the path
# ends in /test, and the backend reports it as origin TEST_PATTERN, so it cannot
# be mistaken for a real feed anywhere it is shown.
#
# The top strip is a 24-bit barcode of the wall-clock millisecond at which the
# frame was made (40 px blocks, least significant bit on the left). A viewer on
# the same clock reads it back to measure glass-to-glass latency.
#
# usage: LIVE_VIDEO_TEST_PUBLISH_KEY=… scripts/live-video/test-pattern.sh \
#          club/<clubId>/<match|training>/<sessionId>/test [720p|1080p] [rtsp|srt]
set -euo pipefail

path="${1:?live path club/<clubId>/<match|training>/<sessionId>/test}"
profile="${2:-720p}"
proto="${3:-rtsp}"
host="${LIVE_VIDEO_INGEST_HOST:-127.0.0.1}"
key="${LIVE_VIDEO_TEST_PUBLISH_KEY:?set LIVE_VIDEO_TEST_PUBLISH_KEY}"

[[ "$path" =~ ^club/[A-Za-z0-9_-]{1,64}/(match|training)/[A-Za-z0-9_-]{1,64}/test$ ]] || { echo "not a test-feed path: $path" >&2; exit 2; }

case "$profile" in
  720p)  size=1280x720;  rate=2500k; font=44 ;;
  1080p) size=1920x1080; rate=5000k; font=64 ;;
  *) echo "profile must be 720p or 1080p" >&2; exit 2 ;;
esac

case "$proto" in
  rtsp) out=(-f rtsp -rtsp_transport tcp "rtsp://test-pattern:${key}@${host}:8554/${path}") ;;
  srt)  out=(-f mpegts "srt://${host}:8890?streamid=publish:${path}:test-pattern:${key}&pkt_size=1316&latency=120000") ;;
  *) echo "protocol must be rtsp or srt" >&2; exit 2 ;;
esac

fontfile="${LIVE_VIDEO_FONT:-/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf}"
label="drawtext=fontfile=${fontfile}:text='TEST STREAM — NOT A CAMERA':fontsize=${font}:fontcolor=white:box=1:boxcolor=black@0.75:boxborderw=18:x=(w-tw)/2:y=h-th-48"
barcode="geq=lum='255*mod(floor(T*1000/pow(2\,floor(X/40)))\,2)':cb=128:cr=128"

exec ffmpeg -hide_banner -loglevel warning -nostats \
  -f lavfi -i "testsrc2=size=${size}:rate=25" \
  -filter_complex "[0:v]realtime,format=yuv420p,settb=1/1000,setpts=RTCTIME/1000,split[a][b];[b]crop=960:40:0:0,${barcode}[bar];[a][bar]overlay=0:0,${label},setpts=PTS-STARTPTS[v]" \
  -map "[v]" -fps_mode passthrough \
  -c:v libx264 -preset ultrafast -tune zerolatency -profile:v baseline -pix_fmt yuv420p \
  -g 25 -keyint_min 25 -sc_threshold 0 -b:v "$rate" -maxrate "$rate" -bufsize "$rate" \
  "${out[@]}"
