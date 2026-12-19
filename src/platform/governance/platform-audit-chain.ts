// The agent-governance audit chain — one rule for whoever writes or checks it
// ─────────────────────────────────────────────────────────────────────────────
// FLEAO L2 (docs/fleao/L2-MIGRATION.md §2). The PlatformAuditLog entries that
// govern agents (the emergency stop's, platform approvals', loop runs') are
// chained to each other with the LAB trace's own rule: chainHash and
// verifyChainFrom from ../agents/trace-chain, the same canonical form and the
// same 1-based positions, so one verifier checks both.
//
// An entry is written unchained, as every PlatformAuditLog row always has been,
// and is chained afterwards by chainPending, under the chain head's row lock:
// in the writer's own transaction (approvals, runs), or after the commit by the
// chainer (platform-audit-chainer.ts) for the emergency stop, which must never
// wait on the chain. The database trigger PlatformAuditLog_chain_guard refuses
// any position but the head's next and any previous hash but the head's last,
// and refuses every edit or deletion of a chained entry.
//
// What this proves: an edit, deletion or reorder of a chained entry is detected.
// What it does not: a holder of the table owner's credentials can rewrite the
// whole chain consistently. External anchoring of the head is L1.1's.

import type { Prisma } from '@prisma/client';
import { canonical } from '../agents/registry';
import { chainHash, digestOf, sha256, verifyChainFrom, type ChainedEvent } from '../agents/trace-chain';

export const PLATFORM_AUDIT_CONTRACT = 'familista.platform-audit/v1' as const;
/** The chain's first previous hash; the migration's head guard computes the same value. */
export const PLATFORM_AUDIT_GENESIS = sha256(PLATFORM_AUDIT_CONTRACT);

/**
 * The entries in the chain, by action. The emergency stop's three are
 * src/platform/intelligence/emergency-stop.ts STOP_ENGAGED, STOP_RELEASED and
 * STOP_REFUSED (a unit test pins them); the rest are written by
 * src/platform/loops/platform-approvals.ts and run-store.ts.
 */
export const GOVERNANCE_ACTIONS = [
  'agents.stop.engaged', 'agents.stop.released', 'agents.stop.refused',
  'platform.approval.requested', 'platform.approval.decided', 'platform.approval.refused',
  'platform.approval.expired', 'platform.approval.executed',
  'loop.run.started', 'loop.run.ended',
] as const;
export type GovernanceAction = typeof GOVERNANCE_ACTIONS[number];

/** How many entries one transaction chains at most; the head's lock is held for that long. */
export const CHAIN_BATCH = 25;

type Tx = Prisma.TransactionClient;

export interface AuditEntry {
  id: string;
  adminId: string | null;
  userId: string | null;
  clubId: string | null;
  creatorId: string | null;
  action: string;
  category: string;
  resourceType: string | null;
  resourceId: string | null;
  metadata: unknown;
  ipAddress: string | null;
  userAgent: string | null;
  result: string;
  message: string | null;
  createdAt: Date;
  chainPosition: bigint | null;
  previousHash: string | null;
  currentHash: string | null;
  subjectDigest: string | null;
}

/** The references as they were when chained; the hash covers this, never the live columns, so SET NULL keeps it valid. */
export const subjectDigestOf = (e: Pick<AuditEntry, 'clubId' | 'adminId'>): string =>
  digestOf({ adminId: e.adminId ?? null, clubId: e.clubId ?? null });

/** An entry as a link of the chain: everything it says, in canonical form, after the previous link's hash. */
export function linkOf(e: AuditEntry, position: number, prev: string, subject: string): Omit<ChainedEvent, 'hash'> {
  return {
    seq: position,
    type: e.action,
    taskId: e.resourceId ?? null,
    agentId: e.userId ?? null,
    code: e.result,
    detail: canonical({
      id: e.id, category: e.category, resourceType: e.resourceType ?? null, creatorId: e.creatorId ?? null,
      metadata: e.metadata ?? null, ipAddress: e.ipAddress ?? null, userAgent: e.userAgent ?? null,
      message: e.message ?? null, createdAt: e.createdAt.toISOString(), subject,
    }),
    prev,
  };
}

/**
 * Chain the pending governance entries, oldest first (createdAt, then id), at
 * most `limit` of them. Call it inside a transaction on the system path. The
 * head's row lock is taken first, so every chainer in every process is
 * serialized on it and the order is the same whoever chains. Only entries still
 * unchained are touched, and each UPDATE re-checks that, so running it twice, or
 * in two processes, chains nothing twice. Returns how many were chained.
 */
