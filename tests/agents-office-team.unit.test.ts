// The engineering organisation: nine fixed roles, limits that hold, and a status nobody can type in
// ─────────────────────────────────────────────────────────────────────────────
//   the roles (team.ts)            the Owner's nine, each with one identity, one definition and a verifier
//   the status (standingOf)        computed from records: every way to look operational without being it fails
//   the hook (agent-hook.js)       run for real: what it blocks, what it lets through, and that it fails closed
//   the way of work (work-cli.ts)  order → task → verdict → correction → integration, run for real in a
//                                  throwaway repository, with every shortcut refused on the way

import { execFileSync, spawnSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { forbiddenFor } from '../lab/office/guard';
import { judgeCall } from '../lab/office/agent-call';
import { OFFICE_DEPARTMENTS, officeAgentRegistry } from '../src/platform/office/organisation';
import { ENGINEERING_TEAM, isConfirmed, isSettled, LEAD, mayWrite, RULES_NOT_THEIRS, roleOf, roleOfAgent, standingOf, teamStanding } from '../src/platform/office/team';
import { outcomeIssues, summariseWork, verifyWork, withEvent, type WorkRecord, type WorkSummary } from '../src/platform/office/work';

const ROOT = path.join(__dirname, '..');
const AT = '2026-12-31T12:00:00.000Z';
const BACKEND = roleOf('BACKEND');
const FRONTEND = roleOf('FRONTEND');
const QA = roleOf('QA');

describe('the nine roles', () => {
  const DIR = path.join(ROOT, '.claude', 'agents');
  const text = (f: string) => fs.readFileSync(path.join(ROOT, f), 'utf8');
  const head = (f: string) => /^---\n([\s\S]*?)\n---/.exec(text(f))![1];
  const nameOf = (f: string) => path.basename(f, '.md');

  it('are the ones the Owner approved, in that order', () => {
    expect(ENGINEERING_TEAM.map((r) => r.title)).toEqual(['Solution Architect & Team Leader', 'Frontend Developer', 'Backend Developer', 'UI/UX Designer', 'Mobile Developer',
      'QA Engineer', 'Machine Learning Engineer', 'Embedded Systems Engineer', 'Security Engineer']);
    // What is essential and is not a role of its own is answered for by one of them.
    expect(ENGINEERING_TEAM.flatMap((r) => r.carries).sort()).toEqual(['Database engineering', 'DevOps', 'Documentation', 'Integration']);
  });

  it('have one office identity, one definition and one department each, and no definition is without a role', () => {
    expect(new Set(ENGINEERING_TEAM.map((r) => r.agentId)).size).toBe(9);
    for (const r of ENGINEERING_TEAM) {
      expect(officeAgentRegistry().get(r.agentId)).toBeTruthy();
      expect(OFFICE_DEPARTMENTS.find((d) => d.id === r.department)?.status).toBe('LAB_ACTIVE');
      expect(text(r.definition)).toContain(`\`${r.agentId}\``);
      expect(head(r.definition)).toMatch(new RegExp(`^name: ${nameOf(r.definition)}$`, 'm'));
    }
    expect(fs.readdirSync(DIR).sort()).toEqual(ENGINEERING_TEAM.map((r) => path.basename(r.definition)).sort());
  });

  it('are held by the guard\'s hook before a tool runs, from the settings, where no session skips it', () => {
    // A definition's own hooks are skipped where nobody accepted the workspace-trust dialog, and a cloud session never
    // shows one: the first two agents ran a refused command. A definition that carries one again would only look held.
    const { hooks } = JSON.parse(text('.claude/settings.json'));
    expect(hooks.PreToolUse).toEqual([{ matcher: 'Bash|Edit|Write|NotebookEdit', hooks: [{ type: 'command', command: 'node "$CLAUDE_PROJECT_DIR"/lab/office/agent-hook.js', timeout: 30 }] }]);
    for (const r of ENGINEERING_TEAM) expect(head(r.definition)).not.toMatch(/^hooks:/m);
    expect(text(LEAD.definition)).toMatch(/run `git push --dry-run` once: the guard has to refuse it/);
  });

  it('are given tools by their role: only the lead delegates, and only to the other eight; who judges cannot edit', () => {
    const tools = (r: { definition: string }) => /^tools: (.*)$/m.exec(head(r.definition))![1];
    const others = ENGINEERING_TEAM.filter((r) => r !== LEAD);
    expect(/Agent\(([^)]*)\)/.exec(tools(LEAD))![1].split(', ').sort()).toEqual(others.map((r) => nameOf(r.definition)).sort());
    for (const r of others) expect(tools(r)).not.toMatch(/\b(Agent|Task)\b/);
    expect(tools(QA)).not.toMatch(/Edit|Write/);
    expect(tools(roleOf('SECURITY'))).not.toMatch(/Edit/);
  });

  it('are verified by another role, and never change the rules they work under', () => {
    for (const r of ENGINEERING_TEAM) {
      expect(r.verifiedBy).not.toBe(r.role);
      expect(r.verifiedBy).toBe(r.role === 'QA' ? 'ARCHITECT' : 'QA');
      for (const f of ['.claude/agents/qa-engineer.md', '.claude/settings.json', 'CLAUDE.md', 'lab/office/guard.ts', 'src/platform/office/team.ts', 'src/platform/office/work.ts']) expect(`${r.role} ${f} ${mayWrite(r, f)}`).toBe(`${r.role} ${f} false`);
    }
    expect(RULES_NOT_THEIRS.length).toBeGreaterThan(0);
    for (const r of ['QA', 'SECURITY'] as const) expect(roleOf(r).writes).toEqual([]);
  });

  it('change their own area and nobody else\'s', () => {
    const may = (r: Parameters<typeof roleOf>[0], f: string) => mayWrite(roleOf(r), f);
    expect([may('FRONTEND', 'public/squad/squad.js'), may('FRONTEND', 'src/server.ts'), may('FRONTEND', 'prisma/schema.prisma')]).toEqual([true, false, false]);
    expect([may('BACKEND', 'src/services/player.service.ts'), may('BACKEND', 'prisma/schema.prisma'), may('BACKEND', 'public/app.js')]).toEqual([true, true, false]);
    expect([may('EMBEDDED', 'firmware/esp32/main.c'), may('EMBEDDED', 'src/services/device-session.service.ts'), may('EMBEDDED', 'src/services/player.service.ts')]).toEqual([true, true, false]);
    expect([may('ML', 'src/algorithms/registry.ts'), may('ML', 'src/routes/index.ts')]).toEqual([true, false]);
    expect([may('ARCHITECT', '.github/workflows/ci.yml'), may('ARCHITECT', 'src/services/player.service.ts')]).toEqual([true, false]);
    for (const f of ['', '/etc/passwd', 'src/../public/app.js', '../src/x.ts']) expect(may('BACKEND', f)).toBe(false);
    // Every place a role is given exists today, but for the two whose first file is still to be written.
    const files = execFileSync('git', ['ls-files'], { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).split('\n');
    const empty = [...new Set(ENGINEERING_TEAM.flatMap((r) => r.writes))].filter((p) => !files.some((f) => f.startsWith(p)));
    expect(empty.sort()).toEqual(['firmware/', 'mobile/']);
  });
});

describe('how far a role has got', () => {
  type E = Parameters<typeof withEvent>[2];
  const make = (id: string, agentId: string, detail: Record<string, unknown>, ...rest: (Omit<E, 'agentId'>)[]): WorkRecord => {
    const first: E = { type: 'task.assigned', agentId, detail: { at: AT, title: id, assignment: 'x', executor: 'CLAUDE_CODE_AGENT', definition: { path: 'd', sha256: 'a'.repeat(64) }, baseCommit: 'b'.repeat(40), ...detail } };
    return [first, ...rest.map((e) => ({ ...e, agentId }) as E)].reduce<WorkRecord | null>((r, e) => withEvent(r, id, e), null)!;
  };
  const ran = (exitCode = 0) => ({ type: 'command.finished' as const, detail: { label: 'Tests', command: 'npm test', check: true, expect: 0, exitCode, startedAt: AT, finishedAt: AT, ms: 1000, outputSha256: 'c'.repeat(64), outputBytes: 1, commit: 'd'.repeat(40) } });
  const left = { type: 'artifact.recorded' as const, code: 'REPORT', detail: { at: AT, label: 'R', ref: 'r.md', sha256: 'e'.repeat(64), bytes: 1 } };
  const verdict = (criterion: string, code: string, evidence: number | null = 2) => ({ type: 'verdict.recorded' as const, code, detail: { at: AT, criterion, evidence, note: 'n' } });
  const end = (code = 'SUCCEEDED') => ({ type: 'task.finished' as const, code, detail: { at: AT, reason: code === 'SUCCEEDED' ? null : 'r' } });
  const task = make('TASK-1', BACKEND.agentId, { kind: 'TASK', order: 'ORDER-1', criteria: ['one', 'two'] }, ran(), left, end());
  const judged = (id: string, by: string, of: WorkRecord, ...rest: (Omit<E, 'agentId'>)[]) =>
    make(id, by, { kind: 'VERIFICATION', order: 'ORDER-1', criteria: ['one', 'two'], verifies: { taskId: of.taskId, digest: of.digest } }, ran(), left, ...rest);
  const passed = judged('CHECK-1', QA.agentId, task, verdict('one', 'PASS'), verdict('two', 'PASS'), end());
  const status = (...rs: WorkRecord[]) => standingOf(BACKEND, rs.map((r) => summariseWork(r))).status;

  it('goes up only as the records do', () => {
    expect(status()).toBe('CONFIGURED');
    expect(status(make('TASK-1', BACKEND.agentId, {}))).toBe('CONFIGURED');
    expect(status(make('TASK-1', BACKEND.agentId, {}, ran(1)))).toBe('EXECUTABLE');
    expect(status(make('TASK-1', BACKEND.agentId, {}, ran(1), end('FAILED')))).toBe('EXECUTABLE');
    expect(status(task)).toBe('TESTED');
    expect(status(task, passed)).toBe('OPERATIONAL');
  });

  it('is not operational by any shortcut: its own verdict, another role\'s, one still open, one unfinished, a failed one, or one of an earlier version', () => {
    for (const c of [passed]) expect(verifyWork(c)).toEqual([]);
    expect(status(task, judged('CHECK-1', BACKEND.agentId, task, verdict('one', 'PASS'), verdict('two', 'PASS'), end()))).toBe('TESTED');
    expect(status(task, judged('CHECK-1', FRONTEND.agentId, task, verdict('one', 'PASS'), verdict('two', 'PASS'), end()))).toBe('TESTED');
    expect(status(task, judged('CHECK-1', QA.agentId, task, verdict('one', 'PASS'), verdict('two', 'PASS')))).toBe('TESTED');
    expect(status(task, judged('CHECK-1', QA.agentId, task, verdict('one', 'PASS'), end()))).toBe('TESTED');
    expect(status(task, judged('CHECK-1', QA.agentId, task, verdict('one', 'PASS'), verdict('two', 'FAIL'), end()))).toBe('TESTED');
    const changed = make('TASK-1', BACKEND.agentId, { kind: 'TASK', order: 'ORDER-1', criteria: ['one', 'two'], title: 'Changed later' }, ran(), left, end());
    expect(status(changed, passed)).toBe('TESTED');
    // The last verdict of the verifier counts, not the best one.
    const later = judged('CHECK-2', QA.agentId, task, verdict('one', 'PASS'), verdict('two', 'FAIL'), { ...end(), detail: { at: '2026-12-31T13:00:00.000Z', reason: null } });
    expect(status(task, passed, later)).toBe('TESTED');
  });

  it('counts a criterion only on evidence of the same record, and a verification only when every criterion has a verdict', () => {
    const issues = (...rest: Parameters<typeof judged>[3][]) => verifyWork(judged('CHECK-1', QA.agentId, task, ...rest));
    expect(issues(verdict('one', 'PASS', 9))).toEqual(['VERDICT_EVIDENCE:4']);
    expect(issues(verdict('one', 'PASS', null))).toEqual(['VERDICT_EVIDENCE:4']);
    expect(issues(verdict('one', 'PASS', 3))).toEqual(['VERDICT_EVIDENCE:4']); // the report, not a command
    expect(issues(verdict('three', 'PASS'))).toEqual(['VERDICT:4']);
    expect(issues(verdict('one', 'NOT_TESTED', null))).toEqual([]);
    expect(outcomeIssues(judged('CHECK-1', QA.agentId, task, verdict('one', 'PASS')))).toEqual(['VERDICT_INCOMPLETE']);
    expect(outcomeIssues(judged('CHECK-1', QA.agentId, task, verdict('one', 'PASS'), verdict('two', 'NOT_TESTED', null)))).toEqual(['VERDICT_INCOMPLETE']);
    expect(outcomeIssues(judged('CHECK-1', QA.agentId, task, verdict('one', 'PASS'), verdict('two', 'FAIL')))).toEqual([]);
    // A PASS cannot rest on a command that failed.
    expect(verifyWork(make('CHECK-1', QA.agentId, { kind: 'VERIFICATION', criteria: ['one'], verifies: { taskId: 'TASK-1', digest: task.digest } }, ran(1), verdict('one', 'PASS')))).toEqual(['VERDICT_EVIDENCE:3']);
    expect(verifyWork(make('TASK-2', BACKEND.agentId, { criteria: ['one'] }, ran(), verdict('one', 'PASS')))).toEqual(['VERDICT_OUTSIDE_VERIFICATION:3']);
    expect(verifyWork(make('CHECK-1', QA.agentId, { kind: 'VERIFICATION', criteria: ['one'] }))).toEqual(['VERIFIES']);
  });

  it('settles a failed task by a verified correction only', () => {
    const failed = judged('CHECK-1', QA.agentId, task, verdict('one', 'FAIL'), verdict('two', 'PASS'), end());
    const fix = make('TASK-2', BACKEND.agentId, { kind: 'TASK', order: 'ORDER-1', criteria: ['one', 'two'], corrects: 'TASK-1' }, ran(), left, end());
    const s = (...rs: WorkRecord[]): [WorkSummary, WorkSummary[]] => { const all = rs.map((r) => summariseWork(r)); return [all[0], all]; };
    expect(isSettled(...s(task, failed))).toBe(false);
    expect(isSettled(...s(task, failed, fix))).toBe(false);
    expect(isSettled(...s(task, failed, fix, judged('CHECK-2', QA.agentId, fix, verdict('one', 'PASS'), verdict('two', 'PASS'), end())))).toBe(true);
    expect(isConfirmed(...s(task, failed, fix))).toBe(false);
  });

  it('shows of the published records what they prove, and no role as more', () => {
    const DIR = path.join(ROOT, 'src/platform/office/work');
    const all = fs.readdirSync(DIR).map((f) => summariseWork(JSON.parse(fs.readFileSync(path.join(DIR, f), 'utf8')) as WorkRecord));
    for (const t of teamStanding(all)) {
      const mine = all.filter((r) => r.agentId === roleOf(t.role).agentId && r.state === 'SUCCEEDED');
      expect(`${t.role} ${t.status === 'OPERATIONAL'}`).toBe(`${t.role} ${mine.some((r) => all.some((v) => v.verifies?.taskId === r.taskId && v.verdict === 'PASS' && v.agentId !== r.agentId))}`);
      expect(`${t.role} ${t.status === 'CONFIGURED'}`).toBe(`${t.role} ${!all.some((r) => r.agentId === roleOf(t.role).agentId && r.commands.length > 0)}`);
    }
  });
});

describe('what the guard refuses a role', () => {
  it.each([
    ['BACKEND', 'git push -u origin claude/x', 'PUSH_IS_THE_LEADS'], ['QA', 'git -C /w push', 'PUSH_IS_THE_LEADS'], ['ARCHITECT', 'git push origin main', 'PUSH_TO_MAIN'],
    ['ARCHITECT', 'gh api -X POST repos/o/r/pulls', 'WRITES_TO_GITHUB'], ['QA', 'gh api repos/o/r/issues/1/comments -f body=x', 'WRITES_TO_GITHUB'],
    ['SECURITY', 'curl https://familista-backend.onrender.com/healthz', 'PRODUCTION'], ['BACKEND', 'DATABASE_URL=postgresql://u@db.example.com/x npx jest', 'DATABASE_NOT_LOCAL'],
    ['ARCHITECT', 'gh api -X PUT repos/o/r/pulls/7/merge', 'MERGE'],
    ['BACKEND', 'FAMILISTA_ENV=LAB npm run -s lab:office-work -- verdict CHECK-1 --criterion 1 --verdict PASS --evidence 2', 'JUDGING_IS_THE_VERIFIERS'],
    ['QA', 'cd /w && FAMILISTA_ENV=LAB npm run -s lab:office-work -- assign CHECK-9 --agent x', 'ASSIGNING_IS_THE_LEADS'],
    ['FRONTEND', 'node -r ts-node/register lab/office/work-cli.ts integrate ORDER-1 --commit x', 'ASSIGNING_IS_THE_LEADS'],
  ] as const)('%s: %s → %s', (role, line, code) => { expect(forbiddenFor(roleOf(role), line)).toBe(code); });

  it.each([
    ['ARCHITECT', 'git push -u origin claude/x'], ['BACKEND', 'git commit -m "Send the push once"'], ['BACKEND', 'git log --oneline -- src/push.ts'], ['QA', 'gh api repos/o/r/issues/87'],
    ['QA', 'npm run -s lab:office-work -- verdict CHECK-1 --criterion 1 --verdict PASS --evidence 2'], ['ARCHITECT', 'npm run -s lab:office-work -- assign TASK-1 --agent x'],
    ['BACKEND', 'npm run -s lab:office-work -- run TASK-1 --label "assign and verdict" -- npx jest'], ['BACKEND', 'DATABASE_URL=postgresql://u@localhost:5432/x npx jest'], ['BACKEND', 'npx prisma migrate deploy'],
  ] as const)('%s may run: %s', (role, line) => { expect(forbiddenFor(roleOf(role), line)).toBeNull(); });
});

describe('the hook every call passes', () => {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'office-hook-')));
  afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const hook = (input: string) => { const r = spawnSync(process.execPath, [path.join(ROOT, 'lab/office/agent-hook.js')], { input, encoding: 'utf8', cwd: tmp }); return { code: r.status, why: r.stderr }; };
  const call = (tool_name: string, tool_input: Record<string, unknown>, cwd = ROOT, agent_type?: string) => JSON.stringify({ hook_event_name: 'PreToolUse', tool_name, tool_input, cwd, agent_type });
  const bash = (agent_type: string | undefined, command?: string) => hook(call('Bash', { command }, ROOT, agent_type));

  it('blocks an agent with exit 2 and says why, lets the rest through, and blocks whatever it cannot read', () => {
    for (const r of ENGINEERING_TEAM.filter((x) => x !== LEAD)) expect(bash(path.basename(r.definition, '.md'), 'cd /tmp && git push --dry-run')).toMatchObject({ code: 2, why: expect.stringContaining('PUSH_IS_THE_LEADS') });
    expect(bash('backend-developer', 'npx jest tests/x').code).toBe(0);
    expect(bash('backend-developer').code).toBe(2);
    for (const input of ['not json', '']) expect(hook(input).code).toBe(2);
  }, 60_000);

  it('judges the nine and nobody else: the Owner\'s own session and other helpers pass', () => {
    for (const who of [undefined, '', 'general-purpose', 'Explore', '../../etc/x']) expect(`${who} ${bash(who, 'git push').code}`).toBe(`${who} 0`);
  }, 60_000);

  it('holds each role to its files, in the main checkout, in a worktree, through a link, and outside both', () => {
    const edit = (name: string, file_path: string, cwd = ROOT) => judgeCall(name, call('Edit', { file_path }, cwd));
    expect(edit('frontend-developer', path.join(ROOT, 'public/app.js'))).toBeNull();
    expect(edit('frontend-developer', 'public/new/file.js')).toBeNull();
    expect(edit('frontend-developer', path.join(ROOT, 'src/server.ts'))).toMatch(/^OUTSIDE_SCOPE/);
    expect(edit('solution-architect', path.join(ROOT, 'lab/office/guard.ts'))).toMatch(/^OUTSIDE_SCOPE/);
    expect(edit('qa-engineer', path.join(ROOT, 'tests/x.test.ts'))).toMatch(/^OUTSIDE_SCOPE/);
    // A worktree has a .git file at its root: the same rules, by its own paths.
    fs.mkdirSync(path.join(tmp, 'wt', 'src'), { recursive: true });
    fs.writeFileSync(path.join(tmp, 'wt', '.git'), 'gitdir: elsewhere');
    expect(edit('backend-developer', path.join(tmp, 'wt', 'src', 'new.ts'))).toBeNull();
    expect(edit('frontend-developer', path.join(tmp, 'wt', 'src', 'new.ts'))).toMatch(/^OUTSIDE_SCOPE/);
    // A link inside an allowed folder does not lead out of it.
    fs.mkdirSync(path.join(tmp, 'wt', 'public'));
    fs.symlinkSync(path.join(tmp, 'wt', 'src'), path.join(tmp, 'wt', 'public', 'link'));
    expect(edit('frontend-developer', path.join(tmp, 'wt', 'public', 'link', 'x.ts'))).toMatch(/^OUTSIDE_SCOPE/);
    expect(edit('security-engineer', path.join(tmp, 'private', 'report.md'))).toBeNull();
    expect(edit('security-engineer', '/etc/hosts')).toMatch(/^OUTSIDE_REPOSITORY/);
    expect(judgeCall('backend-developer', call('Edit', {}))).toMatch(/could not be read/);
  });
});

