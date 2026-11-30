#!/usr/bin/env node
/**
 * Writes the migration that replays, object by object, migrations a database recorded as applied without running.
 *
 * Production's start script (render-start.sh) marks a migration applied, running none of its SQL, when PostgreSQL
 * says one of its objects "already exists". After the schema had been pushed from the Prisma models (which creates
 * tables, columns, indexes and plain foreign keys, and nothing else), ten migrations were recorded that way, and
 * everything only SQL can hold — row-level security and its policies, guard and immutability triggers and their
 * functions, checks, partial unique indexes, composite tenant foreign keys — was never created.
 *
 * The replay re-runs those migrations' own statements, in their order, each in its own sub-transaction:
 *   - an object that is already there is left as it is (CREATE … IF NOT EXISTS where PostgreSQL has it; otherwise the
 *     "already exists" error is caught), so on a database built from the migrations the replay changes nothing;
 *   - a "drop and re-create" of one constraint or trigger runs as one unit: if the new one cannot be created, the old
 *     one is kept;
 *   - a statement that existing rows refuse (a check, a foreign key, a unique index) is not applied, and a WARNING
 *     names it — never a NOT VALID half-measure, never a failed migration (a failed migration stops the deploy);
 *   - statements that change rows are never replayed; the migration reports the rows they would have changed.
 *
 *   node scripts/security/migration-replay.js            writes prisma/migrations/<REPLAY_NAME>/migration.sql
 *   node scripts/security/migration-replay.js --check    exits 1 when the committed file differs from what it writes
 */
'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..', '..');
const MIGRATIONS = path.join(ROOT, 'prisma', 'migrations');
const REPLAY_NAME = '20261130120000_replay_migrations_recorded_without_running';

/**
 * The migrations production recorded without running: DS-1b (its "DesignProject_context_active" was absent, the 42704
 * of 27 November) and the ten after club_projects (render-start.sh reconciliation, 29 November 2026). club_projects
 * itself ran. Where one of these did run in full, its replay finds every object in place and changes nothing.
 */
const SKIPPED = Object.freeze([
  '20261111100000_design_studio_persistence',
  '20261123100000_design_studio_brand_kit',
  '20261123200000_design_studio_team_rosters',
  '20261123210000_design_studio_collections',
  '20261123220000_manufacturing_requests',
  '20261124100000_design_reviews',
  '20261124200000_privacy_foundation',
  '20261125100000_creator_tenancy',
  '20261125200000_creator_sharing',
  '20261126100000_commercial_plans_billing',
  '20261126200000_manufacturing_quotation_terms',
]);

/** Indexes older migrations created that a schema push drops (they are not declared in the Prisma schema). */
const DROPPED_BY_PUSH = Object.freeze([
  ['20260819120000_staff_market_expansion', 'StaffProfile_careerIntent_idx'],
  ['20260820090000_coaches_command_center', 'StaffProfile_isDemo_idx'],
  ['20260824190000_offer_to_clubs_terms', 'PlayerOfferToClub_toClubId_status_expiresAt_idx'],
  ['20260830120000_familista_league', 'Fixture_competitionId_scheduledAt_idx'],
  ['20260906090000_club_lifecycle', 'Club_lifecycle_idx'],
]);

