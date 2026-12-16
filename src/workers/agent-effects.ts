// The side effects an agent job causes, each checked against the emergency stop
// ─────────────────────────────────────────────────────────────────────────────
// FLEAO L1. The worker runs a job's handler inside an effect scope: who the job
// runs as, the loop it belongs to, when it was queued and whether it may write
// (an action) or only draft (analysis). Every record a handler writes goes
// through guardedAgentWrite(), which runs the write and the stop check in one
// transaction (emergency-stop.ts guardEffect). What the write announces (a
// realtime message, a fabric event) goes out only once that transaction has
// committed (infra/after-commit.ts). Once a write is refused the scope is
// stopped: nothing further is written, and the worker cancels the job.
//
// Outside a job (a person asking through the API) nothing changes: the write
// runs as before.

import { AsyncLocalStorage } from 'async_hooks';
import type { Prisma } from '@prisma/client';
import { prisma } from '../config/database';
import { withAfterCommit } from '../infra/after-commit';
import { guardEffect, StoppedError, type StopEffect, type StopSubject, type StopVerdict } from '../platform/intelligence/emergency-stop';

export interface EffectScope {
  subject: StopSubject;
  effect: StopEffect;
  stopped: StopVerdict | null;
}

const store = new AsyncLocalStorage<EffectScope>();

export function withEffectScope<T>(scope: EffectScope, fn: () => T): T {
  return store.run(scope, fn);
}

/** Write one record an agent produced, if the stop allows it. Null when it does not. */
export async function guardedAgentWrite<T>(write: (db: Prisma.TransactionClient) => Promise<T>): Promise<T | null> {
  const scope = store.getStore();
  if (!scope) return write(prisma);
  if (scope.stopped) return null;
  try {
    return await withAfterCommit(() => guardEffect(scope.subject, scope.effect, write));
  } catch (err) {
    if (err instanceof StoppedError) { scope.stopped = err.verdict; return null; }
    throw err;
  }
}
