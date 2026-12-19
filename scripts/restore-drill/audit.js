'use strict';
// Familista — audit verification of a restored backup (restore drill)
// ─────────────────────────────────────────────────────────────────────────────
// A restore proves the bytes came back. This proves the audit evidence in them
// still holds: every hash chain the platform keeps is walked from its genesis to
// its head, each link recomputed, and each head compared with the last record.
//
//   SecurityAuditEvent   one chain per club, positions 0 … n-1, from "GENESIS";
//                        SecurityChainHead names the next position and last hash
//                        (src/security/audit-chain.service.ts computeRowHash)
//   emergency stop       PlatformAuditLog agents.stop.engaged / released, the
//                        event in metadata, versions 1 … n from 64 zeros
//                        (src/platform/intelligence/emergency-stop.ts hashOf)
//   FLEAO L2, when the restored schema has it:
//     platform chain     PlatformAuditLog chainPosition 1 … n from the platform
//                        genesis; PlatformChainHead names the next position and
//                        last hash (src/platform/governance/platform-audit-chain.ts)
//     loop runs          LoopRunEvent seq 1 … eventCount per run, from the run
//                        genesis; LoopRun names the count and last hash
//
// The formulas are implemented here a second time, on purpose: a verifier that
// shares the writer's code shares its bugs. tests/restore-drill-audit.unit.test.ts
// pins each one to the application's own.
//
// Confidentiality: the restored rows are read into this process only. Nothing
// returned for printing names a club, an actor, an action, an id or any value
// from a record: only which chain kinds hold, what kind of break was found, and
// counts and positions, which render() shows only where exact counts are allowed.
//
// What it cannot see, and says so: a chain removed together with its head, the
// newest stop events (the stop keeps no head in the database; FLEAO L1.1), a
// chain rewritten consistently by someone holding the database owner's
// credentials (external anchoring is L1.1's), and a bulk wipe of
// PlatformAuditLog, which nothing in the database refuses yet. Entries that are
// not chained rest on the signed backup's SHA-256 alone.

const crypto = require('crypto');

const sha256 = (s) => crypto.createHash('sha256').update(String(s), 'utf8').digest('hex');

/** The registry's canonical form (src/platform/agents/registry.ts): keys sorted, arrays as given. */
function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

const SECURITY_GENESIS = 'GENESIS';
const STOP_CONTRACT = 'familista.agent-stop/v1';
const STOP_GENESIS = '0'.repeat(64);
const STOP_ACTIONS = Object.freeze({ 'agents.stop.engaged': 'ENGAGED', 'agents.stop.released': 'RELEASED' });
const PLATFORM_AUDIT_GENESIS = sha256('familista.platform-audit/v1');
const LOOP_RUN_GENESIS = sha256('familista.loop-run/v1');

/** One SecurityAuditEvent's hash, from its predecessor's: computeRowHash. */
function securityRowHash(r) {
  return sha256([r.previousHash, r.actorId ?? '', r.clubId, r.action, r.entityType ?? '', r.entityId ?? '', r.payloadHash, r.createdAt].join('|'));
}

/** One stop event's hash: emergency-stop.ts hashOf. */
function stopEventHash(e) {
  return sha256(JSON.stringify([e.contract, e.version, e.state, e.scope, e.strength, e.reason, e.at, e.prevHash]));
}

/** A trace link's hash: src/platform/agents/trace-chain.ts chainHash. */
function traceHash(e) {
  return sha256(`${e.prev}\n${canonical({ seq: e.seq, type: e.type, taskId: e.taskId, agentId: e.agentId, code: e.code, detail: e.detail })}`);
}

/** The references of a platform entry as they were when chained: platform-audit-chain.ts subjectDigestOf. */
function subjectDigest(r) {
  return sha256(canonical({ adminId: r.adminId ?? null, clubId: r.clubId ?? null }));
}

/** A platform entry as a link of its chain: platform-audit-chain.ts linkOf. */
function platformLink(r, position, prev, subject) {
  return {
    seq: position, type: r.action, taskId: r.resourceId ?? null, agentId: r.userId ?? null, code: r.result,
    detail: canonical({
      id: r.id, category: r.category, resourceType: r.resourceType ?? null, creatorId: r.creatorId ?? null,
      metadata: r.metadata ?? null, ipAddress: r.ipAddress ?? null, userAgent: r.userAgent ?? null,
      message: r.message ?? null, createdAt: r.createdAt, subject,
    }),
    prev,
  };
}

