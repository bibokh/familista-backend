// What an engineering agent may do with a tool, judged before Claude Code runs it
// ─────────────────────────────────────────────────────────────────────────────
// agent-hook.js calls judgeCall() with the name of the agent's definition and the
// call Claude Code is about to make. The answer is null, or why not.
//
//   Bash                       the commands no office agent runs, and a push by anyone but the lead (guard.ts)
//   Edit, Write, NotebookEdit  only files the role may change (team.ts); outside any checkout, only temporary ones
//
// This limits a mistake; it is not a sandbox. A shell can write a file without the
// hook seeing which, so the recorder reads every commit's files from git and refuses
// one outside the role's scope, and GitHub and Render keep their own locks.

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { roleNamed } from '../../src/platform/office/team';
import { forbiddenEdit, forbiddenFor } from './guard';

/** The real place of a path that may not exist yet: a link in a folder above it is followed. */
function real(p: string): string {
  let at = path.resolve(p);
  const rest: string[] = [];
  while (!fs.existsSync(at)) {
    const up = path.dirname(at);
    if (up === at) break;
    rest.unshift(path.basename(at));
    at = up;
  }
  return path.join(fs.realpathSync(at), ...rest);
}
/** The path from the root of the checkout or worktree it lies in, or null outside any. */
function inCheckout(p: string): string | null {
  for (let at = path.dirname(p); ; at = path.dirname(at)) {
    if (fs.existsSync(path.join(at, '.git'))) return path.relative(at, p).split(path.sep).join('/');
    if (path.dirname(at) === at) return null;
  }
}

export function judgeCall(definition: string, input: string): string | null {
  const role = roleNamed(definition);
  if (!role) return `"${definition}" is not one of the engineering roles`;
  let call: { tool_name?: unknown; tool_input?: Record<string, unknown>; cwd?: unknown };
  try { call = JSON.parse(input) as typeof call; } catch { return 'the call could not be read'; }
  const args = call.tool_input ?? {};
  if (call.tool_name === 'Bash') {
    if (typeof args.command !== 'string') return 'the command could not be read';
    const code = forbiddenFor(role, args.command);
    return code ? `${code}: no command of the ${role.title}'s; it is the Owner's or the lead's` : null;
  }
  const target = args.file_path ?? args.notebook_path;
  if (typeof target !== 'string' || !target) return 'the file could not be read from the call';
  const at = real(path.isAbsolute(target) ? target : path.join(typeof call.cwd === 'string' ? call.cwd : process.cwd(), target));
  const inside = inCheckout(at);
  const temporary = at.startsWith(fs.realpathSync(os.tmpdir()) + path.sep);
  const code = forbiddenEdit(role, inside, temporary);
  return code ? `${code}: ${inside ?? at} is not the ${role.title}'s to change` : null;
}
