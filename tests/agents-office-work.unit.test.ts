// The office's recorded work: what a record may claim, what the recorder refuses, and what the Owner is shown
// ─────────────────────────────────────────────────────────────────────────────
// Three layers, each with the case that must fail beside the one that must pass:
//   the contract (work.ts)        an outcome is earned; a changed record does not verify
//   the recorder (work-cli.ts)    run for real as a process in the Lab, on a throwaway folder
//   the reader (work-store.ts)    published everywhere, the Lab's own in the Lab, nothing unverified shown
// and the office page draws a record's text as text.

import { spawn, spawnSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vm from 'vm';
import { forbiddenCommand, localDatabase } from '../lab/office/guard';
import { officeAgentRegistry } from '../src/platform/office/organisation';
import { LEAD, roleOfAgent } from '../src/platform/office/team';
import {
  checksOf, outcomeIssues, summariseWork, verifyWork, withEvent, type WorkRecord,
} from '../src/platform/office/work';
import { readRecordedWork } from '../src/platform/office/work-store';

const ROOT = path.join(__dirname, '..');
const AGENT = 'platform.office-engineering';
const AT = '2026-12-27T12:00:00.000Z';

type E = Parameters<typeof withEvent>[2];
const assigned: E = { type: 'task.assigned', agentId: AGENT, detail: { at: AT, title: 'A task', assignment: 'Do it', executor: 'CLAUDE_CODE_AGENT', definition: { path: '.claude/agents/software-engineer.md', sha256: 'a'.repeat(64) }, baseCommit: 'b'.repeat(40) } };
const command = (label: string, exitCode: number | null, more: Record<string, unknown> = {}): E => ({ type: 'command.finished', agentId: AGENT, detail: { label, command: 'npm test', check: true, expect: 0, exitCode, startedAt: AT, finishedAt: AT, ms: 1200, outputSha256: 'c'.repeat(64), log: 'logs/002.log', commit: 'b'.repeat(40), ...more } });
const artifact: E = { type: 'artifact.recorded', agentId: AGENT, code: 'COMMIT', detail: { at: AT, label: 'The change', ref: 'd'.repeat(40) } };
const finish = (code: string, reason?: string): E => ({ type: 'task.finished', agentId: AGENT, code, detail: { at: AT, ...(reason ? { reason } : {}) } });
const record = (...es: E[]): WorkRecord => es.reduce<WorkRecord | null>((r, e) => withEvent(r, 'TASK-1', e), null)!;

describe('the record: an outcome is earned', () => {
  it('verifies a task that left a result and passed its checks', () => {
    const r = record(assigned, command('Unit tests', 0), artifact, finish('SUCCEEDED'));
    expect(verifyWork(r)).toEqual([]);
    expect(summariseWork(r)).toMatchObject({ state: 'SUCCEEDED', verified: true, commandMs: 1200, checks: [{ label: 'Unit tests', ok: true, runs: 1 }], artifacts: [{ kind: 'COMMIT' }] });
  });

  it('refuses a success without a result, without a check, or with a failed one', () => {
    expect(outcomeIssues(record(assigned, command('Unit tests', 0)))).toEqual(['NO_ARTIFACT']);
    expect(outcomeIssues(record(assigned, artifact))).toEqual(['NO_CHECK']);
    expect(outcomeIssues(record(assigned, artifact, command('A look around', 0, { check: false })))).toEqual(['NO_CHECK']);
    expect(outcomeIssues(record(assigned, artifact, command('Unit tests', 1)))).toEqual(['CHECK_FAILED:Unit tests']);
    expect(outcomeIssues(record(assigned, artifact, command('Unit tests', null)))).toEqual(['CHECK_FAILED:Unit tests']);
    // A record written past the recorder does not verify either.
    expect(verifyWork(record(assigned, artifact, command('Unit tests', 1), finish('SUCCEEDED')))).toEqual(['SUCCESS_NOT_EARNED:CHECK_FAILED:Unit tests']);
  });

  it('judges a check by its last run, and keeps the earlier failure in the history', () => {
    const r = record(assigned, command('Unit tests', 1), command('Unit tests', 0), command('Reproduces the defect', 1, { expect: 1 }), artifact);
    expect(checksOf(r)).toMatchObject([{ label: 'Unit tests', ok: true, runs: 2 }, { label: 'Reproduces the defect', ok: true }]);
    expect(summariseWork(r).commands.map((c) => c.exitCode)).toEqual([1, 0, 1]);
    expect(outcomeIssues(record(assigned, artifact, command('Unit tests', 0), command('Unit tests', 1)))).toEqual(['CHECK_FAILED:Unit tests']);
  });

  it('lets a task end BLOCKED or FAILED with a reason only, and takes nothing after the end', () => {
    expect(verifyWork(record(assigned, finish('BLOCKED', 'Needs a migration')))).toEqual([]);
    expect(verifyWork(record(assigned, finish('BLOCKED')))).toEqual(['REASON_MISSING']);
    expect(verifyWork(record(assigned, finish('DONE', 'x')))).toEqual(['OUTCOME']);
    expect(() => withEvent(record(assigned, finish('FAILED', 'x')), 'TASK-1', artifact)).toThrow(/closed/);
    expect(() => withEvent(null, 'TASK-1', artifact)).toThrow(/starts with its assignment/);
    expect(() => withEvent(record(assigned), 'TASK-1', assigned)).toThrow(/starts with its assignment/);
  });

  it('does not verify once anything in it was changed, removed or moved', () => {
    const r = record(assigned, command('Unit tests', 1), artifact);
    const edit = (f: (x: WorkRecord) => void): string[] => { const c = JSON.parse(JSON.stringify(r)) as WorkRecord; f(c); return verifyWork(c); };
    expect(edit(() => undefined)).toEqual([]);
    expect(edit((x) => { x.events[1].detail = x.events[1].detail.replace('"exitCode":1', '"exitCode":0'); })).toContain('CHAIN_BROKEN:2');
    expect(edit((x) => { x.events.splice(1, 1); }).length).toBeGreaterThan(0);
    expect(edit((x) => { x.events.pop(); })).toContain('DIGEST');
    expect(edit((x) => { x.taskId = 'TASK-2'; }).length).toBeGreaterThan(0);
  });
});

describe('what no office agent runs', () => {
  it.each([
    ['gh api -X PUT repos/o/r/pulls/7/merge', 'MERGE'], ['gh pr merge 7', 'MERGE'],
    ['gh workflow run deploy.yml', 'DEPLOY'], ['gh api -X POST repos/o/r/actions/runs/1/pending_deployments', 'DEPLOY'], ['gh api -X POST repos/o/r/actions/runs/1/rerun', 'DEPLOY'],
    ['npx prisma db push', 'DATABASE_PUSH'], ['npx prisma migrate reset --accept-data-loss', 'DATABASE_PUSH'],
    ['git push origin main', 'PUSH_TO_MAIN'], ['git push origin HEAD:main', 'PUSH_TO_MAIN'], ['git push --force origin claude/x', 'PUSH_TO_MAIN'],
    ['gh api -X PUT repos/o/r/collaborators/x', 'CHANGE_PERMISSIONS'], ['psql postgres://x@ep-1.eu.neon.tech/db', 'PRODUCTION_DATABASE'],
  ])('%s → %s', (line, code) => { expect(forbiddenCommand(line)).toBe(code); });

  it.each(['npm test', 'git push -u origin claude/pilot', 'npx prisma migrate deploy', 'git log main', 'node scripts/domain-check.js'])('lets "%s" run', (line) => { expect(forbiddenCommand(line)).toBeNull(); });

  it('knows a database on this machine from any other', () => {
    for (const ok of [undefined, 'postgresql://u@127.0.0.1:5432/x', 'postgresql://u@localhost/x', 'postgresql://u@[::1]/x']) expect(localDatabase(ok)).toBe(true);
    for (const no of ['postgresql://u@db.example.com/x', 'postgresql://u@127.0.0.1.example.com/x', 'not an address']) expect(localDatabase(no)).toBe(false);
  });
});

describe('the recorder, as a process', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'office-work-'));
  afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));
  const cli = (args: string[], env: Record<string, string> = {}) => {
    const clean = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/DATABASE_URL$|^DIRECT_URL$/.test(k)));
    const r = spawnSync(process.execPath, ['-r', 'ts-node/register/transpile-only', 'lab/office/work-cli.ts', ...args],
      { cwd: ROOT, encoding: 'utf8', env: { ...clean, FAMILISTA_ENV: 'LAB', FAMILISTA_OFFICE_WORK_DIR: dir, FAMILISTA_LAB_EXECUTIONS_DIR: path.join(dir, 'lab'), ...env } });
    return { code: r.status, text: `${r.stdout}${r.stderr}` };
  };
  const assign = (id: string, ...more: string[]) => cli(['assign', id, '--agent', AGENT, '--order', 'ORDER-1', '--title', 'T', '--assignment', 'A', '--criterion', 'C', ...more]);
  // A task belongs to an order the lead holds; how the two work together is agents-office-team.unit.test.ts.
  beforeAll(() => { expect(cli(['assign', 'ORDER-1', '--agent', LEAD.agentId, '--title', 'O', '--assignment', 'What the Owner asked', '--criterion', 'C']).code).toBe(0); }, 60_000);
  const load = (id: string) => JSON.parse(fs.readFileSync(path.join(dir, id, 'record.json'), 'utf8')) as WorkRecord;
  const node = (js: string) => ['--', process.execPath, '-e', js];

  it('starts the command itself, records its real exit code and output, and lets success be claimed only once it is earned', () => {
    expect(assign('REC-1').code).toBe(0);
    expect(cli(['run', 'REC-1', '--label', 'Fails first', '--check', ...node('console.log("out");process.exit(3)')]).code).toBe(3);
    fs.writeFileSync(path.join(dir, 'report.md'), 'evidence');
    expect(cli(['artifact', 'REC-1', '--kind', 'REPORT', '--label', 'R', '--file', path.join(dir, 'report.md')]).code).toBe(0);
    expect(cli(['finish', 'REC-1', '--outcome', 'SUCCEEDED'])).toMatchObject({ code: 2, text: expect.stringContaining('SUCCESS_NOT_EARNED: CHECK_FAILED:Fails first') });
    expect(cli(['run', 'REC-1', '--label', 'Fails first', '--check', ...node('process.exit(0)')]).code).toBe(0);
    expect(cli(['finish', 'REC-1', '--outcome', 'SUCCEEDED']).code).toBe(0);
    const s = summariseWork(load('REC-1'));
    expect(s).toMatchObject({ state: 'SUCCEEDED', verified: true, checks: [{ ok: true, runs: 2 }] });
    expect(s.commands.map((c) => c.exitCode)).toEqual([3, 0]);
    expect(cli(['verify', 'REC-1']).code).toBe(0);
    fs.appendFileSync(path.join(dir, 'REC-1', 'logs', fs.readdirSync(path.join(dir, 'REC-1', 'logs'))[0]), 'added afterwards');
    expect(cli(['verify', 'REC-1'])).toMatchObject({ code: 2, text: expect.stringContaining('LOG_CHANGED') });
  }, 60_000);

  it('keeps every event and every log of commands that overlap', async () => {
    expect(assign('REC-4').code).toBe(0);
    const run = (i: number) => new Promise<number | null>((done) => {
      spawn(process.execPath, ['-r', 'ts-node/register/transpile-only', 'lab/office/work-cli.ts', 'run', 'REC-4', '--label', `Command ${i}`, ...node(`setTimeout(()=>console.log("output of ${i}"),200)`)],
        { cwd: ROOT, stdio: 'ignore', env: { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !/DATABASE_URL$|^DIRECT_URL$/.test(k))), FAMILISTA_ENV: 'LAB', FAMILISTA_OFFICE_WORK_DIR: dir, FAMILISTA_LAB_EXECUTIONS_DIR: path.join(dir, 'lab') } }).on('close', done);
    });
    expect(await Promise.all([1, 2, 3].map(run))).toEqual([0, 0, 0]);
    expect(summariseWork(load('REC-4')).commands.map((c) => c.label).sort()).toEqual(['Command 1', 'Command 2', 'Command 3']);
    expect(cli(['verify', 'REC-4']).code).toBe(0);
  }, 60_000);

  it('refuses what only the Owner does, a database elsewhere, an engaged kill switch, and any environment but the Lab', () => {
    expect(assign('REC-2').code).toBe(0);
    const never = node('require("fs").writeFileSync(process.env.FAMILISTA_OFFICE_WORK_DIR + "/ran", "x")');
    expect(cli(['run', 'REC-2', '--label', 'Push', '--', 'git', 'push', 'origin', 'main'])).toMatchObject({ code: 2, text: expect.stringContaining('PUSH_TO_MAIN') });
    expect(cli(['run', 'REC-2', '--label', 'Elsewhere', ...never], { DATABASE_URL: 'postgresql://u@db.example.com/x' })).toMatchObject({ code: 2, text: expect.stringContaining('DATABASE_NOT_LOCAL') });
    fs.mkdirSync(path.join(dir, 'lab'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'lab', 'kill-switch.json'), JSON.stringify({ engaged: true, reason: 'test' }));
    expect(cli(['run', 'REC-2', '--label', 'Stopped', ...never])).toMatchObject({ code: 2, text: expect.stringContaining('STOPPED') });
    fs.rmSync(path.join(dir, 'lab'), { recursive: true });
    expect(cli(['run', 'REC-2', '--label', 'Not the Lab', ...never], { FAMILISTA_ENV: 'PRODUCTION' })).toMatchObject({ code: 2, text: expect.stringContaining('ENVIRONMENT_NOT_LAB') });
    expect(fs.existsSync(path.join(dir, 'ran'))).toBe(false);
    expect(summariseWork(load('REC-2')).refused.map((x) => x.code)).toEqual(['PUSH_TO_MAIN', 'DATABASE_NOT_LOCAL', 'STOPPED']);
    expect(cli(['publish', 'REC-2'])).toMatchObject({ code: 2, text: expect.stringContaining('NOT_FINISHED') });
  }, 60_000);

  it('keeps a confidential task\'s command lines out of its record, and the record out of the repository', () => {
    expect(assign('REC-3', '--confidential').code).toBe(0);
    expect(cli(['run', 'REC-3', '--label', 'Sweep', ...node('/* secret-route */')]).code).toBe(0);
    expect(JSON.stringify(load('REC-3'))).not.toContain('secret-route');
    expect(cli(['finish', 'REC-3', '--outcome', 'BLOCKED', '--reason', 'r']).code).toBe(0);
    expect(cli(['publish', 'REC-3'])).toMatchObject({ code: 2, text: expect.stringContaining('CONFIDENTIAL') });
    expect(fs.existsSync(path.join(ROOT, 'src/platform/office/work/rec-3.json'))).toBe(false);
  }, 60_000);
});

