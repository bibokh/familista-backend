// The AI Office: its departments, its agents, and what each can do today
// ─────────────────────────────────────────────────────────────────────────────
// Familista is in its pre-company stage. These are working departments of the
// Owner's office, not a company's legal structure: no department signs, buys,
// sells or speaks for Familista outside the Owner's own screen.
//
// Eighteen departments are declared. Nine have an agent: five work the objectives
// the Owner sets (loop.ts), and six hold the nine engineering roles (team.ts), who
// do recorded work as Claude Code agents (.claude/agents/, work.ts). Software
// Engineering holds four of the nine; its `agentId` is the one that also works
// objectives. Every agent has one identity, registered here as a PLATFORM agent in the LAB
// lifecycle: it answers to the Platform Owner, reads and writes INTERNAL data at
// most (manifest.ts refuses more for a platform agent), holds a report for a
// person to read and the read-only tools its work needs (tools.ts; milestone 2;
// the delivery tools of milestone 3 read GitHub and production's public health),
// and can be run only in the Lab (authorizeTool refuses a LAB identity anywhere
// else). No office agent holds a tool that writes.
//
// The registry was searched first. Its sixteen agents are all CLUB agents: each
// serves one club's staff with that club's data. Where one does a similar job it
// is named as a related club capability, never borrowed: an office task run by a
// club agent would read club data for the platform, which tenant isolation exists
// to prevent.
//
// The capability statuses are the office's own honesty: IMPLEMENTED runs in every
// environment, LAB_ONLY runs only in the Lab, SIMULATED is a deterministic stand-in
// that says so, PLANNED has no implementation, UNAVAILABLE is refused by design.

import { AutonomyLevel } from '../intelligence/agents';
import type { AgentManifest } from '../agents/manifest';
import { AgentRegistry } from '../agents/registry';

export const OFFICE_CONTRACT = 'familista.office/v1' as const;

export type CapabilityStatus = 'IMPLEMENTED' | 'LAB_ONLY' | 'SIMULATED' | 'PLANNED' | 'UNAVAILABLE';
export type DepartmentStatus = 'LAB_ACTIVE' | 'PLANNED';

export interface OfficeDepartment {
  id: string;
  title: string;
  mandate: string;
  /** Who it reports to: another department's id, or null for the Executive Director. */
  reportsTo: string | null;
  status: DepartmentStatus;
  /** The office agent that staffs it, when it has one. */
  agentId: string | null;
  /** Existing CLUB agents with a related job: shown, never used by the office. */
  relatedClubAgents: string[];
  /** SYSTEM modules this department's work touches (system-modules.ts keys). */
  relatedModules: string[];
}

const D = (d: OfficeDepartment): OfficeDepartment => d;

