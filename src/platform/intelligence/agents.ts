// AI agents — identity, tools, autonomy, and the switch that stops them
// ─────────────────────────────────────────────────────────────────────────────
// An agent is not a privileged user. It is an identity with a scope, a list of
// tools it may call and a level of autonomy, and every action it takes goes:
//
//   agent → tool registry → authorization → governance → domain service → audit
//
// There is no path from an agent to the database. Not "there should not be":
// the tools are the only callable surface, each tool declares the permission it
// needs, and the registry refuses a tool the agent does not hold.
//
// ── Autonomy
//
//   0 OBSERVE   read and analyse.
//   1 RECOMMEND produce a recommendation for a person.
//   2 PREPARE   produce a draft — a plan, a lineup, a report — that commits
//               nothing.
//   3 ACT       perform an explicitly allowlisted low-risk action.
//   4 APPROVE   prepare an action a person must approve before it happens.
//   5 PROTECTED never autonomous. Deleting a club, moving platform ownership,
//               removing a club's last owner, mass deletion, changing
//               authorization: a person does these or nobody does.

import { currentEnvironment, type FamilistaEnvironment } from '../environment';

export enum AutonomyLevel {
  OBSERVE = 0,
  RECOMMEND = 1,
  PREPARE = 2,
  ACT = 3,
  APPROVE = 4,
  PROTECTED = 5,
}

export interface AgentIdentity {
  agentId: string;
  type: string;
  name: string;
  status: 'ACTIVE' | 'PAUSED' | 'RETIRED';
  /** The environment this agent belongs to. A LAB agent never runs elsewhere. */
  environment: FamilistaEnvironment;
  scope: { clubId?: string | null; teamId?: string | null };
  /** Tool keys this agent may call. Anything not listed is refused. */
  tools: string[];
  autonomy: AutonomyLevel;
  ownerUserId: string | null;
}

export interface ToolDefinition {
  key: string;
  description: string;
  /** What calling it does to the world. Read tools can never need approval. */
  effect: 'READ' | 'DRAFT' | 'WRITE' | 'PROTECTED';
  /** The lowest autonomy that may call it. */
  minAutonomy: AutonomyLevel;
  /** The data classification this tool can reach at most. */
  classification: 'PUBLIC' | 'INTERNAL' | 'CONFIDENTIAL' | 'RESTRICTED';
}

/**
 * The tool registry.
 *
 * Deliberately small and deliberately explicit. An analytical agent holds
 * `getClub` and `analyzeOpponent`; nothing in this list lets it hold
 * `deleteClub`, because that tool is PROTECTED and PROTECTED tools are not
 * callable by an agent at any autonomy level.
 */
