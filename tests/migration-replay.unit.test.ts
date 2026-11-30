/**
 * scripts/security/migration-replay.js: the generator of the replay migration, and the committed file it writes.
 * Its effect on real databases is proven by tests/production-shape-remediation.integration.test.ts.
 */
import * as fs from 'fs';

/* eslint-disable @typescript-eslint/no-var-requires */
const R = require('../scripts/security/migration-replay.js');

describe('the replay of migrations recorded without running', () => {
  const committed = fs.readFileSync(`prisma/migrations/${R.REPLAY_NAME}/migration.sql`, 'utf8');

  it('the committed migration is exactly what the generator writes (regenerate, never hand-edit)', () => {
    expect(committed).toBe(R.buildReplay());
  });

  it('replays DS-1b and the ten Design Studio migrations, each of which exists, in their own order', () => {
    expect(R.SKIPPED[0]).toBe('20261111100000_design_studio_persistence');
    expect(R.SKIPPED).toHaveLength(11);
    expect([...R.SKIPPED].sort()).toEqual(R.SKIPPED);
    for (const m of R.SKIPPED) expect(fs.existsSync(`prisma/migrations/${m}/migration.sql`)).toBe(true);
    expect(R.SKIPPED).not.toContain('20261122200000_design_studio_club_projects'); // it ran in production
  });

  it('splits on top-level semicolons only: comments, strings and $tag$ bodies stay whole', () => {
    const sql = `-- a; comment\nCREATE FUNCTION f() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'x; y'; END $$;\n`
      + `/* b; */ ALTER TABLE "T" ADD CONSTRAINT "c" CHECK ("v" <> ';');\nSELECT $q$;$q$;`;
    expect(R.splitStatements(sql)).toEqual([
      `CREATE FUNCTION f() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'x; y'; END $$`,
      `ALTER TABLE "T" ADD CONSTRAINT "c" CHECK ("v" <> ';')`,
      'SELECT $q$;$q$',
    ]);
  });

  it('never replays a statement that changes rows', () => {
    const { units, skippedData } = R.unitsOf('m', `UPDATE "T" SET "a" = 1;\nINSERT INTO "T" VALUES (1);\nDELETE FROM "T";\nCREATE TABLE "T" ("a" INT)`);
    expect(skippedData).toEqual(['m #1', 'm #2', 'm #3']);
    expect(units.map((u: { statements: string[] }) => u.statements)).toEqual([['CREATE TABLE IF NOT EXISTS "T" ("a" INT)']]);
    for (const verb of ['INSERT INTO', 'UPDATE "', 'DELETE FROM']) {
      expect(committed.split('\n').filter((l) => l.startsWith(`    $r`) && l.includes(verb))).toEqual([]);
    }
  });

  it('runs a drop and the statement that re-creates it as one unit, so a refused re-creation keeps the old one', () => {
    const { units } = R.unitsOf('m', `ALTER TABLE "T" DROP CONSTRAINT "c";\nALTER TABLE "T" ADD CONSTRAINT "c" CHECK ("a" > 0);\n`
      + `DROP TRIGGER "g" ON "T";\nCREATE FUNCTION h() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NEW; END $$;\nCREATE TRIGGER "g" BEFORE INSERT ON "T" FOR EACH ROW EXECUTE FUNCTION h()`);
    expect(units.map((u: { statements: string[] }) => u.statements)).toEqual([
      ['ALTER TABLE "T" DROP CONSTRAINT IF EXISTS "c"', 'ALTER TABLE "T" ADD CONSTRAINT "c" CHECK ("a" > 0)'],
      ['CREATE FUNCTION h() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NEW; END $$'],
      ['DROP TRIGGER IF EXISTS "g" ON "T"', 'CREATE TRIGGER "g" BEFORE INSERT ON "T" FOR EACH ROW EXECUTE FUNCTION h()'],
    ]);
  });

  it('lifts the checks a CREATE TABLE declares inline, since a table that exists skips its CREATE', () => {
    expect(R.inlineChecks(`CREATE TABLE "P" ("k" TEXT, CONSTRAINT "P_pkey" PRIMARY KEY ("k"), CONSTRAINT "P_shape" CHECK ("k" ~ '^[a-z]+$' AND (char_length("k") < 9)))`))
      .toEqual([`ALTER TABLE "P" ADD CONSTRAINT "P_shape" CHECK ("k" ~ '^[a-z]+$' AND (char_length("k") < 9))`]);
    expect(committed).toContain('ALTER TABLE "CommercialPlan" ADD CONSTRAINT "CommercialPlan_shape" CHECK (');
  });

  it('creates a policy that is renamed later only where neither name exists, so a migrated database keeps its own', () => {
    const renames = R.policyRenames(R.SKIPPED, (m: string) => fs.readFileSync(`prisma/migrations/${m}/migration.sql`, 'utf8'));
    expect(renames.get('DesignBrandKit.DesignBrandKit_club_isolation')).toBe('DesignBrandKit_tenant_isolation');
    expect(committed).toContain(`polname IN ('DesignBrandKit_club_isolation', 'DesignBrandKit_tenant_isolation')`);
  });

  it('each unit runs in its own sub-transaction: what exists is kept, anything else refused is a WARNING, never a failure', () => {
    expect(committed).toMatch(/WHEN duplicate_table OR duplicate_object OR duplicate_column OR duplicate_function OR duplicate_schema THEN NULL;/);
    expect(committed).toMatch(/WHEN OTHERS THEN\s+RAISE WARNING/);
    expect(committed).not.toMatch(/NOT VALID/);
    expect(committed).not.toMatch(/^\s*(DROP TABLE|DROP COLUMN|TRUNCATE|DROP INDEX|DROP POLICY)/m);
  });
});
