// Familista — the recorder of real office work, from the command line
// ─────────────────────────────────────────────────────────────────────────────
//   FAMILISTA_ENV=LAB npm run lab:office-work -- assign <task-id> --agent <office-agent-id> --definition <.claude/agents/x.md>
//                                                 --title <text> --assignment <text> [--confidential]
//   … -- run <task-id> --label <text> [--check] [--expect <exit-code>] [--timeout <minutes>] -- <command> [args…]
//   … -- artifact <task-id> --kind <KIND> --label <text> (--file <path> | --ref <commit, branch or address>)
//   … -- result <task-id> --code <CODE> --label <text> --value <text> [--severity <text>]
//   … -- gate <task-id> --gate <GATE> --about <text>
//   … -- finish <task-id> --outcome SUCCEEDED|FAILED|BLOCKED [--reason <text>]
//   … -- show <task-id> | verify <task-id> | list
//   … -- publish <task-id>
//
// `run` starts the command itself, with no shell, and records when it started
// and ended, its exit code and the digest of everything it printed. The full
// output stays in the task's own folder, which git ignores (.work, or
// FAMILISTA_OFFICE_WORK_DIR). Before each command it checks the LAB kill switch,
// the list of commands no office agent runs, and that any database address in the
// environment is on this machine.
//
// A confidential task's command lines and result texts stay out of its record:
// the record holds the label the agent gave and a digest of the line.
//
// `publish` copies a closed, verified record to src/platform/office/work/, where
// the office shows it in every environment and a review sees it. A confidential
// record is never published: the office shows it in the Lab only.
//
// Exit codes: `run` returns the command's own; otherwise 0 done, 2 refused, 1 could not run.

import { spawn, spawnSync } from 'child_process';
import { createHash, randomBytes } from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { currentEnvironment } from '../../src/platform/environment';
import { officeAgentRegistry } from '../../src/platform/office/organisation';
import { DEFAULT_EXECUTIONS_DIR } from '../orchestrator/execution';
import { forbiddenCommand, localDatabase } from './guard';
import {
  ARTIFACT_KINDS, outcomeIssues, OWNER_GATES, summariseWork, verifyWork, withEvent,
  WORK_OUTCOMES, type WorkRecord,
} from '../../src/platform/office/work';

const ROOT = path.resolve(__dirname, '..', '..');
const DIR = process.env.FAMILISTA_OFFICE_WORK_DIR || path.join(__dirname, '.work');
const PUBLISHED = path.join(ROOT, 'src', 'platform', 'office', 'work');

const out = (s = ''): void => { process.stdout.write(`${s}\n`); };
function refuse(code: string, message: string): never { process.stderr.write(`refused ${code}: ${message}\n`); process.exit(2); }
const now = (): string => new Date().toISOString();
const sha = (b: Buffer | string): string => createHash('sha256').update(b).digest('hex');

const argv = process.argv.slice(2);
const split = argv.indexOf('--');
const own = split >= 0 ? argv.slice(0, split) : argv;
const command = split >= 0 ? argv.slice(split + 1) : [];
const [verb, taskId = ''] = own;
const has = (n: string): boolean => own.includes(`--${n}`);
function flag(n: string, required = true): string {
  const i = own.indexOf(`--${n}`);
  const v = i >= 0 ? own[i + 1] : undefined;
  if (v === undefined || v.startsWith('--')) { if (required) refuse('ARGUMENT', `--${n} is required`); return ''; }
  return v;
}

if (currentEnvironment() !== 'LAB') refuse('ENVIRONMENT_NOT_LAB', `office work is recorded in the Lab only; this process is ${currentEnvironment()}`);
if (verb !== 'list' && !/^[A-Z][A-Z0-9-]{2,40}$/.test(taskId)) refuse('TASK_ID', 'a task id is 3 to 41 capitals, digits and dashes');

