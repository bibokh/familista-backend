/**
 * 20261201300000_restore_algorithm_telemetry_checks — what Jest can prove from the source.
 *
 * Production recorded 20261007100000_algorithm_runtime_telemetry without running it (its table had been pushed from the
 * Prisma models), so the eight CHECK constraints that keep free text out of the platform's algorithm telemetry were never
 * created. The restore must put back exactly those eight — the same names and the same expressions as the original
 * migration and as the restore drill's audit — and must never write, change or delete a row. Its behaviour on real
 * PostgreSQL (production's state, a database built from the migrations, a row that breaks a check, the rollback and the
 * replay) is proved in tests/production-shape-remediation.integration.test.ts.
 */
import * as fs from 'fs';
import * as path from 'path';

/* eslint-disable @typescript-eslint/no-var-requires */
const { TELEMETRY_PROTECTIONS } = require('../scripts/restore-drill-ci.js');

const ROOT = path.resolve(__dirname, '..');
const read = (f: string) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const DIR = 'prisma/migrations/20261201300000_restore_algorithm_telemetry_checks';
const ORIGINAL = read('prisma/migrations/20261007100000_algorithm_runtime_telemetry/migration.sql');
const RESTORE = read(`${DIR}/migration.sql`);
const DOWN = read(`${DIR}/down.sql`);
const squash = (x: string) => x.replace(/\s+/g, ' ').trim();
const code = (sql: string) => sql.replace(/--[^\n]*/g, '');

/** The original migration's checks: name → expression, read from its ALTER TABLE … ADD CONSTRAINT … CHECK (…). */
function originalChecks(): Map<string, string> {
  const body = code(ORIGINAL).slice(code(ORIGINAL).indexOf('ALTER TABLE "AlgorithmTelemetryBucket"'));
  const out = new Map<string, string>();
  for (const part of body.split('ADD CONSTRAINT "').slice(1)) {
    const name = part.slice(0, part.indexOf('"'));
    const open = part.indexOf('CHECK (') + 'CHECK ('.length;
    let depth = 1; let i = open;
    for (; i < part.length && depth > 0; i += 1) { if (part[i] === '(') depth += 1; else if (part[i] === ')') depth -= 1; }
    out.set(name, squash(part.slice(open, i - 1)));
  }
  return out;
}
/** The restore's checks, from its VALUES list ('name', $e$expression$e$). */
function restoreChecks(): Map<string, string> {
  return new Map([...RESTORE.matchAll(/\('(AlgorithmTelemetryBucket_[a-z_]+)',\s*\$e\$([\s\S]*?)\$e\$\)/g)].map((m) => [m[1], squash(m[2])]));
}

describe('20261201300000: restoring the algorithm telemetry checks', () => {
  it('restores exactly the original migration’s eight checks, with the same expressions, and the drill audits the same eight', () => {
    const original = originalChecks();
    expect(original.size).toBe(8);
    expect([...restoreChecks()].sort()).toEqual([...original].sort());
    expect(TELEMETRY_PROTECTIONS.map((p: { name: string; expr: string }) => [p.name, squash(p.expr)]).sort()).toEqual([...original].sort());
  });

  it('sorts after every migration it follows, so a deploy runs it after the telemetry table exists', () => {
    const names = fs.readdirSync(path.join(ROOT, 'prisma/migrations')).filter((d) => /^\d{14}_/.test(d)).sort();
    expect(names.indexOf(path.basename(DIR))).toBeGreaterThan(names.indexOf('20261201200000_design_studio_catalogue_agents'));
  });

  it('never writes a row: no INSERT, UPDATE, DELETE, TRUNCATE or DROP; each check is added NOT VALID and only if absent', () => {
    expect(code(RESTORE)).not.toMatch(/\b(INSERT|UPDATE|DELETE|TRUNCATE|DROP)\b/i);
    expect(RESTORE).toContain("ADD CONSTRAINT %I CHECK (%s) NOT VALID");
    expect(RESTORE).toContain('IF NOT EXISTS (SELECT 1 FROM pg_constraint');
    expect(RESTORE).toContain('VALIDATE CONSTRAINT %I');
    // a VALIDATE that existing rows refuse leaves the check enforced for new rows and names it; it does not fail the deploy
    expect(RESTORE).toMatch(/WHEN check_violation THEN[\s\S]*RAISE WARNING '% is enforced for new rows but not validated/);
    expect(RESTORE).toContain('CREATE INDEX IF NOT EXISTS "AlgorithmTelemetryBucket_bucketStart_idx"');
    expect(RESTORE).toContain('CREATE UNIQUE INDEX IF NOT EXISTS "AlgorithmTelemetryBucket_algorithmKey_version_fingerprint_s_key"');
  });

  it('marks what it adds, and the rollback removes only what is marked: nothing on a database built from the migrations', () => {
    const mark = 'restored by 20261201300000_restore_algorithm_telemetry_checks';
    expect(RESTORE).toContain(`'${mark}'`);
    expect(DOWN).toContain(`obj_description(k.oid, 'pg_constraint') = '${mark}'`);
    expect(code(DOWN)).not.toMatch(/\b(INSERT|UPDATE|DELETE|TRUNCATE|DROP (TABLE|INDEX))\b/i);
    expect(code(DOWN).match(/DROP CONSTRAINT/g)).toHaveLength(1);
  });
});
