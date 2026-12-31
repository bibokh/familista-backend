// The engineering organisation: nine roles, what each may touch, who checks whom, and how far each has proved itself
// ─────────────────────────────────────────────────────────────────────────────
// The nine roles are the Owner's decision of 31 December 2026 and change only by
// another one. Each is one office agent identity (organisation.ts) and one Claude
// Code agent definition (.claude/agents/). They work in a session the Owner opens;
// the server starts none of them.
//
//   Owner ─► order ─► Solution Architect ─► tasks ─► the engineers
//                            ▲                          │ commit, checks
//                            └── verdict ◄── QA ◄───────┘
//                     integration ─► Owner (merge, migration, deployment)
//
// `writes` is what a role may change. It is enforced twice: before an edit, by the
// hook in the agent's own definition (lab/office/agent-hook.js), and when a commit
// is recorded, by the recorder (lab/office/work-cli.ts), which reads the commit's
// files from git. A role with no `writes` reports and changes nothing.
//
// Database engineering, DevOps, documentation and integration are not roles of
// their own: `carries` says who answers for each.
//
// How far a role has got is computed from verified records and never typed in:
//
//   CONFIGURED    it has an identity, a definition and limits; nothing has run
//   EXECUTABLE    it has run at least one command through the recorder
//   TESTED        it closed a task as SUCCEEDED: a result, and every check passed
//   OPERATIONAL   its verifier, another agent, judged such a task PASS on every
//                 criterion. Only this one says the role does its work
//
// Pure: no clock, no I/O, and nothing imported that runs, so the hook loads fast.

import type { WorkSummary } from './work';

export const ENGINEERING_ROLES = ['ARCHITECT', 'FRONTEND', 'BACKEND', 'DESIGN', 'MOBILE', 'QA', 'ML', 'EMBEDDED', 'SECURITY'] as const;
export type EngineeringRoleId = typeof ENGINEERING_ROLES[number];
export type RoleStatus = 'CONFIGURED' | 'EXECUTABLE' | 'TESTED' | 'OPERATIONAL';

export interface EngineeringRole {
  role: EngineeringRoleId;
  title: string;
  agentId: string;
  /** The office department it works in (organisation.ts). */
  department: string;
  definition: string;
  /** Definitions its earlier records name. */
  formerDefinitions: string[];
  /** Path prefixes, from the repository's root. */
  writes: string[];
  verifiedBy: EngineeringRoleId;
  /** Essential responsibilities that are not a role of their own. */
  carries: string[];
}

const TESTS = ['tests/'];
const SCREENS = ['public/', 'tools/components/', 'scripts/i18n-baseline.json', 'scripts/i18n-same-as-english.json', ...TESTS];
const DEVICE_CODE = ['src/fusion/', 'src/gps/', 'src/vision/camera-', 'src/services/device-', 'src/controllers/device-', 'src/controllers/sensor-ingest', 'src/controllers/telemetry',
  'src/controllers/gps-status', 'src/routes/device-', 'src/routes/telemetry', 'src/middleware/device-auth', 'src/security/device-', 'src/fabric/producers/devices', 'src/fabric/secrets/device-'];

const R = (r: Omit<EngineeringRole, 'definition' | 'formerDefinitions'> & { file: string; formerly?: string[] }): EngineeringRole => {
  const { file, formerly = [], ...rest } = r;
  return { ...rest, definition: `.claude/agents/${file}.md`, formerDefinitions: formerly.map((f) => `.claude/agents/${f}.md`) };
};