const folder = path.join(DIR, taskId);
const file = path.join(folder, 'record.json');
const load = (): WorkRecord => {
  if (!fs.existsSync(file)) refuse('NO_RECORD', `${taskId} is not assigned`);
  const r = JSON.parse(fs.readFileSync(file, 'utf8')) as WorkRecord;
  const issues = verifyWork(r);
  if (issues.length) refuse('RECORD_INVALID', issues.join(', '));
  return r;
};
const save = (r: WorkRecord): void => {
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(`${file}.tmp`, `${JSON.stringify(r, null, 1)}\n`);
  fs.renameSync(`${file}.tmp`, file);
};
/** One more event on the record as it stands now. Commands of one task may overlap, so read and write happen under a lock. */
function append(e: Parameters<typeof withEvent>[2]): void {
  const lock = `${file}.lock`;
  const until = Date.now() + 10_000;
  for (;;) {
    try { fs.closeSync(fs.openSync(lock, 'wx')); break; } catch {
      if (Date.now() > until) refuse('LOCKED', `${lock} is held; remove it if no other command of this task is running`);
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
    }
  }
  try { save(withEvent(load(), taskId, e)); } finally { fs.rmSync(lock, { force: true }); }
}
const first = (r: WorkRecord): Record<string, unknown> => JSON.parse(r.events[0].detail) as Record<string, unknown>;
const agentOf = (r: WorkRecord): string => String(r.events[0].agentId);
const head = (cwd: string): string | null => {
  const g = spawnSync('git', ['rev-parse', 'HEAD'], { cwd, encoding: 'utf8' });
  return g.status === 0 ? g.stdout.trim() : null;
};
/** The LAB kill switch as the Lab last left it (orchestrator/execute-cli.ts). Unreadable counts as engaged. */
function stopped(): string | null {
  const f = path.join(process.env.FAMILISTA_LAB_EXECUTIONS_DIR || DEFAULT_EXECUTIONS_DIR, 'kill-switch.json');
  if (!fs.existsSync(f)) return null;
  try {
    const s = JSON.parse(fs.readFileSync(f, 'utf8')) as { engaged?: unknown; reason?: unknown };
    return s.engaged === true ? String(s.reason ?? 'engaged in the Lab') : null;
  } catch { return 'the LAB kill switch state could not be read'; }
}

async function run(): Promise<number> {
  const r = load();
  const label = flag('label');
  if (!command.length) refuse('ARGUMENT', 'a command follows --');
  const line = command.join(' ');
  const secret = first(r).confidential === true;
  const agentId = agentOf(r);
  const said = secret ? { commandSha256: sha(line) } : { command: line };
  const deny = (code: string, why: string): never => { append({ type: 'command.refused', agentId, code, detail: { at: now(), label, ...said, why } }); return refuse(code, why); };
  const halt = stopped();
  if (halt) deny('STOPPED', halt);
  const bad = forbiddenCommand(line);
  if (bad) deny(bad, 'no office agent runs this command; it is the Owner\'s');
  for (const [k, v] of Object.entries(process.env)) if (/DATABASE_URL$|^DIRECT_URL$/.test(k) && !localDatabase(v)) deny('DATABASE_NOT_LOCAL', `${k} points outside this machine`);

  fs.mkdirSync(path.join(folder, 'logs'), { recursive: true });
  // A name of its own: the event's number is known only when the command ends, and another may have ended before it.
  const startedAt = now();
  const log = path.join('logs', `${startedAt.replace(/[-:.]/g, '')}-${randomBytes(3).toString('hex')}.log`);
  const stream = fs.createWriteStream(path.join(folder, log), { flags: 'wx' });
  stream.write(`$ ${line}\n`);
  const hash = createHash('sha256');
  let bytes = 0;
  const t0 = Date.now();
  const commit = head(process.cwd());
  const minutes = Number(flag('timeout', false) || 30);
  const child = spawn(command[0], command.slice(1), { stdio: ['ignore', 'pipe', 'pipe'] });
  const take = (to: NodeJS.WriteStream) => (b: Buffer): void => { hash.update(b); bytes += b.length; stream.write(b); to.write(b); };
  child.stdout.on('data', take(process.stdout));
  child.stderr.on('data', take(process.stderr));
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; child.kill('SIGKILL'); }, minutes * 60_000);
  const exitCode = await new Promise<number | null>((done) => { child.on('error', () => done(127)); child.on('close', (c) => done(c)); });
  clearTimeout(timer);
  await new Promise<void>((done) => { stream.end(done); });
  append({ type: 'command.finished', agentId, code: exitCode === null ? 'KILLED' : null, detail: {
    label, ...said, check: has('check'), expect: Number(flag('expect', false) || 0), exitCode, startedAt, finishedAt: now(), ms: Date.now() - t0,
    outputSha256: hash.digest('hex'), outputBytes: bytes, log, commit, ...(timedOut ? { timedOut: true } : {}),
  } });
  return exitCode ?? 1;
}

