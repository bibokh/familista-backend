// People & Access — access policies.
//
// Two kinds of rule, kept apart on purpose:
//
//   · IMMUTABLE rules are the platform's invariants. They live in code, are
//     enforced by the services named beside them, and no request can change
//     them. They are listed here so the Owner can read what holds, not so
//     anybody can edit it.
//   · CONFIGURABLE policies are a short list of bounded numbers, each read by
//     the one place that enforces it. A change writes the next version of the
//     policy (AccessPolicyVersion is append-only), is validated against the
//     bounds below, and is audited. A policy with no stored version runs on its
//     default, which is exactly what the code enforced before the policy existed.
//
// A policy that nothing enforces does not belong in CONFIGURABLE: a control that
// changes nothing is a fake control.

import { prisma } from '../../config/database';
import { BadRequestError, ConflictError, NotFoundError } from '../../utils/errors';

export interface PolicyDefinition {
  key: string;
  title: string;
  description: string;
  unit: 'days' | 'minutes' | 'sessions';
  defaultValue: number;
  min: number;
  max: number;
  /** The code that reads this value, so the claim "it is enforced" can be checked. */
  enforcedBy: string;
  /** What 0 means, where 0 is allowed and is not a plain number. */
  zeroMeans?: string;
}

export const CONFIGURABLE_POLICIES: ReadonlyArray<PolicyDefinition> = Object.freeze([
  {
    key: 'invitation.ttlDays',
    title: 'Invitation lifetime',
    description: 'How long a club invitation can be accepted after it is written or resent.',
    unit: 'days', defaultValue: 7, min: 1, max: 30,
    enforcedBy: 'src/identity/invitation.service.ts',
  },
  {
    key: 'recovery.resetLinkMinutes',
    title: 'Password reset link lifetime',
    description: 'How long a password reset link works after it is sent.',
    unit: 'minutes', defaultValue: 60, min: 15, max: 1440,
    enforcedBy: 'src/services/password-reset.service.ts',
  },
  {
    key: 'session.maxPerAccount',
    title: 'Sessions per account',
    description: 'The most signed-in sessions one account keeps. Signing in beyond it ends the oldest.',
    unit: 'sessions', defaultValue: 0, min: 0, max: 50,
    zeroMeans: 'No limit',
    enforcedBy: 'src/services/auth.service.ts',
  },
]);

export interface ImmutableRule { id: string; domain: string; rule: string; enforcedBy: string }

/** The invariants. Read-only by construction: there is no write path for them. */
export const IMMUTABLE_RULES: ReadonlyArray<ImmutableRule> = Object.freeze([
  { id: 'owner-authority', domain: 'Delegation', rule: 'Owner authority is the platform account role or an active Platform Owner assignment. A scoped platform role never reaches SYSTEM.', enforcedBy: 'src/platform/access-levels.ts' },
  { id: 'owner-rows', domain: 'Delegation', rule: 'A Platform Owner assignment cannot be created, changed, suspended or removed from this center, and nobody changes their own account or platform role here.', enforcedBy: 'src/platform/people-access/platform-admins.ts' },
  { id: 'presidency', domain: 'Delegation', rule: 'Only the Platform Owner appoints, replaces or demotes a club president.', enforcedBy: 'src/services/membership.service.ts' },
  { id: 'last-president', domain: 'Delegation', rule: 'A club always keeps at least one active president. A replacement appoints the successor before the predecessor steps down.', enforcedBy: 'src/services/membership.service.ts' },
  { id: 'hierarchy', domain: 'Delegation', rule: 'A club member manages only roles strictly below their own. Equals cannot suspend, remove or re-role each other.', enforcedBy: 'src/services/membership.service.ts' },
  { id: 'invitation-recheck', domain: 'Invitations', rule: 'An invitation is checked again against its writer’s authority when it is accepted, and only by the invited address.', enforcedBy: 'src/identity/invitation.service.ts' },
  { id: 'session-end', domain: 'Sessions', rule: 'Suspending an account or ending all its sessions takes effect on its next request, not when a token expires.', enforcedBy: 'src/middleware/auth.middleware.ts' },
  { id: 'secrets', domain: 'Authentication', rule: 'Passwords, refresh tokens and reset links are stored only as hashes and are never returned or audited.', enforcedBy: 'src/services/auth.service.ts' },
  { id: 'tenant-isolation', domain: 'Tenant isolation', rule: 'Club records are reached only through a membership of that club, and PostgreSQL row-level security holds the same line underneath.', enforcedBy: 'src/security/db-context.ts' },
  { id: 'medical', domain: 'Sensitive data', rule: 'Medical records never appear in this center, its audit views or its responses.', enforcedBy: 'src/platform/people-access/audit.ts' },
  { id: 'ai-restricted', domain: 'AI agents', rule: 'Restricted data (medical details, health-risk scores, minors’ personal data) reaches an AI provider only where the club has turned that on; the AI Gateway refuses it otherwise.', enforcedBy: 'src/platform/intelligence/club-ai-policy.ts' },
  { id: 'ai-kill-switch', domain: 'AI agents', rule: 'One kill switch stops every AI agent action on the platform at once.', enforcedBy: 'src/platform/intelligence/agents.ts' },
]);

