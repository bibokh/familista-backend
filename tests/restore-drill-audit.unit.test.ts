// The restore drill's audit verification (scripts/restore-drill/audit.js)
// ─────────────────────────────────────────────────────────────────────────────
// Three things are pinned here:
//   1. each formula the verifier implements a second time equals the
//      application's own, so a chain the platform writes is a chain the drill
//      accepts (the FLEAO L2 ones as soon as the schema has them);
//   2. every kind of break is caught, with a passing chain as the control;
//   3. nothing the drill prints carries a record, an id or a value from one.

import fs from 'fs';
import path from 'path';

jest.mock('../src/config/database', () => ({ prisma: {} }));

import { computeRowHash } from '../src/security/audit-chain.service';
import { fold, STOP_CONTRACT, STOP_ENGAGED, STOP_REFUSED, STOP_RELEASED } from '../src/platform/intelligence/emergency-stop';
import { canonical as registryCanonical } from '../src/platform/agents/registry';
import { chainHash, digestOf } from '../src/platform/agents/trace-chain';
import { LOOP_RUN_GENESIS as LAB_LOOP_RUN_GENESIS } from '../lab/orchestrator/loop-execution';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const audit = require('../scripts/restore-drill/audit.js');

type Row = Record<string, any>;
const ROOT = path.join(__dirname, '..');
const CLUB_A = 'club-secret-alpha-0001';
const CLUB_B = 'club-secret-bravo-0002';
const ACTOR = 'actor-secret-0003';
const SECRET_REASON = 'reason-secret-0004';

function securityChain(clubId: string, n: number): { events: Row[]; head: Row } {
  const events: Row[] = [];
  let prev = 'GENESIS';
  for (let i = 0; i < n; i++) {
    const r = {
      clubId, chainPosition: String(i), actorId: i % 2 ? null : ACTOR, action: `secret.action.${i}`, entityType: i % 3 ? 'Player' : null,
      entityId: i % 2 ? `entity-secret-${i}` : null, payloadHash: audit.sha256(`p${i}`), previousHash: prev,
      createdAt: new Date(Date.UTC(2026, 5, 1, 9, 0, i, 7)).toISOString(),
    };
    const currentHash = computeRowHash({ ...r, timestampIso: r.createdAt });
    events.push({ ...r, currentHash });
    prev = currentHash;
  }
  return { events, head: { clubId, nextPosition: String(n), lastHash: prev } };
}

function stopChain(n: number): Row[] {
  const rows: Row[] = [];
  let prev = audit.STOP_GENESIS;
  for (let v = 1; v <= n; v++) {
    const state = v % 2 ? 'ENGAGED' : 'RELEASED';
    const body = { contract: audit.STOP_CONTRACT, version: v, state, scope: v === 3 ? 'agent:club.tactical' : 'global',
      strength: state === 'ENGAGED' ? 'HALT' : null, reason: `${SECRET_REASON} ${v}`, at: new Date(Date.UTC(2026, 5, 2, 9, v)).toISOString(), prevHash: prev };
    const metadata = { ...body, hash: audit.stopEventHash(body) };
    rows.push({ action: state === 'ENGAGED' ? 'agents.stop.engaged' : 'agents.stop.released', metadata });
    prev = metadata.hash;
  }
  return rows;
}

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v));
const only = (checks: Row[]) => checks.filter((c) => !c.ok).map((c) => c.name);

