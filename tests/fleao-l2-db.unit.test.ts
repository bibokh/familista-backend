// FLEAO L2 — the pieces of the database milestone that need no database
// ─────────────────────────────────────────────────────────────────────────────
// The real-PostgreSQL proof is tests/fleao-l2-db.integration.test.ts. This file
// pins what must not drift without anyone noticing:
//   - the stored loop run and its approvals use the LAB executor's constants;
//   - the platform governance chain covers the emergency stop's own actions;
//   - the chainer is off by default, and with it off nothing runs or throws;
//   - L2 stays LAB-only: nothing in the running platform reaches the run and
//     approval stores, and the stop's only tie to the chain is a post-commit kick.

import { createHash } from 'crypto';
import { readFileSync, readdirSync, statSync } from 'fs';
import { join, relative, sep } from 'path';
import { APPROVAL_TTL_MS, approvalRefusal, type ApprovalCase } from '../src/platform/loop-runs/approval-rules';
import { LOOP_RUN_CONTRACT, LOOP_RUN_GENESIS, isTerminalState } from '../src/platform/loop-runs/run-store';
import * as lab from '../lab/orchestrator/loop-execution';
import { GOVERNANCE_ACTIONS, PLATFORM_AUDIT_CONTRACT, PLATFORM_AUDIT_GENESIS } from '../src/platform/governance/platform-audit-chain';
import {
  PlatformAuditChainer, chainerEnabled, kickPlatformAuditChain, platformAuditChainStatus,
} from '../src/platform/governance/platform-audit-chainer';
import { STOP_ENGAGED, STOP_REFUSED, STOP_RELEASED } from '../src/platform/intelligence/emergency-stop';

const ROOT = join(__dirname, '..');
const MIGRATION = readFileSync(join(ROOT, 'prisma/migrations/20261219100000_fleao_l2_loops/migration.sql'), 'utf8');
const sha256 = (s: string): string => createHash('sha256').update(s).digest('hex');

function filesUnder(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...filesUnder(p));
    else if (/\.(ts|js)$/.test(name)) out.push(p);
  }
  return out;
}
const rel = (p: string): string => relative(ROOT, p).split(sep).join('/');

describe('the stored run and the LAB executor are one contract', () => {
  it('shares the approval lifetime and the run genesis with lab/orchestrator/loop-execution.ts', () => {
    expect(APPROVAL_TTL_MS).toBe(lab.APPROVAL_TTL_MS);
    expect(LOOP_RUN_CONTRACT).toBe(lab.LOOP_RUN_CONTRACT);
    expect(LOOP_RUN_GENESIS).toBe(lab.LOOP_RUN_GENESIS);
  });

  it('starts runs and the platform chain in the migration from the same contracts as the code', () => {
    const genesisOf = (contract: string): string => `encode(sha256(convert_to('${contract}', 'UTF8')), 'hex')`;
    expect(MIGRATION).toContain(genesisOf(LOOP_RUN_CONTRACT));
    expect(MIGRATION).toContain(genesisOf(PLATFORM_AUDIT_CONTRACT));
    expect(LOOP_RUN_GENESIS).toBe(sha256(LOOP_RUN_CONTRACT));
    expect(PLATFORM_AUDIT_GENESIS).toBe(sha256(PLATFORM_AUDIT_CONTRACT));
  });

  it('has the LAB executor\'s terminal states, and only RUNNING and WAITING_APPROVAL are live', () => {
    const enumBody = /enum LoopRunState \{([^}]*)\}/.exec(readFileSync(join(ROOT, 'prisma/schema.prisma'), 'utf8'))?.[1] ?? '';
    const states = enumBody.split(/\s+/).filter(Boolean);
    expect(states.filter((x) => isTerminalState(x)).sort()).toEqual([...lab.TERMINAL_STATES].sort());
    expect(states.filter((x) => !isTerminalState(x)).sort()).toEqual(['RUNNING', 'WAITING_APPROVAL']);
  });
});

describe('approval rules', () => {
  const base: ApprovalCase = {
    decision: 'APPROVED', status: 'PENDING', deciderId: 'owner', requesterId: 'agent', deciderIsApprover: true,
    now: 1_000, expiresAt: 1_000 + APPROVAL_TTL_MS, contextThen: 'ctx', contextNow: 'ctx',
  };

  it('allows an approver who did not ask, in time, under the same context', () => {
    expect(approvalRefusal(base)).toBeNull();
    expect(approvalRefusal({ ...base, decision: 'REJECTED' })).toBeNull();
  });

  it.each<[Partial<ApprovalCase>, string]>([
    [{ decision: 'MAYBE' }, 'DECISION_INVALID'],
    [{ status: 'APPROVED' }, 'NOT_PENDING'],
    [{ deciderId: 'agent' }, 'SELF_APPROVAL'],
    [{ deciderIsApprover: false }, 'NOT_APPROVER'],
    [{ now: 1_000 + APPROVAL_TTL_MS + 1 }, 'APPROVAL_EXPIRED'],
    [{ contextNow: 'other' }, 'APPROVAL_CONTEXT_CHANGED'],
  ])('refuses %j as %s', (change, code) => {
    expect(approvalRefusal({ ...base, ...change })).toBe(code);
  });

  it('names the first rule broken, in a fixed order', () => {
    expect(approvalRefusal({ ...base, deciderId: 'agent', deciderIsApprover: false, contextNow: 'other' })).toBe('SELF_APPROVAL');
    expect(approvalRefusal({ ...base, status: 'EXPIRED', now: base.expiresAt + 1 })).toBe('NOT_PENDING');
  });
});

