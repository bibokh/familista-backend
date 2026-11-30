#!/usr/bin/env node
/**
 * The database's own record of what protects it, read from the PostgreSQL catalogue only (never a row): for every
 * table in "public" its row-level-security state, and every policy, constraint, trigger, index, function and enum
 * type, each with its definition. Two catalogues compare object by object (`diffCatalogues`), so a database can be
 * checked against one built from the migrations: what is missing, what differs, what is extra.
 *
 *   node scripts/security/schema-catalogue.js <database-url> > catalogue.json
 *
 * Read-only: one SELECT per category inside a READ ONLY transaction.
 */
'use strict';

const { execFileSync } = require('child_process');

const QUERIES = {
  rls: `SELECT c.relname || '|' || c.relrowsecurity || '|' || c.relforcerowsecurity FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p')`,
  policy: `SELECT tablename || '.' || policyname || '|' || cmd || '|' || array_to_string(roles, ',') || '|' || regexp_replace(coalesce(qual, ''), '\\s+', ' ', 'g') || '|' || regexp_replace(coalesce(with_check, ''), '\\s+', ' ', 'g')
        FROM pg_policies WHERE schemaname = 'public'`,
  constraint: `SELECT c.relname || '.' || k.conname || '|' || k.contype::text || '|' || k.convalidated || '|' || regexp_replace(pg_get_constraintdef(k.oid), '\\s+', ' ', 'g')
        FROM pg_constraint k JOIN pg_class c ON c.oid = k.conrelid JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public'`,
  trigger: `SELECT c.relname || '.' || t.tgname || '|' || pg_get_triggerdef(t.oid) FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
        JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND NOT t.tgisinternal`,
  index: `SELECT tablename || '.' || indexname || '|' || indexdef FROM pg_indexes WHERE schemaname = 'public'`,
  function: `SELECT p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')|' || md5(p.prosrc) FROM pg_proc p
        JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'public'`,
  enum: `SELECT t.typname || '|' || string_agg(e.enumlabel, ',' ORDER BY e.enumsortorder) FROM pg_type t JOIN pg_enum e ON e.enumtypid = t.oid
        JOIN pg_namespace n ON n.oid = t.typnamespace WHERE n.nspname = 'public' GROUP BY t.typname`,
};

/** Every category as { key: definition }, read through psql in one READ ONLY transaction. */
function readCatalogue(url, { psql = 'psql', env = process.env } = {}) {
  const sql = ['BEGIN TRANSACTION READ ONLY;',
    ...Object.entries(QUERIES).map(([k, q]) => `SELECT '#${k}';\n${q.replace(/\s+/g, ' ')};`), 'COMMIT;'].join('\n');
  const out = execFileSync(psql, ['-X', '-q', '-At', '-v', 'ON_ERROR_STOP=1', url], { input: sql, env, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  const cat = Object.fromEntries(Object.keys(QUERIES).map((k) => [k, {}]));
  let current = null;
  for (const line of out.split('\n')) {
    if (!line) continue;
    if (line.startsWith('#') && line.slice(1) in QUERIES) { current = line.slice(1); continue; }
    const i = line.indexOf('|');
    cat[current][line.slice(0, i)] = line.slice(i + 1);
  }
  return cat;
}

/** What `actual` lacks, holds differently, or holds in addition, against `expected`; per category, sorted. */
function diffCatalogues(expected, actual) {
  const out = {};
  for (const k of Object.keys(QUERIES)) {
    const e = expected[k] || {}, a = actual[k] || {};
    const missing = Object.keys(e).filter((x) => !(x in a)).sort();
    const differs = Object.keys(e).filter((x) => x in a && a[x] !== e[x]).sort();
    const extra = Object.keys(a).filter((x) => !(x in e)).sort();
    out[k] = { missing, differs, extra };
  }
  return out;
}

module.exports = { QUERIES, readCatalogue, diffCatalogues };

if (require.main === module) {
  const url = process.argv[2];
  if (!url) { console.error('usage: schema-catalogue.js <database-url>'); process.exit(2); }
  process.stdout.write(JSON.stringify(readCatalogue(url), null, 1) + '\n');
}