describe('the verifier computes what the application writes', () => {
  it('a security audit row hashes as computeRowHash does, nulls included', () => {
    for (const { events } of [securityChain(CLUB_A, 5)]) {
      for (const e of events) expect(audit.securityRowHash(e)).toBe(e.currentHash);
    }
  });

  it('a stop chain it accepts is one the stop itself reads as KNOWN, and one it rejects the stop reads as unavailable', () => {
    const rows = stopChain(4);
    expect(fold(rows.map((r) => r.metadata))).toMatchObject({ status: 'KNOWN', version: 4, head: rows[3].metadata.hash });
    expect(audit.verifyStopChain(rows).ok).toBe(true);
    const edited = clone(rows); edited[1].metadata.reason = 'edited';
    expect(fold(edited.map((r) => r.metadata))).toMatchObject({ status: 'UNAVAILABLE', cause: 'INTEGRITY' });
    expect(audit.verifyStopChain(edited).ok).toBe(false);
  });

  // The verifier selects stop rows by action name. Were the application to rename an action, a restored stop chain
  // would read as "no records" and pass; this pin turns that drift into a failing test instead.
  it('selects stop rows by the application\'s own action names and contract', () => {
    expect(audit.STOP_ACTIONS).toEqual({ [STOP_ENGAGED]: 'ENGAGED', [STOP_RELEASED]: 'RELEASED' });
    expect(audit.STOP_CONTRACT).toBe(STOP_CONTRACT);
    expect(Object.keys(audit.STOP_ACTIONS)).not.toContain(STOP_REFUSED);
  });

  it('uses the registry\'s canonical form and the trace chain\'s hash', () => {
    const values = [null, 'a', 1.5, [3, { b: 1, a: [null, 'é'] }], { z: { y: 'x', a: 'b' }, a: '\u2028\n"' }];
    for (const v of values) expect(audit.canonical(v)).toBe(registryCanonical(v));
    const e = { seq: 3, type: 'STEP', taskId: null, agentId: 'agent:x', code: 'OK', detail: '{"a":1}', prev: 'f'.repeat(64) };
    expect(audit.traceHash(e)).toBe(chainHash(e));
    expect(audit.LOOP_RUN_GENESIS).toBe(LAB_LOOP_RUN_GENESIS);
    expect(audit.subjectDigest({ adminId: null, clubId: CLUB_A })).toBe(digestOf({ adminId: null, clubId: CLUB_A }));
  });

  // Active as soon as the schema has the FLEAO L2 chain: then its writer must exist and agree with the verifier.
  it('agrees with the FLEAO L2 platform chain whenever the schema has it', () => {
    const schema = fs.readFileSync(path.join(ROOT, 'prisma/schema.prisma'), 'utf8');
    const modulePath = path.join(ROOT, 'src/platform/governance/platform-audit-chain.ts');
    const hasL2 = /\nmodel PlatformChainHead \{/.test(schema);
    expect(fs.existsSync(modulePath)).toBe(hasL2);
    if (!hasL2) return;
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const l2 = require(modulePath.replace(/\.ts$/, ''));
    expect(audit.PLATFORM_AUDIT_GENESIS).toBe(l2.PLATFORM_AUDIT_GENESIS);
    const entry = { id: 'e1', adminId: null, userId: ACTOR, clubId: CLUB_A, creatorId: null, action: 'agents.stop.engaged', category: 'PLATFORM_ADMIN',
      resourceType: 'agent-stop', resourceId: 'global', metadata: { b: 1, a: [2] }, ipAddress: null, userAgent: null, result: 'SUCCESS',
      message: 'm', createdAt: new Date('2026-06-03T10:00:00.123Z'), chainPosition: null, previousHash: null, currentHash: null, subjectDigest: null };
    const subject = l2.subjectDigestOf(entry);
    expect(audit.subjectDigest(entry)).toBe(subject);
    const theirs = l2.linkOf(entry, 7, 'a'.repeat(64), subject);
    const ours = audit.platformLink({ ...entry, createdAt: entry.createdAt.toISOString() }, 7, 'a'.repeat(64), subject);
    expect(ours).toEqual(theirs);
    expect(audit.traceHash(ours)).toBe(chainHash(theirs));
  });
});

describe('security audit chains', () => {
  const a = securityChain(CLUB_A, 6);
  const b = securityChain(CLUB_B, 2);
  const events = [...a.events, ...b.events];
  const heads = [a.head, b.head];
  const kindOf = (evs: Row[], hs: Row[] = heads) => audit.verifySecurityChains(evs, hs).breaks.map((x: Row) => x.kind);

  it('positive control: every chain verifies from genesis to its head', () => {
    const v = audit.verifySecurityChains(events, heads);
    expect(v).toMatchObject({ ok: true, chains: 2, records: 8, breaks: [] });
    expect(audit.verifySecurityChains([], []).ok).toBe(true);
  });

  it('a record edited, removed, duplicated or moved is caught, and so is a cut tail or a missing head', () => {
    const edited = clone(events); edited[2].action = 'other';
    expect(kindOf(edited)).toEqual(['modified']);
    expect(kindOf(events.filter((_, i) => i !== 3))).toEqual(['missing']);
    expect(kindOf([...events, { ...events[1] }])).toEqual(['duplicated']);
    const swapped = clone(events); [swapped[1].chainPosition, swapped[2].chainPosition] = [swapped[2].chainPosition, swapped[1].chainPosition];
    expect(kindOf(swapped)).toEqual(['reordered']);
    expect(kindOf(events.filter((_, i) => i !== 5))).toEqual(['missing']); // the newest record of A: its head says 6
    expect(kindOf(events, [b.head])).toEqual(['no head']);
    expect(kindOf([], heads)).toEqual(['missing', 'missing']); // heads that name records no longer there
    const relinked = clone(events); relinked[4].previousHash = 'e'.repeat(64);
    expect(kindOf(relinked)).toEqual(['broken']);
  });

  it('a head moved away from its last record is caught', () => {
    expect(kindOf(events, [{ ...a.head, lastHash: 'd'.repeat(64) }, b.head])).toEqual(['head mismatch']);
    expect(kindOf(events, [{ ...a.head, nextPosition: '5' }, b.head])).toEqual(['head mismatch']);
  });
});

describe('the emergency-stop chain', () => {
  const rows = stopChain(5);
  const kinds = (r: Row[]) => audit.verifyStopChain(r).breaks.map((x: Row) => x.kind);

  it('positive control: verifies, and an empty record is a valid one', () => {
    expect(audit.verifyStopChain(rows)).toMatchObject({ ok: true, records: 5 });
    expect(audit.verifyStopChain([]).ok).toBe(true);
  });

  it('an edited, removed, duplicated, foreign or mislabelled event is caught', () => {
    const edited = clone(rows); edited[2].metadata.scope = 'global';
    expect(kinds(edited)).toEqual(['modified']);
    expect(kinds(rows.filter((_, i) => i !== 1))).toEqual(['missing']);
    expect(kinds([...rows, clone(rows[0])])).toEqual(['duplicated']);
    expect(kinds([...rows, { action: 'agents.stop.engaged', metadata: { note: 'not a stop event' } }])).toEqual(['unreadable']);
    const relabelled = clone(rows); relabelled[0].action = 'agents.stop.released';
    expect(kinds(relabelled)).toEqual(['modified']);
  });

  it('cannot see its newest events removed: the stop keeps no head in the database (FLEAO L1.1), and says so', () => {
    expect(audit.verifyStopChain(rows.slice(0, 3)).ok).toBe(true);
    expect(audit.describeAudit(audit.verifyAudit({ securityEvents: [], securityHeads: [], stopEvents: rows }), false).join('\n'))
      .toMatch(/the newest stop events \(no head; FLEAO L1\.1\)/);
  });
});

describe('the FLEAO L2 chains, when the restored schema has them', () => {
  function platformChain(n: number, opts: { nullClubAt?: number; adminId?: string } = {}) {
    const entries: Row[] = [];
    let prev = audit.PLATFORM_AUDIT_GENESIS;
    for (let p = 1; p <= n; p++) {
      const e: Row = { id: `pe-${p}`, adminId: opts.adminId ?? null, userId: ACTOR, clubId: CLUB_A, creatorId: null, action: 'loop.run.started', category: 'PLATFORM_ADMIN',
        resourceType: 'loop-run', resourceId: `run-${p}`, metadata: { n: p }, ipAddress: null, userAgent: null, result: 'SUCCESS', message: null,
        createdAt: new Date(Date.UTC(2026, 5, 3, 9, p)).toISOString() };
      const subject = audit.subjectDigest(e);
      const hash = audit.traceHash(audit.platformLink(e, p, prev, subject));
      entries.push({ ...e, chainPosition: String(p), previousHash: prev, currentHash: hash, subjectDigest: subject });
      prev = hash;
    }
    if (opts.nullClubAt) entries[opts.nullClubAt - 1].clubId = null;
    return { entries, head: { nextPosition: String(n + 1), lastHash: prev } };
  }
  function runChain(id: string, n: number) {
    const events: Row[] = [];
    let prev = audit.LOOP_RUN_GENESIS;
    for (let s = 1; s <= n; s++) {
      const e = { seq: s, type: 'STEP', taskId: `step-${s}`, agentId: null, code: s === n ? 'SUCCEEDED' : null, detail: `detail ${s}`, prev };
      const hash = chainHash(e);
      events.push({ runId: id, seq: s, type: e.type, stepId: e.taskId, agentId: e.agentId, code: e.code, detail: e.detail, prev, hash });
      prev = hash;
    }
    return { run: { id, eventCount: n, lastHash: prev }, events };
  }

  it('positive control: the platform chain and every run verify; a nulled club is accepted and counted', () => {
    const p = platformChain(4, { nullClubAt: 2 });
    expect(audit.verifyPlatformChain(p.entries, p.head)).toMatchObject({ ok: true, records: 4, nulledReferences: 1 });
    expect(audit.verifyPlatformChain([], null).ok).toBe(true);
    const r1 = runChain('run-1', 3); const r2 = runChain('run-2', 0);
    expect(audit.verifyLoopRuns([r1.run, r2.run], r1.events)).toMatchObject({ ok: true, chains: 2, records: 3 });
  });

  it('negative: an edited subject or entry, a removed entry, a moved head, and a run that lost or gained an event', () => {
    const p = platformChain(4);
    // Both references set: a changed club cannot be a SET NULL, so it is a modification.
    const withAdmin = platformChain(4, { adminId: 'admin-1' });
    const subject = clone(withAdmin.entries); subject[1].clubId = CLUB_B;
    expect(audit.verifyPlatformChain(subject, withAdmin.head).breaks[0].kind).toBe('modified');
    // The recorded limitation (docs/fleao/L2-MIGRATION.md, As built): with a reference null, a mismatch is counted, not failed.
    const nulled = clone(p.entries); nulled[1].clubId = CLUB_B;
    expect(audit.verifyPlatformChain(nulled, p.head)).toMatchObject({ ok: true, nulledReferences: 1 });
    const meta = clone(p.entries); meta[2].metadata = { n: 99 };
    expect(audit.verifyPlatformChain(meta, p.head).breaks[0].kind).toBe('modified');
    expect(audit.verifyPlatformChain(p.entries.filter((_, i) => i !== 1), p.head).breaks[0].kind).toBe('missing');
    expect(audit.verifyPlatformChain(p.entries.slice(0, 3), p.head).breaks[0].kind).toBe('missing');
    expect(audit.verifyPlatformChain(p.entries, null).breaks[0].kind).toBe('head mismatch');
    const r = runChain('run-1', 3);
    expect(audit.verifyLoopRuns([r.run], r.events.slice(0, 2)).breaks[0].kind).toBe('missing');
    expect(audit.verifyLoopRuns([{ ...r.run, eventCount: 2 }], r.events).breaks[0].kind).toBe('head mismatch');
    const edited = clone(r.events); edited[0].detail = 'x';
    expect(audit.verifyLoopRuns([r.run], edited).breaks[0].kind).toBe('modified');
    expect(audit.verifyLoopRuns([], r.events).breaks[0].kind).toBe('no head');
  });

  it('verifyAudit makes the L2 chains mandatory exactly when the schema has them', () => {
    const base = { securityEvents: [], securityHeads: [], stopEvents: [] };
    expect(audit.verifyAudit({ ...base, l2: null }).checks).toHaveLength(2);
    const p = platformChain(2);
    const v = audit.verifyAudit({ ...base, l2: { platformEntries: p.entries, platformHead: { ...p.head, lastHash: 'x' }, runs: [], runEvents: [] } });
    expect(v.checks).toHaveLength(4);
    expect(only(v.checks)).toEqual(['Platform governance chain verifies (FLEAO L2)']);
    expect(audit.verifyAudit(undefined)).toMatchObject({ ran: false });
  });
});

describe('reading the restored database', () => {
  it('reads only: every statement is a SELECT or the session time zone, and the L2 tables are named only when present', () => {
    const before = audit.auditSql({ chain: false, head: false, runs: false });
    const after = audit.auditSql({ chain: true, head: true, runs: true });
    for (const sql of [before, after, audit.L2_PROBE_SQL]) {
      for (const stmt of sql.split(';').map((s: string) => s.trim()).filter(Boolean)) expect(stmt).toMatch(/^(SELECT|SET TIME ZONE 'UTC'|\)::text)/);
      expect(sql).not.toMatch(/\b(INSERT|UPDATE|DELETE|TRUNCATE|DROP|ALTER|CREATE|COPY)\b/i);
    }
    expect(before).not.toMatch(/PlatformChainHead|LoopRun|chainPosition" IS NOT NULL/);
    expect(after).toMatch(/PlatformChainHead/);
    expect(after).toMatch(/"LoopRunEvent"/);
  });

  it('parses tagged lines and refuses a missing L2 section the probe said exists', () => {
    const tagged = audit.parseTagged('noise\nsecurityEvents\t[]\nsecurityHeads\t[]\nstopEvents\t[]\n');
    expect(audit.auditData(tagged, null)).toMatchObject({ securityEvents: [], l2: null });
    expect(() => audit.auditData(tagged, { chain: true, head: true, runs: false })).toThrow(/platform chain/);
    expect(() => audit.parseTagged('securityEvents\t[not json')).toThrow();
  });
});

describe('confidentiality', () => {
  it('nothing printed carries a club, actor, action, entity, reason or hash, passing or failing, counts allowed or not', () => {
    const a = securityChain(CLUB_A, 4);
    const stops = stopChain(2);
    const good = audit.verifyAudit({ securityEvents: a.events, securityHeads: [a.head], stopEvents: stops });
    const brokenEvents = clone(a.events); brokenEvents[1].action = 'changed';
    const bad = audit.verifyAudit({ securityEvents: brokenEvents, securityHeads: [a.head], stopEvents: stops.slice(1) });
    const text = [true, false].flatMap((exact) => [...audit.describeAudit(good, exact), ...audit.describeAudit(bad, exact),
      ...good.checks.map((c: Row) => audit.describeCheck(c, exact)), ...bad.checks.map((c: Row) => audit.describeCheck(c, exact))]).join('\n');
    for (const secret of [CLUB_A, ACTOR, SECRET_REASON, 'secret.action', 'entity-secret', a.head.lastHash, stops[0].metadata.hash]) {
      expect(text).not.toContain(secret);
    }
    expect(audit.describeAudit(bad, false).join('\n')).not.toMatch(/at \d/); // no positions without permission
    expect(audit.describeAudit(bad, true).join('\n')).toMatch(/chain 1 at 1/);
  });
});
