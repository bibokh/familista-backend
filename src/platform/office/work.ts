// The office's record of real work: one task, one agent, what it ran and what it left behind
// ─────────────────────────────────────────────────────────────────────────────
// The office loop (loop.ts) assesses an objective by rules. This is the other
// kind of work: a separate Claude Code agent (.claude/agents/), started in a
// session a person opened, changing code, running tests or reviewing. The office
// starts nothing and calls no model here; it holds the record of what happened.
//
// The agent does not write its own record. It runs its commands THROUGH the
// recorder (lab/office/work-cli.ts), which starts each process itself and records
// when it started and ended, its exit code and the digest of its full output.
// Artifacts are recorded by the digest of their content, or by a commit. Every
// event is chained to the one before it with the platform's own rule
// (agents/trace-chain.ts), so a record changed afterwards does not verify.
//
// An outcome is earned: a task SUCCEEDED only when it left an artifact and the
// last run of every check it declared passed (outcomeIssues). BLOCKED and FAILED
// need a reason, and are as much a result as success. Sensitive actions are never
// taken: the recorder refuses them, and a gate records what waits for the Owner.
//
// A record is one of three kinds:
//   ORDER          what the Owner asked, held by the team's lead: the tasks it was
//                  split into name it, and it ends with their integration
//   TASK           one agent's piece of an order, with the criteria it must meet
//   VERIFICATION   another agent's verdict on a closed task, criterion by criterion,
//                  bound to that task's digest: a task changed afterwards has none
// Who may hold, assign and verify what is the team's rule (team.ts).
//
// What this proves, and what it does not: the recorder ran these commands with
// these results in this order. It cannot prove that the right commands were
// chosen, and the machine it ran on is the session's. That is why an independent
// agent checks the work and the pull request runs CI again.
//
// Pure: no clock, no I/O.

import { chainHash, digestOf, sha256, verifyChainFrom, type ChainedEvent } from '../agents/trace-chain';

export const WORK_CONTRACT = 'familista.office-work/v1' as const;
export const WORK_GENESIS = sha256(WORK_CONTRACT);

export const WORK_OUTCOMES = ['SUCCEEDED', 'FAILED', 'BLOCKED'] as const;
export type WorkOutcome = typeof WORK_OUTCOMES[number];
/** An open record's state, derived from its last event; a closed one's is its outcome. */
export type WorkState = 'ASSIGNED' | 'WORKING' | WorkOutcome;

export const ARTIFACT_KINDS = ['COMMIT', 'BRANCH', 'PULL_REQUEST', 'REPORT', 'TEST_RESULT', 'SCREENSHOT', 'CODE'] as const;
export type ArtifactKind = typeof ARTIFACT_KINDS[number];

/** What only the Owner does. The recorder has no command that grants one; it records that the work waits. */
export const OWNER_GATES = ['OPEN_PULL_REQUEST', 'MERGE', 'DEPLOY', 'MIGRATE_PRODUCTION', 'CHANGE_PERMISSIONS', 'PUBLISH_FINDINGS'] as const;
export type OwnerGate = typeof OWNER_GATES[number];

export const WORK_KINDS = ['ORDER', 'TASK', 'VERIFICATION'] as const;
export type WorkKind = typeof WORK_KINDS[number];

export const VERDICTS = ['PASS', 'FAIL', 'NOT_TESTED'] as const;
export type Verdict = typeof VERDICTS[number];
/** A verification as a whole. INCOMPLETE: a criterion has no verdict, or was not tested. */
export type OverallVerdict = 'PASS' | 'FAIL' | 'INCOMPLETE';

export const WORK_EVENTS = ['task.assigned', 'command.finished', 'command.refused', 'artifact.recorded', 'result.recorded', 'verdict.recorded', 'integration.recorded', 'gate.waiting', 'task.finished'] as const;
export type WorkEventType = typeof WORK_EVENTS[number];

export interface WorkRecord {
  contract: typeof WORK_CONTRACT;
  taskId: string;
  events: ChainedEvent[];
  /** Digest of the contract, the task and the last event's hash. */
  digest: string;
}

const detailOf = (e: ChainedEvent): Record<string, unknown> => {
  try { const d = JSON.parse(e.detail) as unknown; return d && typeof d === 'object' && !Array.isArray(d) ? d as Record<string, unknown> : {}; } catch { return {}; }
};
const recordDigest = (taskId: string, events: readonly ChainedEvent[]): string =>
  digestOf({ contract: WORK_CONTRACT, taskId, last: events.length ? events[events.length - 1].hash : WORK_GENESIS });

