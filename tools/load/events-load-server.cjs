'use strict';
// Events Center load test — the application under test
// ─────────────────────────────────────────────────────────────────────────────
// The built application (dist/app), in a process of its own, so its memory, CPU and event loop are measured apart
// from the load generator that drives it. Started by tools/load/events-load.cjs with the environment it needs; it
// answers that process's questions over IPC and serves nothing but the application.
const path = require('path');
const { monitorEventLoopDelay } = require('perf_hooks');

const ROOT = path.resolve(__dirname, '..', '..');
const port = Number(process.env.LOAD_PORT);
const mod = require(path.join(ROOT, 'dist/app'));
const app = (mod.createApp || mod.default)();

const lag = monitorEventLoopDelay({ resolution: 10 });
lag.enable();
let cpu = process.cpuUsage();
const ms = (ns) => Math.round(ns / 1e4) / 100;

const server = app.listen(port, '127.0.0.1', () => process.send({ type: 'ready' }));
server.keepAliveTimeout = 65_000;

process.on('message', (m) => {
  const u = () => process.memoryUsage();
  if (m.type === 'sample') {
    const x = u();
    process.send({ type: 'sample', id: m.id, rss: x.rss, heapUsed: x.heapUsed, heapTotal: x.heapTotal, external: x.external });
  } else if (m.type === 'mark') {
    // CPU and event-loop delay since the previous mark, then both start again.
    const c = process.cpuUsage(cpu);
    process.send({ type: 'mark', id: m.id, cpuUserMs: Math.round(c.user / 1000), cpuSystemMs: Math.round(c.system / 1000),
      lagP50: ms(lag.percentile(50)), lagP99: ms(lag.percentile(99)), lagMax: ms(lag.max) });
    cpu = process.cpuUsage();
    lag.reset();
  } else if (m.type === 'gc') {
    if (global.gc) { global.gc(); global.gc(); }
    const x = u();
    process.send({ type: 'gc', id: m.id, rss: x.rss, heapUsed: x.heapUsed, exposed: !!global.gc });
  } else if (m.type === 'stop') {
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 3000).unref();
  }
});
