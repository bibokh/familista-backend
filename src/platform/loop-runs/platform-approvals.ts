// Platform-scope approvals: requested on the system path, decided by the Owner only
// ─────────────────────────────────────────────────────────────────────────────
// FLEAO L2 (docs/fleao/L2-MIGRATION.md §1). Club approvals stay in
// AIApprovalRequest, untouched. These are the Owner's, in their own table, under
// three locks that each refuse on their own:
//
//   1. the caller's check of the Owner (a route's assertPlatformOwner);
//   2. runAsOwner, entered here, which verifies the Owner from stored rows and
//      names them to PostgreSQL as familista.actor_id;
//   3. the trigger PlatformApprovalRequest_guard, which refuses a decision whose
//      decider is not that actor, not the Owner, the requester, or too late.
//
// Every request, decision, refusal, expiry and execution is a governance audit
// entry, chained in the same transaction. LAB and tests only in L2: nothing
// under src/ calls this module yet (a test pins it).

import { Prisma, type PlatformApprovalKind, type PrismaClient } from '@prisma/client';
import { currentDbContext, runAsOwner, runAsSystem } from '../../security/db-context';
import { inContextTransaction } from '../../security/rls-client';
import { ForbiddenError } from '../../utils/errors';
import { logger } from '../../utils/logger';
import { chainPending, type GovernanceAction } from '../governance/platform-audit-chain';
import { APPROVAL_TTL_MS, approvalRefusal, type ApprovalDecision, type ApprovalRefusalCode } from './approval-rules';

type Tx = Prisma.TransactionClient;

export interface PlatformApprovalInput {
  kind: PlatformApprovalKind;
  agentId: string;
  loopId?: string | null;
  loopRunId?: string | null;
  requesterId: string;
  contextDigest: string;
  dossier: Record<string, unknown>;
  /** At most 24 hours; the database refuses more. */
  ttlMs?: number;
}

export type DecisionResult =
  | { status: 'DECIDED'; id: string; decision: ApprovalDecision }
  | { status: 'REFUSED'; id: string; code: ApprovalRefusalCode | 'NOT_FOUND' };

async function audit(tx: Tx, e: {
  userId: string | null; action: GovernanceAction; resourceId: string; result: 'SUCCESS' | 'REJECTED';
  message: string; metadata?: Record<string, unknown>;
}): Promise<void> {
  await tx.platformAuditLog.create({ data: {
    userId: e.userId, action: e.action, category: 'PLATFORM_ADMIN', resourceType: 'platform-approval',
    resourceId: e.resourceId, result: e.result, message: e.message.slice(0, 500),
    metadata: (e.metadata ?? {}) as Prisma.InputJsonValue,
  } });
  await chainPending(tx);
}

async function dbNow(tx: Tx): Promise<Date> {
  const [{ now }] = await tx.$queryRaw<Array<{ now: Date }>>`SELECT now() AS now`;
  return now;
}

function requireSystem(what: string): void {
  if (currentDbContext()?.mode !== 'system') throw new ForbiddenError(`${what} runs on a named system path only`);
}

/** Raise a request (the executor, on a named system path). Expires on the database's clock. */
export async function requestPlatformApproval(db: PrismaClient, input: PlatformApprovalInput): Promise<{ id: string; expiresAt: Date }> {
  requireSystem('Requesting a platform approval');
  const ttl = Math.min(Math.max(1, Math.floor(input.ttlMs ?? APPROVAL_TTL_MS)), APPROVAL_TTL_MS);
  return inContextTransaction(db, async (tx) => {
    const expiresAt = new Date((await dbNow(tx)).getTime() + ttl);
    const row = await tx.platformApprovalRequest.create({ data: {
      kind: input.kind, agentId: input.agentId, loopId: input.loopId ?? null, loopRunId: input.loopRunId ?? null,
      requesterId: input.requesterId, contextDigest: input.contextDigest,
      dossier: input.dossier as Prisma.InputJsonValue, expiresAt,
    } });
    await audit(tx, { userId: input.requesterId, action: 'platform.approval.requested', resourceId: row.id, result: 'SUCCESS',
      message: `${input.kind} for ${input.agentId}`, metadata: { kind: input.kind, agentId: input.agentId, loopRunId: input.loopRunId ?? null } });
    return { id: row.id, expiresAt: row.expiresAt };
  });
}

/**
 * The Owner decides. A refusal (self-approval, an expired request, another
 * context) is recorded and returned; an actor who is not the Owner is recorded
 * and refused with ForbiddenError, before anything is read.
 */