/** The eighteen departments, the Executive Director first. The five that work an objective are milestone 1. */
export const OFFICE_DEPARTMENTS: readonly OfficeDepartment[] = Object.freeze([
  D({ id: 'executive', title: 'Executive Director', reportsTo: null, status: 'LAB_ACTIVE', agentId: 'platform.office-executive',
    mandate: 'Turns the Owner\'s objective into a plan, consolidates what the departments produce and asks the Owner for the decision.',
    relatedClubAgents: [], relatedModules: ['overview', 'governance'] }),
  D({ id: 'project-management', title: 'Project Manager', reportsTo: 'executive', status: 'LAB_ACTIVE', agentId: 'platform.office-project',
    mandate: 'Breaks the plan into tasks with owners, priorities, dependencies and dates, and finds the critical path.',
    relatedClubAgents: [], relatedModules: ['releases'] }),
  D({ id: 'software-engineering', title: 'Software Engineering', reportsTo: 'project-management', status: 'LAB_ACTIVE', agentId: 'platform.office-engineering',
    mandate: 'Assesses what the platform already has for an objective, what is partial and what would have to be built.',
    relatedClubAgents: [], relatedModules: ['infrastructure', 'releases', 'lab'] }),
  D({ id: 'quality-assurance', title: 'Quality Assurance', reportsTo: 'executive', status: 'LAB_ACTIVE', agentId: 'platform.office-quality',
    mandate: 'Reviews every deliverable against the objective\'s success criteria and the office\'s rules before the Owner sees it.',
    relatedClubAgents: [], relatedModules: ['audit'] }),
  D({ id: 'business-development', title: 'Business Development', reportsTo: 'executive', status: 'LAB_ACTIVE', agentId: 'platform.office-business',
    mandate: 'Assesses who an objective serves, which recorded plans it belongs to and what commercial evidence is still missing.',
    relatedClubAgents: [], relatedModules: ['product-analytics', 'platform-analytics'] }),
  D({ id: 'ai-engineering', title: 'AI Engineering', reportsTo: 'software-engineering', status: 'LAB_ACTIVE', agentId: 'platform.office-ml',
    mandate: 'Models, prompts, evaluation and the agent runtime.', relatedClubAgents: [], relatedModules: ['models', 'agents', 'intelligence'] }),
  D({ id: 'cybersecurity', title: 'Cybersecurity', reportsTo: 'executive', status: 'LAB_ACTIVE', agentId: 'platform.office-security',
    mandate: 'Threats, controls and the security posture.', relatedClubAgents: [], relatedModules: ['security', 'audit'] }),
  D({ id: 'devops', title: 'DevOps', reportsTo: 'software-engineering', status: 'PLANNED', agentId: null,
    mandate: 'Builds, deployments, backups and the running infrastructure.', relatedClubAgents: [], relatedModules: ['infrastructure', 'health', 'backup', 'releases'] }),
  D({ id: 'design', title: 'Design', reportsTo: 'project-management', status: 'LAB_ACTIVE', agentId: 'platform.office-design',
    mandate: 'The design system, interfaces and product design.',
    relatedClubAgents: ['club.design-intelligence', 'club.design-brand', 'club.design-quality'], relatedModules: ['product-design'] }),
  D({ id: 'sports-science', title: 'Sports Science', reportsTo: 'research-innovation', status: 'PLANNED', agentId: null,
    mandate: 'Load, readiness, injury risk and the science behind the platform\'s methods.',
    relatedClubAgents: ['club.medical', 'club.training'], relatedModules: ['intelligence'] }),
  D({ id: 'operations-research', title: 'Operations Research', reportsTo: 'research-innovation', status: 'PLANNED', agentId: null,
    mandate: 'Optimisation, scheduling and decision models.', relatedClubAgents: [], relatedModules: ['intelligence', 'experiments'] }),
  D({ id: 'hardware-iot', title: 'Hardware & IoT', reportsTo: 'software-engineering', status: 'LAB_ACTIVE', agentId: 'platform.office-embedded',
    mandate: 'Wearables, the smart ball, field sensors and their data.',
    relatedClubAgents: ['club.device-mgmt'], relatedModules: ['integrations'] }),
  D({ id: 'marketing', title: 'Marketing', reportsTo: 'business-development', status: 'PLANNED', agentId: null,
    mandate: 'Positioning, campaigns and content.', relatedClubAgents: ['club.comms'], relatedModules: ['product-analytics'] }),
  D({ id: 'sales', title: 'Sales', reportsTo: 'business-development', status: 'PLANNED', agentId: null,
    mandate: 'Pipeline, offers and contracts, once a company can sign them.', relatedClubAgents: [], relatedModules: [] }),
  D({ id: 'financial', title: 'Financial', reportsTo: 'executive', status: 'PLANNED', agentId: null,
    mandate: 'Budgets, costs and forecasts. It never authorises a spend: that stays the Owner\'s.',
    relatedClubAgents: ['club.finance', 'club.design-pricing'], relatedModules: [] }),
  D({ id: 'legal-compliance', title: 'Legal & Compliance', reportsTo: 'executive', status: 'PLANNED', agentId: null,
    mandate: 'Privacy, consumer, child-safety and intellectual-property obligations.', relatedClubAgents: [], relatedModules: ['governance', 'data-archive'] }),
  D({ id: 'customer-success', title: 'Customer Success', reportsTo: 'business-development', status: 'PLANNED', agentId: null,
    mandate: 'Onboarding, adoption and support for clubs and creators.', relatedClubAgents: [], relatedModules: ['clubs', 'notifications'] }),
  D({ id: 'research-innovation', title: 'Research & Innovation', reportsTo: 'executive', status: 'PLANNED', agentId: null,
    mandate: 'New methods, experiments and what could be patented.', relatedClubAgents: [], relatedModules: ['lab', 'experiments'] }),
]);

