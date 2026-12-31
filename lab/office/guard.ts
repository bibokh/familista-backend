// What the recorder never starts, whoever asks
// ─────────────────────────────────────────────────────────────────────────────
// Kept in the Lab with the recorder: the server runs no command, and no file of it
// names a way to start a workflow (cyber-defense: office-dispatch-workflow-contained).
//
// Pure: no clock, no I/O.

/** Commands an office agent never runs, whoever asks. A guard on the recorder, not a sandbox: GitHub and Render enforce their own locks. */
export const FORBIDDEN_COMMANDS: ReadonlyArray<{ code: string; pattern: RegExp }> = Object.freeze([
  { code: 'MERGE', pattern: /\bpulls\/\d+\/merge\b|\bpr\s+merge\b|\bauto_merge\b/ },
  { code: 'DEPLOY', pattern: /\/dispatches\b|\bworkflow\s+run\b|\/rerun|RENDER_DEPLOY_HOOK|api\.render\.com|pending_deployments/ },
  { code: 'DATABASE_PUSH', pattern: /\bdb\s+push\b|--accept-data-loss/ },
  { code: 'PUSH_TO_MAIN', pattern: /\bgit\s+push\b.*(\s|:)(refs\/heads\/)?main\b|\bgit\s+push\b.*(--force|\s-f\b)/ },
  { code: 'CHANGE_PERMISSIONS', pattern: /\/rulesets\b.*-X\s*(PUT|POST|DELETE)|-X\s*(PUT|POST|DELETE).*\/(rulesets|collaborators|environments)\b/ },
  { code: 'PRODUCTION_DATABASE', pattern: /neon\.tech/ },
]);

export const forbiddenCommand = (line: string): string | null => FORBIDDEN_COMMANDS.find((f) => f.pattern.test(line))?.code ?? null;

/** Only a database on this machine: no agent's command is started with an address that points anywhere else. */
export function localDatabase(url: string | undefined): boolean {
  if (!url) return true;
  try { return ['127.0.0.1', 'localhost', '::1', '[::1]'].includes(new URL(url).hostname); } catch { return false; }
}
