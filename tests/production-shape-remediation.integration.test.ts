/**
 * The production database's shape, and its remediation, on real PostgreSQL.
 *
 * The production schema was pushed from the Prisma models, and render-start.sh then recorded the Design Studio
 * migrations as applied without running them (PostgreSQL said their first object "already exists"). Their tables
 * existed; nothing only SQL can hold did: the 30 November restore drill found fifteen tables with no row-level
 * security and no policy. This suite builds that shape the way it arose, as a role that is not a superuser:
 *
 *   migrations up to DS-1b · the schema pushed · DS-1b recorded without running · club_projects run (it was) ·
 *   the ten later migrations recorded without running · then the pending migrations, the remediation among them
 *
 * and shows, before the remediation, the gap the drill reported (a session with no tenant context reads every club's
 * rows), and after it: the catalogue equal to a database built from the migrations (nothing missing, nothing
 * different), the drill's own row-level-security check passing, every tenant isolated again, no warning from the
 * replay, and the replay changing nothing at all on a database built from the migrations.
 */
import { spawnSync } from 'child_process';
import { randomBytes } from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { PrismaClient } from '@prisma/client';

/* eslint-disable @typescript-eslint/no-var-requires */
const { readCatalogue, diffCatalogues } = require('../scripts/security/schema-catalogue.js');
const { SKIPPED, REPLAY_NAME } = require('../scripts/security/migration-replay.js');
const { protectedTables } = require('../scripts/restore-drill-ci.js');

const ADMIN_URL = process.env.PROD_SHAPE_DB_DATABASE_URL ?? '';
if (!ADMIN_URL && process.env.PROD_SHAPE_DB_REQUIRED === '1') throw new Error('PROD_SHAPE_DB_REQUIRED=1 but PROD_SHAPE_DB_DATABASE_URL is not set');
const suite = ADMIN_URL ? describe : describe.skip;
const PSQL = process.env.BACKUP_PSQL || 'psql';
const PRISMA = path.resolve('node_modules/.bin/prisma');

const tag = randomBytes(4).toString('hex');
const ROLE = `fam_shape_owner_${tag}`;
const PASSWORD = `pw_${randomBytes(12).toString('hex')}`;
const DB = { prod: `fam_shape_prod_${tag}`, ref: `fam_shape_ref_${tag}`, full: `fam_shape_full_${tag}`, warn: `fam_shape_warn_${tag}` };
const DS1B = '20261111100000_design_studio_persistence';
const CLUB_PROJECTS = '20261122200000_design_studio_club_projects';
// What a deploy applies to production's shape as it stood before PR #169: its two migrations, then every one after them.
const PENDING = ['20261130110000_club_manufacturing_closed_by_default', REPLAY_NAME, '20261201100000_club_design_studio_in_every_club',
  '20261201200000_design_studio_catalogue_agents', '20261201300000_restore_algorithm_telemetry_checks',
  '20261209100000_people_access_center', '20261214100000_events_center', '20261214180000_events_design',
  '20261219100000_fleao_l2_loops'];
// The algorithm telemetry migration: production recorded it without running it too (the restore drill lists it), so its
// table was the schema push's and its eight CHECK constraints were never created. 20261201300000 restores them.
const TELEMETRY = '20261007100000_algorithm_runtime_telemetry';
const RESTORE_DIR = 'prisma/migrations/20261201300000_restore_algorithm_telemetry_checks';
const TELEMETRY_CHECKS = ['bins_bounded', 'counts_sane', 'failure_kind_shape', 'fingerprint_shape', 'hour_aligned', 'key_shape', 'source_shape', 'version_shape']
  .map((n) => `AlgorithmTelemetryBucket_${n}`);
const RESTORED = 'restored by 20261201300000_restore_algorithm_telemetry_checks';
/** Each telemetry check as name|validated|comment, in name order. */
const telemetryChecks = (db: string) => psql(db, `SELECT conname || '|' || convalidated || '|' || coalesce(obj_description(oid, 'pg_constraint'), '')
  FROM pg_constraint WHERE conrelid = '"AlgorithmTelemetryBucket"'::regclass AND contype = 'c' ORDER BY conname`).rows;