/** The record with one more event. Refuses to add to a closed one. */
export function withEvent(r: WorkRecord | null, taskId: string, e: { type: WorkEventType; agentId: string; code?: string | null; detail: Record<string, unknown> }): WorkRecord {
  const events = r?.events ?? [];
  if (events.some((x) => x.type === 'task.finished')) throw new Error(`${taskId} is closed: its record takes no further event`);
  if ((events.length === 0) !== (e.type === 'task.assigned')) throw new Error('A record starts with its assignment, once');
  const base = { seq: events.length + 1, type: e.type, taskId, agentId: e.agentId, code: e.code ?? null, detail: JSON.stringify(e.detail), prev: events.length ? events[events.length - 1].hash : WORK_GENESIS };
  const next = [...events, { ...base, hash: chainHash(base) }];
  return { contract: WORK_CONTRACT, taskId, events: next, digest: recordDigest(taskId, next) };
}

export interface CommandRun { seq: number; label: string; command: string | null; check: boolean; expect: number; exitCode: number | null; startedAt: string; finishedAt: string; ms: number; outputSha256: string; commit: string | null }

export function commandsOf(r: WorkRecord): CommandRun[] {
  return r.events.filter((e) => e.type === 'command.finished').map((e) => {
    const d = detailOf(e);
    return { seq: e.seq, label: String(d.label ?? ''), command: typeof d.command === 'string' ? d.command : null, check: d.check === true, expect: Number(d.expect ?? 0), exitCode: typeof d.exitCode === 'number' ? d.exitCode : null,
      startedAt: String(d.startedAt ?? ''), finishedAt: String(d.finishedAt ?? ''), ms: Number(d.ms ?? 0), outputSha256: String(d.outputSha256 ?? ''), commit: typeof d.commit === 'string' ? d.commit : null };
  });
}

/** Every declared check, by its last run: an earlier failure that was fixed and run again is history, not a result. */
export function checksOf(r: WorkRecord): Array<CommandRun & { ok: boolean; runs: number }> {
  const last = new Map<string, CommandRun & { runs: number }>();
  for (const c of commandsOf(r)) if (c.check) last.set(c.label, { ...c, runs: (last.get(c.label)?.runs ?? 0) + 1 });
  return [...last.values()].map((c) => ({ ...c, ok: c.exitCode === c.expect }));
}

const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);

export interface Assignment {
  kind: WorkKind;
  /** The order this belongs to; null for an order itself and for the pilot's records, which had none. */
  order: string | null;
  /** Who assigned it: OWNER, or an office agent's id. */
  assignedBy: string | null;
  criteria: string[];
  verifies: { taskId: string; digest: string } | null;
  /** The task this one puts right after its verification failed. */
  corrects: string | null;
}

export function assignmentOf(r: WorkRecord): Assignment {
  const d = r.events.length ? detailOf(r.events[0]) : {};
  const v = d.verifies as { taskId?: unknown; digest?: unknown } | null | undefined;
  return {
    kind: (WORK_KINDS as readonly unknown[]).includes(d.kind) ? d.kind as WorkKind : 'TASK',
    order: typeof d.order === 'string' ? d.order : null, assignedBy: typeof d.assignedBy === 'string' ? d.assignedBy : null, criteria: strings(d.criteria),
    verifies: v && typeof v.taskId === 'string' && typeof v.digest === 'string' ? { taskId: v.taskId, digest: v.digest } : null,
    corrects: typeof d.corrects === 'string' ? d.corrects : null,
  };
}

export interface CriterionVerdict { criterion: string; verdict: Verdict; seq: number; /** The command event it rests on. */ evidence: number | null; note: string }

/** The last verdict given for each criterion, in the order of the criteria; one never judged is left out. */
export function verdictsOf(r: WorkRecord): CriterionVerdict[] {
  const last = new Map<string, CriterionVerdict>();
  for (const e of r.events) {
    if (e.type !== 'verdict.recorded') continue;
    const d = detailOf(e);
    last.set(String(d.criterion ?? ''), { criterion: String(d.criterion ?? ''), verdict: e.code as Verdict, seq: e.seq, evidence: typeof d.evidence === 'number' ? d.evidence : null, note: String(d.note ?? '') });
  }
  return assignmentOf(r).criteria.flatMap((c) => { const v = last.get(c); return v ? [v] : []; });
}

