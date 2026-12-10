// What SYSTEM can actually do, and what it only knows about
// ─────────────────────────────────────────────────────────────────────────────
// A command centre full of buttons that do nothing is worse than a read-only
// dashboard, because the operator learns not to trust any of them. So every
// control SYSTEM offers is declared here with the truth about it:
//
//   LIVE          wired end to end. Pressing it changes the platform.
//   PARTIAL       the action exists but is narrower than its name suggests, or
//                 needs a step this platform cannot take alone. The reason says
//                 which.
//   NOT_AVAILABLE nothing behind it yet. Shown, greyed, with the reason — so an
//                 operator knows the capability is planned rather than broken,
//                 and nobody wires a fake handler to make a screen look busy.
//
// And with how dangerous it is, because a confirmation dialog that appears for
// everything is a dialog nobody reads:
//
//   SAFE      open, inspect, analyse.
//   SENSITIVE revoke a session, suspend a membership, flip an experimental flag.
//   CRITICAL  suspend a club, roll a release back, widen an agent's autonomy.
//   PROTECTED irreversible, or reaching a club's last owner. Never one click.

export type CapabilityStatus = 'LIVE' | 'PARTIAL' | 'NOT_AVAILABLE';
export type RiskLevel = 'SAFE' | 'SENSITIVE' | 'CRITICAL' | 'PROTECTED';

export interface Capability {
  key: string;
  module: string;
  label: string;
  status: CapabilityStatus;
  risk: RiskLevel;
  /** Why it is not LIVE, or what it does when it is. Shown in the UI verbatim. */
  note: string;
  /** The endpoint that performs it, when one exists. */
  endpoint?: string;
}

