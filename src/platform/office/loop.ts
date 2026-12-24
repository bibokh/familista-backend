// The office loop: one Owner objective, from plan to the Owner's decision
// ─────────────────────────────────────────────────────────────────────────────
// A platform loop in the Loop Registry's own contract (platform/loops), validated
// against the office's agents like every loop: LAB lifecycle (the contract refuses
// RUNNING), EUR 0, finite budgets, stop-and-escalate termination, and a gate the
// Platform Owner alone decides.
//
//   plan ─► organise ─┬─► engineering ─┬─► review ─► report ⟂ Owner
//                     └─► commercial  ─┘
//
// Each step is one office agent's report (createReport, a DRAFT), and before it
// the read-only tools OFFICE_READS names for that step and the objective's kind:
// each read is stopped by the emergency stop, authorised, recorded and cited.
// Nothing a step does changes the platform. The gate holds the consolidated
// report until the Owner approves or rejects it; nothing is carried out after either.

import { LoopRegistry, type RegisteredLoop } from '../loops/registry';
import { LOOP_CONTRACT, type LoopManifest } from '../loops/manifest';
import { tool } from '../intelligence/agents';
import { digestOf } from '../agents/trace-chain';
import { OFFICE_CONTRACT, officeAgentRegistry } from './organisation';
import type { OfficeReadTool } from './tools';

export const OFFICE_LOOP_ID = 'platform.office-objective' as const;

/** The step each operation belongs to, in the manifest's order. */
export const OFFICE_STEPS = ['plan', 'organise', 'engineering', 'commercial', 'review', 'report'] as const;
export type OfficeStepId = typeof OFFICE_STEPS[number];

/**
 * What an objective asks for. GENERAL plans new work; the two reviews assess the platform as it is; the two development
 * kinds (Office M4) turn real work into an implementation brief: WORK_ITEM for one issue or pull request the Owner names,
 * CI_TRIAGE for the failed checks on a pull request's head or, with no subject, on main's. IMPLEMENTATION (Office M5-1)
 * hands one approved brief to a separate Claude Code session and follows its pull request; the Owner starts it from the
 * approved objective, never as a new one (SETTABLE_KINDS).
 */
export const OBJECTIVE_KINDS = ['GENERAL', 'RELEASE_READINESS', 'AGENT_HEALTH', 'WORK_ITEM', 'CI_TRIAGE', 'IMPLEMENTATION'] as const;
/** The kinds the Owner sets directly. */
export const SETTABLE_KINDS = ['GENERAL', 'RELEASE_READINESS', 'AGENT_HEALTH', 'WORK_ITEM', 'CI_TRIAGE'] as const;
export type ObjectiveKind = typeof OBJECTIVE_KINDS[number];
/** The kinds that write a development brief, and the one that cannot run without a subject. */
export const DEVELOPMENT_KINDS: readonly ObjectiveKind[] = Object.freeze(['WORK_ITEM', 'CI_TRIAGE']);
export const SUBJECT_REQUIRED: readonly ObjectiveKind[] = Object.freeze(['WORK_ITEM']);
export const isDevelopmentKind = (k: ObjectiveKind | undefined): boolean => !!k && DEVELOPMENT_KINDS.includes(k);
/** Tools that read the subject the Owner named: not called when there is none. */
const SUBJECT_TOOLS: readonly OfficeReadTool[] = ['readWorkItem'];

/** The read-only tools each step calls before its report, by the objective's kind: what that kind needs, no more. */
export const OFFICE_READS: Readonly<Record<ObjectiveKind, Readonly<Partial<Record<OfficeStepId, readonly OfficeReadTool[]>>>>> = Object.freeze({
  GENERAL: { organise: ['readLoopRuns'], engineering: ['readModuleCatalogue'], commercial: ['readCommercialPlans'] },
  // A release review also reads the delivery: the open work on GitHub, main's CI, the last deploy and production's health.
  RELEASE_READINESS: {
    organise: ['readLoopRuns', 'readGitHubWork'],
    engineering: ['readModuleCatalogue', 'readSecurityPosture', 'readAgentRuntime', 'readCiResults', 'readDeployment'],
    commercial: ['readCommercialPlans'],
  },
  AGENT_HEALTH: { organise: ['readLoopRuns'], engineering: ['readModuleCatalogue', 'readAgentRuntime'], commercial: ['readCommercialPlans'] },
  // A development task reads its subject, the CI on the subject's head (main's for an issue), then maps what both name
  // onto the checkout. It reads no commercial plan: a development brief is not commercial work.
  WORK_ITEM: { organise: ['readWorkItem'], engineering: ['readCiResults', 'readCodebaseMap'] },
  CI_TRIAGE: { organise: ['readWorkItem'], engineering: ['readCiResults', 'readCodebaseMap'] },
  // A hand-off reads the approved brief from its record, and its subject once more: closed or moved since, it is not handed off.
  IMPLEMENTATION: { organise: ['readApprovedBrief', 'readWorkItem'] },
});