const telemetryRow = (id: string, source: string) => `INSERT INTO "AlgorithmTelemetryBucket" ("id", "algorithmKey", "version", "fingerprint", "source",
  "bucketStart", "executions", "failures", "latencyBins", "outputBins", "firstAt", "lastAt")
  VALUES ('${id}', 'xg', 'v1.0', 'unavailable', '${source}', date_trunc('hour', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC', 3, 1, '{1,2}', '{3}', now(), now())`;
const telemetryRows = (db: string) => psql(db, `SELECT string_agg(md5(t::text), ',' ORDER BY "id") FROM "AlgorithmTelemetryBucket" t`).rows;
// Tables production holds that no migration creates (pushed from the Prisma models long before this change): their
// objects are extra, reported, and left in place; bringing them into the migrations is a separate, reviewed change.
const UNMIGRATED = ['GPSTrackingSession', 'InjuryRecord', 'VideoAnnotation', 'VideoClip', 'VideoPlaylist', 'VideoPlaylistItem', 'VideoTranscodeJob', 'WorkloadRecord'];
const FIFTEEN = ['CommercialInvoice', 'CommercialSubscription', 'DesignApproval', 'DesignBrandAsset', 'DesignBrandKit', 'DesignCollection',
  'DesignCollectionItem', 'DesignReviewComment', 'DesignRoster', 'DesignShare', 'ManufacturingQuote', 'ManufacturingRequest',
  'ManufacturingRequestEvent', 'ManufacturingRequestPerson', 'PaymentEvent'];

const urlFor = (database: string, user = ROLE, password = PASSWORD) => {
  const u = new URL(ADMIN_URL);
  u.pathname = `/${database}`; u.username = user; u.password = password;
  return u.toString();
};
const allMigrations = () => fs.readdirSync('prisma/migrations').filter((d) => /^\d{14}_/.test(d)).sort();