function show(r: WorkRecord): void {
  const s = summariseWork(r);
  out(`${s.taskId}  ${s.state}${s.reason ? `: ${s.reason}` : ''}`);
  out(`  ${s.agentId}  ${s.title}${s.confidential ? '  (confidential)' : ''}`);
  out(`  assigned ${s.assignedAt}   finished ${s.finishedAt ?? '-'}   ${s.commands.length} commands, ${Math.round(s.commandMs / 1000)} s`);
  for (const c of s.checks) out(`  check     ${c.ok ? 'PASS' : 'FAIL'}  ${c.label}  (exit ${c.exitCode}, ${c.runs} run${c.runs === 1 ? '' : 's'}, event ${c.seq})`);
  for (const a of s.artifacts) out(`  artifact  ${a.kind}  ${a.label}  ${a.ref ?? ''} ${a.sha256 ? a.sha256.slice(0, 16) : ''}`);
  for (const x of s.results) out(`  result    ${x.code}${x.severity ? ` ${x.severity}` : ''}  ${x.label}: ${x.value}`);
  for (const x of s.refused) out(`  refused   ${x.code}  ${x.label}`);
  for (const g of s.gates) out(`  waits     ${g.gate}  ${g.about}`);
  out(`  ${s.events} events   ${s.verified ? 'verified' : `NOT VERIFIED: ${s.issues.join(', ')}`}   ${s.digest.slice(0, 16)}`);
}