describe('the platform governance chain', () => {
  it('covers every action the emergency stop writes', () => {
    for (const a of [STOP_ENGAGED, STOP_RELEASED, STOP_REFUSED]) expect(GOVERNANCE_ACTIONS).toContain(a);
  });
});

describe('the chainer is off unless asked for, and never in the way', () => {
  it('reads FLEAO_AUDIT_CHAIN=on and nothing else as on', () => {
    expect(chainerEnabled({})).toBe(false);
    expect(chainerEnabled({ FLEAO_AUDIT_CHAIN: 'off' })).toBe(false);
    expect(chainerEnabled({ FLEAO_AUDIT_CHAIN: '1' })).toBe(false);
    expect(chainerEnabled({ FLEAO_AUDIT_CHAIN: 'true' })).toBe(false);
    expect(chainerEnabled({ FLEAO_AUDIT_CHAIN: ' ON ' })).toBe(true);
  });

  it('touches no database when disabled', async () => {
    const db = new Proxy({}, { get: () => { throw new Error('the disabled chainer reached the database'); } });
    const chainer = new PlatformAuditChainer({ db: db as never, enabled: false });
    chainer.start();
    chainer.kick();
    await chainer.drain();
    expect(chainer.status()).toMatchObject({ enabled: false, state: 'DISABLED' });
    chainer.stop();
  });

  it('never throws from a kick, started or not', () => {
    expect(() => kickPlatformAuditChain()).not.toThrow();
    expect(platformAuditChainStatus().enabled).toBe(false);
  });
});

describe('L2 stays LAB-only', () => {
  const src = filesUnder(join(ROOT, 'src'));
  const imports = (file: string, what: RegExp): boolean => what.test(readFileSync(file, 'utf8'));

  it('only the AI Agents Office imports the run or approval stores, and only behind its Lab gate', () => {
    const users = src.filter((f) => !rel(f).startsWith('src/platform/loop-runs/') && imports(f, /from\s+['"][^'"]*loop-runs\//));
    expect(users.map(rel).sort()).toEqual(['src/platform/office/handoff-store.ts', 'src/platform/office/runner.ts', 'src/platform/office/views.ts']);
    // Every export of the runner and the views that can reach an L2 record is gated: the writers and the detail open with
    // assertOfficeLab(); the overview reads the L2 records only when isLab(), and null otherwise.
    const runner = readFileSync(join(ROOT, 'src/platform/office/runner.ts'), 'utf8');
    expect(runner).toMatch(/export function assertOfficeLab\(env: NodeJS\.ProcessEnv = process\.env\): void \{\n  if \(!isLab\(env\)\) throw new ConflictError/);
    // The first statement of each writer's body, found from its own signature and no further.
    const firstLineOf = (text: string, fn: string): string => {
      const at = text.indexOf(`export async function ${fn}(`);
      if (at < 0) return `(no ${fn})`;
      const open = text.indexOf('> {\n', at);
      return text.slice(open + 4).split('\n')[0];
    };
    const writers = ['startObjective', 'decideObjective', 'readObjectiveResult', 'handOffObjective', 'followHandoff'];
    expect(writers.map((fn) => [fn, firstLineOf(runner, fn)])).toEqual(writers.map((fn) => [fn, '  assertOfficeLab();']));
    const views = readFileSync(join(ROOT, 'src/platform/office/views.ts'), 'utf8');
    expect(views).toMatch(/export async function officeObjective\([^)]*\) \{\n  assertOfficeLab\(\);/);
    expect(views).toMatch(/work: lab \? await work\(db\) : null,/);
    expect(views).toMatch(/const lab = isLab\(\);/);
    expect((views.match(/await work\(db\)/g) ?? []).length).toBe(1);
    // Office M5-1: the hand-off's store only reads. It takes one reader from the run store, writes no row, and is used by
    // the gated runner, the gated view and the tools that authorizeTool allows to a Lab identity alone.
    const store = readFileSync(join(ROOT, 'src/platform/office/handoff-store.ts'), 'utf8');
    expect([...store.matchAll(/import \{([^}]*)\} from '[^']*loop-runs\/([^']+)'/g)].map((m) => [m[2], m[1].trim()])).toEqual([['run-store', 'LOOP_RUN_GENESIS, loadLoopRun, type StoredLoopRun']]);
    expect(store).not.toMatch(/\.(create|createMany|update|updateMany|upsert|delete|deleteMany)\(|\$executeRaw|runAsSystem\(|runAsOwner\(/);
    expect(store.match(/\$queryRaw[^;]*;/g)).toEqual(['$queryRaw<Array<{ now: Date }>>`SELECT now() AS now`;']); // the database's clock, nothing else
    expect(src.filter((f) => imports(f, /from\s+['"][^'"]*handoff-store['"]/)).map(rel).sort()).toEqual(['src/platform/office/runner.ts', 'src/platform/office/tools.ts', 'src/platform/office/views.ts']);
  });

  it('the stop reaches the chain only through the post-commit kick', () => {
    const stop = readFileSync(join(ROOT, 'src/platform/intelligence/emergency-stop.ts'), 'utf8');
    expect(stop).toMatch(/import \{ kickPlatformAuditChain \} from '\.\.\/governance\/platform-audit-chainer';/);
    expect(stop).not.toMatch(/platform-audit-chain'/);
    expect(stop).not.toMatch(/chainPending/);
  });

  it('only the server, the stop and the run store use the chainer', () => {
    const users = src.filter((f) => imports(f, /platform-audit-chainer'/)).map(rel).sort();
    expect(users).toEqual([
      'src/platform/intelligence/emergency-stop.ts',
      'src/platform/loop-runs/run-store.ts',
      'src/server.ts',
    ]);
  });
});