const officeAgent = (m: Pick<AgentManifest, 'id' | 'title' | 'purpose'>, reads: string[] = []): AgentManifest => ({
  ...m,
  version: '1.5.0', domain: 'PLATFORM_OPERATIONS', scope: 'PLATFORM', lifecycle: 'LAB',
  autonomyCeiling: AutonomyLevel.PREPARE, tools: ['createReport', ...reads],
  data: { reads: ['PUBLIC', 'INTERNAL'], writes: ['INTERNAL'] },
  outputs: [], supervisor: 'PLATFORM_OWNER',
});

/**
 * The five office agents. LAB: they run in the Lab only, and only as the office loop's steps. Milestone 2 gave three of
 * them read-only tools, each one the agent's own work needs. The Executive Director reads nothing itself. Quality
 * Assurance works on what the others read and traces every citation back to its record; its one tool (milestone 4b)
 * reads the result of a check run the Owner started, so the agent that judges a result is not the one that asked for it.
 * Milestone 5: the Project Manager reads an approved brief from its record and the pull request that carries its
 * hand-off; Software Engineering reads the checks on that pull request's head, and Quality Assurance judges both.
 */
export const OFFICE_AGENT_MANIFESTS: readonly AgentManifest[] = Object.freeze([
  officeAgent({ id: 'platform.office-executive', title: 'Executive Director',
    purpose: 'Plans the Owner\'s objective into workstreams and risks, then consolidates the departments\' results into one report and one decision for the Owner.' }),
  officeAgent({ id: 'platform.office-project', title: 'Project Manager',
    purpose: 'Turns the plan into tasks with owners, priorities, dependencies and dates scheduled back from the deadline, finds the critical path, reads the decisions already waiting and, for a release review, the open pull requests and issues; for a development task, reads the issue or pull request the Owner named; for a hand-off, reads the approved brief and follows its pull request.' },
    ['readLoopRuns', 'readGitHubWork', 'readWorkItem', 'readApprovedBrief', 'readImplementation']),
  officeAgent({ id: 'platform.office-engineering', title: 'Software Engineering',
    purpose: 'Matches the objective against the platform\'s module catalogue and, for a review, reads the security posture, the agent runtime, main\'s CI and the deployment; for a development task, maps the work onto the codebase, writes the implementation brief and, once it is approved, the hand-off.' },
    ['readModuleCatalogue', 'readSecurityPosture', 'readAgentRuntime', 'readCiResults', 'readDeployment', 'readCodebaseMap']),
  officeAgent({ id: 'platform.office-quality', title: 'Quality Assurance',
    purpose: 'Checks that every success criterion has a task, every task an owner and a date, and every deliverable its evidence and limits; reads the result of a check run the Owner started on GitHub, and judges what a handed-off pull request amounts to.' },
    ['readDispatchResult']),
  officeAgent({ id: 'platform.office-business', title: 'Business Development',
    purpose: 'Names the audiences an objective serves and the recorded plans it relates to, and says which commercial evidence does not exist yet.' },
    ['readCommercialPlans']),
  officeAgent({ id: 'platform.office-security', title: 'Security Engineer',
    purpose: 'Checks tenant isolation, server-side authorization, row-level security and access to sensitive data, reproduces what it finds on a throwaway database, and reports it by severity with its evidence.' }),
  officeAgent({ id: 'platform.office-design', title: 'UI/UX Designer',
    purpose: 'Studies how a surface is used, criticises it against the design system, and builds one functional improvement with its rationale, screenshots and accessibility results.' }),
  officeAgent({ id: 'platform.office-architect', title: 'Solution Architect & Team Leader',
    purpose: 'Turns the Owner\'s request into an order, delegates it to the eight engineers, has every result verified by another agent, joins only verified work and reports what waits for the Owner.' }),
  officeAgent({ id: 'platform.office-frontend', title: 'Frontend Developer',
    purpose: 'Builds the browser side of a feature on the existing modules and design system, bound to the real API, with its states, translations and tests.' }),
  officeAgent({ id: 'platform.office-mobile', title: 'Mobile Developer',
    purpose: 'Makes Familista work on a phone: the installable web app, touch, small screens and weak networks. A native app is proposed to the Owner with evidence, not started.' }),
  officeAgent({ id: 'platform.office-ml', title: 'Machine Learning Engineer',
    purpose: 'Works on algorithms, models, evaluation and computer vision by the algorithm lab\'s method: a candidate, a synthetic test and its evidence, then the Owner\'s approval.' }),
  officeAgent({ id: 'platform.office-embedded', title: 'Embedded Systems Engineer',
    purpose: 'Works on sensors, cameras, ESP32 firmware and IoT, from the packet a device signs to the server that accepts it, tested against a simulated device.' }),
]);