// ── walking a chain ──────────────────────────────────────────────────────────

/**
 * Walk one chain's records in stored order. `position(r)` is the record's own
 * number, `expected` the first number, `prevOf`/`hashOf` its stored links and
 * `recompute(r, prev)` the hash it should have. The first break is named:
 *   missing     a number skipped (a record removed)
 *   duplicated  a number, or a whole record, seen twice
 *   reordered   the record links to another record of the chain, not the one before
 *   modified    the link is right but the record no longer hashes to its stored hash
 *   broken      the link names nothing in the chain
 */
function walk(records, { position, expected, genesis, prevOf, hashOf, recompute }) {
  const hashes = new Set(records.map(hashOf));
  const seenHash = new Set();
  let prev = genesis;
  let next = expected;
  for (let i = 0; i < records.length; i++) {
    const r = records[i];
    const at = position(r);
    if (at < next) return { ok: false, kind: 'duplicated', at, count: i };
    if (at > next) return { ok: false, kind: 'missing', at: next, count: i };
    if (seenHash.has(hashOf(r))) return { ok: false, kind: 'duplicated', at, count: i };
    if (prevOf(r) !== prev) return { ok: false, kind: hashes.has(prevOf(r)) || prevOf(r) === genesis ? 'reordered' : 'broken', at, count: i };
    if (recompute(r, prev) !== hashOf(r)) return { ok: false, kind: 'modified', at, count: i };
    seenHash.add(hashOf(r));
    prev = hashOf(r);
    next += 1;
  }
  return { ok: true, kind: null, at: null, count: records.length, last: prev, next };
}

function groupBy(rows, key) {
  const m = new Map();
  for (const r of rows) {
    const k = key(r);
    if (!m.has(k)) m.set(k, []);
    m.get(k).push(r);
  }
  return m;
}

/** A verdict for one kind of chain: the chains, the records, and the first break of each broken chain. */
function verdict(name, chains, breaks, extra = {}) {
  const records = chains.reduce((n, c) => n + c, 0);
  return { name, ok: breaks.length === 0, chains: chains.length, records, breaks, ...extra };
}

// ── the chains ───────────────────────────────────────────────────────────────

/** Every club's SecurityAuditEvent chain, checked against its SecurityChainHead. */
function verifySecurityChains(events, heads) {
  const byClub = groupBy(events, (e) => e.clubId);
  const headOf = new Map(heads.map((h) => [h.clubId, h]));
  const clubs = [...new Set([...byClub.keys(), ...headOf.keys()])].sort();
  const counts = [];
  const breaks = [];
  clubs.forEach((club, index) => {
    const rows = (byClub.get(club) || []).slice().sort((a, b) => Number(a.chainPosition) - Number(b.chainPosition));
    const w = walk(rows, {
      position: (r) => Number(r.chainPosition), expected: 0, genesis: SECURITY_GENESIS,
      prevOf: (r) => r.previousHash, hashOf: (r) => r.currentHash, recompute: (r, prev) => securityRowHash({ ...r, previousHash: prev }),
    });
    counts.push(rows.length);
    if (!w.ok) { breaks.push({ chain: index + 1, kind: w.kind, at: w.at }); return; }
    const head = headOf.get(club);
    if (!head) { breaks.push({ chain: index + 1, kind: 'no head', at: rows.length }); return; }
    if (Number(head.nextPosition) !== rows.length || head.lastHash !== w.last) {
      breaks.push({ chain: index + 1, kind: Number(head.nextPosition) > rows.length ? 'missing' : 'head mismatch', at: rows.length });
    }
  });
  return verdict('Security audit chains verify from genesis to head', counts, breaks);
}