describe('the reader', () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'office-read-'));
  const dirs = { published: path.join(base, 'work'), lab: path.join(base, 'lab') };
  const env = process.env.FAMILISTA_ENV;
  afterAll(() => { fs.rmSync(base, { recursive: true, force: true }); if (env === undefined) delete process.env.FAMILISTA_ENV; else process.env.FAMILISTA_ENV = env; });
  const good = record(assigned, command('Unit tests', 0), artifact, finish('SUCCEEDED'));
  const forged = record(assigned, command('Unit tests', 1), artifact, finish('SUCCEEDED'));
  fs.mkdirSync(dirs.published, { recursive: true });
  fs.mkdirSync(path.join(dirs.lab, 'TASK-9'), { recursive: true });
  fs.writeFileSync(path.join(dirs.published, 'task-1.json'), JSON.stringify(good));
  fs.writeFileSync(path.join(dirs.published, 'task-2.json'), JSON.stringify(good));
  fs.writeFileSync(path.join(dirs.published, 'task-3.json'), JSON.stringify({ ...forged, taskId: 'TASK-3' }));
  fs.writeFileSync(path.join(dirs.published, 'task-4.json'), '{ not json');
  fs.writeFileSync(path.join(dirs.lab, 'TASK-9', 'record.json'), JSON.stringify(withEvent(null, 'TASK-9', assigned)));

  it('shows a published record everywhere, and names the ones that do not verify without their content', () => {
    process.env.FAMILISTA_ENV = 'PRODUCTION';
    const r = readRecordedWork(dirs);
    expect(r.live).toBe(false);
    expect(r.records.map((x) => [x.taskId, x.source, x.state])).toEqual([['TASK-1', 'PUBLISHED', 'SUCCEEDED']]);
    expect(r.invalid.map((x) => x.file)).toEqual(['TASK-2', 'TASK-3', 'TASK-4']);
    expect(r.invalid[0].issues).toEqual(['FILE_NAME']);
    expect(r.invalid[1].issues.join()).toMatch(/SUCCESS_NOT_EARNED/);
    expect(r.invalid[2].issues).toEqual(['UNREADABLE']);
    expect(JSON.stringify(r.invalid)).not.toContain('A task');
  });

  it('adds the Lab\'s own folder in the Lab only, where a task is seen before it ends', () => {
    process.env.FAMILISTA_ENV = 'LAB';
    const r = readRecordedWork(dirs);
    expect(r.live).toBe(true);
    expect(r.records.map((x) => [x.taskId, x.source, x.state])).toEqual(expect.arrayContaining([['TASK-9', 'LAB', 'ASSIGNED'], ['TASK-1', 'PUBLISHED', 'SUCCEEDED']]));
  });

  it('every record this repository publishes verifies, is closed and not confidential, and names an agent and a definition it holds', () => {
    process.env.FAMILISTA_ENV = 'PRODUCTION';
    const r = readRecordedWork();
    expect(r.invalid).toEqual([]);
    for (const x of r.records) {
      expect(x.confidential).toBe(false);
      expect(officeAgentRegistry().get(x.agentId)).toBeTruthy();
      const role = roleOfAgent(x.agentId)!;
      expect([role.definition, ...role.formerDefinitions]).toContain(x.definition!.path);
      expect(fs.existsSync(path.join(ROOT, role.definition))).toBe(true);
      expect(['SUCCEEDED', 'FAILED', 'BLOCKED']).toContain(x.state);
    }
  });
});