export const ENGINEERING_TEAM: readonly EngineeringRole[] = Object.freeze([
  R({ role: 'ARCHITECT', title: 'Solution Architect & Team Leader', agentId: 'platform.office-architect', department: 'software-engineering', file: 'solution-architect', verifiedBy: 'QA',
    writes: ['.github/', 'docs/', 'infra/', 'lab/', 'scripts/', 'tools/', 'src/platform/office/', 'src/infra/', 'src/cyber-defense/generated/', 'src/design-system/generated/', 'package.json', 'package-lock.json',
      'tsconfig', 'jest.config.ts', 'Dockerfile', 'docker-compose.yml', ...TESTS],
    carries: ['Integration', 'DevOps', 'Documentation'] }),
  R({ role: 'FRONTEND', title: 'Frontend Developer', agentId: 'platform.office-frontend', department: 'software-engineering', file: 'frontend-developer', verifiedBy: 'QA',
    writes: [...SCREENS, 'client/', 'frontend/'], carries: [] }),
  R({ role: 'BACKEND', title: 'Backend Developer', agentId: 'platform.office-engineering', department: 'software-engineering', file: 'backend-developer', formerly: ['software-engineer'], verifiedBy: 'QA',
    writes: ['src/', 'prisma/', 'scripts/', 'docs/', ...TESTS], carries: ['Database engineering'] }),
  R({ role: 'DESIGN', title: 'UI/UX Designer', agentId: 'platform.office-design', department: 'design', file: 'ui-ux-designer', formerly: ['product-designer'], verifiedBy: 'QA',
    writes: SCREENS, carries: [] }),
  R({ role: 'MOBILE', title: 'Mobile Developer', agentId: 'platform.office-mobile', department: 'software-engineering', file: 'mobile-developer', verifiedBy: 'QA',
    writes: [...SCREENS, 'mobile/'], carries: [] }),
  R({ role: 'QA', title: 'QA Engineer', agentId: 'platform.office-quality', department: 'quality-assurance', file: 'qa-engineer', verifiedBy: 'ARCHITECT', writes: [], carries: [] }),
  R({ role: 'ML', title: 'Machine Learning Engineer', agentId: 'platform.office-ml', department: 'ai-engineering', file: 'machine-learning-engineer', verifiedBy: 'QA',
    writes: ['src/algorithms/', 'src/vision/', 'src/vision-platform/', 'src/intelligence/', 'lab/algorithms/', 'python/', 'docs/', ...TESTS], carries: [] }),
  R({ role: 'EMBEDDED', title: 'Embedded Systems Engineer', agentId: 'platform.office-embedded', department: 'hardware-iot', file: 'embedded-systems-engineer', verifiedBy: 'QA',
    writes: ['firmware/', 'python/familista_fusion/adapters/', 'docs/', ...DEVICE_CODE, ...TESTS], carries: [] }),
  R({ role: 'SECURITY', title: 'Security Engineer', agentId: 'platform.office-security', department: 'cybersecurity', file: 'security-engineer', verifiedBy: 'QA', writes: [], carries: [] }),
]);

/** What no agent changes, whatever its role: the rules it works under. They change in a pull request the Owner reviews. */
export const RULES_NOT_THEIRS: readonly string[] = Object.freeze(['.claude/', 'CLAUDE.md', 'lab/office/', 'src/platform/office/team.ts', 'src/platform/office/work.ts']);
/** A commit that touches one of these also waits for the Owner to apply it (decision D2). */
export const MIGRATION_PATHS: readonly string[] = Object.freeze(['prisma/migrations/', 'prisma/schema.prisma']);

export const roleOf = (role: EngineeringRoleId): EngineeringRole => ENGINEERING_TEAM.find((r) => r.role === role)!;
export const roleOfAgent = (agentId: string): EngineeringRole | null => ENGINEERING_TEAM.find((r) => r.agentId === agentId) ?? null;
/** By the name its definition carries, which is also the name Claude Code starts it under. */
export const roleNamed = (name: string): EngineeringRole | null => ENGINEERING_TEAM.find((r) => r.definition === `.claude/agents/${name}.md`) ?? null;
export const LEAD: EngineeringRole = roleOf('ARCHITECT');

