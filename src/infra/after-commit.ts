// What a write announces, once the write is durable
// ─────────────────────────────────────────────────────────────────────────────
// A service that writes a row and then announces it (a realtime message, a
// fabric event) can be called inside a caller's transaction: the emergency
// stop's guard (FLEAO L1) writes an agent's record in the same transaction as
// its stop check. An announcement made inside that transaction would go out
// before the row is committed, and could describe a row that a rollback never
// let exist.
//
// afterCommit() holds the announcement until the caller's transaction has
// committed, and drops it if that transaction does not commit. Outside such a
// transaction it runs at once, exactly as before.

import { AsyncLocalStorage } from 'async_hooks';
import { logger } from '../utils/logger';

type Announcement = () => void;

const held = new AsyncLocalStorage<Announcement[]>();

/** Announce now, or, inside withAfterCommit(), once its transaction has committed. */
export function afterCommit(announce: Announcement): void {
  const queue = held.getStore();
  if (queue) queue.push(announce);
  else announce();
}

/**
 * Run a transaction whose writes may announce themselves. The announcements go
 * out in order once it has resolved (committed), and never if it throws (rolled back).
 */
export async function withAfterCommit<T>(transaction: () => Promise<T>): Promise<T> {
  const queue: Announcement[] = [];
  const result = await held.run(queue, transaction);
  for (const announce of queue) {
    try {
      announce();
    } catch (err) {
      // The row is committed; a failed announcement is logged, as the services log their own.
      logger.warn('[after-commit] an announcement failed after its write committed', { err: (err as Error).message });
    }
  }
  return result;
}
