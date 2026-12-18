/**
 * FLEAO L2 loop fixtures, shared by the Loop Registry and loop execution tests:
 * the runtime agents plus two LAB probes, a valid club loop (the LAB's matchday
 * workflow, its staff notice gated) and a valid platform loop.
 */
import { AutonomyLevel } from '../../src/platform/intelligence/agents';
import type { AgentManifest } from '../../src/platform/agents/manifest';
import { AgentRegistry } from '../../src/platform/agents/registry';
import { RUNTIME_AGENT_MANIFESTS } from '../../src/platform/agents/catalog';
import { LOOP_CONTRACT, type LoopManifest } from '../../src/platform/loops/manifest';

/** Two LAB probe agents beside the runtime ones: a club agent below APPROVE, and a platform agent. */
export const PROBES: AgentManifest[] = [
  {
    id: 'club.loop-probe', version: '1.0.0', title: 'Loop probe', purpose: 'A LAB agent with a PREPARE ceiling, for loop validation tests.',
    domain: 'CLUB_OPERATIONS', scope: 'CLUB', lifecycle: 'LAB', autonomyCeiling: AutonomyLevel.PREPARE,
    tools: ['getClub', 'createReport'], data: { reads: ['PUBLIC', 'INTERNAL'], writes: ['INTERNAL'] }, outputs: [], supervisor: 'CLUB_ADMIN',
  },
  {
    id: 'platform.loop-probe', version: '1.0.0', title: 'Platform loop probe', purpose: 'A LAB platform agent, for loop validation tests.',
    domain: 'PLATFORM_OPERATIONS', scope: 'PLATFORM', lifecycle: 'LAB', autonomyCeiling: AutonomyLevel.PREPARE,
    tools: ['createReport'], data: { reads: ['PUBLIC', 'INTERNAL'], writes: ['INTERNAL'] }, outputs: [], supervisor: 'PLATFORM_OWNER',
  },
];

/** A fresh registry of the runtime manifests (runtimeAgentRegistry() is the process's shared one: never add to it). */
export function agents(extra: AgentManifest[] = PROBES): AgentRegistry {
  const r = new AgentRegistry();
  for (const m of [...RUNTIME_AGENT_MANIFESTS, ...extra]) r.register(m);
  return r;
}

/** A valid club loop over the agents the platform runs: the LAB's matchday workflow, with the notice gated. */
export const clubLoop = (): LoopManifest => ({
  contract: LOOP_CONTRACT,
  id: 'club.matchday-brief',
  version: '0.1.0',
  title: 'Matchday brief',
  purpose: 'Profile the opponent, draft the session and brief the staff; the staff notice waits for the head coach.',
  scope: 'CLUB',
  domain: 'MULTI_AGENT_ORCHESTRATION',
  objective: { metric: 'brief.accepted', target: '== true', evaluator: 'HUMAN' },
  steps: [
    { id: 'opponent', agent: 'club.tactical', tool: 'analyzeOpponent', operation: 'tactics.opponent-profile@1', dependsOn: [] },
    { id: 'session', agent: 'club.training', tool: 'createTrainingDraft', operation: 'training.session-draft@1', dependsOn: ['opponent'] },
    { id: 'briefing', agent: 'club.club-manager', tool: 'createReport', operation: 'operations.match-briefing@1', dependsOn: ['opponent', 'session'] },
    { id: 'notice', agent: 'club.club-manager', tool: 'sendNotification', operation: 'operations.staff-notice@1', dependsOn: ['briefing'] },
  ],
  budgets: { maxIterations: 3, maxRetriesPerStep: 2, maxTokens: 50_000, maxEur: 0, maxWallClockMs: 600_000 },
  termination: { sameFailureTwice: 'STOP_AND_ESCALATE', onBudgetExhausted: 'STOP_AND_ESCALATE' },
  gates: [{ step: 'notice', approvers: ['HEAD_COACH', 'CLUB_ADMIN'] }],
  dataClasses: { reads: ['PUBLIC', 'INTERNAL'], writes: ['INTERNAL'] },
  supervisor: 'HEAD_COACH',
  lifecycle: 'LAB',
});

/** A valid platform loop: one draft step by a platform agent, answered for by the Owner. */
export const platformLoop = (): LoopManifest => ({
  ...clubLoop(),
  id: 'platform.quality-watch',
  title: 'Quality watch',
  purpose: 'A report on the audit ratchets for the Owner to read; nothing commits.',
  scope: 'PLATFORM',
  domain: 'QUALITY_ASSURANCE',
  objective: { metric: 'report.delivered', target: '== true', evaluator: 'HUMAN' },
  steps: [{ id: 'report', agent: 'platform.loop-probe', tool: 'createReport', operation: 'operations.match-briefing@1', dependsOn: [] }],
  gates: [],
  supervisor: 'PLATFORM_OWNER',
});

/** A fixture with one change. The change is untyped on purpose: it writes what the contract's types forbid. */
export const mutate = (base: () => LoopManifest, change: (m: any) => void): LoopManifest => {
  const m = base();
  change(m);
  return m;
};