export async function decidePlatformApproval(
  db: PrismaClient,
  actor: { userId: string } | null | undefined,
  input: { id: string; decision: ApprovalDecision; reason?: string | null; contextNow: string },
): Promise<DecisionResult> {
  try {
    return await runAsOwner('platform-approval-decide', actor, () => inContextTransaction(db, async (tx) => {
      const deciderId = String(actor?.userId);
      const row = await tx.platformApprovalRequest.findUnique({ where: { id: input.id } });
      if (!row) return { status: 'REFUSED', id: input.id, code: 'NOT_FOUND' } as const;
      const now = await dbNow(tx);
      const code = approvalRefusal({
        decision: input.decision, status: row.status, deciderId, requesterId: row.requesterId, deciderIsApprover: true,
        now: now.getTime(), expiresAt: row.expiresAt.getTime(), contextThen: row.contextDigest, contextNow: input.contextNow,
      });
      if (code === 'APPROVAL_EXPIRED') {
        await tx.platformApprovalRequest.updateMany({ where: { id: row.id, status: 'PENDING' }, data: { status: 'EXPIRED' } });
        await audit(tx, { userId: deciderId, action: 'platform.approval.expired', resourceId: row.id, result: 'REJECTED', message: code });
        return { status: 'REFUSED', id: row.id, code } as const;
      }
      if (code) {
        await audit(tx, { userId: deciderId, action: 'platform.approval.refused', resourceId: row.id, result: 'REJECTED', message: code,
          metadata: { decision: String(input.decision).slice(0, 16) } });
        return { status: 'REFUSED', id: row.id, code } as const;
      }
      const done = await tx.platformApprovalRequest.updateMany({
        where: { id: row.id, status: 'PENDING' },
        data: { status: input.decision, decidedBy: deciderId, decidedAt: now,
          rejectedReason: input.decision === 'REJECTED' ? (input.reason ?? 'rejected').slice(0, 500) : null },
      });
      if (done.count !== 1) return { status: 'REFUSED', id: row.id, code: 'NOT_PENDING' } as const;
      await audit(tx, { userId: deciderId, action: 'platform.approval.decided', resourceId: row.id, result: 'SUCCESS',
        message: input.decision, metadata: { decision: input.decision } });
      return { status: 'DECIDED', id: row.id, decision: input.decision } as const;
    }));
  } catch (err) {
    if (err instanceof ForbiddenError) {
      await runAsSystem('platform-approval-refusal', () => inContextTransaction(db, (tx) => audit(tx, {
        userId: actor?.userId ?? null, action: 'platform.approval.refused', resourceId: input.id, result: 'REJECTED', message: 'NOT_OWNER',
      }))).catch((e) => logger.error('[platform-approval] a refused decision could not be recorded', { err: (e as Error).message }));
    }
    throw err;
  }
}

/** Move every request whose expiry has passed to EXPIRED, or only the one named (a named system path). Returns their ids. */
export async function expirePlatformApprovals(db: PrismaClient, only?: string): Promise<string[]> {
  requireSystem('Expiring platform approvals');
  return inContextTransaction(db, async (tx) => {
    const now = await dbNow(tx);
    const due = await tx.platformApprovalRequest.findMany({ where: { status: 'PENDING', expiresAt: { lte: now }, ...(only ? { id: only } : {}) }, select: { id: true }, orderBy: { expiresAt: 'asc' } });
    const ids: string[] = [];
    for (const { id } of due) {
      const done = await tx.platformApprovalRequest.updateMany({ where: { id, status: 'PENDING' }, data: { status: 'EXPIRED' } });
      if (done.count === 1) {
        ids.push(id);
        await audit(tx, { userId: null, action: 'platform.approval.expired', resourceId: id, result: 'SUCCESS', message: 'APPROVAL_EXPIRED' });
      }
    }
    return ids;
  });
}

/** Record that an approved request was applied (the executor, on a named system path, before it expires). */
export async function markPlatformApprovalExecuted(db: PrismaClient, id: string): Promise<boolean> {
  requireSystem('Executing a platform approval');
  return inContextTransaction(db, async (tx) => {
    const done = await tx.platformApprovalRequest.updateMany({ where: { id, status: 'APPROVED' }, data: { status: 'EXECUTED' } });
    if (done.count === 1) await audit(tx, { userId: null, action: 'platform.approval.executed', resourceId: id, result: 'SUCCESS', message: 'EXECUTED' });
    return done.count === 1;
  });
}
