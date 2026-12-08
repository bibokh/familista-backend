// Local live-video validation runner (started by validate.sh). Measures, never estimates.
const { chromium } = require('playwright');
const { spawn, execSync } = require('child_process');
const fs = require('fs');
const crypto = require('crypto');

const L = process.env.LIVE_VALIDATION_DIR || __dirname;
const REPO = require('path').resolve(__dirname, '../..');
const E = process.env;
const BASE = 'http://127.0.0.1:3900';
const P = (kind, id, feed = 'test') => `club/${E.CLUB}/${kind}/${id}/${feed}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const out = { startedAt: new Date().toISOString(), host: { cpus: require('os').cpus().length, model: require('os').cpus()[0].model, memGB: Math.round(require('os').totalmem() / 2 ** 30) }, phases: {} };

const pids = { mediamtx: +process.env.MEDIAMTX_PID, backend: +(process.env.BACKEND_PID) };
let publisher = null;

function cpuTicks(pid) { try { const f = fs.readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ')[1].split(' '); return +f[11] + +f[12]; } catch { return null; } }
function rssMB(pid) { try { return Math.round(+fs.readFileSync(`/proc/${pid}/status`, 'utf8').match(/VmRSS:\s+(\d+)/)[1] / 1024); } catch { return null; } }
function snap() { const s = { t: Date.now() }; for (const [k, pid] of Object.entries({ ...pids, publisher: publisher && publisher.pid })) if (pid) s[k] = cpuTicks(pid); return s; }
function cpuBetween(a, b) {
  const secs = (b.t - a.t) / 1000, r = {};
  for (const k of Object.keys(a)) if (k !== 't' && a[k] != null && b[k] != null) r[k] = +(((b[k] - a[k]) / 100 / secs) * 100).toFixed(1);
  return r;
}
async function mtxPath(path) {
  const r = await fetch(`http://127.0.0.1:9997/v3/paths/get/${path}`);
  return r.ok ? r.json() : null;
}
function startPublisher(path, profile = '720p', proto = 'rtsp', env = {}) {
  publisher = spawn(`${REPO}/scripts/live-video/test-pattern.sh`, [path, profile, proto], { env: { ...E, ...env }, stdio: ['ignore', 'ignore', 'pipe'] });
  publisher.stderrText = '';
  publisher.stderr.on('data', (d) => { publisher.stderrText += d; });
  return publisher;
}
async function stopPublisher() {
  if (!publisher) return;
  const p = publisher; publisher = null;
  p.kill('SIGINT');
  await new Promise((r) => { p.on('exit', r); setTimeout(r, 3000); });
}
async function waitOnline(path, ms = 15000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { const p = await mtxPath(path).catch(() => null); if (p && (p.online ?? p.ready)) return true; await sleep(250); }
  return false;
}
function pct(a, q) { if (!a.length) return null; const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(q * s.length))]; }
function summary(samples) { return { n: samples.length, p50: pct(samples, 0.5), p95: pct(samples, 0.95), min: samples.length ? Math.min(...samples) : null, max: samples.length ? Math.max(...samples) : null }; }

async function measure(page, name, { viewers = 1, transport = 'webrtc', path, kind = 'match', id = E.MATCH, warm = 6000, secs = 30 }) {
  const ids = [];
  for (let i = 0; i < viewers; i++) ids.push(await page.evaluate((o) => window.__run(o), { kind, id, transport, user: 'coach-on-team', measure: i === 0 }));
  const okLive = await page.waitForFunction((i) => window.__sessions[i].states.some((s) => s.state === 'live'), ids[0], { timeout: 30000 }).then(() => true, () => false);
  await sleep(warm);
  for (const i of ids) await page.evaluate((i) => window.__reset(i), i);
  const m0 = await mtxPath(path), c0 = snap();
  await sleep(secs * 1000);
  const m1 = await mtxPath(path), c1 = snap();
  const r = await page.evaluate((i) => window.__collect(i), ids[0]);
  const dt = (c1.t - c0.t) / 1000;
  out.phases[name] = {
    transport, viewers, seconds: +dt.toFixed(1), live: okLive,
    latencyMs: summary(r.samples), undecodedFrames: r.bad, framesShown: r.frames, fpsShown: +(r.frames / dt).toFixed(1),
    clientStats: r.stats,
    ingestKbps: m0 && m1 ? Math.round(((m1.inboundBytes - m0.inboundBytes) * 8) / dt / 1000) : null,
    egressKbpsTotal: m0 && m1 ? Math.round(((m1.outboundBytes - m0.outboundBytes) * 8) / dt / 1000) : null,
    cpuPercentOfOneCore: cpuBetween(c0, c1),
    rssMB: { mediamtx: rssMB(pids.mediamtx), backend: rssMB(pids.backend), publisher: publisher && rssMB(publisher.pid) },
    states: r.states.map((s) => s.state + (s.reason ? `(${s.reason})` : '')),
  };
  await page.evaluate(() => { window.__sessions.forEach((s) => s.session.close()); window.__sessions = []; document.querySelectorAll('video').forEach((v) => v.remove()); });
  console.log(name, JSON.stringify(out.phases[name]));
  await sleep(1500);
}