/** SQL text → statements, splitting on top-level semicolons; comments, strings, identifiers and $tag$ bodies respected. */
function splitStatements(sql) {
  const out = [];
  let cur = '';
  let i = 0;
  while (i < sql.length) {
    const ch = sql[i], next = sql[i + 1];
    if (ch === '-' && next === '-') { const e = sql.indexOf('\n', i); i = e === -1 ? sql.length : e + 1; cur += '\n'; continue; }
    if (ch === '/' && next === '*') { const e = sql.indexOf('*/', i + 2); i = e === -1 ? sql.length : e + 2; cur += ' '; continue; }
    if (ch === "'" || ch === '"') {
      let j = i + 1;
      while (j < sql.length) { if (sql[j] === ch) { if (sql[j + 1] === ch) { j += 2; continue; } break; } j++; }
      cur += sql.slice(i, j + 1); i = j + 1; continue;
    }
    if (ch === '$') {
      const m = /^\$([A-Za-z_][A-Za-z0-9_]*)?\$/.exec(sql.slice(i));
      if (m) {
        const tag = m[0];
        const e = sql.indexOf(tag, i + tag.length);
        const end = e === -1 ? sql.length : e + tag.length;
        cur += sql.slice(i, end); i = end; continue;
      }
    }
    if (ch === ';') { if (cur.trim()) out.push(cur.trim()); cur = ''; i++; continue; }
    cur += ch; i++;
  }
  if (cur.trim()) out.push(cur.trim());
  return out.map((s) => s.replace(/\n\s*\n/g, '\n'));
}

const isData = (s) => /^(INSERT|UPDATE|DELETE)\b/i.test(s);