let registry: AgentRegistry | null = null;
/** The office's agents, validated as every agent is. A manifest that does not validate stops it here. */
export function officeAgentRegistry(): AgentRegistry {
  if (registry) return registry;
  const r = new AgentRegistry();
  for (const m of OFFICE_AGENT_MANIFESTS) r.register(m);
  registry = r;
  return r;
}

export interface OfficeCapability { key: string; label: string; status: CapabilityStatus; note: string }

/** What the office can do, and how far. The route adds whether this process is the Lab. */
export const OFFICE_CAPABILITIES: readonly OfficeCapability[] = Object.freeze([
  { key: 'organisation', label: 'Organisation, departments and agent profiles', status: 'IMPLEMENTED',
    note: 'Read from this file and the Agent Registry in every environment.' },
  { key: 'objectives', label: 'Objectives: create, plan, organise, review and report', status: 'LAB_ONLY',
    note: 'Runs as the office loop in the Lab, recorded as a platform loop run with a hash-chained history.' },
  { key: 'platform-reads', label: 'Read-only platform tools', status: 'LAB_ONLY',
    note: 'Five tools read the module catalogue, the commercial plans, the security posture, the agent runtime and the loop runs. Each read is authorised, recorded and cited.' },
  { key: 'delivery-reads', label: 'Read-only delivery tools', status: 'LAB_ONLY',
    note: 'Three tools read the open pull requests and issues, main\'s CI and the last deploy on GitHub, and production\'s public health: anonymous requests to a fixed list of hosts, with no stored credential. What they return is treated as untrusted.' },
  { key: 'development-tasks', label: 'Development tasks and implementation briefs', status: 'LAB_ONLY',
    note: 'Two tools read one issue or pull request the Owner names and map it onto the Lab\'s own checkout: files, code owners, covering tests and the checks to pass. The brief says which items were read and which follow a stated rule. Nothing is changed, committed or opened.' },
  { key: 'check-runs', label: 'Supervised check runs on GitHub', status: 'LAB_ONLY',
    note: 'A brief prepares the exact values for one of seven fixed checks at one commit. You start the run on GitHub yourself; the office holds no credential and cannot start, repeat or cancel one. One tool then reads the result GitHub recorded, and the reading joins the objective\'s history.' },
  { key: 'brief-handoff', label: 'Hand-off to a separate Claude Code session', status: 'LAB_ONLY',
    note: 'An approved brief becomes one text with its own branch, checks and rules. You give it to a separate session yourself; the office sends nothing and starts nothing.' },
  { key: 'pull-tracking', label: 'Pull request tracking', status: 'LAB_ONLY',
    note: 'On your request, one tool reads the pull request that carries a hand-off: its commit, files, reviews and the rules on main, and another reads its checks. Anonymous and read-only: nothing is opened, approved, merged or re-run.' },
  { key: 'agent-work', label: 'Agent work on an objective', status: 'SIMULATED',
    note: 'Deterministic rules over what the read-only tools return. No language model is called, so no token is spent.' },
  { key: 'recorded-work', label: 'Recorded work of Claude Code agents', status: 'LAB_ONLY',
    note: 'The nine engineering roles work in a Claude Code session you open. The Solution Architect splits your request into tasks; a recorder starts each command itself and keeps its time, exit code and output digest in a chained record; another agent judges every finished task. The office shows the records and starts no agent.' },
  { key: 'decisions', label: 'Owner decisions', status: 'LAB_ONLY',
    note: 'A platform approval the Owner alone decides; nothing is carried out automatically after it.' },
  { key: 'emergency-stop', label: 'Emergency stop', status: 'IMPLEMENTED',
    note: 'A HALT on everything, or on loop:platform.office-objective, stops the next step. A stop for one office agent is planned.' },
  { key: 'costs', label: 'Cost and resources', status: 'IMPLEMENTED',
    note: 'Measured per run: steps, wall-clock time, tokens and euros. The budget is EUR 0.' },
  { key: 'remaining-departments', label: 'The other nine departments', status: 'PLANNED',
    note: 'Declared with their mandates; no agent identity until the first group has proved itself.' },
  { key: 'external-actions', label: 'External actions: email, purchases, contracts, deployments', status: 'UNAVAILABLE',
    note: 'Refused by design. The office prepares; a person acts.' },
]);