describe('the published records', () => {
  const DIR = path.join(ROOT, 'src/platform/office/work');
  const files = fs.readdirSync(DIR);

  it.each(files)('%s is whole, closed, under its own name and not confidential', (f) => {
    const r = JSON.parse(fs.readFileSync(path.join(DIR, f), 'utf8')) as WorkRecord;
    expect(verifyWork(r)).toEqual([]);
    const s = summariseWork(r);
    expect(s.issues).toEqual([]);
    expect(`${s.taskId.toLowerCase()}.json`).toBe(f);
    expect(['SUCCEEDED', 'FAILED', 'BLOCKED']).toContain(s.state);
    expect(s.confidential).toBe(false);
    expect(officeAgentRegistry().get(s.agentId)).toBeTruthy();
  });
});

describe('the published contract', () => {
  it('holds for a record of every kind, and refuses one that does not verify', async () => {
    const { AgentsOfficeOverviewSchema } = await import('../src/contracts/owner-api.contracts');
    const full = record(assigned, command('Unit tests', 1), command('Unit tests', 0), { type: 'command.refused', agentId: AGENT, code: 'MERGE', detail: { at: AT, label: 'Merge', why: 'x' } }, artifact,
      { type: 'result.recorded', agentId: AGENT, code: 'TESTS', detail: { at: AT, label: 'Tests run', value: '1' } }, { type: 'gate.waiting', agentId: AGENT, code: 'MERGE', detail: { at: AT, about: 'It' } }, finish('SUCCEEDED'));
    const shape = AgentsOfficeOverviewSchema.shape.recorded;
    const as = (r: WorkRecord) => JSON.parse(JSON.stringify({ records: [{ ...summariseWork(r), source: 'LAB' }], invalid: [], live: true })) as unknown;
    const held = shape.safeParse(as(full));
    expect(held.success ? [] : held.error.issues.map((i) => [i.path.join('.'), i.message])).toEqual([]);
    expect(shape.safeParse(as(record(assigned, artifact, command('Unit tests', 1), finish('SUCCEEDED')))).success).toBe(false);
  });
});