export const TOOLS: ReadonlyArray<ToolDefinition> = Object.freeze([
  { key: 'getClub',            description: 'Read a club\'s public identity',        effect: 'READ',      minAutonomy: AutonomyLevel.OBSERVE,   classification: 'PUBLIC' },
  { key: 'getTeam',            description: 'Read a team\'s identity',               effect: 'READ',      minAutonomy: AutonomyLevel.OBSERVE,   classification: 'PUBLIC' },
  { key: 'getPlayers',         description: 'Read a team\'s squad',                  effect: 'READ',      minAutonomy: AutonomyLevel.OBSERVE,   classification: 'INTERNAL' },
  { key: 'getMatch',           description: 'Read a match and its events',           effect: 'READ',      minAutonomy: AutonomyLevel.OBSERVE,   classification: 'INTERNAL' },
  { key: 'analyzeOpponent',    description: 'Analyse an opponent from recorded data', effect: 'READ',     minAutonomy: AutonomyLevel.RECOMMEND, classification: 'INTERNAL' },
  { key: 'createTrainingDraft', description: 'Draft a training session, committing nothing', effect: 'DRAFT', minAutonomy: AutonomyLevel.PREPARE, classification: 'INTERNAL' },
  { key: 'createReport',       description: 'Write a report for a person to read',   effect: 'DRAFT',     minAutonomy: AutonomyLevel.PREPARE,   classification: 'INTERNAL' },
  // The platform's own records, read: the AI Agents Office's tools (platform/office/tools.ts). Totals and catalogue
  // entries only, never a club's rows, a person or a secret; they read and change nothing.
  { key: 'readModuleCatalogue',  description: 'Read the platform\'s module catalogue and each module\'s readiness', effect: 'READ', minAutonomy: AutonomyLevel.OBSERVE, classification: 'INTERNAL' },
  { key: 'readCommercialPlans',  description: 'Read the commercial plans recorded on the platform', effect: 'READ', minAutonomy: AutonomyLevel.OBSERVE, classification: 'INTERNAL' },
  { key: 'readSecurityPosture',  description: 'Read the platform\'s security controls and their status', effect: 'READ', minAutonomy: AutonomyLevel.OBSERVE, classification: 'INTERNAL' },
  { key: 'readAgentRuntime',     description: 'Read the agent runtime\'s last 24 hours: jobs, failures and the queue', effect: 'READ', minAutonomy: AutonomyLevel.OBSERVE, classification: 'INTERNAL' },
  { key: 'readLoopRuns',         description: 'Read the platform loop runs and the decisions waiting for the Owner', effect: 'READ', minAutonomy: AutonomyLevel.OBSERVE, classification: 'INTERNAL' },
  // The platform's delivery, read: anonymous GETs to a fixed list of hosts (platform/office/egress.ts), no credential,
  // no write. What comes back is untrusted and kept to named, bounded fields (platform/office/delivery.ts).
  { key: 'readGitHubWork',       description: 'Read the repository\'s open pull requests, the files they change, and its open issues', effect: 'READ', minAutonomy: AutonomyLevel.OBSERVE, classification: 'INTERNAL' },
  { key: 'readCiResults',        description: 'Read the CI check runs on main and, for a failed job, its failed step and a redacted log excerpt', effect: 'READ', minAutonomy: AutonomyLevel.OBSERVE, classification: 'INTERNAL' },
  { key: 'readDeployment',       description: 'Read the deploy workflow\'s last run on main and production\'s public health', effect: 'READ', minAutonomy: AutonomyLevel.OBSERVE, classification: 'INTERNAL' },
  { key: 'readWorkItem',         description: 'Read one issue or pull request the Owner names: its state, labels, body as text, the paths it names and, for a pull request, its head and changed files', effect: 'READ', minAutonomy: AutonomyLevel.OBSERVE, classification: 'INTERNAL' },
  { key: 'readCodebaseMap',      description: 'Map paths onto the Lab\'s own checkout: whether each exists, its code owner, the tests that cover it and the checks a change to it must pass', effect: 'READ', minAutonomy: AutonomyLevel.OBSERVE, classification: 'INTERNAL' },
  { key: 'readDispatchResult',   description: 'Read the result of one check run the Owner started by hand on GitHub: its conclusion, the step that failed and the one line it published', effect: 'READ', minAutonomy: AutonomyLevel.OBSERVE, classification: 'INTERNAL' },
  { key: 'readApprovedBrief',    description: 'Read one office objective\'s implementation brief with the Owner\'s decision on it, as recorded', effect: 'READ', minAutonomy: AutonomyLevel.OBSERVE, classification: 'INTERNAL' },
  { key: 'readImplementation',   description: 'Read the pull request that carries one hand-off: its head, changed files, reviews and the rules main asks of it', effect: 'READ', minAutonomy: AutonomyLevel.OBSERVE, classification: 'INTERNAL' },
  { key: 'sendNotification',   description: 'Notify a person',                       effect: 'WRITE',     minAutonomy: AutonomyLevel.ACT,       classification: 'INTERNAL' },
  { key: 'updateAllowedResource', description: 'Update a resource on an allowlist',  effect: 'WRITE',     minAutonomy: AutonomyLevel.ACT,       classification: 'INTERNAL' },
  // Cyber Defense, R8: the actions an agent JOB can ask for, one per approval
  // kind (AIApprovalKind). Each is WRITE, so an agent at APPROVE autonomy gets
  // a person's approval first and the kill switch stops it.
  { key: 'changeTacticsLive',     description: 'Change tactics during a live match', effect: 'WRITE',     minAutonomy: AutonomyLevel.ACT,       classification: 'INTERNAL' },
  { key: 'approveTransfer',       description: 'Commit to a transfer',               effect: 'WRITE',     minAutonomy: AutonomyLevel.ACT,       classification: 'CONFIDENTIAL' },
  { key: 'issueMedicalRecommendation', description: 'Issue a medical recommendation for a player', effect: 'WRITE', minAutonomy: AutonomyLevel.ACT, classification: 'RESTRICTED' },
  { key: 'initiatePayment',       description: 'Start a payment or payout',          effect: 'WRITE',     minAutonomy: AutonomyLevel.ACT,       classification: 'CONFIDENTIAL' },
  // Named so that they can be refused by name rather than by absence.
  { key: 'deleteClub',            description: 'Delete a club',                      effect: 'PROTECTED', minAutonomy: AutonomyLevel.PROTECTED, classification: 'RESTRICTED' },
  { key: 'deleteData',            description: 'Delete or purge recorded data',      effect: 'PROTECTED', minAutonomy: AutonomyLevel.PROTECTED, classification: 'RESTRICTED' },
  { key: 'changeClubOwner',       description: 'Change who owns a club',             effect: 'PROTECTED', minAutonomy: AutonomyLevel.PROTECTED, classification: 'RESTRICTED' },
  { key: 'deleteUser',            description: 'Delete a person\'s account',         effect: 'PROTECTED', minAutonomy: AutonomyLevel.PROTECTED, classification: 'RESTRICTED' },
  { key: 'changeGlobalPermissions', description: 'Change platform authorization',    effect: 'PROTECTED', minAutonomy: AutonomyLevel.PROTECTED, classification: 'RESTRICTED' },
  // FLEAO L1: the four platform actions no agent ever takes, at any autonomy, under any approval. The Platform
  // Owner merges on GitHub, Render deploys main after CI, the Owner approves spend, and an agent's permissions
  // change only in a reviewed pull request (src/platform/agents/catalog.ts).
  { key: 'mergePullRequest',      description: 'Merge a change into production code', effect: 'PROTECTED', minAutonomy: AutonomyLevel.PROTECTED, classification: 'RESTRICTED' },
  { key: 'deployRelease',         description: 'Deploy a release to production',     effect: 'PROTECTED', minAutonomy: AutonomyLevel.PROTECTED, classification: 'RESTRICTED' },
  { key: 'authorizeSpend',        description: 'Authorise financial expenditure',    effect: 'PROTECTED', minAutonomy: AutonomyLevel.PROTECTED, classification: 'RESTRICTED' },
  { key: 'changeAgentPermissions', description: 'Change what an agent or person may do', effect: 'PROTECTED', minAutonomy: AutonomyLevel.PROTECTED, classification: 'RESTRICTED' },
]);

