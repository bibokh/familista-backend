// The governance chain's worker: post-commit chaining with durable recovery
// ─────────────────────────────────────────────────────────────────────────────
// FLEAO L2. The emergency stop commits its state and its audit entry in one
// transaction and never waits on the chain (ARCHITECTURE §4.6, the post-commit
// exception the Owner approved on 19 December 2026). This worker chains that
// entry afterwards:
//
//   never in the way   kick() returns at once and never throws; the stop has
//                      already committed when it is called.
//   durable            an unchained entry is simply a row with no position. A
//                      sweep at start and on every interval finds whatever a
//                      crash, a restart or a deployment left behind.
//   idempotent         chainPending touches only unchained rows, under the
//                      head's lock, and the database refuses a second position.
//   ordered            oldest first, by (createdAt, id), whoever chains.
//   bounded            a failing sweep retries maxAttempts times with
//                      exponential backoff, then stops until the next interval.
//   escalated          a sweep that exhausts its retries, or an entry pending
//                      longer than escalateAfterMs, is logged as an error and
//                      raised as a CRITICAL security event, once per episode.
//
// Off unless FLEAO_AUDIT_CHAIN=on: L2 is LAB-only, and enabling the chain in
// production is the Owner's separate decision.

import type { PrismaClient } from '@prisma/client';
import { prisma as appPrisma } from '../../config/database';
import { runAsSystem } from '../../security/db-context';
import { inContextTransaction } from '../../security/rls-client';
import { logSecurityEvent } from '../../security/security-event.service';
import { logger } from '../../utils/logger';
import { CHAIN_BATCH, chainPending, pendingGovernanceEntries } from './platform-audit-chain';

export type ChainerState = 'DISABLED' | 'IDLE' | 'CHAINING' | 'RETRYING' | 'FAILING';

export interface ChainerStatus {
  enabled: boolean;
  state: ChainerState;
  /** Unchained governance entries at the last look, or null before the first. */
  pending: number | null;
  oldestPendingAgeMs: number | null;
  chainedTotal: number;
  consecutiveFailures: number;
  lastError: string | null;
  lastSweepAt: string | null;
  escalated: boolean;
}

export interface Escalation {
  reason: 'RETRIES_EXHAUSTED' | 'PENDING_TOO_LONG';
  pending: number | null;
  oldestPendingAgeMs: number | null;
  lastError: string | null;
}

export interface ChainerOptions {
  db?: PrismaClient;
  enabled?: boolean;
  intervalMs?: number;
  batch?: number;
  maxAttempts?: number;
  backoffMs?: number;
  escalateAfterMs?: number;
  /** How long a sweep waits for the chain head's lock before it counts as a failed attempt. */
  lockTimeoutMs?: number;
  escalate?: (e: Escalation) => void;
}

export function chainerEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return (env.FLEAO_AUDIT_CHAIN ?? '').trim().toLowerCase() === 'on';
}

const sleep = (ms: number) => new Promise<void>((resolve) => { const t = setTimeout(resolve, ms); t.unref?.(); });
const message = (err: unknown) => (err instanceof Error ? err.message : String(err)).slice(0, 300);

function defaultEscalate(e: Escalation): void {
  logger.error('[audit-chain] escalated: governance entries are not being chained', { ...e });
  logSecurityEvent({ kind: 'CUSTOM', severity: 'CRITICAL', payload: { code: 'PLATFORM_AUDIT_CHAIN_STALLED', ...e } });
}

export class PlatformAuditChainer {
  private readonly db: PrismaClient;
  private readonly opts: Required<Omit<ChainerOptions, 'db'>>;
  private timer: NodeJS.Timeout | null = null;
  private running: Promise<void> | null = null;
  private again = false;
  private s: ChainerStatus;

  constructor(options: ChainerOptions = {}) {
    this.db = options.db ?? appPrisma;
    this.opts = {
      enabled: options.enabled ?? chainerEnabled(),
      intervalMs: options.intervalMs ?? 60_000,
      batch: options.batch ?? CHAIN_BATCH,
      maxAttempts: options.maxAttempts ?? 5,
      backoffMs: options.backoffMs ?? 250,
      escalateAfterMs: options.escalateAfterMs ?? 15 * 60_000,
      lockTimeoutMs: options.lockTimeoutMs ?? 5_000,
      escalate: options.escalate ?? defaultEscalate,
    };
    this.s = {
      enabled: this.opts.enabled, state: this.opts.enabled ? 'IDLE' : 'DISABLED', pending: null, oldestPendingAgeMs: null,
      chainedTotal: 0, consecutiveFailures: 0, lastError: null, lastSweepAt: null, escalated: false,
    };
  }