describe('the office page: recorded work', () => {
  const HOSTILE = '<img src=x onerror=alert(1)>';
  async function draw(recorded: unknown, lang = 'en') {
    const listeners: Record<string, (ev: unknown) => void> = {};
    const host: any = { innerHTML: '', querySelector: () => null, querySelectorAll: () => [], addEventListener: (t: string, f: (ev: unknown) => void) => { listeners[t] = f; } };
    const dict = JSON.parse(fs.readFileSync(path.join(ROOT, `public/agents-room/i18n/${lang}.json`), 'utf8')) as Record<string, string>;
    const esc = (v: unknown) => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    const T = (s: string) => dict[s] ?? s;
    const kit = {
      T, TX: (s: string) => esc(T(s)), esc, num: String, lang: () => lang, dir: () => (lang === 'ar' ? 'rtl' : 'ltr'), apiBase: () => '/api/v1', token: () => null,
      tf: (s: string, ...a: unknown[]) => { let i = 0; return T(s).replace(/%d/g, () => String(a[i++])); },
      code: (v: unknown) => `<code data-no-i18n>${esc(v)}</code>`, short: (s: string, n: number) => String(s).slice(0, n),
      chip: (k: string, t: string) => `<span class="ar-chip ar-chip--${k}">${esc(t)}</span>`,
      panel: (t: string, b: string, n?: string) => `<section><h2>${esc(T(t))}</h2>${n ?? ''}${b}</section>`, kv: (k: string, v: string) => `<div>${esc(T(k))}: ${v}</div>`,
      emptyState: (t: string, w: string) => `<div role="status">${esc(T(t))} ${esc(w)}</div>`,
    };
    const { officeOverview } = await import('../src/platform/office/views');
    process.env.FAMILISTA_ENV = 'PRODUCTION';
    const data = { ...await officeOverview({} as never), recorded };
    const ctx: any = { console, window: {}, fetch: () => Promise.resolve({ status: 200, ok: true, json: () => Promise.resolve({ data: JSON.parse(JSON.stringify(data)) }) }) };
    vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'public/agents-room/office.js'), 'utf8'), ctx);
    ctx.window.FamAgentsOffice.mount(host, kit);
    for (let i = 0; i < 10; i++) await new Promise((r) => setImmediate(r));
    const button = { getAttribute: () => 'recorded', closest(sel: string) { return sel === '[data-of-section]' ? button : null; } };
    listeners.click({ target: button });
    return host.innerHTML as string;
  }
  const shown = (r: WorkRecord) => ({ records: [{ ...summariseWork(r), source: 'PUBLISHED' }], invalid: [], live: false });

  it('draws a failure as a failure, with its commands, exit codes and what waits for the Owner', async () => {
    const h = await draw(shown(record(assigned, command('Unit tests', 1), artifact, { type: 'gate.waiting', agentId: AGENT, code: 'MERGE', detail: { at: AT, about: 'The pull request' } }, finish('FAILED', 'One test fails'))));
    expect(h).toContain('<span class="ar-chip ar-chip--crit">Failed</span>');
    expect(h).toContain('One test fails');
    expect(h).toContain('ar-of-check--crit');
    expect(h).toContain('Exit code 1');
    expect(h).toContain('0 of 1 passed');
    expect(h).toContain('<strong>Merging</strong>');
    expect(h).toContain(`/commit/${'d'.repeat(40)}"`);
  });

  it('draws a verification with the task it judges and a verdict on every criterion, and no name in the script is given twice', async () => {
    const criteria = ['Refused to another club', 'Kept after a reload'];
    const v = (criterion: string, code: string): E => ({ type: 'verdict.recorded', agentId: AGENT, code, detail: { at: AT, criterion, evidence: 2, note: 'Seen in the answer' } });
    const h = await draw(shown(record({ ...assigned, detail: { ...assigned.detail, kind: 'VERIFICATION', order: 'ORDER-1', criteria, verifies: { taskId: 'TASK-7', digest: 'a'.repeat(64) } } },
      command('Unit tests', 0), v(criteria[0], 'PASS'), v(criteria[1], 'FAIL'), artifact, finish('SUCCEEDED'))));
    expect(h).toContain('Verdict: Failed');
    expect(h).toMatch(/Refused to another club<\/bdi> <span class="ar-chip ar-chip--ok">Passed<\/span>/);
    expect(h).toMatch(/Kept after a reload<\/bdi> <span class="ar-chip ar-chip--crit">Failed<\/span>/);
    expect(h).toContain('TASK-7');
    // The script is one function: a second "var" of the same name silently replaces the first, and with it the words on screen.
    const names = [...fs.readFileSync(path.join(ROOT, 'public/agents-room/office.js'), 'utf8').matchAll(/^ {2}(?:var|function) ([A-Za-z_$]+)/gm)].map((m) => m[1]);
    expect(names.filter((n, i) => names.indexOf(n) !== i)).toEqual([]);
  });

  it('prints what an agent wrote as text, and never links an address a record carries', async () => {
    const h = await draw(shown(record({ ...assigned, detail: { ...assigned.detail, title: HOSTILE, assignment: HOSTILE } }, command(HOSTILE, 0, { command: HOSTILE }),
      { type: 'artifact.recorded', agentId: AGENT, code: 'PULL_REQUEST', detail: { at: AT, label: HOSTILE, ref: 'https://evil.example/x' } }, { type: 'result.recorded', agentId: AGENT, code: 'X', detail: { at: AT, label: HOSTILE, value: HOSTILE, severity: HOSTILE } }, finish('BLOCKED', HOSTILE))));
    expect(h).not.toMatch(/<img/);
    expect(h).toContain('&lt;img src=x');
    expect(h).not.toMatch(/href="[^"]*evil/);
  });

  it('names a record that does not verify, and says plainly when there is none, in the session\'s language', async () => {
    const bad = await draw({ records: [], invalid: [{ file: 'TASK-3', source: 'PUBLISHED', issues: ['CHAIN_BROKEN:2'] }], live: false });
    expect(bad).toContain('Not shown: records that do not verify');
    expect(bad).toContain('CHAIN_BROKEN:2');
    const none = await draw({ records: [], invalid: [], live: false }, 'de');
    expect(none).toContain('Noch keine erfasste Arbeit');
  });
});