/** The idempotent spelling PostgreSQL offers for a statement, where it offers one. */
function idempotent(s) {
  return s
    .replace(/^CREATE TABLE "/i, 'CREATE TABLE IF NOT EXISTS "')
    .replace(/^CREATE (UNIQUE )?INDEX "/i, (m, u) => `CREATE ${u || ''}INDEX IF NOT EXISTS "`)
    .replace(/\bADD COLUMN "(?!IF NOT EXISTS)/gi, 'ADD COLUMN IF NOT EXISTS "');
}

/** What a dropping statement drops, so it can travel with the statement that re-creates it. */
function droppedKey(s) {
  let m = /^ALTER TABLE "([^"]+)"\s+DROP CONSTRAINT (?:IF EXISTS )?"([^"]+)"$/i.exec(s);
  if (m) return `constraint:${m[1]}.${m[2]}`;
  m = /^DROP TRIGGER (?:IF EXISTS )?"([^"]+)" ON "([^"]+)"$/i.exec(s);
  if (m) return `trigger:${m[2]}.${m[1]}`;
  return null;
}
function createdKey(s) {
  let m = /^ALTER TABLE "([^"]+)"\s+ADD CONSTRAINT "([^"]+)"/i.exec(s);
  if (m) return `constraint:${m[1]}.${m[2]}`;
  m = /^CREATE TRIGGER "([^"]+)"[\s\S]*?\bON "([^"]+)"/i.exec(s);
  if (m) return `trigger:${m[2]}.${m[1]}`;
  return null;
}

/** The CHECK constraints a CREATE TABLE declares inline, as ALTER TABLE … ADD CONSTRAINT statements. */
function inlineChecks(s) {
  const t = /^CREATE TABLE (?:IF NOT EXISTS )?"([^"]+)"/i.exec(s);
  if (!t) return [];
  const out = [];
  const re = /CONSTRAINT "([^"]+)" CHECK \(/g;
  let m;
  while ((m = re.exec(s))) {
    let depth = 1, j = re.lastIndex;
    while (j < s.length && depth > 0) { if (s[j] === '(') depth++; else if (s[j] === ')') depth--; j++; }
    out.push(`ALTER TABLE "${t[1]}" ADD CONSTRAINT "${m[1]}" CHECK (${s.slice(re.lastIndex, j - 1)})`);
  }
  return out;
}

/** Policies a migration renames later: "Table.old" → "new". */
function policyRenames(names, read) {
  const out = new Map();
  for (const name of names) {
    for (const s of splitStatements(read(name))) {
      const m = /^ALTER POLICY "([^"]+)" ON "([^"]+)" RENAME TO "([^"]+)"$/i.exec(s);
      if (m) out.set(`${m[2]}.${m[1]}`, m[3]);
    }
  }
  return out;
}

/** A CREATE POLICY whose policy is renamed later runs only where neither name is there (on a migrated database, the new one is). */
function guardRenamedPolicy(s, renames) {
  const m = /^CREATE POLICY "([^"]+)" ON "([^"]+)"/i.exec(s);
  const renamed = m && renames.get(`${m[2]}.${m[1]}`);
  if (!renamed) return s;
  const q = '$' + 'p' + '$', g = '$' + 'g' + '$';
  return `DO ${g} BEGIN IF NOT EXISTS (SELECT 1 FROM pg_policy WHERE polrelid = '"${m[2]}"'::regclass AND polname IN ('${m[1]}', '${renamed}')) `
    + `THEN EXECUTE ${q}${s}${q}; END IF; END ${g}`;
}

/** One migration's statements as replay units: [{ label, statements: [] }], and the data statements left out. */
function unitsOf(name, sql, renames = new Map()) {
  const stmts = splitStatements(sql);
  const units = [];
  const skippedData = [];
  const pending = new Map(); // dropped key → its drop statement, waiting for the statement that re-creates it
  stmts.forEach((s, n) => {
    const label = `${name} #${n + 1}`;
    if (isData(s)) { skippedData.push(label); return; }
    const dk = droppedKey(s);
    if (dk && stmts.slice(n + 1).some((t) => createdKey(t) === dk)) { pending.set(dk, s); return; }
    const ck = createdKey(s);
    if (ck && pending.has(ck)) {
      const drop = pending.get(ck).replace(/DROP CONSTRAINT "/i, 'DROP CONSTRAINT IF EXISTS "').replace(/^DROP TRIGGER "/i, 'DROP TRIGGER IF EXISTS "');
      pending.delete(ck);
      units.push({ label, statements: [drop, idempotent(s)] });
      return;
    }
    units.push({ label, statements: [guardRenamedPolicy(idempotent(s), renames)] });
    inlineChecks(s).forEach((c, k) => units.push({ label: `${label} check ${k + 1}`, statements: [c] }));
  });
  for (const [k, s] of pending) units.push({ label: `${name} (drop of ${k})`, statements: [s] });
  return { units, skippedData };
}

/** A dollar-quote tag that does not occur in the text. */
function tagFor(text, n) {
  let t = `$r${n}$`;
  while (text.includes(t)) t = `$r${n}x${Math.random().toString(36).slice(2, 6)}$`;
  return t;
}

const UNIT_FN = `-- Runs one unit (one statement, or a drop with the statement that re-creates it) in its own sub-transaction.
-- "Already exists" and "already renamed" are the normal outcome where the object is in place; any other refusal is a
-- WARNING naming the unit, and the unit leaves nothing behind.
CREATE OR REPLACE FUNCTION pg_temp.familista_replay_unit(label text, stmts text[]) RETURNS void LANGUAGE plpgsql AS $u$
DECLARE s text;
BEGIN
  BEGIN
    FOREACH s IN ARRAY stmts LOOP EXECUTE s; END LOOP;
  EXCEPTION
    WHEN duplicate_table OR duplicate_object OR duplicate_column OR duplicate_function OR duplicate_schema THEN NULL;
    WHEN undefined_object THEN
      IF NOT (stmts[1] ~* '^ALTER POLICY \\S+ ON \\S+ RENAME TO') THEN
        RAISE WARNING 'familista replay: % not applied (%: %)', label, SQLSTATE, SQLERRM;
      END IF;
    WHEN OTHERS THEN
      RAISE WARNING 'familista replay: % not applied (%: %)', label, SQLSTATE, SQLERRM;
  END;
END
$u$;`;

/** The whole replay migration, as committed. */
function buildReplay({ root = ROOT } = {}) {
  const mdir = path.join(root, 'prisma', 'migrations');
  const parts = [];
  const data = [];
  let n = 0;
  const read = (name) => fs.readFileSync(path.join(mdir, name, 'migration.sql'), 'utf8');
  const renames = policyRenames(SKIPPED, read);
  for (const name of SKIPPED) {
    const { units, skippedData } = unitsOf(name, read(name), renames);
    data.push(...skippedData);
    parts.push(`-- ── ${name}: ${units.length} unit(s) ──`);
    for (const u of units) {
      n++;
      const arr = u.statements.map((s) => { const t = tagFor(s, n); return `${t}${s}${t}`; }).join(',\n    ');
      parts.push(`SELECT pg_temp.familista_replay_unit('${u.label}', ARRAY[\n    ${arr}\n  ]::text[]);`);
    }
  }
  for (const [name, index] of DROPPED_BY_PUSH) {
    const sql = fs.readFileSync(path.join(mdir, name, 'migration.sql'), 'utf8');
    const s = splitStatements(sql).find((x) => x.includes(`"${index}"`) && /^CREATE (UNIQUE )?INDEX/i.test(x));
    if (!s) throw new Error(`${index} is not created by ${name}`);
    n++;
    const t = tagFor(s, n);
    parts.push(`-- ── ${name}: ${index}, dropped by a schema push ──`);
    parts.push(`SELECT pg_temp.familista_replay_unit('${name} ${index}', ARRAY[${t}${idempotent(s)}${t}]::text[]);`);
  }
  return [
    `-- Replay of migrations recorded as applied without running`,
    `-- ─────────────────────────────────────────────────────────────────────────────`,
    `-- GENERATED by scripts/security/migration-replay.js — do not edit; regenerate.`,
    `--`,
    `-- The production database was pushed from the Prisma schema, so when these migrations ran their first statement`,
    `-- met an object that already existed, and render-start.sh recorded each as applied without running it. Their`,
    `-- tables existed; everything only SQL can hold did not: row-level security and its policies on fifteen tables,`,
    `-- guard and immutability triggers and their functions, checks, partial unique indexes, composite tenant keys.`,
    `--`,
    `-- This re-runs their own statements, in order, each unit in its own sub-transaction: what exists is left as it is`,
    `-- (so on a database built from the migrations nothing changes); a drop and its re-creation are one unit; what`,
    `-- existing rows refuse is not applied and is named in a WARNING; nothing here fails the migration. Statements that`,
    `-- change rows are not replayed (${data.join(', ') || 'none'}); the last statement reports whether any row needed them.`,
    ``,
    UNIT_FN,
    ``,
    ...parts,
    ``,
    `-- privacy_foundation moved the names held in a request's frozen specification into ManufacturingRequestPerson. A`,
    `-- request that still holds a name there is reported, never rewritten here.`,
    `DO $d$`,
    `DECLARE n bigint;`,
    `BEGIN`,
    `  PERFORM set_config('familista.rls_mode', 'system', true);`,
    `  SELECT count(*) INTO n FROM "ManufacturingRequest" r`,
    `   WHERE EXISTS (SELECT 1 FROM jsonb_array_elements(coalesce(r."spec"->'entries', '[]'::jsonb)) e WHERE e ? 'name');`,
    `  IF n > 0 THEN RAISE WARNING 'familista replay: % manufacturing request(s) still hold names in their specification', n; END IF;`,
    `END`,
    `$d$;`,
    ``,
  ].join('\n');
}

module.exports = { splitStatements, unitsOf, inlineChecks, policyRenames, buildReplay, SKIPPED, DROPPED_BY_PUSH, REPLAY_NAME, idempotent };

if (require.main === module) {
  const file = path.join(MIGRATIONS, REPLAY_NAME, 'migration.sql');
  const sql = buildReplay();
  if (process.argv.includes('--check')) {
    const now = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
    if (now !== sql) { console.error(`${path.relative(ROOT, file)} is not what scripts/security/migration-replay.js writes; regenerate it`); process.exit(1); }
    console.log('replay migration in sync');
  } else {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, sql);
    console.log(`wrote ${path.relative(ROOT, file)}`);
  }
}
