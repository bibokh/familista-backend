// libuv's thread pool, sized before anything touches it.
//
// Native bcrypt does its work there rather than on the event loop, and the pool
// defaults to four threads shared with file and DNS work. Sign-ins are the only
// genuinely CPU-bound thing this service does, and a burst of them is what
// produced the tail latency the load tests measured — so the pool is sized to
// the machine rather than left at the default. It must be set before the first
// libuv call, which is why it is the first statement in the process.
if (!process.env.UV_THREADPOOL_SIZE) {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const cores = require('os').cpus().length as number;
  process.env.UV_THREADPOOL_SIZE = String(Math.max(4, Math.min(cores * 2, 16)));
}

import './config/zod'; // zod 4 with zod 3's messages, before anything validates
import http from 'http';
import { createApp } from './app';
import { config } from './config';
import { connectDatabase, disconnectDatabase } from './config/database';
import { initDataFabric } from './fabric';
import { logger } from './utils/logger';
// Phase C — realtime + workers
import { mountMatchWebSocket }       from './realtime/match-ws';
import { mountMarketWebSocket }      from './realtime/market-ws';
// Multi-process: shared state, single-owner timers, cross-process fan-out.
// The six background timers no longer start here — `startOwnedWorkers` starts
// them in whichever process holds the lease, which is this one when there is
// only one. See src/infra/background-workers.ts.
import { startOwnedWorkers, stopOwnedWorkers } from './infra/background-workers';
import { startChannelBridge, stopChannelBridge } from './infra/channel-bridge';
import { startClusterPrimary, workerIndex } from './infra/cluster';
import { verifyRedis, redisConfigured, closeRedis } from './infra/redis';
import { startEmergencyStop, stopEmergencyStopSync } from './platform/intelligence/emergency-stop';
import { startPlatformAuditChain, stopPlatformAuditChain } from './platform/governance/platform-audit-chainer';
import { MIN_PG_DUMP_MAJOR, pgToolVersion } from './security/backup/pg-process';
import { startAlgorithmTelemetry, stopAlgorithmTelemetry } from './algorithms/telemetry-store';

// ── Boot ──────────────────────────────────────────────────
// NOTE: The legacy GPS demo WebSocket (/ws/live) and its associated
// mock-data generator (generateSimulatedGpsUpdate / startGpsSimulator)
// have been removed.  Real-time GPS data enters via:
//   • POST /api/v1/sensor-ingest/:deviceId/packet  (device push)
//   • POST /api/v1/device-sessions/:id/packet      (device session ingest)
// Clients subscribe to live match state via /ws/match/:id (Phase C).