export function overallVerdict(r: WorkRecord): OverallVerdict | null {
  const a = assignmentOf(r);
  if (a.kind !== 'VERIFICATION') return null;
  const v = verdictsOf(r);
  if (v.some((x) => x.verdict === 'FAIL')) return 'FAIL';
  return a.criteria.length > 0 && v.length === a.criteria.length && v.every((x) => x.verdict === 'PASS') ? 'PASS' : 'INCOMPLETE';
}

/** A verdict rests on a command of the same record: a PASS on one that ended as expected, a FAIL on any. */
function verdictIssues(r: WorkRecord): string[] {
  const a = assignmentOf(r);
  const runs = new Map(commandsOf(r).map((c) => [c.seq, c]));
  return r.events.filter((e) => e.type === 'verdict.recorded').flatMap((e) => {
    const d = detailOf(e);
    if (a.kind !== 'VERIFICATION') return [`VERDICT_OUTSIDE_VERIFICATION:${e.seq}`];
    if (!(VERDICTS as readonly unknown[]).includes(e.code) || !a.criteria.includes(String(d.criterion ?? ''))) return [`VERDICT:${e.seq}`];
    if (e.code === 'NOT_TESTED') return [];
    const c = typeof d.evidence === 'number' && d.evidence < e.seq ? runs.get(d.evidence) : undefined;
    return !c || (e.code === 'PASS' && c.exitCode !== c.expect) ? [`VERDICT_EVIDENCE:${e.seq}`] : [];
  });
}

export interface Integration { seq: number; commit: string; tasks: string[]; leftOut: string[] }
/** The last integration an order recorded: the commit that joins its verified tasks. */
export function integrationOf(r: WorkRecord): Integration | null {
  const e = r.events.filter((x) => x.type === 'integration.recorded').pop();
  if (!e) return null;
  const d = detailOf(e);
  return { seq: e.seq, commit: String(d.commit ?? ''), tasks: strings(d.tasks), leftOut: strings(d.leftOut) };
}

/** Why this record may not close as SUCCEEDED. Empty means it may. */
export function outcomeIssues(r: WorkRecord): string[] {
  const issues: string[] = [];
  const { kind } = assignmentOf(r);
  if (kind === 'VERIFICATION' && overallVerdict(r) === 'INCOMPLETE') issues.push('VERDICT_INCOMPLETE');
  if (kind === 'ORDER') {
    const joined = integrationOf(r);
    if (!joined) issues.push('NOT_INTEGRATED');
    // The checks of the parts say nothing about the whole: at least one has to have run on the joined commit.
    else if (!checksOf(r).some((c) => c.ok && c.commit === joined.commit)) issues.push('NO_CHECK_ON_INTEGRATION');
  }
  if (!r.events.some((e) => e.type === 'artifact.recorded')) issues.push('NO_ARTIFACT');
  if (!checksOf(r).length) issues.push('NO_CHECK');
  for (const c of checksOf(r)) if (!c.ok) issues.push(`CHECK_FAILED:${c.label}`);
  return issues;
}

/** Everything wrong with a record. Empty means it is whole, in order, and its outcome is one it was allowed to claim. */
export function verifyWork(r: WorkRecord): string[] {
  const issues: string[] = [];
  if (r.contract !== WORK_CONTRACT) issues.push('CONTRACT');
  if (!r.events.length) return [...issues, 'EMPTY'];
  const chain = verifyChainFrom(r.events, WORK_GENESIS);
  if (!chain.ok) issues.push(`CHAIN_BROKEN:${chain.brokenAt}`);
  if (r.digest !== recordDigest(r.taskId, r.events)) issues.push('DIGEST');
  const agent = r.events[0].agentId;
  r.events.forEach((e, i) => {
    if (!(WORK_EVENTS as readonly string[]).includes(e.type)) issues.push(`EVENT_TYPE:${e.seq}`);
    if (e.taskId !== r.taskId || e.agentId !== agent) issues.push(`EVENT_OWNER:${e.seq}`);
    if ((e.type === 'task.assigned') !== (i === 0)) issues.push(`ASSIGNMENT:${e.seq}`);
    if (e.type === 'task.finished' && i !== r.events.length - 1) issues.push(`AFTER_END:${e.seq}`);
  });
  const a = assignmentOf(r);
  if ((a.kind === 'VERIFICATION') !== (a.verifies !== null) || a.verifies?.taskId === r.taskId) issues.push('VERIFIES');
  issues.push(...verdictIssues(r));
  const end = r.events[r.events.length - 1];
  if (end.type === 'task.finished') {
    const before: WorkRecord = { ...r, events: r.events.slice(0, -1) };
    if (!(WORK_OUTCOMES as readonly string[]).includes(String(end.code))) issues.push('OUTCOME');
    else if (end.code === 'SUCCEEDED') issues.push(...outcomeIssues(before).map((x) => `SUCCESS_NOT_EARNED:${x}`));
    else if (!String(detailOf(end).reason ?? '').trim()) issues.push('REASON_MISSING');
  }
  return issues;
}