/** The reads for a step of this kind of objective; the subject's own read only when the objective names a subject. */
export const readsFor = (kind: ObjectiveKind, step: OfficeStepId, o: { subject?: number } = {}): readonly OfficeReadTool[] =>
  (OFFICE_READS[kind]?.[step] ?? []).filter((t) => o.subject !== undefined || !SUBJECT_TOOLS.includes(t));

export const OFFICE_LOOP_MANIFEST: LoopManifest = Object.freeze({
  contract: LOOP_CONTRACT,
  id: OFFICE_LOOP_ID,
  version: '1.5.0',
  title: 'Owner objective',
  purpose: 'The Owner sets an objective; the office plans it, organises it, assesses it in engineering and commercial terms, reviews it and asks the Owner for one decision.',
  scope: 'PLATFORM',
  domain: 'STRATEGIC_PLANNING',
  objective: { metric: 'office.owner_decision', target: '== true', evaluator: 'HUMAN' },
  steps: [
    { id: 'plan', agent: 'platform.office-executive', tool: 'createReport', operation: 'office.plan@3', dependsOn: [] },
    { id: 'organise', agent: 'platform.office-project', tool: 'createReport', operation: 'office.organise@5', dependsOn: ['plan'] },
    { id: 'engineering', agent: 'platform.office-engineering', tool: 'createReport', operation: 'office.engineering-assessment@6', dependsOn: ['organise'] },
    { id: 'commercial', agent: 'platform.office-business', tool: 'createReport', operation: 'office.commercial-assessment@4', dependsOn: ['organise'] },
    { id: 'review', agent: 'platform.office-quality', tool: 'createReport', operation: 'office.quality-review@5', dependsOn: ['engineering', 'commercial'] },
    { id: 'report', agent: 'platform.office-executive', tool: 'createReport', operation: 'office.consolidate@2', dependsOn: ['review'] },
  ],
  budgets: { maxIterations: 1, maxRetriesPerStep: 0, maxTokens: 1, maxEur: 0, maxWallClockMs: 60_000 },
  termination: { sameFailureTwice: 'STOP_AND_ESCALATE', onBudgetExhausted: 'STOP_AND_ESCALATE' },
  gates: [{ step: 'report', approvers: ['PLATFORM_OWNER'] }],
  dataClasses: { reads: ['PUBLIC', 'INTERNAL'], writes: ['INTERNAL'] },
  supervisor: 'PLATFORM_OWNER',
  lifecycle: 'LAB',
} as LoopManifest);

/**
 * The reads, checked the way the Loop Registry checks a step's tool: every one is registered, READ and held by the
 * step's agent, and reaches no data class the loop does not declare. Returns what is wrong; empty is valid.
 */
export function officeReadIssues(reads: typeof OFFICE_READS = OFFICE_READS): string[] {
  const issues: string[] = [];
  const agents = officeAgentRegistry();
  for (const kind of OBJECTIVE_KINDS) {
    for (const [stepId, keys] of Object.entries(reads[kind] ?? {})) {
      const step = OFFICE_LOOP_MANIFEST.steps.find((s) => s.id === stepId);
      if (!step) { issues.push(`${kind}: no step "${stepId}"`); continue; }
      const agent = agents.get(step.agent);
      for (const key of keys ?? []) {
        const t = tool(key);
        if (!t) issues.push(`${kind}/${stepId}: no tool is registered as "${key}"`);
        else if (t.effect !== 'READ') issues.push(`${kind}/${stepId}: "${key}" is ${t.effect}, not READ`);
        else if (!OFFICE_LOOP_MANIFEST.dataClasses.reads.includes(t.classification)) issues.push(`${kind}/${stepId}: "${key}" reaches ${t.classification}`);
        if (!agent || !agent.tools.includes(key)) issues.push(`${kind}/${stepId}: "${step.agent}" does not hold "${key}"`);
      }
    }
  }
  return issues;
}

let loop: RegisteredLoop | null = null;
/** The office loop, registered (validated, frozen, digested) once. A manifest or a read that does not validate stops it here. */
export function officeLoop(): RegisteredLoop {
  if (loop) return loop;
  const issues = officeReadIssues();
  if (issues.length) throw new Error(`The office's reads do not validate: ${issues.join('; ')}`);
  loop = new LoopRegistry(officeAgentRegistry()).register(OFFICE_LOOP_MANIFEST);
  return loop;
}

/** The security context an approval is asked and decided in: the office's agents and its loop, by digest. */
export function officeContextDigest(): string {
  const l = officeLoop();
  return digestOf({ contract: OFFICE_CONTRACT, agents: officeAgentRegistry().digest(), loop: `${l.id}@${l.version}:${l.digest}` });
}