async function bootstrap() {
  // ── Step 0: fork, if asked and if it is safe to. ───────────────────────
  // Returns true only in a primary that has forked workers — that process
  // supervises and never serves. Everything below runs in each worker, and in
  // the single process when clustering is off or was refused.
  if (await startClusterPrimary()) return;

  // ── Step 1: build the Express app + HTTP server (sync, cheap). ─────────
  // Everything below this point that's heavy/slow runs AFTER listen() so
  // Render's port-scanner (≈90 s timeout) sees an open socket immediately.
  const app    = createApp();
  const server = http.createServer(app);

  // Mount tenant-aware match WebSocket BEFORE listen so /ws/match/:id is
  // wired up to the same HTTP server the moment we start accepting.
  mountMatchWebSocket(server);
  // And the transfer market's own stream, on the same server and the same
  // upgrade pipeline. Each handler ignores the other's path.
  mountMarketWebSocket(server);

  // ── Step 2: OPEN THE PORT FIRST. ───────────────────────────────────────
  // Bind to 0.0.0.0 explicitly so Render's port scanner can see it.
  // We do NOT await connectDatabase or any worker start before this —
  // earlier ordering blocked listen() behind ~4 awaited Postgres calls,
  // causing "Port scan timeout reached / No open ports detected" on cold
  // boot and leaving the previous deploy as the active build.
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(config.port, '0.0.0.0', () => {
      server.off('error', reject);
      logger.info(`🚀 Familista API listening (warmup running in background)`, {
        port:     config.port,
        host:     '0.0.0.0',
        env:      config.env,
        version:  config.apiVersion,
        api:      `http://localhost:${config.port}/api/${config.apiVersion}`,
      });
      // eslint-disable-next-line no-console
      console.log(`[boot] HTTP server listening on 0.0.0.0:${config.port}`);
      resolve();
    });
  });

  // ── Backup tooling (Cyber Defense, Step 10). The scheduled backup runs in
  // this process, so say at boot whether it can: the pg_dump version, or that
  // there is none. Nothing else from the tool's output is logged.
  void pgToolVersion(process.env.BACKUP_PG_DUMP || 'pg_dump').then((v) => {
    logger.info('[boot] backup tooling', {
      pgDump: v.available ? v.version : 'unavailable',
      meetsMinimum: v.available && (v.major ?? 0) >= MIN_PG_DUMP_MAJOR,
    });
  }).catch(() => undefined);

  // ── Step 3: background warmup — DB, workers, Phase J seed. ─────────────
  // Failures here do NOT take the server down. /api/v1/health still
  // responds, and Render's scanner has already passed. Routes that need
  // DB will return 503 until connectDatabase resolves; Prisma also
  // lazy-connects on first query, so most reads/writes will work even
  // before this block completes.
  (async () => {
    try {
      await connectDatabase();
      // eslint-disable-next-line no-console
      console.log('[boot] database connected');

      // The Data Fabric's transport, installed once the database is reachable.
      // Domain code emits through the fabric's port regardless; this decides
      // where those events are durably stored. Before it runs — and in any
      // process where it fails — events are still built, validated and fanned
      // out in process, so a fabric that is not yet bound degrades to
      // in-memory rather than to an exception on every write.
      try {
        initDataFabric();
        logger.info('[boot] data fabric bound to the event outbox');
      } catch (err) {
        logger.error('[boot] data fabric transport not installed (events are in-process only)', {
          err: (err as Error).message,
        });
      }
    } catch (err) {
      logger.error('[boot] connectDatabase failed (server still serving)', {
        err: (err as Error).message,
      });
    }

    // Shared infrastructure, before anything that depends on it. `verifyRedis`
    // is a PING, so the log line below distinguishes "configured" from
    // "actually answering" — the difference that decides whether the limiter is
    // global, whether replay protection is enforced, and whether a broadcast
    // reaches the other processes.
    if (redisConfigured()) {
      const ok = await verifyRedis();
      if (ok) {
        logger.info('[boot] Redis verified — rate limits, replay protection and realtime fan-out are shared', {
          worker: workerIndex(), pid: process.pid,
        });
      } else {
        logger.error('[boot] REDIS_URL is set but Redis did not answer. Rate limiting falls back to ' +
          'per-process enforcement, and signed device requests are REFUSED until it recovers.', {
          worker: workerIndex(), pid: process.pid,
        });
      }
    }

    // Cross-process websocket fan-out. A no-op without Redis, where in-process
    // delivery already reaches every socket.
    try { startChannelBridge(); } catch (err) {
      logger.error('[boot] startChannelBridge failed (swallowed)', { err: (err as Error).message });
    }

    // FLEAO L1: the agents' emergency stop, read from the database and kept in
    // step in EVERY process, before any worker can claim a job. It never throws:
    // a record that cannot be read leaves this process's agents stopped
    // (fail-closed) until it can be.
    await startEmergencyStop();

    // FLEAO L2: the governance chain's worker, in every process (chaining is serialized on the head's lock, so
    // processes never conflict). Off unless FLEAO_AUDIT_CHAIN=on; when on, its first sweep chains whatever a
    // crash or the previous deploy left unchained.
    startPlatformAuditChain();

    // The six background timers, in ONE process. With Redis that is whichever
    // process wins the lease; without it, this one, because there is no other.
    try { startOwnedWorkers(); } catch (err) {
      logger.error('[boot] startOwnedWorkers failed (swallowed)', { err: (err as Error).message });
    }

    // Algorithms Step 2: this process's algorithm telemetry writer. In EVERY
    // process, not leased — each one writes only the runs it served itself,
    // once a minute and only when something ran. It also fingerprints the
    // algorithm code this process loaded, now, before any request.
    try { startAlgorithmTelemetry(); } catch (err) {
      logger.error('[boot] startAlgorithmTelemetry failed (swallowed)', { err: (err as Error).message });
    }

    // Phase J: region presence + billing tier seed (idempotent, best-effort)
    try {
      const { ensureRegions, registerThisNode } = await import('./distributed/region.service');
      const { ensureDefaultTiers } = await import('./billing/plans.service');
      await ensureRegions();
      // Registering is an idempotent upsert of this node's own row, so every
      // worker may do it. The recurring HEARTBEAT is a timer and belongs to the
      // lease holder — it is in the owned set with the other five.
      await registerThisNode();
      await ensureDefaultTiers();
    } catch (err) {
      logger.warn('[phase-j] region/billing bootstrap failed (swallowed)', { err: (err as Error).message });
    }
    // eslint-disable-next-line no-console
    console.log('[boot] warmup complete');
  })().catch((err) => {
    // Defence in depth — even the outer wrapper rejection must not crash
    // the live server.
    logger.error('[boot] warmup orchestrator threw', { err: (err as Error).message });
  });

  // ── Graceful shutdown
  const shutdown = async (signal: string) => {
    logger.info(`${signal} received — shutting down gracefully`);
    // Stop workers BEFORE the HTTP server so in-flight loops finish cleanly.
    // `stopOwnedWorkers` also hands the lease back, so the next process to boot
    // picks the timers up immediately instead of waiting out its TTL — a deploy
    // should not cost thirty seconds of nobody settling auctions.
    try { await stopOwnedWorkers();  } catch (_) {}
    stopEmergencyStopSync();
    stopPlatformAuditChain();
    try { await stopChannelBridge(); } catch (_) {}
    server.close(async () => {
      // The last minute of algorithm telemetry, written while the database is
      // still connected and after the last request has finished.
      try { await stopAlgorithmTelemetry(); } catch (_) {}
      await disconnectDatabase();
      try { await closeRedis(); } catch (_) {}
      process.exit(0);
    });
    setTimeout(() => process.exit(1), 25_000);
  };

  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT',  () => shutdown('SIGINT'));

  // Winston serialises an Error to {}, so the fields are written out (as bootstrap's failure does below) and mirrored
  // to the console: an exit here restarts the instance, and the cause has to be in the Render log to be found.
  const crashFields = (e: unknown) => {
    const x = (e ?? {}) as { name?: string; message?: string; stack?: string; code?: string | number };
    return { name: x.name, code: x.code, message: x.message ?? String(e), stack: x.stack };
  };
  process.on('uncaughtException', (err) => {
    logger.error('Uncaught exception', crashFields(err));
    // eslint-disable-next-line no-console
    console.error('[uncaught-exception]', err);
    process.exit(1);
  });

  process.on('unhandledRejection', (reason) => {
    logger.error('Unhandled rejection', crashFields(reason));
    // eslint-disable-next-line no-console
    console.error('[unhandled-rejection]', reason);
    process.exit(1);
  });
}

bootstrap().catch((err) => {
  // Winston JSON-serialises Error to {}. Print the real fields explicitly so
  // the cause is visible in Render logs.
  const e = err as { message?: string; stack?: string; name?: string; code?: string | number };
  logger.error('Bootstrap failed', {
    name:    e?.name,
    code:    e?.code,
    message: e?.message,
    stack:   e?.stack,
  });
  // Mirror to console so even if winston is misconfigured the error escapes.
  // eslint-disable-next-line no-console
  console.error('[bootstrap-failed]', err);
  process.exit(1);
});