export async function chainPending(tx: Tx, limit: number = CHAIN_BATCH): Promise<number> {
  const heads = await tx.$queryRaw<Array<{ nextPosition: bigint; lastHash: string }>>`
    SELECT "nextPosition", "lastHash" FROM "PlatformChainHead" WHERE "id" = 'platform' FOR UPDATE`;
  let position = heads[0] ? Number(heads[0].nextPosition) : 1;
  let prev = heads[0]?.lastHash ?? PLATFORM_AUDIT_GENESIS;
  const pending = await tx.platformAuditLog.findMany({
    where: { chainPosition: null, action: { in: [...GOVERNANCE_ACTIONS] } },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    take: Math.max(1, Math.min(limit, 500)),
  });
  for (const e of pending) {
    const subject = subjectDigestOf(e);
    const hash = chainHash(linkOf(e as AuditEntry, position, prev, subject));
    const done = await tx.platformAuditLog.updateMany({
      where: { id: e.id, chainPosition: null },
      data: { chainPosition: BigInt(position), previousHash: prev, currentHash: hash, subjectDigest: subject },
    });
    // Only possible when the head did not exist yet and another process created it first: retry from the new head.
    if (done.count !== 1) throw new Error('platform audit chain: an entry was chained concurrently; retry from the head');
    position += 1;
    prev = hash;
  }
  return pending.length;
}

export interface ChainVerification {
  ok: boolean;
  /** The first position that does not verify, or null. */
  brokenAt: number | null;
  /** Chained entries read. */
  entries: number;
  /** Whether the head names the last entry: false when the newest entries were removed, or the head was moved. */
  headMatches: boolean;
  /** Positions whose club or admin reference was nulled since chaining (a deleted club or admin): accepted. */
  nulledReferences: number[];
}

/**
 * Verify the whole chain from the genesis: positions 1 … n with no gap, each
 * link's previous hash the one before, each hash recomputed from the entry, and
 * the head pointing at the last entry. A reference whose live value differs from
 * the digest is accepted only when it has become null (a referential SET NULL).
 * Read on the system path (the head is behind row-level security).
 */
export async function verifyPlatformChain(tx: Tx): Promise<ChainVerification> {
  const rows = (await tx.platformAuditLog.findMany({
    where: { chainPosition: { not: null } },
    orderBy: { chainPosition: 'asc' },
  })) as AuditEntry[];
  const heads = await tx.$queryRaw<Array<{ nextPosition: bigint; lastHash: string }>>`
    SELECT "nextPosition", "lastHash" FROM "PlatformChainHead" WHERE "id" = 'platform'`;
  const nulledReferences: number[] = [];
  let brokenAt: number | null = null;
  const links: ChainedEvent[] = rows.map((r, i) => {
    const position = Number(r.chainPosition);
    const subject = r.subjectDigest ?? '';
    if (brokenAt === null && subject !== subjectDigestOf(r)) {
      if (r.clubId === null || r.adminId === null) nulledReferences.push(position);
      else brokenAt = i + 1;
    }
    return { ...linkOf(r, position, r.previousHash ?? '', subject), hash: r.currentHash ?? '' };
  });
  const chain = verifyChainFrom(links, PLATFORM_AUDIT_GENESIS);
  const first = [chain.brokenAt, brokenAt].filter((x): x is number => x !== null);
  const head = heads[0];
  const headMatches = head
    ? Number(head.nextPosition) === rows.length + 1 && head.lastHash === (rows.length ? rows[rows.length - 1].currentHash : PLATFORM_AUDIT_GENESIS)
    : rows.length === 0;
  const at = first.length ? Math.min(...first) : null;
  return { ok: at === null && headMatches, brokenAt: at, entries: rows.length, headMatches, nulledReferences };
}

/** The pending governance entries: how many, and how long the oldest has waited. PlatformAuditLog has no row-level security. */
export async function pendingGovernanceEntries(db: Pick<Tx, 'platformAuditLog'>, now: Date = new Date()): Promise<{ pending: number; oldestPendingAgeMs: number | null }> {
  const where = { chainPosition: null, action: { in: [...GOVERNANCE_ACTIONS] } };
  const [pending, oldest] = await Promise.all([
    db.platformAuditLog.count({ where }),
    db.platformAuditLog.findFirst({ where, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], select: { createdAt: true } }),
  ]);
  return { pending, oldestPendingAgeMs: oldest ? Math.max(0, now.getTime() - oldest.createdAt.getTime()) : null };
}