/** The platform actions that stay a person's, permanently (FLEAO L1). Each is a PROTECTED tool above. */
export const PROTECTED_PLATFORM_ACTIONS = Object.freeze(['mergePullRequest', 'deployRelease', 'authorizeSpend', 'changeAgentPermissions'] as const);

export function tool(key: string): ToolDefinition | undefined {
  return TOOLS.find((t) => t.key === key);
}

// ── the kill switch ─────────────────────────────────────────────────────────
//
// One flag, and it stops autonomous ACTION only. Reading and recommending
// continue, and Familista itself stays up: taking the platform offline to stop
// an agent would mean the switch is never used.
//
// This flag is the in-memory switch the Lab and the unit tests use. A server
// process starts the emergency stop (emergency-stop.ts), which installs a gate
// here: then the authoritative, cross-process record decides as well, with its
// scopes (global, agent, loop), its HALT strength and its fail-closed rule. The
// two only add up: the gate can refuse what this flag allows, never the reverse.

let actionsDisabled = false;
let disabledReason: string | null = null;

/** What the emergency stop says about one agent and one effect. */
export interface StopGate {
  verdict(agent: AgentIdentity, effect: ToolDefinition['effect'], loopId: string | null): { stopped: boolean; reason?: string };
  global(): { engaged: boolean; reason: string | null };
}
let stopGate: StopGate | null = null;
/** Installed once by emergency-stop.ts when a process starts it. */
export function installStopGate(gate: StopGate | null): void { stopGate = gate; }

export function killSwitchEngaged(): boolean { return actionsDisabled || (stopGate ? stopGate.global().engaged : false); }
export function killSwitchReason(): string | null { return actionsDisabled ? disabledReason : (stopGate ? stopGate.global().reason : null); }

export function engageKillSwitch(reason: string): void {
  actionsDisabled = true;
  disabledReason = reason;
}

export function releaseKillSwitch(): void {
  actionsDisabled = false;
  disabledReason = null;
}

export interface ToolDecision {
  allowed: boolean;
  requiresApproval: boolean;
  reason?: string;
}

/**
 * May this agent call this tool, right now?
 *
 * Every refusal names itself. An agent that is told only "no" cannot be
 * debugged, and an audit trail that records only "refused" cannot be reviewed.
 */
export function authorizeTool(agent: AgentIdentity, toolKey: string, env = currentEnvironment(), opts: { loopId?: string | null } = {}): ToolDecision {
  const definition = tool(toolKey);
  if (!definition) return { allowed: false, requiresApproval: false, reason: `No tool is registered as "${toolKey}"` };

  if (definition.effect === 'PROTECTED') {
    return { allowed: false, requiresApproval: false, reason: `"${toolKey}" is protected: a person does this, or nobody does` };
  }
  if (agent.status !== 'ACTIVE') {
    return { allowed: false, requiresApproval: false, reason: `The agent is ${agent.status.toLowerCase()}` };
  }
  if (!agent.tools.includes(toolKey)) {
    return { allowed: false, requiresApproval: false, reason: `The agent does not hold "${toolKey}"` };
  }
  // A LAB agent cannot reach production, and a production agent cannot be run
  // from the Lab: the environment is part of the identity, not a setting.
  if (agent.environment !== env) {
    return { allowed: false, requiresApproval: false, reason: `The agent belongs to ${agent.environment}; this is ${env}` };
  }
  if (agent.autonomy < definition.minAutonomy) {
    return { allowed: false, requiresApproval: false, reason: `"${toolKey}" needs autonomy ${definition.minAutonomy}; the agent has ${agent.autonomy}` };
  }
  const writes = definition.effect === 'WRITE';
  if (writes && actionsDisabled) {
    return { allowed: false, requiresApproval: false, reason: `Autonomous actions are stopped: ${disabledReason ?? 'kill switch engaged'}` };
  }
  if (stopGate) {
    const stop = stopGate.verdict(agent, definition.effect, opts.loopId ?? null);
    if (stop.stopped) return { allowed: false, requiresApproval: false, reason: stop.reason ?? 'Stopped by the emergency stop' };
  }
  if (writes && agent.autonomy === AutonomyLevel.APPROVE) {
    return { allowed: true, requiresApproval: true, reason: 'A person must approve this before it happens' };
  }
  return { allowed: true, requiresApproval: false };
}