/** The emergency stop's record: the events in metadata, versions 1 … n, each linked and hashed. */
function verifyStopChain(rows) {
  const events = [];
  const breaks = [];
  for (const r of rows) {
    const e = r.metadata;
    if (!e || typeof e !== 'object' || e.contract !== STOP_CONTRACT || !Number.isInteger(e.version)) {
      breaks.push({ chain: 1, kind: 'unreadable', at: null });
      continue;
    }
    if (STOP_ACTIONS[r.action] !== e.state) breaks.push({ chain: 1, kind: 'modified', at: e.version });
    events.push(e);
  }
  if (!breaks.length) {
    events.sort((a, b) => a.version - b.version);
    const w = walk(events, {
      position: (e) => e.version, expected: 1, genesis: STOP_GENESIS,
      prevOf: (e) => e.prevHash, hashOf: (e) => e.hash, recompute: (e) => stopEventHash(e),
    });
    if (!w.ok) breaks.push({ chain: 1, kind: w.kind, at: w.at });
  }
  return verdict('Emergency-stop chain verifies', rows.length ? [rows.length] : [], breaks.slice(0, 1));
}

/** FLEAO L2: the chained platform entries and their head. A nulled club or admin (SET NULL) is accepted and counted. */
function verifyPlatformChain(entries, head) {
  const rows = entries.slice().sort((a, b) => Number(a.chainPosition) - Number(b.chainPosition));
  let nulledReferences = 0;
  const breaks = [];
  for (const r of rows) {
    if ((r.subjectDigest ?? '') === subjectDigest(r)) continue;
    if (r.clubId === null || r.adminId === null) nulledReferences += 1;
    else { breaks.push({ chain: 1, kind: 'modified', at: Number(r.chainPosition) }); break; }
  }
  if (!breaks.length) {
    const w = walk(rows, {
      position: (r) => Number(r.chainPosition), expected: 1, genesis: PLATFORM_AUDIT_GENESIS,
      prevOf: (r) => r.previousHash, hashOf: (r) => r.currentHash,
      recompute: (r, prev) => traceHash(platformLink(r, Number(r.chainPosition), prev, r.subjectDigest ?? '')),
    });
    if (!w.ok) breaks.push({ chain: 1, kind: w.kind, at: w.at });
    else if (head ? (Number(head.nextPosition) !== rows.length + 1 || head.lastHash !== w.last) : rows.length > 0) {
      breaks.push({ chain: 1, kind: head && Number(head.nextPosition) > rows.length + 1 ? 'missing' : 'head mismatch', at: rows.length + 1 });
    }
  }
  return verdict('Platform governance chain verifies (FLEAO L2)', rows.length ? [rows.length] : [], breaks, { nulledReferences });
}

/** FLEAO L2: each run's events, 1 … eventCount, linked from the run genesis to the run's last hash. */
function verifyLoopRuns(runs, events) {
  const byRun = groupBy(events, (e) => e.runId);
  const ids = [...new Set([...runs.map((r) => r.id), ...byRun.keys()])].sort();
  const runOf = new Map(runs.map((r) => [r.id, r]));
  const counts = [];
  const breaks = [];
  ids.forEach((id, index) => {
    const rows = (byRun.get(id) || []).slice().sort((a, b) => a.seq - b.seq);
    counts.push(rows.length);
    const w = walk(rows, {
      position: (e) => e.seq, expected: 1, genesis: LOOP_RUN_GENESIS, prevOf: (e) => e.prev, hashOf: (e) => e.hash,
      recompute: (e, prev) => traceHash({ seq: e.seq, type: e.type, taskId: e.stepId ?? null, agentId: e.agentId ?? null, code: e.code ?? null, detail: e.detail, prev }),
    });
    if (!w.ok) { breaks.push({ chain: index + 1, kind: w.kind, at: w.at }); return; }
    const run = runOf.get(id);
    if (!run) { breaks.push({ chain: index + 1, kind: 'no head', at: rows.length }); return; }
    if (run.eventCount !== rows.length || run.lastHash !== w.last) {
      breaks.push({ chain: index + 1, kind: run.eventCount > rows.length ? 'missing' : 'head mismatch', at: rows.length });
    }
  });
  return verdict('Loop-run event chains verify (FLEAO L2)', counts, breaks);
}

/**
 * Every chain the restored schema has. `data.l2` is null before the FLEAO L2
 * migration; with it, the platform chain and the loop runs are mandatory too.
 */