async function main(): Promise<number> {
  switch (verb) {
    case 'assign': {
      if (fs.existsSync(file)) refuse('ALREADY_ASSIGNED', `${taskId} has a record`);
      const agentId = flag('agent');
      if (!officeAgentRegistry().get(agentId)) refuse('AGENT_UNKNOWN', `the office has no agent "${agentId}"`);
      const def = flag('definition');
      const abs = path.join(ROOT, def);
      if (!/^\.claude\/agents\/[a-z0-9-]+\.md$/.test(def) || !fs.existsSync(abs)) refuse('DEFINITION', 'the agent\'s definition is a file under .claude/agents/');
      save(withEvent(null, taskId, { type: 'task.assigned', agentId, detail: {
        at: now(), title: flag('title'), assignment: flag('assignment'), executor: 'CLAUDE_CODE_AGENT',
        definition: { path: def, sha256: sha(fs.readFileSync(abs)) }, confidential: has('confidential'), baseCommit: head(process.cwd()),
      } }));
      show(load());
      return 0;
    }
    case 'run': return run();
    case 'artifact': {
      const r = load();
      const kind = flag('kind');
      if (!(ARTIFACT_KINDS as readonly string[]).includes(kind)) refuse('ARGUMENT', `--kind is one of ${ARTIFACT_KINDS.join(', ')}`);
      const from = flag('file', false);
      const ref = flag('ref', false);
      if (!from && !ref) refuse('ARGUMENT', '--file or --ref is required');
      if (from && !fs.existsSync(from)) refuse('NO_FILE', `${from} does not exist`);
      const content = from ? fs.readFileSync(from) : null;
      if (content && !content.length) refuse('EMPTY_FILE', `${from} is empty`);
      append({ type: 'artifact.recorded', agentId: agentOf(r), code: kind, detail: {
        at: now(), label: flag('label'), ...(content ? { sha256: sha(content), bytes: content.length } : {}), ...(ref ? { ref } : {}) } });
      return 0;
    }
    case 'result': {
      const r = load();
      append({ type: 'result.recorded', agentId: agentOf(r), code: flag('code'), detail: { at: now(), label: flag('label'), value: flag('value'), ...(flag('severity', false) ? { severity: flag('severity') } : {}) } });
      return 0;
    }
    case 'gate': {
      const r = load();
      const gate = flag('gate');
      if (!(OWNER_GATES as readonly string[]).includes(gate)) refuse('ARGUMENT', `--gate is one of ${OWNER_GATES.join(', ')}`);
      append({ type: 'gate.waiting', agentId: agentOf(r), code: gate, detail: { at: now(), about: flag('about') } });
      return 0;
    }
    case 'finish': {
      const r = load();
      const outcome = flag('outcome');
      if (!(WORK_OUTCOMES as readonly string[]).includes(outcome)) refuse('ARGUMENT', `--outcome is one of ${WORK_OUTCOMES.join(', ')}`);
      const reason = flag('reason', false);
      if (outcome === 'SUCCEEDED') { const why = outcomeIssues(r); if (why.length) refuse('SUCCESS_NOT_EARNED', why.join(', ')); }
      else if (!reason) refuse('ARGUMENT', `${outcome} needs --reason`);
      append({ type: 'task.finished', agentId: agentOf(r), code: outcome, detail: { at: now(), ...(reason ? { reason } : {}) } });
      show(load());
      return 0;
    }
    case 'show': show(load()); return 0;
    case 'verify': {
      const r = load();
      const missing = r.events.filter((e) => e.type === 'command.finished').filter((e) => {
        const d = JSON.parse(e.detail) as { log?: string; outputSha256?: string };
        const p = path.join(folder, String(d.log));
        if (!fs.existsSync(p)) return true;
        const text = fs.readFileSync(p);
        return sha(text.subarray(text.indexOf(10) + 1)) !== d.outputSha256;
      }).map((e) => e.seq);
      if (missing.length) refuse('LOG_CHANGED', `the output of event ${missing.join(', ')} is missing or not what was recorded`);
      out(`${taskId} verified: ${r.events.length} events, every log as recorded`);
      return 0;
    }
    case 'list':
      for (const d of fs.existsSync(DIR) ? fs.readdirSync(DIR).sort() : []) {
        const f = path.join(DIR, d, 'record.json');
        if (fs.existsSync(f)) { const s = summariseWork(JSON.parse(fs.readFileSync(f, 'utf8')) as WorkRecord); out(`${s.taskId.padEnd(16)} ${s.state.padEnd(10)} ${s.agentId.padEnd(30)} ${s.title}`); }
      }
      return 0;
    case 'publish': {
      const r = load();
      if (r.events[r.events.length - 1].type !== 'task.finished') refuse('NOT_FINISHED', `${taskId} is still open`);
      if (first(r).confidential === true) refuse('CONFIDENTIAL', `${taskId} stays in the Lab: this repository is public`);
      fs.mkdirSync(PUBLISHED, { recursive: true });
      fs.writeFileSync(path.join(PUBLISHED, `${taskId.toLowerCase()}.json`), `${JSON.stringify(r, null, 1)}\n`);
      out(`published src/platform/office/work/${taskId.toLowerCase()}.json`);
      return 0;
    }
    default: return refuse('COMMAND', `"${verb ?? ''}" is not a command`);
  }
}

main().then((code) => process.exit(code), (err: unknown) => { process.stderr.write(`${(err as Error)?.message ?? String(err)}\n`); process.exit(1); });
