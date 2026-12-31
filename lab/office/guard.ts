// What no office agent does: the commands never started, and the files a role may not change
// ─────────────────────────────────────────────────────────────────────────────
// Kept in the Lab with the recorder: the server runs no command, and no file of it
// names a way to start a workflow (cyber-defense: office-dispatch-workflow-contained).
//
// Asked twice: by the hook in each agent's definition, before Claude Code runs a
// tool (agent-hook.js, agent-call.ts), and by the recorder, before it starts a command and when it
// is given a commit (work-cli.ts).
//
// Pure: no clock, no I/O.

import { ENGINEERING_TEAM, LEAD, mayWrite, type EngineeringRole } from '../../src/platform/office/team';

/** Commands an office agent never runs, whoever asks. A guard on the recorder, not a sandbox: GitHub and Render enforce their own locks. */
export const FORBIDDEN_COMMANDS: ReadonlyArray<{ code: string; pattern: RegExp }> = Object.freeze([
  { code: 'MERGE', pattern: /\bpulls\/\d+\/merge\b|\bpr\s+merge\b|\bauto_merge\b/ },
  { code: 'DEPLOY', pattern: /\/dispatches\b|\bworkflow\s+run\b|\/rerun|RENDER_DEPLOY_HOOK|api\.render\.com|pending_deployments/ },
  { code: 'DATABASE_PUSH', pattern: /\bdb\s+push\b|--accept-data-loss/ },
  { code: 'PUSH_TO_MAIN', pattern: /\bgit\s+push\b.*(\s|:)(refs\/heads\/)?main\b|\bgit\s+push\b.*(--force|\s-f\b)/ },
  { code: 'CHANGE_PERMISSIONS', pattern: /\/rulesets\b.*-X\s*(PUT|POST|DELETE)|-X\s*(PUT|POST|DELETE).*\/(rulesets|collaborators|environments)\b/ },
  { code: 'PRODUCTION_DATABASE', pattern: /neon\.tech/ },
  { code: 'PRODUCTION', pattern: /onrender\.com/ },
]);

export const forbiddenCommand = (line: string): string | null => FORBIDDEN_COMMANDS.find((f) => f.pattern.test(line))?.code ?? null;

const PUSH = /\bgit\s+(?:-{1,2}\S+\s+(?:[^-\s]\S*\s+)?)*push\b/;
const WRITES_GITHUB = /\bgh\s+api\b.*(-X|--method)\s*=?\s*(POST|PUT|PATCH|DELETE)\b|\bgh\s+api\b.*\s(-f|-F|--field|--raw-field|--input)\b/;
/** The recorder's own verbs. Whoever does the work neither hands it out nor judges it. */
const RECORDER_VERB = /(?:lab:office-work(?:\s+--)?|work-cli(?:\.ts)?)\s+([a-z]+)\b/g;
const LEADS_VERBS = ['assign', 'integrate', 'publish'];
const DATABASE_ADDRESS = /postgres(?:ql)?:\/\/[^\s'"]+/g;
/** Why this role may not run this line, or null. One pair of hands publishes: only the lead pushes, and only the Owner's own words open or merge. */
export function forbiddenFor(role: EngineeringRole, line: string): string | null {
  const always = forbiddenCommand(line);
  if (always) return always;
  if (role.role !== LEAD.role && PUSH.test(line)) return 'PUSH_IS_THE_LEADS';
  if (WRITES_GITHUB.test(line)) return 'WRITES_TO_GITHUB';
  for (const [, verb] of line.matchAll(RECORDER_VERB)) {
    if (role.role !== LEAD.role && LEADS_VERBS.includes(verb)) return 'ASSIGNING_IS_THE_LEADS';
    if (verb === 'verdict' && !ENGINEERING_TEAM.some((r) => r.verifiedBy === role.role)) return 'JUDGING_IS_THE_VERIFIERS';
  }
  for (const a of line.match(DATABASE_ADDRESS) ?? []) if (!localDatabase(a)) return 'DATABASE_NOT_LOCAL';
  return null;
}

/** Why this role may not edit a file, or null. `inRepository` is its path from the root of the checkout it lies in, null outside any. */
export function forbiddenEdit(role: EngineeringRole, inRepository: string | null, inTemporary: boolean): string | null {
  if (inRepository !== null) return mayWrite(role, inRepository) ? null : 'OUTSIDE_SCOPE';
  return inTemporary ? null : 'OUTSIDE_REPOSITORY';
}

/** Only a database on this machine: no agent's command is started with an address that points anywhere else. */
export function localDatabase(url: string | undefined): boolean {
  if (!url) return true;
  try { return ['127.0.0.1', 'localhost', '::1', '[::1]'].includes(new URL(url).hostname); } catch { return false; }
}