function verifyAudit(data) {
  if (!data || !Array.isArray(data.securityEvents) || !Array.isArray(data.securityHeads) || !Array.isArray(data.stopEvents)) {
    return { ran: false, checks: [], l2: false };
  }
  const checks = [verifySecurityChains(data.securityEvents, data.securityHeads), verifyStopChain(data.stopEvents)];
  if (data.l2) {
    checks.push(verifyPlatformChain(data.l2.platformEntries || [], data.l2.platformHead || null));
    checks.push(verifyLoopRuns(data.l2.runs || [], data.l2.runEvents || []));
  }
  return { ran: true, checks, l2: Boolean(data.l2) };
}

// ── reading the restored database ────────────────────────────────────────────

const iso = (col) => `to_char(${col}, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;
const json = (tag, select) => `SELECT '${tag}' || chr(9) || (${select})::text;`;

/** Which FLEAO L2 objects the restored schema has: one row, read before the queries that name them. */
const L2_PROBE_SQL = `SELECT 'l2' || chr(9) || jsonb_build_object(
  'chain', EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'PlatformAuditLog' AND column_name = 'chainPosition'),
  'head', to_regclass('public."PlatformChainHead"') IS NOT NULL,
  'runs', to_regclass('public."LoopRun"') IS NOT NULL AND to_regclass('public."LoopRunEvent"') IS NOT NULL)::text;