export interface WorkSummary {
  taskId: string; agentId: string; title: string; assignment: string; executor: string; definition: { path: string; sha256: string } | null;
  confidential: boolean; baseCommit: string | null; state: WorkState; reason: string | null;
  kind: WorkKind; order: string | null; assignedBy: string | null; criteria: string[]; verifies: Assignment['verifies']; corrects: string | null;
  /** A verification's judgement; null for any other kind. */
  verdict: OverallVerdict | null; verdicts: CriterionVerdict[]; integration: Integration | null;
  assignedAt: string; finishedAt: string | null;
  /** Every command, in order. A confidential task's have no command line, only the label its agent gave. */
  commands: CommandRun[]; commandMs: number; refused: Array<{ seq: number; code: string; label: string }>;
  checks: Array<{ label: string; ok: boolean; exitCode: number | null; runs: number; seq: number; finishedAt: string }>;
  artifacts: Array<{ seq: number; kind: ArtifactKind; label: string; ref: string | null; sha256: string | null }>;
  results: Array<{ seq: number; code: string; label: string; value: string; severity: string | null }>;
  gates: Array<{ seq: number; gate: OwnerGate; about: string }>;
  events: number; digest: string; verified: boolean; issues: string[];
}

/** One record as the Owner reads it. Computed from the events alone: nothing in it is a field somebody filled in. */
export function summariseWork(r: WorkRecord): WorkSummary {
  const issues = verifyWork(r);
  const first = detailOf(r.events[0]);
  const end = r.events[r.events.length - 1];
  const closed = end.type === 'task.finished';
  const runs = commandsOf(r);
  const def = first.definition as { path?: unknown; sha256?: unknown } | undefined;
  const of = (t: WorkEventType) => r.events.filter((e) => e.type === t);
  return {
    taskId: r.taskId, agentId: String(r.events[0].agentId), title: String(first.title ?? ''), assignment: String(first.assignment ?? ''),
    executor: String(first.executor ?? ''), definition: def ? { path: String(def.path), sha256: String(def.sha256) } : null,
    confidential: first.confidential === true, baseCommit: typeof first.baseCommit === 'string' ? first.baseCommit : null,
    state: closed ? end.code as WorkOutcome : r.events.length === 1 ? 'ASSIGNED' : 'WORKING',
    reason: closed ? String(detailOf(end).reason ?? '') || null : null,
    ...assignmentOf(r), verdict: overallVerdict(r), verdicts: verdictsOf(r), integration: integrationOf(r),
    assignedAt: String(first.at ?? ''), finishedAt: closed ? String(detailOf(end).at ?? '') : null,
    commands: runs, commandMs: runs.reduce((n, c) => n + c.ms, 0),
    refused: of('command.refused').map((e) => ({ seq: e.seq, code: String(e.code), label: String(detailOf(e).label ?? '') })),
    checks: checksOf(r).map((c) => ({ label: c.label, ok: c.ok, exitCode: c.exitCode, runs: c.runs, seq: c.seq, finishedAt: c.finishedAt })),
    artifacts: of('artifact.recorded').map((e) => { const d = detailOf(e); return { seq: e.seq, kind: String(e.code) as ArtifactKind, label: String(d.label ?? ''), ref: typeof d.ref === 'string' ? d.ref : null, sha256: typeof d.sha256 === 'string' ? d.sha256 : null }; }),
    results: of('result.recorded').map((e) => { const d = detailOf(e); return { seq: e.seq, code: String(e.code), label: String(d.label ?? ''), value: String(d.value ?? ''), severity: typeof d.severity === 'string' ? d.severity : null }; }),
    gates: of('gate.waiting').map((e) => ({ seq: e.seq, gate: String(e.code) as OwnerGate, about: String(detailOf(e).about ?? '') })),
    events: r.events.length, digest: r.digest, verified: issues.length === 0, issues,
  };
}