/** A prisma folder holding the schema and the chosen migrations, for a deploy or a push. */
function stage(keep: (name: string) => boolean): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `fam-shape-${tag}-`));
  fs.mkdirSync(path.join(dir, 'prisma', 'migrations'), { recursive: true });
  fs.copyFileSync('prisma/schema.prisma', path.join(dir, 'prisma', 'schema.prisma'));
  fs.copyFileSync('prisma/migrations/migration_lock.toml', path.join(dir, 'prisma', 'migrations', 'migration_lock.toml'));
  for (const m of allMigrations().filter(keep)) fs.cpSync(path.join('prisma/migrations', m), path.join(dir, 'prisma', 'migrations', m), { recursive: true });
  return dir;
}
function prisma(dir: string, db: string, ...args: string[]) {
  const url = urlFor(db);
  const r = spawnSync(PRISMA, [...args, '--schema=prisma/schema.prisma'], { cwd: dir, env: { ...process.env, DATABASE_URL: url, DIRECT_URL: url }, encoding: 'utf8', timeout: 240_000 });
  if (r.status !== 0) throw new Error(`prisma ${args.join(' ')} failed (exit ${r.status}): ${r.stderr || r.stdout}`);
  return r.stdout;
}
/** SQL as the owner role; rows on stdout, notices and warnings on stderr. */
function psql(db: string, sql: string, single = true) {
  const r = spawnSync(PSQL, ['-X', '-q', '-At', '-v', 'ON_ERROR_STOP=1', ...(single ? ['-1'] : []), urlFor(db)], { input: sql, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`psql failed (exit ${r.status}): ${r.stderr}`);
  return { rows: r.stdout.split('\n').filter(Boolean), log: r.stderr };
}
/** The drill's own check: every protected table forced, each with a policy; the tables that fail it. */
function drillFailures(db: string): string[] {
  const { rows } = psql(db, `SELECT c.relname || '|' || (c.relrowsecurity AND c.relforcerowsecurity) || '|' || (SELECT count(*) FROM pg_policies p WHERE p.schemaname = 'public' AND p.tablename = c.relname)
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relkind = 'r'`);
  const st = new Map(rows.map((r) => { const [t, f, p] = r.split('|'); return [t, (f === 't' || f === 'true') && Number(p) > 0]; }));
  return (protectedTables() as string[]).filter((t) => !st.get(t));
}
/** As one tenant (or none), in one transaction that is rolled back: what each statement answered. */
function asTenant(mode: string, id: string, body: string) {
  const ctx = mode === 'club' ? `set_config('familista.club_id', '${id}', true)` : mode === 'creator' ? `set_config('familista.creator_id', '${id}', true)` : `'x'`;
  return psql(DB.prod, `BEGIN;\nSELECT set_config('familista.rls_mode', '${mode}', true), ${ctx} \\g /dev/null\n${body}\nROLLBACK;`, false).rows;
}
const attempt = (label: string, sql: string) => `DO $t$ BEGIN ${sql}; RAISE NOTICE 'R:${label}:ok'; EXCEPTION WHEN OTHERS THEN RAISE NOTICE 'R:${label}:%', SQLSTATE; END $t$;`;

suite('the production shape (schema pushed, migrations recorded without running) and its remediation, on real PostgreSQL', () => {
  let admin: PrismaClient;
  const dirs: string[] = [];
  const before: Record<string, string[]> = {};

  beforeAll(async () => {
    admin = new PrismaClient({ datasources: { db: { url: ADMIN_URL } } });
    await admin.$executeRawUnsafe(`CREATE ROLE "${ROLE}" LOGIN NOSUPERUSER NOBYPASSRLS PASSWORD '${PASSWORD}'`);
    for (const db of Object.values(DB)) await admin.$executeRawUnsafe(`CREATE DATABASE "${db}" OWNER "${ROLE}"`);
    const all = stage(() => true); dirs.push(all);

    // References: every migration, and every migration but the replay.
    prisma(all, DB.full, 'migrate', 'deploy');
    const noReplay = stage((m) => m !== REPLAY_NAME); dirs.push(noReplay);
    prisma(noReplay, DB.ref, 'migrate', 'deploy');

    // Production's shape, as it arose.
    const upToDs1b = stage((m) => m < DS1B); dirs.push(upToDs1b);
    prisma(upToDs1b, DB.prod, 'migrate', 'deploy');
    prisma(all, DB.prod, 'db', 'push', '--skip-generate', '--accept-data-loss');
    prisma(all, DB.prod, 'migrate', 'resolve', '--applied', DS1B);
    const upToClubProjects = stage((m) => m <= CLUB_PROJECTS); dirs.push(upToClubProjects);
    prisma(upToClubProjects, DB.prod, 'migrate', 'deploy');
    for (const m of SKIPPED.filter((x: string) => x !== DS1B)) prisma(all, DB.prod, 'migrate', 'resolve', '--applied', m);
    // The telemetry migration as production holds it: the table and its indexes (the push's), no CHECK constraint, and a
    // ledger row that says it ran with no step applied — what the restore drill reads.
    psql(DB.prod, `ALTER TABLE "AlgorithmTelemetryBucket" ${TELEMETRY_CHECKS.map((c) => `DROP CONSTRAINT "${c}"`).join(', ')};
      UPDATE "_prisma_migrations" SET "applied_steps_count" = 0 WHERE "migration_name" = '${TELEMETRY}';
      ${telemetryRow(`tel-ok-${tag}`, 'stats.aggregator')};`);
    before.telemetry = telemetryChecks(DB.prod);
    before.telemetryRows = telemetryRows(DB.prod);
    before.telemetryLedger = psql(DB.prod, `SELECT "applied_steps_count" FROM "_prisma_migrations" WHERE "migration_name" = '${TELEMETRY}'`).rows;

    // Rows of three tenants on the system path: two clubs and a creator.
    psql(DB.prod, `SELECT set_config('familista.rls_mode', 'system', true) \\g /dev/null
      INSERT INTO "Club" ("id", "name", "city", "updatedAt") VALUES ('club-a-${tag}', 'A', 'X', now()), ('club-b-${tag}', 'B', 'X', now());
      INSERT INTO "CreatorAccount" ("id", "email", "passwordHash", "displayName", "ageConfirmedAt", "ageConfirmedMinimum", "updatedAt")
        VALUES ('cr-x-${tag}', 'x-${tag}@test.invalid', 'h', 'X', now(), 18, now());
      INSERT INTO "DesignBrandKit" ("id", "clubId", "creatorId", "colours", "updatedById", "updatedAt") VALUES
        ('kit-a-${tag}', 'club-a-${tag}', NULL, '[]', 'u', now()), ('kit-b-${tag}', 'club-b-${tag}', NULL, '[]', 'u', now()), ('kit-x-${tag}', NULL, 'cr-x-${tag}', '[]', 'u', now());
      INSERT INTO "DesignRoster" ("id", "clubId", "creatorId", "name", "createdById", "updatedById", "updatedAt") VALUES
        ('ros-a-${tag}', 'club-a-${tag}', NULL, 'A', 'u', 'u', now()), ('ros-b-${tag}', 'club-b-${tag}', NULL, 'B', 'u', 'u', now()), ('ros-x-${tag}', NULL, 'cr-x-${tag}', 'X', 'u', 'u', now());`);

    // Before the remediation: what the drill found, and what it means.
    before.drill = drillFailures(DB.prod);
    before.none = asTenant('', '', `SELECT 'kits:' || count(*) FROM "DesignBrandKit"; SELECT 'rosters:' || count(*) FROM "DesignRoster";`);
    // The replay through psql on a copy, for its warnings (Prisma does not print them).
    await admin.$executeRawUnsafe(`DROP DATABASE "${DB.warn}"`);
    await admin.$executeRawUnsafe(`CREATE DATABASE "${DB.warn}" TEMPLATE "${DB.prod}" OWNER "${ROLE}"`);
    before.replayLog = [psql(DB.warn, fs.readFileSync(`prisma/migrations/${REPLAY_NAME}/migration.sql`, 'utf8')).log];
    // A row free text got into while the checks were missing: the restore keeps it, and says so.
    psql(DB.warn, `${telemetryRow(`tel-bad-${tag}`, 'Jane Doe, Club A')};`);
    before.warnRows = telemetryRows(DB.warn);
    before.restoreWarnLog = [psql(DB.warn, fs.readFileSync(`${RESTORE_DIR}/migration.sql`, 'utf8')).log];

    // The deploy that carries the remediation.
    before.applied = prisma(all, DB.prod, 'migrate', 'deploy').split('\n').filter((l) => l.startsWith('Applying migration')).map((l) => l.replace(/^Applying migration `|`$/g, ''));
  }, 900_000);

  afterAll(async () => {
    for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
    for (const db of Object.values(DB)) await admin?.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${db}" WITH (FORCE)`).catch(() => undefined);
    await admin?.$executeRawUnsafe(`DROP ROLE IF EXISTS "${ROLE}"`).catch(() => undefined);
    await admin?.$disconnect();
  });

  it('reproduces what the 30 November drill found: the same fifteen tables, and a session with no tenant context reading every row', () => {
    // The schema is pushed from today's models, so a table added after the drill (DesignWorkspaceSetting, 20261201200000;
    // the four Events Center tables, 20261214100000; the four FLEAO L2 tables, 20261219100000) is pushed without its
    // policy too; its own migration installs it, and the later tests prove that (no table fails the drill's check after
    // the deploy).
    const AFTER_DRILL = ['DesignWorkspaceSetting', 'FamEvent', 'FamEventAward', 'FamEventRegistration', 'FamEventResult',
      'LoopRun', 'LoopRunEvent', 'PlatformApprovalRequest', 'PlatformChainHead'];
    expect(before.drill.filter((t: string) => !AFTER_DRILL.includes(t))).toEqual(FIFTEEN);
    // and the push really did leave them open, so the deploy's repair of them below is a repair, not a no-op.
    expect(before.drill).toEqual(expect.arrayContaining(AFTER_DRILL));
    expect(before.none).toEqual(['kits:3', 'rosters:3']);
  });

  it('the deploy applies the pending migrations, in order; the replay raises no warning', () => {
    expect(before.applied).toEqual(PENDING);
    expect(before.replayLog[0]).not.toMatch(/WARNING/);
  });

  it('afterwards the catalogue equals a database built from the migrations: nothing missing, nothing different', () => {
    const d = diffCatalogues(readCatalogue(urlFor(DB.ref)), readCatalogue(urlFor(DB.prod)));
    for (const [k, v] of Object.entries(d) as [string, { missing: string[]; differs: string[]; extra: string[] }][]) {
      expect([k, v.missing, v.differs]).toEqual([k, [], []]);
      // what remains extra is the schema push's own: the unmigrated tables and their objects, and plain foreign keys
      const unexplained = v.extra.filter((x) => !UNMIGRATED.includes(x.split('.')[0].split('|')[0]) && !/_fkey$/.test(x) && x !== 'MatchEvent.MatchEvent_analysisId_type_idx');
      expect([k, unexplained]).toEqual([k, []]);
    }
    expect(drillFailures(DB.prod)).toEqual([]);
  });

  it('on a database built from the migrations the replay changes nothing at all', () => {
    const d = diffCatalogues(readCatalogue(urlFor(DB.ref)), readCatalogue(urlFor(DB.full)));
    for (const [k, v] of Object.entries(d) as [string, { missing: string[]; differs: string[]; extra: string[] }][]) expect([k, v]).toEqual([k, { missing: [], differs: [], extra: [] }]);
  });

  it('isolates every tenant again: no context sees nothing, a club its own rows only, a creator its own; writes across tenants are refused', () => {
    expect(asTenant('', '', `SELECT 'kits:' || count(*) FROM "DesignBrandKit"; SELECT 'rosters:' || count(*) FROM "DesignRoster";`)).toEqual(['kits:0', 'rosters:0']);
    expect(asTenant('club', `club-a-${tag}`, `SELECT 'kits:' || string_agg("id", ',') FROM "DesignBrandKit"; SELECT 'rosters:' || string_agg("id", ',') FROM "DesignRoster";`))
      .toEqual([`kits:kit-a-${tag}`, `rosters:ros-a-${tag}`]);
    expect(asTenant('creator', `cr-x-${tag}`, `SELECT 'kits:' || string_agg("id", ',') FROM "DesignBrandKit"; SELECT 'rosters:' || string_agg("id", ',') FROM "DesignRoster";`))
      .toEqual([`kits:kit-x-${tag}`, `rosters:ros-x-${tag}`]);
    // another tenant's row is not there to change; a row for another tenant is refused
    const writes = spawnSync(PSQL, ['-X', '-q', '-At', urlFor(DB.prod)], { encoding: 'utf8', input: `BEGIN;
      SELECT set_config('familista.rls_mode', 'club', true), set_config('familista.club_id', 'club-a-${tag}', true) \\g /dev/null
      WITH u AS (UPDATE "DesignRoster" SET "name" = 'taken' WHERE "id" = 'ros-b-${tag}' RETURNING 1) SELECT 'updated:' || count(*) FROM u;
      WITH d AS (DELETE FROM "DesignBrandKit" WHERE "id" = 'kit-x-${tag}' RETURNING 1) SELECT 'deleted:' || count(*) FROM d;
      ${attempt('insert-for-b', `INSERT INTO "DesignRoster" ("id", "clubId", "name", "createdById", "updatedById", "updatedAt") VALUES ('ros-evil-${tag}', 'club-b-${tag}', 'E', 'u', 'u', now())`)}
      ${attempt('move-to-b', `UPDATE "DesignRoster" SET "clubId" = 'club-b-${tag}' WHERE "id" = 'ros-a-${tag}'`)}
      ROLLBACK;` });
    expect(writes.stdout.split('\n').filter(Boolean)).toEqual(['updated:0', 'deleted:0']);
    expect(writes.stderr).toMatch(/R:insert-for-b:42501/);
    expect(writes.stderr).toMatch(/R:move-to-b:42501/);
    // the named system path still sees every tenant (backups, the Owner's console)
    expect(asTenant('system', '', `SELECT 'kits:' || count(*) FROM "DesignBrandKit";`)).toEqual(['kits:3']);
  });

  it('the rows written before the remediation are all still there, unchanged', () => {
    expect(asTenant('system', '', `SELECT string_agg("id" || ':' || coalesce("clubId", "creatorId"), ',' ORDER BY "id") FROM "DesignRoster";`))
      .toEqual([`ros-a-${tag}:club-a-${tag},ros-b-${tag}:club-b-${tag},ros-x-${tag}:cr-x-${tag}`]);
  });

  // ── algorithm telemetry: 20261007100000 recorded without running, and 20261201300000 restoring its checks ─────────
  it('telemetry: production’s state as the drill reads it — the migration recorded with no step applied, no CHECK constraint', () => {
    expect(before.telemetryLedger).toEqual(['0']);
    expect(before.telemetry).toEqual([]);
  });

  it('telemetry: the deploy restores all eight checks, validated, each marked as restored here; no row changed', () => {
    expect(telemetryChecks(DB.prod)).toEqual(TELEMETRY_CHECKS.map((c) => `${c}|true|${RESTORED}`));
    expect(telemetryRows(DB.prod)).toEqual(before.telemetryRows);
  });

  it('telemetry: free text is refused again, and the platform’s own row shape is still accepted', () => {
    const r = psql(DB.prod, ['BEGIN;',
      attempt('name-in-source', telemetryRow(`tel-x1-${tag}`, 'Jane Doe')),
      attempt('message-as-kind', `${telemetryRow(`tel-x2-${tag}`, 'stats.rebuild')}; UPDATE "AlgorithmTelemetryBucket" SET "lastFailureKind" = 'connection refused by 10.0.0.1' WHERE "id" = 'tel-x2-${tag}'`),
      attempt('free-key', telemetryRow(`tel-x3-${tag}`, 'stats.aggregator').replace("'xg'", "'Expected Goals for Jane'")),
      attempt('valid', telemetryRow(`tel-x4-${tag}`, 'match-center.change-request')),
      'ROLLBACK;'].join('\n'), false);
    expect(r.log).toMatch(/R:name-in-source:23514/);
    expect(r.log).toMatch(/R:message-as-kind:23514/);
    expect(r.log).toMatch(/R:free-key:23514/);
    expect(r.log).toMatch(/R:valid:ok/);
  });

  it('telemetry: a row that breaks a check is kept — the check is enforced for new rows, left unvalidated, and named in a WARNING', () => {
    expect(before.restoreWarnLog[0]).toMatch(/WARNING: {2}AlgorithmTelemetryBucket_source_shape is enforced for new rows but not validated: 1 existing row\(s\) break it; no row was changed/);
    expect((before.restoreWarnLog[0].match(/WARNING/g) || []).length).toBe(1);
    expect(telemetryChecks(DB.warn)).toEqual(TELEMETRY_CHECKS.map((c) => `${c}|${c !== 'AlgorithmTelemetryBucket_source_shape'}|${RESTORED}`));
    expect(telemetryRows(DB.warn)).toEqual(before.warnRows);
    expect(psql(DB.warn, attempt('new-free-text', telemetryRow(`tel-y-${tag}`, 'John Roe')), false).log).toMatch(/R:new-free-text:23514/);
  });

  it('telemetry: on a database built from the migrations the restore and the rollback change nothing, and raise no warning', () => {
    const fresh = TELEMETRY_CHECKS.map((c) => `${c}|true|`);
    expect(telemetryChecks(DB.full)).toEqual(fresh);
    const restore = psql(DB.full, fs.readFileSync(`${RESTORE_DIR}/migration.sql`, 'utf8')).log;
    expect(restore).toMatch(/algorithm telemetry checks restored by this migration: 0/);
    expect(restore).not.toMatch(/WARNING/);
    const rollback = psql(DB.full, fs.readFileSync(`${RESTORE_DIR}/down.sql`, 'utf8')).log;
    expect(rollback).toMatch(/algorithm telemetry checks removed by the rollback: 0/);
    expect(telemetryChecks(DB.full)).toEqual(fresh);
  });

  it('telemetry: the rollback removes exactly what the restore added; re-applying (a replay) restores it, and a second replay changes nothing', () => {
    expect(psql(DB.prod, fs.readFileSync(`${RESTORE_DIR}/down.sql`, 'utf8')).log).toMatch(/removed by the rollback: 8/);
    expect(telemetryChecks(DB.prod)).toEqual([]);
    expect(telemetryRows(DB.prod)).toEqual(before.telemetryRows);
    const again = psql(DB.prod, fs.readFileSync(`${RESTORE_DIR}/migration.sql`, 'utf8')).log;
    expect(again).toMatch(/restored by this migration: 8/);
    expect(again).not.toMatch(/WARNING/);
    const twice = psql(DB.prod, fs.readFileSync(`${RESTORE_DIR}/migration.sql`, 'utf8')).log;
    expect(twice).toMatch(/restored by this migration: 0/);
    expect(telemetryChecks(DB.prod)).toEqual(TELEMETRY_CHECKS.map((c) => `${c}|true|${RESTORED}`));
  });
});