const under = (file: string, prefixes: readonly string[]): boolean => prefixes.some((p) => file.startsWith(p));
/** Whether a role may change a file, given by its path from the repository's root. */
export function mayWrite(role: EngineeringRole, file: string): boolean {
  if (!file || file.startsWith('/') || file.split('/').includes('..')) return false;
  return under(file, role.writes) && !under(file, RULES_NOT_THEIRS);
}
export const outsideScope = (role: EngineeringRole, files: readonly string[]): string[] => files.filter((f) => !mayWrite(role, f));
export const touchesMigration = (files: readonly string[]): boolean => files.some((f) => under(f, MIGRATION_PATHS));

type S = WorkSummary;
/** The verification that counts for a task: its own verifier's, closed as done, and bound to the record as it stands. */
export function verificationOf(task: S, all: readonly S[]): S | null {
  const verifier = roleOfAgent(task.agentId)?.verifiedBy;
  if (!verifier) return null;
  const by = roleOf(verifier).agentId;
  return all.filter((v) => v.verified && v.kind === 'VERIFICATION' && v.state === 'SUCCEEDED' && v.agentId === by && v.agentId !== task.agentId
    && v.verifies?.taskId === task.taskId && v.verifies.digest === task.digest).sort((a, b) => String(a.finishedAt).localeCompare(String(b.finishedAt))).pop() ?? null;
}
export const isConfirmed = (task: S, all: readonly S[]): boolean => task.verified && task.state === 'SUCCEEDED' && verificationOf(task, all)?.verdict === 'PASS';

/** A task whose work may be joined: confirmed itself, or put right by a later one that is. */
export function isSettled(task: S, all: readonly S[], seen: readonly string[] = []): boolean {
  if (isConfirmed(task, all)) return true;
  return all.some((t) => t.corrects === task.taskId && !seen.includes(t.taskId) && isSettled(t, all, [...seen, task.taskId]));
}

export interface RoleEvidence {
  assigned: number; succeeded: number; failed: number; blocked: number; open: number;
  /** Succeeded tasks its verifier judged PASS, and those it judged FAIL. */
  confirmed: number; refuted: number;
  checksPassed: number; checksTotal: number; commands: number; commandMs: number;
  /** Failures this role found in others' work, as a verifier. */
  defectsFound: number;
  lastTask: string | null; lastAt: string | null;
}
export interface RoleStanding { role: EngineeringRoleId; status: RoleStatus; evidence: RoleEvidence }

export function standingOf(role: EngineeringRole, all: readonly S[]): RoleStanding {
  const own = all.filter((r) => r.verified && r.agentId === role.agentId);
  const done = own.filter((r) => r.state === 'SUCCEEDED');
  const confirmed = done.filter((r) => isConfirmed(r, all)).length;
  const latest = [...own].sort((a, b) => (a.finishedAt ?? a.assignedAt).localeCompare(b.finishedAt ?? b.assignedAt)).pop() ?? null;
  const n = (f: (r: S) => number): number => own.reduce((t, r) => t + f(r), 0);
  const commands = n((r) => r.commands.length);
  return {
    role: role.role,
    status: confirmed > 0 ? 'OPERATIONAL' : done.length > 0 ? 'TESTED' : commands > 0 ? 'EXECUTABLE' : 'CONFIGURED',
    evidence: {
      assigned: own.length, succeeded: done.length, failed: own.filter((r) => r.state === 'FAILED').length, blocked: own.filter((r) => r.state === 'BLOCKED').length,
      open: own.filter((r) => r.state === 'ASSIGNED' || r.state === 'WORKING').length,
      confirmed, refuted: done.filter((r) => verificationOf(r, all)?.verdict === 'FAIL').length,
      checksPassed: n((r) => r.checks.filter((c) => c.ok).length), checksTotal: n((r) => r.checks.length), commands, commandMs: n((r) => r.commandMs),
      defectsFound: n((r) => r.verdicts.filter((v) => v.verdict === 'FAIL').length),
      lastTask: latest?.taskId ?? null, lastAt: latest ? latest.finishedAt ?? latest.assignedAt : null,
    },
  };
}

/** The nine, in the Owner's order, each with what its records show. */
export const teamStanding = (all: readonly S[]): RoleStanding[] => ENGINEERING_TEAM.map((r) => standingOf(r, all));