  /** Sweep now (recovery after a crash, restart or deployment), then on every interval. */
  start(): void {
    if (!this.opts.enabled || this.timer) return;
    this.timer = setInterval(() => this.kick(), this.opts.intervalMs);
    this.timer.unref?.();
    this.kick();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** Ask for a sweep soon. Returns at once, never throws, and coalesces: a kick during a sweep runs one more after it. */
  kick(): void {
    if (!this.opts.enabled) return;
    if (this.running) { this.again = true; return; }
    this.running = this.sweep()
      .catch((err) => { logger.error('[audit-chain] sweep failed unexpectedly', { err: message(err) }); })
      .finally(() => {
        this.running = null;
        // A kick that came during the sweep runs one more, unless the sweep just exhausted its retries: then the
        // next interval is the next attempt, so a failing chain is retried on a bounded schedule, never in a loop.
        const again = this.again && this.s.state !== 'FAILING';
        this.again = false;
        if (again) this.kick();
      });
  }

  /** Wait until no sweep is running (tests, shutdown). */
  async drain(): Promise<void> {
    while (this.running) await this.running;
  }

  status(): ChainerStatus {
    return { ...this.s };
  }

  /** One sweep: chain every pending entry, in batches, retrying a failure up to maxAttempts times. */
  async sweep(): Promise<void> {
    if (!this.opts.enabled) return;
    for (let attempt = 1; ; attempt += 1) {
      this.s.state = attempt === 1 ? 'CHAINING' : 'RETRYING';
      try {
        let n: number;
        do {
          n = await runAsSystem('platform-audit-chain', () => inContextTransaction(this.db, async (tx) => {
            // SET LOCAL, bound: a head held elsewhere is a failed attempt, never a pool connection held indefinitely.
            await tx.$executeRaw`SELECT set_config('lock_timeout', ${`${this.opts.lockTimeoutMs}ms`}, true)`;
            return chainPending(tx, this.opts.batch);
          }, { maxWait: 10_000, timeout: 30_000 }));
          this.s.chainedTotal += n;
        } while (n >= this.opts.batch);
        this.s.consecutiveFailures = 0;
        this.s.lastError = null;
        this.s.state = 'IDLE';
        break;
      } catch (err) {
        this.s.consecutiveFailures += 1;
        this.s.lastError = message(err);
        if (attempt >= this.opts.maxAttempts) {
          this.s.state = 'FAILING';
          logger.warn('[audit-chain] sweep gave up after bounded retries; the next interval tries again', { attempts: attempt, err: this.s.lastError });
          break;
        }
        await sleep(this.opts.backoffMs * 2 ** (attempt - 1));
      }
    }
    this.s.lastSweepAt = new Date().toISOString();
    await this.look();
  }

  /** Read what is still pending and escalate, or clear an escalation, accordingly. */
  private async look(): Promise<void> {
    try {
      const p = await pendingGovernanceEntries(this.db);
      this.s.pending = p.pending;
      this.s.oldestPendingAgeMs = p.oldestPendingAgeMs;
    } catch (err) {
      this.s.pending = null;
      this.s.oldestPendingAgeMs = null;
      this.s.lastError = this.s.lastError ?? message(err);
    }
    const stalled = this.s.state === 'FAILING'
      || (this.s.oldestPendingAgeMs !== null && this.s.oldestPendingAgeMs > this.opts.escalateAfterMs);
    if (stalled && !this.s.escalated) {
      this.s.escalated = true;
      try {
        this.opts.escalate({
          reason: this.s.state === 'FAILING' ? 'RETRIES_EXHAUSTED' : 'PENDING_TOO_LONG',
          pending: this.s.pending, oldestPendingAgeMs: this.s.oldestPendingAgeMs, lastError: this.s.lastError,
        });
      } catch (err) {
        logger.error('[audit-chain] escalation failed', { err: message(err) });
      }
    } else if (!stalled && this.s.escalated && this.s.pending === 0) {
      this.s.escalated = false;
      logger.info('[audit-chain] recovered: every governance entry is chained');
    }
  }
}

let instance: PlatformAuditChainer | null = null;
const chainer = () => (instance ??= new PlatformAuditChainer());

/**
 * Start the worker in this process (server boot). Off unless FLEAO_AUDIT_CHAIN=on. Options apply only when this
 * call creates the process's worker (the test harness tunes its timings; the server passes none).
 */
export function startPlatformAuditChain(options?: ChainerOptions): void {
  if (!instance && options) instance = new PlatformAuditChainer(options);
  chainer().start();
}

export function stopPlatformAuditChain(): void {
  instance?.stop();
}

/** After a governance entry has committed: chain it soon. Never awaits, never throws. */
export function kickPlatformAuditChain(): void {
  try { chainer().kick(); } catch (err) { logger.error('[audit-chain] kick failed', { err: message(err) }); }
}

export function platformAuditChainStatus(): ChainerStatus {
  return chainer().status();
}
