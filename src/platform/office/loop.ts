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
// Each step is one office agent's one tool (createReport, a DRAFT): nothing a
// step does changes the platform. The gate holds the consolidated report until
// the Owner approves or rejects it; nothing is carried out after either.

import { LoopRegistry, type RegisteredLoop } from '../loops/registry';
import { LOOP_CONTRACT, type LoopManifest } from '../loops/manifest';
import { officeAgentRegistry } from './organisation';

export const OFFICE_LOOP_ID = 'platform.office-objective' as const;

/** The step each operation belongs to, in the manifest's order. */
export const OFFICE_STEPS = ['plan', 'organise', 'engineering', 'commercial', 'review', 'report'] as const;
export type OfficeStepId = typeof OFFICE_STEPS[number];

export const OFFICE_LOOP_MANIFEST: LoopManifest = Object.freeze({
  contract: LOOP_CONTRACT,
  id: OFFICE_LOOP_ID,
  version: '1.0.0',
  title: 'Owner objective',
  purpose: 'The Owner sets an objective; the office plans it, organises it, assesses it in engineering and commercial terms, reviews it and asks the Owner for one decision.',
  scope: 'PLATFORM',
  domain: 'STRATEGIC_PLANNING',
  objective: { metric: 'office.owner_decision', target: '== true', evaluator: 'HUMAN' },
  steps: [
    { id: 'plan', agent: 'platform.office-executive', tool: 'createReport', operation: 'office.plan@1', dependsOn: [] },
    { id: 'organise', agent: 'platform.office-project', tool: 'createReport', operation: 'office.organise@1', dependsOn: ['plan'] },
    { id: 'engineering', agent: 'platform.office-engineering', tool: 'createReport', operation: 'office.engineering-assessment@1', dependsOn: ['organise'] },
    { id: 'commercial', agent: 'platform.office-business', tool: 'createReport', operation: 'office.commercial-assessment@1', dependsOn: ['organise'] },
    { id: 'review', agent: 'platform.office-quality', tool: 'createReport', operation: 'office.quality-review@1', dependsOn: ['engineering', 'commercial'] },
    { id: 'report', agent: 'platform.office-executive', tool: 'createReport', operation: 'office.consolidate@1', dependsOn: ['review'] },
  ],
  budgets: { maxIterations: 1, maxRetriesPerStep: 0, maxTokens: 1, maxEur: 0, maxWallClockMs: 60_000 },
  termination: { sameFailureTwice: 'STOP_AND_ESCALATE', onBudgetExhausted: 'STOP_AND_ESCALATE' },
  gates: [{ step: 'report', approvers: ['PLATFORM_OWNER'] }],
  dataClasses: { reads: ['PUBLIC', 'INTERNAL'], writes: ['INTERNAL'] },
  supervisor: 'PLATFORM_OWNER',
  lifecycle: 'LAB',
} as LoopManifest);

let loop: RegisteredLoop | null = null;
/** The office loop, registered (validated, frozen, digested) once. A manifest that does not validate stops it here. */
export function officeLoop(): RegisteredLoop {
  if (loop) return loop;
  loop = new LoopRegistry(officeAgentRegistry()).register(OFFICE_LOOP_MANIFEST);
  return loop;
}