export interface OfficeRisk { key: string; label: string; note: string; doc: string }

/**
 * Risks that are open today and that this office's work touches, shown to the Owner until each is closed. A risk leaves
 * this list in the change that closes it, never before. `doc` is where the repository tracks it.
 */
export const OFFICE_OPEN_RISKS: readonly OfficeRisk[] = Object.freeze([
  { key: 'review-not-enforced', label: 'GitHub enforces no review on main', doc: 'docs/security/github-governance.md',
    note: 'The rules on main ask for four passing checks and no approval. A separate GitHub identity for Claude and a stricter rule are prepared and wait for your approval.' },
  { key: 'shared-github-identity', label: 'Claude acts with your GitHub account', doc: 'docs/security/github-governance.md',
    note: 'A pull request it opens counts as yours, so GitHub cannot record your approval of it.' },
  { key: 'workflow-secrets', label: 'A merge without review could still reach workflow secrets', doc: 'docs/security/github-governance.md',
    note: 'Each environment accepts only main. Until review is required, a change merged into main could still read the deploy and backup secrets.' },
  { key: 'stop-after-restore', label: 'The emergency stop is not proven after a database restore', doc: 'docs/fleao/ROADMAP.md',
    note: 'Until that is done, autonomous work with effects stays off in production, and a restore is a procedure you control.' },
  { key: 'audit-bulk-wipe', label: 'The database does not refuse a bulk wipe of the audit log', doc: 'docs/BACKUP_AND_RESTORE.md',
    note: 'Single entries are protected; a wipe of the whole table is not refused yet.' },
  { key: 'audit-anchor', label: 'The audit chain has no anchor outside the database', doc: 'docs/fleao/L2-MIGRATION.md',
    note: 'A restore to an earlier, valid state cannot be detected from inside the database.' },
  { key: 'coach-access', label: 'Coach access to this office is not checked in production', doc: 'docs/fleao/ROADMAP.md',
    note: 'Automated tests refuse every club role. The signed-in check in production is still to be done.' },
]);
