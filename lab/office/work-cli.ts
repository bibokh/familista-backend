// Familista — the recorder of real office work, from the command line
// ─────────────────────────────────────────────────────────────────────────────
//   FAMILISTA_ENV=LAB npm run lab:office-work -- assign <order-id> --agent platform.office-architect --title <text> --assignment <text> --criterion <text>…
//   … -- assign <task-id> --agent <office-agent-id> --order <order-id> --title <text> --assignment <text> --criterion <text>… [--corrects <task-id>] [--confidential]
//   … -- assign <task-id> --agent <verifier's id> --order <order-id> --verifies <task-id> --title <text> --assignment <text>
//   … -- run <task-id> --label <text> [--check] [--expect <exit-code>] [--timeout <minutes>] -- <command> [args…]
//   … -- artifact <task-id> --kind <KIND> --label <text> (--file <path> | --ref <commit, branch or address>)
//   … -- result <task-id> --code <CODE> --label <text> --value <text> [--severity <text>]
//   … -- verdict <task-id> --criterion <number> --verdict PASS|FAIL|NOT_TESTED [--evidence <event number>] [--note <text>]
//   … -- integrate <order-id> --commit <sha>
//   … -- gate <task-id> --gate <GATE> --about <text>
//   … -- finish <task-id> --outcome SUCCEEDED|FAILED|BLOCKED [--reason <text>]
//   … -- show <task-id> | verify <task-id> | list | team
//   … -- publish <task-id>
//
// The way of work (src/platform/office/team.ts): the Owner's request is an order held
// by the Solution Architect. The other eight work on tasks of an open order, each
// with the criteria it must meet. A finished task is judged by its verifier, another
// agent, against those same criteria, each verdict resting on a command that verifier
// ran. `integrate` joins only commits so judged, and an order closes as succeeded
// only when every task is closed and a check passed on the joined commit.
//
// A commit is recorded only if git has it, it follows from where the task started and
// every file it changes is the role's to change. One that changes the database schema
// also records that the Owner has to apply the migration.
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
import { forbiddenFor, localDatabase } from './guard';
import { isConfirmed, isSettled, LEAD, mayWrite, outsideScope, roleOf, roleOfAgent, teamStanding, touchesMigration, type EngineeringRole } from '../../src/platform/office/team';
import { readRecordedWork } from '../../src/platform/office/work-store';
import {
  ARTIFACT_KINDS, outcomeIssues, OWNER_GATES, summariseWork, VERDICTS, verifyWork, withEvent,
  WORK_OUTCOMES, type WorkRecord, type WorkSummary,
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

/** Every value of a flag that may be given more than once. */
const flags = (n: string): string[] => own.flatMap((a, i) => (a === `--${n}` && own[i + 1] !== undefined && !own[i + 1].startsWith('--') ? [own[i + 1].trim()] : [])).filter(Boolean);

if (currentEnvironment() !== 'LAB') refuse('ENVIRONMENT_NOT_LAB', `office work is recorded in the Lab only; this process is ${currentEnvironment()}`);
if (verb !== 'list' && verb !== 'team' && !/^[A-Z][A-Z0-9-]{2,40}$/.test(taskId)) refuse('TASK_ID', 'a task id is 3 to 41 capitals, digits and dashes');

const folder = path.join(DIR, taskId);
const file = path.join(folder, 'record.json');
const read = (id: string): WorkRecord => {
  const f = path.join(DIR, id, 'record.json');
  if (!/^[A-Z][A-Z0-9-]{2,40}$/.test(id) || !fs.existsSync(f)) refuse('NO_RECORD', `${id} is not assigned`);
  const r = JSON.parse(fs.readFileSync(f, 'utf8')) as WorkRecord;
  const issues = verifyWork(r);
  if (issues.length) refuse('RECORD_INVALID', `${id}: ${issues.join(', ')}`);
  return r;
};
const load = (): WorkRecord => read(taskId);
/** Every record of this Lab that verifies. One that does not counts for nothing. */
const everyRecord = (): WorkSummary[] => (fs.existsSync(DIR) ? fs.readdirSync(DIR).sort() : []).flatMap((d) => {
  const f = path.join(DIR, d, 'record.json');
  if (!fs.existsSync(f)) return [];
  const s = summariseWork(JSON.parse(fs.readFileSync(f, 'utf8')) as WorkRecord);
  return s.verified && s.taskId === d ? [s] : [];
});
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
const git = (...args: string[]): string | null => {
  const g = spawnSync('git', args, { cwd: process.cwd(), encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  return g.status === 0 ? g.stdout.trim() : null;
};
const head = (): string | null => git('rev-parse', 'HEAD');
const follows = (from: string, to: string): boolean => git('merge-base', '--is-ancestor', from, to) !== null;
/** The files a commit changes since `from`, by git. Refuses a commit this checkout does not have, one that does not follow from there, and one that changes nothing. */
function changedSince(from: string, commit: string): string[] {
  if (!/^[0-9a-f]{40}$/.test(commit) || git('cat-file', '-e', `${commit}^{commit}`) === null) refuse('NO_COMMIT', `${commit} is not a full commit id in this checkout`);
  if (!follows(from, commit)) refuse('NOT_FROM_BASE', `${commit.slice(0, 10)} does not follow from ${from.slice(0, 10)}, where this work started`);
  // Without rename detection a moved file counts at both its old and its new place.
  const files = (git('diff', '--name-only', '--no-renames', '-z', from, commit) ?? '').split('\0').filter(Boolean);
  if (!files.length) refuse('EMPTY_COMMIT', `${commit.slice(0, 10)} changes nothing since ${from.slice(0, 10)}`);
  return files;
}
/** The role that holds a record. The office's other agents work objectives on the server and hold none. */
const roleOfRecord = (r: WorkRecord): EngineeringRole => roleOfAgent(agentOf(r)) ?? refuse('AGENT_UNKNOWN', `${agentOf(r)} is not one of the engineering roles`);
const commitOf = (s: WorkSummary): string | null => s.artifacts.filter((a) => a.kind === 'COMMIT').pop()?.ref ?? null;
/** The LAB kill switch as the Lab last left it (orchestrator/execute-cli.ts). Unreadable counts as engaged. */
function stopped(): string | null {
  const f = path.join(process.env.FAMILISTA_LAB_EXECUTIONS_DIR || DEFAULT_EXECUTIONS_DIR, 'kill-switch.json');
  if (!fs.existsSync(f)) return null;
  try {
    const s = JSON.parse(fs.readFileSync(f, 'utf8')) as { engaged?: unknown; reason?: unknown };
    return s.engaged === true ? String(s.reason ?? 'engaged in the Lab') : null;
  } catch { return 'the LAB kill switch state could not be read'; }
}

function assign(): number {
  if (fs.existsSync(file)) refuse('ALREADY_ASSIGNED', `${taskId} has a record`);
  const agentId = flag('agent');
  const role = roleOfAgent(agentId);
  if (!role || !officeAgentRegistry().get(agentId)) return refuse('AGENT_UNKNOWN', `"${agentId}" is not one of the engineering roles`);
  const abs = path.join(ROOT, role.definition);
  if (!fs.existsSync(abs)) refuse('DEFINITION', `${role.definition} does not exist`);
  const base = head();
  if (!base) refuse('NO_CHECKOUT', 'assign from the checkout the work starts in');

  const target = flag('verifies', false);
  const orderId = flag('order', false);
  const corrects = flag('corrects', false);
  let criteria = flags('criterion');
  let confidential = has('confidential');
  let verifies: { taskId: string; digest: string } | null = null;

  if (!orderId) {
    if (role.role !== LEAD.role || target) refuse('ORDER_REQUIRED', `a task belongs to an order the ${LEAD.title} holds: --order is required`);
  } else {
    const o = summariseWork(read(orderId));
    if (o.kind !== 'ORDER' || o.agentId !== LEAD.agentId) refuse('NOT_AN_ORDER', `${orderId} is a ${o.kind}, not an order`);
    // A closed order takes no more work. It can still be verified itself: until then nothing says it was led well.
    if (o.finishedAt && target !== orderId) refuse('ORDER_CLOSED', `${orderId} is closed`);
  }
  if (target) {
    const t = summariseWork(read(target));
    if (t.agentId === agentId) refuse('SAME_AGENT', 'nobody verifies their own work');
    const verifier = roleOfAgent(t.agentId)?.verifiedBy;
    if (verifier !== role.role) refuse('NOT_THE_VERIFIER', `${target} is verified by the ${verifier ? roleOf(verifier).title : 'Owner'}`);
    if (t.state !== 'SUCCEEDED') refuse('NOTHING_TO_VERIFY', `${target} is ${t.state}: only a task that claims success is verified`);
    if (t.kind !== 'ORDER' && t.order !== orderId) refuse('OTHER_ORDER', `${target} belongs to ${t.order ?? 'no order'}`);
    verifies = { taskId: target, digest: t.digest };
    confidential = confidential || t.confidential;
    // The criteria are the task's own, so none can be left out. Only the check of a verification states its own.
    if (t.kind !== 'VERIFICATION') { if (criteria.length) refuse('CRITERIA_ARE_SET', `${target} already states what it must meet`); criteria = t.criteria; }
  }
  if (corrects) {
    const c = summariseWork(read(corrects));
    if (c.agentId !== agentId || c.order !== orderId || c.kind !== 'TASK' || !c.finishedAt) refuse('CORRECTS', `${corrects} is not a closed task of the same role and order`);
  }
  if (!criteria.length) refuse('CRITERIA_REQUIRED', 'state what must be true at the end: --criterion, once for each');
  if (new Set(criteria).size !== criteria.length) refuse('CRITERIA_REPEATED', 'each criterion is stated once');

  save(withEvent(null, taskId, { type: 'task.assigned', agentId, detail: {
    at: now(), title: flag('title'), assignment: flag('assignment'), executor: 'CLAUDE_CODE_AGENT',
    definition: { path: role.definition, sha256: sha(fs.readFileSync(abs)) }, confidential, baseCommit: base,
    kind: target ? 'VERIFICATION' : orderId ? 'TASK' : 'ORDER', order: orderId || null, assignedBy: orderId ? LEAD.agentId : 'OWNER', criteria, verifies, corrects: corrects || null,
  } }));
  show(load());
  return 0;
}

/** A commit as a result: git has it, it follows from where the task started, and every file it changes is this role's to change. */
function commitDetail(r: WorkRecord, ref: string): Record<string, unknown> {
  const role = roleOfRecord(r);
  const files = changedSince(String(first(r).baseCommit), ref);
  const outside = outsideScope(role, files);
  if (outside.length) refuse('OUTSIDE_SCOPE', `not the ${role.title}'s to change: ${outside.slice(0, 10).join(', ')}${outside.length > 10 ? ` and ${outside.length - 10} more` : ''}`);
  if (touchesMigration(files)) append({ type: 'gate.waiting', agentId: agentOf(r), code: 'MIGRATE_PRODUCTION', detail: { at: now(), about: `Commit ${ref.slice(0, 10)} changes the database schema: the Owner decides whether and when it is applied` } });
  return { files: files.length };
}

/** The commit that joins an order's work: only verified tasks are in it, and nothing else but what the lead may change. */
function integrate(): number {
  const r = load();
  const s = summariseWork(r);
  if (s.kind !== 'ORDER') refuse('NOT_AN_ORDER', `${taskId} is a ${s.kind}, not an order`);
  const commit = flag('commit');
  const files = changedSince(String(s.baseCommit), commit);
  const all = everyRecord();
  const work = all.filter((t) => t.order === taskId && t.kind === 'TASK' && commitOf(t) !== null);
  const inside = work.filter((t) => follows(commitOf(t)!, commit));
  const unverified = inside.filter((t) => !isSettled(t, all)).map((t) => t.taskId);
  if (unverified.length) refuse('UNVERIFIED', `${unverified.join(', ')} is in this commit without a PASS from its verifier`);
  const tasks = inside.filter((t) => isConfirmed(t, all));
  if (!tasks.length) refuse('NOTHING_VERIFIED', 'no verified task of this order is in this commit');
  const theirs = new Set(inside.flatMap((t) => (git('diff', '--name-only', '--no-renames', '-z', String(t.baseCommit), commitOf(t)!) ?? '').split('\0')));
  const stray = files.filter((f) => !theirs.has(f) && !mayWrite(LEAD, f));
  if (stray.length) refuse('OUTSIDE_SCOPE', `changed by no verified task: ${stray.slice(0, 10).join(', ')}`);
  append({ type: 'integration.recorded', agentId: agentOf(r), detail: { at: now(), commit, tasks: tasks.map((t) => t.taskId), leftOut: work.filter((t) => !inside.includes(t)).map((t) => t.taskId), files: files.length } });
  if (touchesMigration(files) && !s.gates.some((g) => g.gate === 'MIGRATE_PRODUCTION')) append({ type: 'gate.waiting', agentId: agentOf(r), code: 'MIGRATE_PRODUCTION', detail: { at: now(), about: `Commit ${commit.slice(0, 10)} changes the database schema: the Owner decides whether and when it is applied` } });
  out(`${taskId}: ${tasks.length} verified task${tasks.length === 1 ? '' : 's'} joined in ${commit.slice(0, 10)}`);
  return 0;
}

function verdict(): number {
  const r = load();
  const s = summariseWork(r);
  if (s.kind !== 'VERIFICATION') refuse('NOT_A_VERIFICATION', `${taskId} judges no task`);
  const n = Number(flag('criterion'));
  if (!Number.isInteger(n) || n < 1 || n > s.criteria.length) refuse('ARGUMENT', `--criterion is a number from 1 to ${s.criteria.length}`);
  const code = flag('verdict');
  if (!(VERDICTS as readonly string[]).includes(code)) refuse('ARGUMENT', `--verdict is one of ${VERDICTS.join(', ')}`);
  const given = flag('evidence', code !== 'NOT_TESTED');
  const evidence = given ? Number(given) : null;
  const note = flag('note', code !== 'PASS');
  const run = s.commands.find((c) => c.seq === evidence);
  if (code !== 'NOT_TESTED' && !run) refuse('EVIDENCE', `event ${given} is not a command of ${taskId}`);
  if (code === 'PASS' && run!.exitCode !== run!.expect) refuse('EVIDENCE', `event ${given} ended with ${run!.exitCode}, not ${run!.expect}: it proves no PASS`);
  append({ type: 'verdict.recorded', agentId: agentOf(r), code, detail: { at: now(), criterion: s.criteria[n - 1], evidence, note } });
  return 0;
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
  const bad = forbiddenFor(roleOfRecord(r), line);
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
  const commit = head();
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
  out(`  ${s.kind}${s.order ? ` of ${s.order}` : ''}${s.verifies ? `, judges ${s.verifies.taskId}` : ''}${s.corrects ? `, corrects ${s.corrects}` : ''}${s.verdict ? `: ${s.verdict}` : ''}`);
  s.criteria.forEach((c, i) => {
    const v = s.verdicts.find((x) => x.criterion === c);
    out(`  criterion ${i + 1}  ${v ? `${v.verdict}  ` : ''}${c}${v?.evidence ? `  (event ${v.evidence})` : ''}${v?.note ? `  ${v.note}` : ''}`);
  });
  if (s.integration) out(`  joined    ${s.integration.commit.slice(0, 10)}  ${s.integration.tasks.join(', ')}${s.integration.leftOut.length ? `   left out: ${s.integration.leftOut.join(', ')}` : ''}`);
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
    case 'assign': return assign();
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
      const label = flag('label');
      const changed = kind === 'COMMIT' ? commitDetail(r, ref) : {};
      append({ type: 'artifact.recorded', agentId: agentOf(r), code: kind, detail: {
        at: now(), label, ...changed, ...(content ? { sha256: sha(content), bytes: content.length } : {}), ...(ref ? { ref } : {}) } });
      return 0;
    }
    case 'result': {
      const r = load();
      append({ type: 'result.recorded', agentId: agentOf(r), code: flag('code'), detail: { at: now(), label: flag('label'), value: flag('value'), ...(flag('severity', false) ? { severity: flag('severity') } : {}) } });
      return 0;
    }
    case 'verdict': return verdict();
    case 'integrate': return integrate();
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
      const waiting = outcome === 'SUCCEEDED' && summariseWork(r).kind === 'ORDER' ? everyRecord().filter((t) => t.order === taskId && !t.finishedAt).map((t) => t.taskId) : [];
      if (waiting.length) refuse('TASKS_OPEN', `${waiting.join(', ')} of this order ${waiting.length === 1 ? 'is' : 'are'} not closed`);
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
    case 'team':
      for (const t of teamStanding(readRecordedWork({ lab: DIR }).records)) {
        const e = t.evidence;
        out(`${roleOf(t.role).title.padEnd(34)} ${t.status.padEnd(12)} ${e.succeeded}/${e.assigned} succeeded, ${e.confirmed} verified, ${e.checksPassed}/${e.checksTotal} checks`);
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