(async () => {
  const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
  const page = await browser.newPage();
  page.on('console', (m) => { if (m.type() === 'error') console.log('page error:', m.text()); });
  await page.goto(`${BASE}/player.html`);
  const MP = P('match', E.MATCH);

  // ── 720p: WebRTC and LL-HLS, one viewer; WebRTC, five viewers ────────────
  startPublisher(MP, '720p', 'rtsp');
  out.online720 = await waitOnline(MP);
  await measure(page, 'webrtc-720p-1', { path: MP });
  await measure(page, 'llhls-720p-1', { path: MP, transport: 'll-hls', warm: 8000 });
  await measure(page, 'webrtc-720p-5', { path: MP, viewers: 5, secs: 20 });

  // ── interruption and recovery ───────────────────────────────────────────
  {
    const i = await page.evaluate((o) => window.__run(o), { kind: 'match', id: E.MATCH, transport: 'webrtc', user: 'coach-on-team', measure: false });
    await page.waitForFunction((i) => window.__sessions[i].states.some((s) => s.state === 'live'), i, { timeout: 30000 });
    await sleep(3000);
    const cut = Date.now();
    await stopPublisher();
    await sleep(5000);
    const back = Date.now();
    startPublisher(MP, '720p', 'rtsp');
    const ok = await page.waitForFunction(([i, back]) => window.__sessions[i].states.some((s) => s.state === 'live' && s.at > back), [i, back], { timeout: 60000 }).then(() => true, () => false);
    const st = await page.evaluate((i) => window.__sessions[i].states, i);
    const liveAgain = st.find((s) => s.state === 'live' && s.at > back);
    out.phases.interruption = {
      publisherDownMs: back - cut, recovered: ok,
      recoveryMsAfterPublisherBack: liveAgain ? liveAgain.at - back : null,
      firstNonLiveAfterCutMs: (st.find((s) => s.at > cut && s.state !== 'live') || {}).at - cut,
      states: st.filter((s) => s.at > cut - 10).map((s) => `${s.state}${s.reason ? `(${s.reason})` : ''}@${s.at - cut}ms`),
    };
    console.log('interruption', JSON.stringify(out.phases.interruption));
    await page.evaluate(() => { window.__sessions.forEach((s) => s.session.close()); window.__sessions = []; document.querySelectorAll('video').forEach((v) => v.remove()); });
  }

  // ── 1080p, WebRTC ───────────────────────────────────────────────────────
  await stopPublisher();
  startPublisher(MP, '1080p', 'rtsp');
  out.online1080 = await waitOnline(MP);
  await measure(page, 'webrtc-1080p-1', { path: MP, secs: 20 });
  await stopPublisher();

  // ── SRT ingest, training session ────────────────────────────────────────
  const TP = P('training', E.TRAINING);
  startPublisher(TP, '720p', 'srt');
  out.srtTrainingOnline = await waitOnline(TP);
  await measure(page, 'webrtc-720p-1-srt-training', { path: TP, kind: 'training', id: E.TRAINING, secs: 15 });
  await stopPublisher();
  startPublisher(TP, '720p', 'srt', { LIVE_VIDEO_TEST_PUBLISH_KEY: 'wrong' });
  out.srtWrongKeyOnline = await waitOnline(TP, 6000);
  await stopPublisher();

  // ── camera publish: registry credential bound to the path ───────────────
  const CP = P('match', E.MATCH, `cam-${E.CAMERA}`);
  const sig = (path, key) => crypto.createHmac('sha256', Buffer.from(key, 'base64')).update(`mediamtx-publish\0${path}`).digest('base64url');
  const camPush = (pass) => spawn('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-re', '-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=25', '-t', '8', '-c:v', 'libx264', '-preset', 'ultrafast', '-tune', 'zerolatency', '-f', 'rtsp', '-rtsp_transport', 'tcp', `rtsp://${E.CAMERA}:${pass}@127.0.0.1:8554/${CP}`], { stdio: 'ignore' });
  let c = camPush(sig(CP, E.CAMKEY)); out.cameraSignedOnline = await waitOnline(CP, 8000); c.kill('SIGINT'); await sleep(1500);
  c = camPush(sig(P('match', E.MATCH), E.CAMKEY)); out.cameraWrongPathSigOnline = await waitOnline(CP, 5000); c.kill('SIGINT'); await sleep(1500);
  c = camPush(sig(CP, crypto.randomBytes(32).toString('base64'))); out.cameraWrongKeyOnline = await waitOnline(CP, 5000); c.kill('SIGINT');

  await browser.close();
  out.finishedAt = new Date().toISOString();
  fs.writeFileSync(`${L}/results.json`, JSON.stringify(out, null, 2));
  console.log('DONE');
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