`;

/** The queries, each one line: a tag, a tab, then a JSON array. Read whole, in one session, in UTC. */
function auditSql(l2) {
  const parts = [
    "SET TIME ZONE 'UTC';",
    json('securityEvents', `SELECT coalesce(jsonb_agg(jsonb_build_object('clubId', "clubId", 'chainPosition', "chainPosition"::text,
      'actorId', "actorId", 'action', "action", 'entityType', "entityType", 'entityId', "entityId", 'payloadHash', "payloadHash",
      'previousHash', "previousHash", 'currentHash', "currentHash", 'createdAt', ${iso('"createdAt"')}) ORDER BY "clubId", "chainPosition", "id"), '[]'::jsonb)
      FROM "SecurityAuditEvent"`),
    json('securityHeads', `SELECT coalesce(jsonb_agg(jsonb_build_object('clubId', "clubId", 'nextPosition', "nextPosition"::text, 'lastHash', "lastHash") ORDER BY "clubId"), '[]'::jsonb)
      FROM "SecurityChainHead"`),
    json('stopEvents', `SELECT coalesce(jsonb_agg(jsonb_build_object('action', "action", 'metadata', "metadata") ORDER BY "createdAt", "id"), '[]'::jsonb)
      FROM "PlatformAuditLog" WHERE "action" IN ('agents.stop.engaged', 'agents.stop.released')`),
  ];
  if (l2 && l2.chain && l2.head) {
    parts.push(json('platformEntries', `SELECT coalesce(jsonb_agg(jsonb_build_object('id', "id", 'adminId', "adminId", 'userId', "userId",
      'clubId', "clubId", 'creatorId', "creatorId", 'action', "action", 'category', "category"::text, 'resourceType', "resourceType",
      'resourceId', "resourceId", 'metadata', "metadata", 'ipAddress', "ipAddress", 'userAgent', "userAgent", 'result', "result"::text,
      'message', "message", 'createdAt', ${iso('"createdAt"')}, 'chainPosition', "chainPosition"::text, 'previousHash', "previousHash",
      'currentHash', "currentHash", 'subjectDigest', "subjectDigest") ORDER BY "chainPosition"), '[]'::jsonb)
      FROM "PlatformAuditLog" WHERE "chainPosition" IS NOT NULL`));
    parts.push(json('platformHead', `SELECT coalesce((SELECT jsonb_build_object('nextPosition', "nextPosition"::text, 'lastHash', "lastHash")
      FROM "PlatformChainHead" WHERE "id" = 'platform'), 'null'::jsonb)`));
  }
  if (l2 && l2.runs) {
    parts.push(json('runs', `SELECT coalesce(jsonb_agg(jsonb_build_object('id', "id", 'eventCount', "eventCount", 'lastHash', "lastHash") ORDER BY "id"), '[]'::jsonb)
      FROM "LoopRun"`));
    parts.push(json('runEvents', `SELECT coalesce(jsonb_agg(jsonb_build_object('runId', "runId", 'seq', "seq", 'type', "type", 'stepId', "stepId",
      'agentId', "agentId", 'code', "code", 'detail', "detail", 'prev', "prev", 'hash', "hash") ORDER BY "runId", "seq"), '[]'::jsonb)
      FROM "LoopRunEvent"`));
  }
  return `${parts.join('\n')}\n`;
}

/** Tagged lines into one object; a line that is not ours, or JSON that does not parse, is an error. */
function parseTagged(stdout) {
  const out = {};
  for (const line of String(stdout || '').split('\n')) {
    const tab = line.indexOf('\t');
    if (tab <= 0) continue;
    const tag = line.slice(0, tab);
    if (!/^[A-Za-z0-9]+$/.test(tag)) continue;
    out[tag] = JSON.parse(line.slice(tab + 1));
  }
  return out;
}

/** The rows verifyAudit needs, from the tagged output of auditSql. */
function auditData(tagged, l2) {
  const data = { securityEvents: tagged.securityEvents, securityHeads: tagged.securityHeads, stopEvents: tagged.stopEvents, l2: null };
  if (l2 && ((l2.chain && l2.head) || l2.runs)) {
    data.l2 = {
      platformEntries: tagged.platformEntries || [], platformHead: tagged.platformHead || null,
      runs: tagged.runs || [], runEvents: tagged.runEvents || [],
    };
    if (l2.chain && l2.head && !Array.isArray(tagged.platformEntries)) throw new Error('the platform chain could not be read');
    if (l2.runs && !(Array.isArray(tagged.runs) && Array.isArray(tagged.runEvents))) throw new Error('the loop runs could not be read');
  }
  return data;
}

// ── saying what was found, without the records ──────────────────────────────

/** One check's detail, for the verdict table: what holds or the kind of break; counts and positions only when allowed. */
function describeCheck(c, exact) {
  if (c.ok) {
    const scope = exact ? `${c.chains} chain(s), ${c.records} record(s)` : (c.records > 0 ? 'records present' : 'no records');
    const nulled = c.nulledReferences ? `; ${exact ? c.nulledReferences : 'some'} reference(s) nulled by a deleted club or admin, accepted` : '';
    return `${scope}; every link and hash recomputed, every head matches${nulled}`;
  }
  const kinds = [...new Set(c.breaks.map((b) => b.kind))].join(', ');
  const where = exact ? `: ${c.breaks.slice(0, 5).map((b) => `chain ${b.chain}${b.at === null ? '' : ` at ${b.at}`}`).join('; ')}` : '';
  return `${c.breaks.length} chain(s) broken (${kinds})${where}`;
}

/** The lines the drill prints about the audit evidence. */
function describeAudit(audit, exact) {
  if (!audit || !audit.ran) return ['Audit verification: did not run'];
  return [
    ...audit.checks.map((c) => `${c.name.replace(/ verif(y|ies).*$/, '')}: ${c.ok ? 'verified' : 'FAILED'} — ${describeCheck(c, exact)}`),
    `Audit schema: ${audit.l2 ? 'with FLEAO L2 (platform chain and loop runs verified)' : 'before FLEAO L2'}`,
    'Audit limits: a chain removed with its head, the newest stop events (no head; FLEAO L1.1), a consistent rewrite by the database owner (external anchoring: L1.1) and a bulk wipe of PlatformAuditLog are not detectable here; unchained entries rest on the signed backup hash',
  ];
}

module.exports = {
  canonical, sha256, securityRowHash, stopEventHash, traceHash, subjectDigest, platformLink,
  walk, verifySecurityChains, verifyStopChain, verifyPlatformChain, verifyLoopRuns, verifyAudit,
  L2_PROBE_SQL, auditSql, parseTagged, auditData, describeCheck, describeAudit,
  SECURITY_GENESIS, STOP_CONTRACT, STOP_GENESIS, STOP_ACTIONS, PLATFORM_AUDIT_GENESIS, LOOP_RUN_GENESIS,
};
