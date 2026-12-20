// One set of decision rules for a loop's approvals, whatever their scope
// ─────────────────────────────────────────────────────────────────────────────
// FLEAO L2 (docs/fleao/L2-MIGRATION.md §1, Option B). A platform approval lives
// in its own table, but it is decided by the same rules as the LAB executor's:
// never by its requester, only by an approver of its scope, never after it
// expires, and never under a security context other than the one it was asked
// in. Pure: no clock, no I/O. tests/fleao-l2-db.unit.test.ts pins these values
// to lab/orchestrator/loop-execution.ts.

/** A pending approval lapses after 24 hours, and is never approved by default. */
export const APPROVAL_TTL_MS = 86_400_000;

export type ApprovalDecision = 'APPROVED' | 'REJECTED';

export type ApprovalRefusalCode =
  | 'DECISION_INVALID' | 'NOT_PENDING' | 'SELF_APPROVAL' | 'NOT_APPROVER' | 'APPROVAL_EXPIRED' | 'APPROVAL_CONTEXT_CHANGED';

export interface ApprovalCase {
  decision: unknown;
  status: string;
  deciderId: string;
  requesterId: string;
  deciderIsApprover: boolean;
  /** Milliseconds since the epoch, from the database's clock. */
  now: number;
  expiresAt: number;
  contextThen: string;
  contextNow: string;
}

/** Why a decision is refused, or null. Who may decide is checked before what changed while it waited. */
export function approvalRefusal(c: ApprovalCase): ApprovalRefusalCode | null {
  if (c.decision !== 'APPROVED' && c.decision !== 'REJECTED') return 'DECISION_INVALID';
  if (c.status !== 'PENDING') return 'NOT_PENDING';
  if (c.deciderId === c.requesterId) return 'SELF_APPROVAL';
  if (!c.deciderIsApprover) return 'NOT_APPROVER';
  if (c.now >= c.expiresAt) return 'APPROVAL_EXPIRED';
  if (c.contextNow !== c.contextThen) return 'APPROVAL_CONTEXT_CHANGED';
  return null;
}