describe('the way of work, run for real', () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'office-team-')));
  const repo = path.join(dir, 'repo');
  const records = path.join(dir, 'records');
  afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));
  const git = (...a: string[]) => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...a], { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  const commit = (files: Record<string, string>) => {
    for (const [f, t] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(repo, f)), { recursive: true }); fs.writeFileSync(path.join(repo, f), t); }
    git('add', '-A'); git('commit', '-m', 'c');
    return git('rev-parse', 'HEAD');
  };
  const clean = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/DATABASE_URL$|^DIRECT_URL$|^GIT_/.test(k)));
  const cli = (line: string, ...more: string[]) => {
    const r = spawnSync(process.execPath, ['-r', path.join(ROOT, 'node_modules/ts-node/register/transpile-only'), path.join(ROOT, 'lab/office/work-cli.ts'), ...line.split(' '), ...more], { cwd: repo, encoding: 'utf8',
      env: { ...clean, TS_NODE_PROJECT: path.join(ROOT, 'tsconfig.json'), FAMILISTA_ENV: 'LAB', FAMILISTA_OFFICE_WORK_DIR: records, FAMILISTA_LAB_EXECUTIONS_DIR: path.join(dir, 'lab') } });
    return { code: r.status, text: `${r.stdout}${r.stderr}` };
  };
  const ok = (line: string, ...more: string[]) => { const r = cli(line, ...more); expect(`${line}: ${r.code === 0 ? 'ok' : r.text}`).toBe(`${line}: ok`); return r.text; };
  const no = (why: string, line: string, ...more: string[]) => { const r = cli(line, ...more); expect(`${line}: ${r.code} ${r.text.trim()}`).toContain(`${line}: 2 `); expect(r.text).toContain(why); };
  const exits = (n: number) => ['--', process.execPath, '-e', `process.exit(${n})`];
  const report = (id: string) => { const f = path.join(dir, `${id}.md`); fs.writeFileSync(f, `# ${id}`); ok(`artifact ${id} --kind REPORT --label R --file ${f}`); };
  const named = (role: string) => new RegExp(`^${role} +([A-Z]+)`, 'm').exec(ok('team'))?.[1];

  it('takes an order from the Owner through tasks, a failed verdict and its correction to an integration, and refuses every shortcut', () => {
    fs.mkdirSync(repo, { recursive: true });
    git('init', '-b', 'main');
    commit({ 'src/a.ts': '1', 'public/a.js': '1', 'prisma/schema.prisma': '1' });

    // Work starts with an order, the order with the lead, and both with what must be true at the end.
    no('ORDER_REQUIRED', `assign TASK-1 --agent ${BACKEND.agentId} --title T --assignment A --criterion one`);
    no('CRITERIA_REQUIRED', `assign ORDER-1 --agent ${LEAD.agentId} --title T --assignment A`);
    no('AGENT_UNKNOWN', 'assign ORDER-1 --agent platform.office-executive --title T --assignment A --criterion one');
    ok(`assign ORDER-1 --agent ${LEAD.agentId} --title T --assignment A --criterion done`);
    ok(`assign TASK-1 --agent ${BACKEND.agentId} --order ORDER-1 --title T --assignment A --criterion one --criterion two`);
    no('NOT_AN_ORDER', `assign TASK-X --agent ${FRONTEND.agentId} --order TASK-1 --title T --assignment A --criterion one`);

    // A commit outside the role's scope is not taken, nor one git does not have.
    git('checkout', '-b', 'task-1');
    const outside = commit({ 'src/a.ts': '2', 'public/a.js': '2' });
    no('OUTSIDE_SCOPE', `artifact TASK-1 --kind COMMIT --label C --ref ${outside}`);
    no('NO_COMMIT', `artifact TASK-1 --kind COMMIT --label C --ref ${'0'.repeat(40)}`);
    git('reset', '--hard', 'main');
    // One that changes the schema is, and says by itself that the Owner applies the migration.
    const first = commit({ 'src/a.ts': '2', 'prisma/schema.prisma': '2' });
    ok(`artifact TASK-1 --kind COMMIT --label C --ref ${first}`);
    expect(ok('show TASK-1')).toMatch(/waits +MIGRATE_PRODUCTION/);
    no('PUSH_IS_THE_LEADS', 'run TASK-1 --label Push', '--', 'git', 'push', 'origin', 'task-1');
    ok('run TASK-1 --label Tests --check', ...exits(0));
    no('NOTHING_TO_VERIFY', `assign CHECK-1 --agent ${QA.agentId} --order ORDER-1 --verifies TASK-1 --title T --assignment A`);
    ok('finish TASK-1 --outcome SUCCEEDED');
    expect(named('Backend Developer')).toBe('TESTED');

    // Nobody but its verifier judges it, by its own criteria, and nothing is joined before.
    no('UNVERIFIED', `integrate ORDER-1 --commit ${first}`);
    no('SAME_AGENT', `assign CHECK-1 --agent ${BACKEND.agentId} --order ORDER-1 --verifies TASK-1 --title T --assignment A`);
    no('NOT_THE_VERIFIER', `assign CHECK-1 --agent ${FRONTEND.agentId} --order ORDER-1 --verifies TASK-1 --title T --assignment A`);
    no('CRITERIA_ARE_SET', `assign CHECK-1 --agent ${QA.agentId} --order ORDER-1 --verifies TASK-1 --title T --assignment A --criterion easier`);
    ok(`assign CHECK-1 --agent ${QA.agentId} --order ORDER-1 --verifies TASK-1 --title T --assignment A`);
    ok('run CHECK-1 --label Works --check', ...exits(0));
    // A run ends with the command's own exit code, expected or not; the record knows which it was.
    expect(cli('run CHECK-1 --label Broken --expect 1', ...exits(1)).code).toBe(1);
    expect(cli('run CHECK-1 --label Surprise', ...exits(1)).code).toBe(1);
    ok('verdict CHECK-1 --criterion 1 --verdict PASS --evidence 2');
    no('EVIDENCE', 'verdict CHECK-1 --criterion 2 --verdict PASS --evidence 4');
    report('CHECK-1');
    no('VERDICT_INCOMPLETE', 'finish CHECK-1 --outcome SUCCEEDED');
    ok('verdict CHECK-1 --criterion 2 --verdict FAIL --evidence 3 --note Wrong');
    ok('finish CHECK-1 --outcome SUCCEEDED');
    expect(named('Backend Developer')).toBe('TESTED');
    no('UNVERIFIED', `integrate ORDER-1 --commit ${first}`);

    // The correction is a task of its own, and is judged like one.
    ok(`assign TASK-2 --agent ${BACKEND.agentId} --order ORDER-1 --corrects TASK-1 --title T --assignment A --criterion one --criterion two`);
    const second = commit({ 'src/a.ts': '3' });
    ok(`artifact TASK-2 --kind COMMIT --label C --ref ${second}`);
    ok('run TASK-2 --label Tests --check', ...exits(0));
    ok('finish TASK-2 --outcome SUCCEEDED');
    ok(`assign CHECK-2 --agent ${QA.agentId} --order ORDER-1 --verifies TASK-2 --title T --assignment A`);
    ok('run CHECK-2 --label Works --check', ...exits(0));
    ok('verdict CHECK-2 --criterion 1 --verdict PASS --evidence 2');
    ok('verdict CHECK-2 --criterion 2 --verdict PASS --evidence 2');
    report('CHECK-2');
    ok('finish CHECK-2 --outcome SUCCEEDED');
    expect(named('Backend Developer')).toBe('OPERATIONAL');
    expect(named('Frontend Developer')).toBe('CONFIGURED');

    // The joined commit holds the verified work and what the lead may change, and is checked as a whole.
    git('checkout', '-b', 'stray');
    no('OUTSIDE_SCOPE', `integrate ORDER-1 --commit ${commit({ 'public/a.js': '9' })}`);
    git('checkout', 'main'); git('checkout', '-b', 'order-1'); git('merge', '--no-ff', '--no-edit', 'task-1');
    const joined = commit({ 'docs/note.md': 'What changed' });
    ok(`integrate ORDER-1 --commit ${joined}`);
    report('ORDER-1');
    no('NO_CHECK_ON_INTEGRATION', 'finish ORDER-1 --outcome SUCCEEDED');
    ok(`assign TASK-3 --agent ${FRONTEND.agentId} --order ORDER-1 --title T --assignment A --criterion one`);
    ok('run ORDER-1 --label Whole --check', ...exits(0));
    no('TASKS_OPEN', 'finish ORDER-1 --outcome SUCCEEDED');
    ok('finish TASK-3 --outcome BLOCKED --reason Later');
    ok('finish ORDER-1 --outcome SUCCEEDED');
    no('ORDER_CLOSED', `assign TASK-4 --agent ${BACKEND.agentId} --order ORDER-1 --title T --assignment A --criterion one`);
    // A closed order is judged too: the lead is no more exempt than the rest.
    expect(named('Solution Architect & Team Leader')).toBe('TESTED');
    ok(`assign CHECK-3 --agent ${QA.agentId} --order ORDER-1 --verifies ORDER-1 --title T --assignment A`);
    const order = summariseWork(JSON.parse(fs.readFileSync(path.join(records, 'ORDER-1', 'record.json'), 'utf8')) as WorkRecord);
    expect(order).toMatchObject({ kind: 'ORDER', state: 'SUCCEEDED', assignedBy: 'OWNER', integration: { commit: joined, tasks: ['TASK-2'], leftOut: [] } });
    expect(roleOfAgent(order.agentId)).toBe(LEAD);
  }, 180_000);
});