const CACHE_MS = 30_000;
const cache = new Map<string, { at: number; value: number }>();

function definitionOf(key: string): PolicyDefinition {
  const d = CONFIGURABLE_POLICIES.find((p) => p.key === key);
  if (!d) throw new NotFoundError('Policy');
  return d;
}

/**
 * The value the platform enforces now. Read by the enforcing code; never
 * throws — a database that cannot answer falls back to the default, which is
 * what the code did before the policy existed.
 */
export async function policyValue(key: string): Promise<number> {
  const def = definitionOf(key);
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.value;
  let value = def.defaultValue;
  try {
    const row = await prisma.accessPolicyVersion.findFirst({ where: { key }, orderBy: { version: 'desc' }, select: { value: true } });
    if (row && typeof row.value === 'number' && Number.isInteger(row.value) && row.value >= def.min && row.value <= def.max) value = row.value;
  } catch { /* table not migrated yet: the default holds */ }
  cache.set(key, { at: Date.now(), value });
  return value;
}

export function forgetPolicies(): void { cache.clear(); }

export interface PolicyView extends PolicyDefinition {
  value: number;
  version: number;
  changedAt: Date | null;
  changedBy: string | null;
  history: Array<{ version: number; value: unknown; reason: string; changedBy: string | null; createdAt: Date }>;
}

export async function listPolicies(): Promise<PolicyView[]> {
  const rows = await prisma.accessPolicyVersion.findMany({
    where: { key: { in: CONFIGURABLE_POLICIES.map((p) => p.key) } },
    orderBy: [{ key: 'asc' }, { version: 'desc' }],
    take: 500,
    select: { key: true, version: true, value: true, reason: true, changedBy: true, createdAt: true },
  });
  return CONFIGURABLE_POLICIES.map((def) => {
    const history = rows.filter((r) => r.key === def.key).slice(0, 20);
    const latest = history[0];
    return {
      ...def,
      value: latest && typeof latest.value === 'number' ? latest.value : def.defaultValue,
      version: latest?.version ?? 0,
      changedAt: latest?.createdAt ?? null,
      changedBy: latest?.changedBy ?? null,
      history: history.map((h) => ({ version: h.version, value: h.value, reason: h.reason, changedBy: h.changedBy, createdAt: h.createdAt })),
    };
  });
}

/**
 * Write the next version of a policy. `expectedVersion` is the version the
 * caller saw: a change made by somebody else in between is refused rather
 * than silently overwritten.
 */
export async function writePolicy(
  key: string, rawValue: unknown, reason: unknown, expectedVersion: unknown, changedBy: string,
): Promise<{ before: number; after: number; version: number }> {
  const def = definitionOf(key);
  const value = typeof rawValue === 'number' ? rawValue : Number.NaN;
  if (!Number.isInteger(value) || value < def.min || value > def.max) {
    throw new BadRequestError(`${def.title} must be a whole number from ${def.min} to ${def.max}`);
  }
  const why = typeof reason === 'string' ? reason.trim() : '';
  if (why.length < 5 || why.length > 500) throw new BadRequestError('Give a reason for the change (5 to 500 characters)');
  const latest = await prisma.accessPolicyVersion.findFirst({ where: { key }, orderBy: { version: 'desc' }, select: { version: true, value: true } });
  const current = latest?.version ?? 0;
  if (expectedVersion !== current) throw new ConflictError('This policy was changed since you opened it. Reload and try again.');
  const before = latest && typeof latest.value === 'number' ? latest.value : def.defaultValue;
  if (before === value) throw new BadRequestError('The policy already has this value');
  try {
    await prisma.accessPolicyVersion.create({ data: { key, version: current + 1, value, reason: why, changedBy } });
  } catch {
    throw new ConflictError('This policy was changed since you opened it. Reload and try again.');
  }
  cache.delete(key);
  return { before, after: value, version: current + 1 };
}
