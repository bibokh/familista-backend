// Cyber Defense, Step 9 — the checks a GitHub Actions workflow must pass.
// ─────────────────────────────────────────────────────────────────────────────
// Pure text checks, shared by scripts/security-discover.js (which records the
// result as posture controls) and by the tests (which prove each check catches
// the pattern it exists for). No YAML parser: the checks read the workflow the
// way a reviewer does, and they must not depend on a transitive package.

'use strict';

/**
 * True when a `${{ }}` expression is expanded inside a `run:` script — the
 * pattern that turns an attacker-influenced value (a dispatch input, a branch
 * name, a PR title) into shell code. Values belong in `env:` and are read as
 * variables. Comment lines are ignored.
 */
function expressionInScript(src) {
  const lines = String(src || '').split('\n');
  let inRun = false;
  let runIndent = -1;
  for (const line of lines) {
    const indent = line.search(/\S/);
    if (inRun && indent !== -1 && indent <= runIndent) inRun = false;
    const m = /^(\s*)(?:-\s+)?run:\s*(.*)$/.exec(line);
    if (m) {
      if (/\$\{\{/.test(m[2])) return true;
      inRun = /^[|>]/.test(m[2]);
      runIndent = m[1].length;
      continue;
    }
    if (inRun && /\$\{\{/.test(line) && !/^\s*#/.test(line)) return true;
  }
  return false;
}

/** `permissions: contents: read` at the top, and no write scope anywhere. */
function leastPrivilege(src) {
  const s = String(src || '');
  return /^permissions:\s*\n\s+contents:\s*read\s*$/m.test(s) && !/:\s*write\b/.test(s);
}

/** Every `uses:` reference, with whether it is pinned to a full commit SHA. */
function actionRefs(src) {
  return [...String(src || '').matchAll(/uses:\s*([^\s#]+)/g)].map((m) => ({
    ref: m[1],
    pinned: /@[0-9a-f]{40}$/.test(m[1]),
  }));
}

/**
 * The ways a workflow could carry something through GitHub's shared cache into a
 * job that holds a secret; empty when there is none.
 *
 * A cache is an archive unpacked over the runner's disk, and every run started
 * from main may write the ones main's later runs restore. Two kinds of job
 * therefore stay away from it altogether:
 *   · one that holds a secret (it names an environment, or reads `secrets`);
 *   · one that runs code other than the commit the run belongs to (a checkout with
 *     its own `ref` or `repository`, or a git command that fetches one).
 * Not asking for a cache is not enough: code on the runner can ask by itself. So
 * the job also says `cache-mode: none`, which GitHub enforces. A job that holds a
 * secret and uses no action but the checkout has nothing that could ask.
 * What this cannot read (a job in another shape, a YAML alias) counts as a way in.
 */
function cacheExposures(src) {
  const text = String(src || '').split('\n').filter((l) => !/^\s*#/.test(l)).join('\n');
  const at = text.search(/^jobs:\s*$/m);
  if (at < 0) return ['no job could be read'];
  const head = text.slice(0, at);
  const body = text.slice(at).split('\n').slice(1).join('\n');
  const jobs = body.split(/^(?=\S| {1,2}\S)/m).filter((j) => j.trim());
  const found = [];
  if (/(?:^|[\s:[{,-])[&*][A-Za-z_][\w-]*\s*(?:#.*)?$/m.test(text)) found.push('a YAML alias hides what a job holds');
  const readsSecret = (t) => /\$\{\{(?:(?!\}\})[\s\S])*?\bsecrets\b/.test(t);
  const modeOf = (t, indent) => (new RegExp(`^ {${indent}}['"]?cache-mode['"]?\\s*:\\s*['"]?([\\w-]+)`, 'm').exec(t) || [])[1];
  for (const job of jobs) {
    const name = (/^ {2}([\w-]+):\s*(?:#.*)?$/.exec(job.split('\n')[0]) || [])[1];
    if (!name || !/^ {4}(?:runs-on|uses):/m.test(job)) { found.push(`${job.split('\n')[0].trim().slice(0, 40)}: a job that could not be read`); continue; }
    const mode = modeOf(job, 4) || modeOf(head, 0);
    if (mode && !['none', 'read'].includes(mode)) found.push(`${name}: declares cache-mode ${mode}`);
    const secret = readsSecret(job) || readsSecret(head) || /^ {4}['"]?(?:environment|secrets)['"]?\s*:/m.test(job);
    const otherCode = /(?:^|[\s{,])['"]?(?:ref|repository)['"]?\s*:/m.test(job) || /\bgit\s+(?:fetch|checkout|pull|switch|clone|worktree)\b|\bgh\s+(?:pr\s+checkout|repo\s+clone)\b/.test(job);
    if (!secret && !otherCode) continue;
    const what = secret ? 'holds a secret' : 'runs another commit';
    if (/uses:\s*['"]?actions\/cache(?:\/|@)|(?:^|[\s{,])['"]?cache(?:-from|-to)?['"]?\s*:/m.test(job)) found.push(`${name}: ${what} and asks for the shared cache`);
    const others = actionRefs(job).filter((r) => !/^['"]?actions\/checkout@/.test(r.ref));
    if (mode !== 'none' && (otherCode || others.length)) found.push(`${name}: ${what} without cache-mode: none`);
    if (others.filter((r) => /actions\/setup-node@/.test(r.ref)).length > (job.match(/package-manager-cache['"]?\s*:\s*false\b/g) || []).length) found.push(`${name}: ${what} and leaves setup-node's own caching on`);
  }
  return found;
}

module.exports = { expressionInScript, leastPrivilege, actionRefs, cacheExposures };