export const CAPABILITIES: ReadonlyArray<Capability> = Object.freeze([
  // ── clubs ──────────────────────────────────────────────────────────────────
  { key: 'club.inspect', module: 'clubs', label: 'Inspect club', status: 'LIVE', risk: 'SAFE',
    note: 'Teams, players, memberships and ownership, counted live.', endpoint: 'GET /system/clubs' },
  { key: 'club.health', module: 'clubs', label: 'Inspect club health', status: 'PARTIAL', risk: 'SAFE',
    note: 'Access and ownership are real; usage health needs the analytics stream.' },
  { key: 'club.ownership', module: 'clubs', label: 'Inspect ownership state', status: 'LIVE', risk: 'SAFE',
    note: 'Which clubs have an active owner, and which do not.', endpoint: 'GET /system/clubs' },
  { key: 'club.create', module: 'clubs', label: 'Create club and invite its president', status: 'LIVE', risk: 'CRITICAL',
    note: 'Creates the club PENDING_SETUP and invites a named president. The platform owner is never made the club owner; the club activates only once the invited person accepts.',
    endpoint: 'POST /system/clubs' },
  { key: 'club.president.resend', module: 'clubs', label: 'Resend the president invitation', status: 'LIVE', risk: 'SENSITIVE',
    note: 'Mints a new link, retires the old one immediately, and emails it through the configured provider. With no provider configured the invitation is still minted and the screen says EMAIL DELIVERY NOT CONFIGURED rather than claiming a send.',
    endpoint: 'POST /system/clubs/:clubId/president/resend' },
  { key: 'club.president.revoke', module: 'clubs', label: 'Revoke the president invitation', status: 'LIVE', risk: 'SENSITIVE',
    note: 'The link stops working immediately and the club returns to PENDING_SETUP.',
    endpoint: 'POST /system/clubs/:clubId/president/revoke' },
  { key: 'club.president.replace', module: 'clubs', label: 'Invite a different president', status: 'LIVE', risk: 'CRITICAL',
    note: 'Only while nobody has accepted. Refused outright once a club has an active president — replacing one is a protected club action, not an invitation control.',
    endpoint: 'POST /system/clubs/:clubId/president/replace' },
  { key: 'club.president.change', module: 'clubs', label: 'Replace an ACTIVE president', status: 'NOT_AVAILABLE', risk: 'PROTECTED',
    note: 'Removing somebody\'s authority over their own club is not a SYSTEM button. The last-owner protection in the membership service remains the only path, and it is not reachable from here.' },
  { key: 'club.suspend', module: 'clubs', label: 'Suspend club', status: 'NOT_AVAILABLE', risk: 'PROTECTED',
    note: 'No club suspension state exists in the schema. Adding one is a deliberate migration.' },

  // ── people & access ────────────────────────────────────────────────────────
  { key: 'people.inspect', module: 'people', label: 'Inspect person and memberships', status: 'LIVE', risk: 'SAFE',
    note: 'The paged directory and one account in full: identity, every membership, sessions and history. No credential is ever selected.',
    endpoint: 'GET /system/people-access/users' },
  { key: 'people.account.suspend', module: 'people', label: 'Suspend or reactivate an account', status: 'LIVE', risk: 'CRITICAL',
    note: 'Platform-wide: every session ends on its next request and every membership is kept. Refused for the Owner\'s own account and any Owner account.',
    endpoint: 'POST /system/people-access/users/:userId/suspend' },
  { key: 'people.recovery', module: 'people', label: 'Send account recovery', status: 'LIVE', risk: 'SENSITIVE',
    note: 'Sends the platform\'s password reset email to the account\'s own address. The link never comes back to the Owner.',
    endpoint: 'POST /system/people-access/users/:userId/recovery' },
  { key: 'people.presidents', module: 'people', label: 'Appoint or replace a club president', status: 'LIVE', risk: 'CRITICAL',
    note: 'The successor is appointed before the predecessor steps down, so a club never has none.',
    endpoint: 'POST /system/people-access/presidents/:clubId/replace' },
  { key: 'people.platform-admins', module: 'people', label: 'Manage platform administrators', status: 'LIVE', risk: 'CRITICAL',
    note: 'Scoped roles only. An Owner assignment is never created, changed or removed here, and nobody changes their own.',
    endpoint: 'POST /system/people-access/platform-admins' },
  { key: 'people.policies', module: 'people', label: 'Change an access policy', status: 'LIVE', risk: 'CRITICAL',
    note: 'Bounded, versioned and audited. Immutable rules have no write path.',
    endpoint: 'POST /system/people-access/policies/:key' },
  { key: 'people.audit', module: 'people', label: 'Search the security audit', status: 'LIVE', risk: 'SAFE',
    note: 'Platform, membership and security trails side by side. No payload, token or medical field is returned.',
    endpoint: 'GET /system/people-access/audit' },
  { key: 'people.invite', module: 'people', label: 'Invite to a club', status: 'LIVE', risk: 'SENSITIVE',
    note: 'A club administrator invites an address; the platform mints a single-use token, emails it through the configured provider and records the delivery separately from the invitation\'s own validity.',
    endpoint: 'POST /invitations' },
  { key: 'people.invite.resend', module: 'people', label: 'Resend invitation', status: 'LIVE', risk: 'SENSITIVE',
    note: 'Mints a new token, retires the old one and emails the new link. Rate-limited per invitation so repeated pressing never reaches the provider.',
    endpoint: 'POST /invitations/:id/resend' },
  { key: 'email.status', module: 'settings', label: 'Inspect email delivery configuration', status: 'LIVE', risk: 'SAFE',
    note: 'Which provider is selected, whether it is configured, where acceptance links point, and the delivery counters. No credential is in the shape it returns.',
    endpoint: 'GET /system/email' },
  { key: 'people.invite.revoke', module: 'people', label: 'Revoke invitation', status: 'LIVE', risk: 'SENSITIVE',
    note: 'The link stops working immediately.', endpoint: 'DELETE /invitations/:id' },
  { key: 'people.membership.suspend', module: 'people', label: 'Suspend membership', status: 'LIVE', risk: 'CRITICAL',
    note: 'Ends the person\'s sessions for that club. Refused for a club\'s last owner.',
    endpoint: 'DELETE /memberships/:id' },
  { key: 'people.sessions.revoke', module: 'people', label: 'Revoke active sessions', status: 'LIVE', risk: 'CRITICAL',
    note: 'One session, or every session of an account at once. Also runs automatically when a person\'s last membership of a club ends.',
    endpoint: 'POST /system/people-access/users/:userId/sessions/end' },

  // ── intelligence ───────────────────────────────────────────────────────────
  { key: 'ai.inspect', module: 'agents', label: 'Inspect agents and tools', status: 'LIVE', risk: 'SAFE',
    note: 'Identity, scope, tools, autonomy and environment.', endpoint: 'GET /system/intelligence' },
  { key: 'ai.killswitch', module: 'agents', label: 'Global AI action kill switch', status: 'LIVE', risk: 'CRITICAL',
    note: 'Stops autonomous ACTIONS platform-wide. Reading and recommending continue; Familista stays up.',
    endpoint: 'POST /system/agents/kill-switch' },
  { key: 'ai.autonomy', module: 'agents', label: 'Change an agent\'s autonomy', status: 'PARTIAL', risk: 'CRITICAL',
    note: 'The autonomy model is enforced; agents are declared in code, so changes are a deploy.' },
  { key: 'ai.runs', module: 'agents', label: 'Runs, logs and cost', status: 'PARTIAL', risk: 'SAFE',
    note: 'Agent jobs and decisions are recorded; per-run cost is not attributed yet.' },
  { key: 'ai.models', module: 'models', label: 'Model registry', status: 'PARTIAL', risk: 'SAFE',
    note: 'The gateway registry is live in-process; persisted model versions and evaluations are not wired.',
    endpoint: 'GET /system/intelligence' },

  // ── innovation ─────────────────────────────────────────────────────────────
  { key: 'flags.read', module: 'flags', label: 'Inspect feature flags', status: 'LIVE', risk: 'SAFE',
    note: 'Every flag, its audience, its environments and who it reaches.', endpoint: 'GET /system/innovation' },
  { key: 'flags.toggle', module: 'flags', label: 'Enable / disable a flag', status: 'LIVE', risk: 'SENSITIVE',
    note: 'Takes effect immediately for every request after it.', endpoint: 'POST /system/flags/:key' },
  { key: 'flags.target', module: 'flags', label: 'Target owner / users / clubs / percentage', status: 'LIVE', risk: 'SENSITIVE',
    note: 'Hidden by default: a flag reaches nobody until an audience is chosen.', endpoint: 'POST /system/flags/:key' },
  { key: 'flags.rollback', module: 'flags', label: 'Stop a rollout', status: 'LIVE', risk: 'CRITICAL',
    note: 'Disabling a flag removes the feature from everyone on the next request.', endpoint: 'POST /system/flags/:key' },
  { key: 'exp.read', module: 'experiments', label: 'Inspect experiments', status: 'LIVE', risk: 'SAFE',
    note: 'Hypothesis, metrics, models, status and decision.', endpoint: 'GET /system/innovation' },
  { key: 'exp.transition', module: 'experiments', label: 'Start / pause / decide / archive', status: 'LIVE', risk: 'SENSITIVE',
    note: 'Follows the fixed transition table; a rejected experiment keeps its history.',
    endpoint: 'POST /system/experiments/:id/decide' },
  { key: 'lab.private', module: 'lab', label: 'Owner-only private testing', status: 'LIVE', risk: 'SAFE',
    note: 'A LAB flag is invisible in production, to everybody, including the owner.' },
  { key: 'release.promote', module: 'releases', label: 'Promote a release', status: 'PARTIAL', risk: 'CRITICAL',
    note: 'Stages and canary targeting are modelled here; the pipeline itself belongs to the deploy provider.' },

  // ── platform ───────────────────────────────────────────────────────────────
  { key: 'security.events', module: 'security', label: 'Inspect security events', status: 'LIVE', risk: 'SAFE',
    note: 'Tenant mismatches, login failures and suspicious payloads.', endpoint: 'GET /system/security' },
  { key: 'audit.read', module: 'audit', label: 'Inspect the audit trail', status: 'LIVE', risk: 'SAFE',
    note: 'Every membership and invitation change, with actor, before and after.', endpoint: 'GET /system/audit' },
  { key: 'governance.policy', module: 'governance', label: 'Evaluate a policy decision', status: 'LIVE', risk: 'SAFE',
    note: 'Jurisdiction packs, classification and the decision they produce, evaluated without changing anything.',
    endpoint: 'GET /system/governance' },
  { key: 'governance.retention', module: 'governance', label: 'Retention and consent', status: 'PARTIAL', risk: 'SENSITIVE',
    note: 'Policies and consent records exist; automatic enforcement sweeps do not run yet.' },
  { key: 'infra.jobs', module: 'automation', label: 'Inspect jobs and workers', status: 'PARTIAL', risk: 'SAFE',
    note: 'Worker health is recorded; retry and pause controls are not exposed to SYSTEM.' },
  { key: 'backup.verify', module: 'backup', label: 'Verify backup / restore test', status: 'NOT_AVAILABLE', risk: 'PROTECTED',
    note: 'Backups are the database provider\'s. Familista has no restore-verification hook yet.' },
  { key: 'archive.inspect', module: 'data-archive', label: 'Inspect archive and recovery points', status: 'NOT_AVAILABLE', risk: 'SAFE',
    note: 'No archival store exists yet — the contracts are declared, nothing is written.' },
  { key: 'analytics.platform', module: 'platform-analytics', label: 'DAU / WAU / MAU, sessions, peaks, retention', status: 'LIVE', risk: 'SAFE',
    note: 'Unique authenticated users over real analytics events, by environment. Retention reports "collecting data" until a cohort is old enough rather than a figure it cannot support.',
    endpoint: 'GET /system/analytics/platform' },
  { key: 'analytics.retention-policy', module: 'platform-analytics', label: 'Analytics retention policy', status: 'LIVE', risk: 'SAFE',
    note: 'Raw events expire, daily rollups are kept. Both configurable through ANALYTICS_RAW_RETENTION_DAYS and ANALYTICS_ROLLUP_RETENTION_DAYS.',
    endpoint: 'GET /system/analytics/platform' },
  { key: 'analytics.product', module: 'product-analytics', label: 'Module usage, adoption, journeys', status: 'LIVE', risk: 'SAFE',
    note: 'Opens, unique users, dwell time, adoption and trend per module, from recorded events. Journeys are module keys only — no page content and nothing anybody typed.',
    endpoint: 'GET /system/analytics/product' },
  { key: 'analytics.ingest', module: 'product-analytics', label: 'Record a usage event', status: 'LIVE', risk: 'SAFE',
    note: 'One authenticated batch endpoint. An unknown event name, an unknown field or a forbidden key is dropped rather than stored.',
    endpoint: 'POST /telemetry/events' },
  { key: 'analytics.export', module: 'product-analytics', label: 'Export raw events', status: 'NOT_AVAILABLE', risk: 'PROTECTED',
    note: 'No raw-event export exists. Aggregates answer the questions SYSTEM asks, and a row-level export is a data transfer that needs its own decision.' },
  { key: 'approvals.read', module: 'approvals', label: 'Inspect pending AI approvals', status: 'LIVE', risk: 'SAFE',
    note: 'High-risk agent actions queued for a person. Reading the queue changes nothing.', endpoint: 'GET /system/approvals' },
  { key: 'approvals.decide', module: 'approvals', label: 'Approve or reject a request', status: 'NOT_AVAILABLE', risk: 'PROTECTED',
    note: 'The decision belongs to the club the action would affect. SYSTEM does not reach past that boundary.' },
]);

export function capabilitiesFor(module: string): Capability[] {
  return CAPABILITIES.filter((c) => c.module === module);
}

export function capability(key: string): Capability | undefined {
  return CAPABILITIES.find((c) => c.key === key);
}

/** A count per status, for the readiness strip at the top of the command centre. */
export function capabilitySummary(): Record<CapabilityStatus, number> {
  return CAPABILITIES.reduce((acc, c) => {
    acc[c.status] = (acc[c.status] ?? 0) + 1;
    return acc;
  }, { LIVE: 0, PARTIAL: 0, NOT_AVAILABLE: 0 } as Record<CapabilityStatus, number>);
}
