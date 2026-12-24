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
 *
 * The last block is about what only production held: eight tables and twelve "VideoAsset" columns no migration created
 * until 20261224200000. It shows them missing on a database built from the earlier migrations and present after it,
 * equal to a database pushed from the models, with every foreign key, policy, trigger and function as it was; and on
 * the production shape that the migration changes no object, no row, and takes no lock on any table.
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
const DB = { prod: `fam_shape_prod_${tag}`, ref: `fam_shape_ref_${tag}`, full: `fam_shape_full_${tag}`, warn: `fam_shape_warn_${tag}`,
  old: `fam_shape_old_${tag}`, same: `fam_shape_same_${tag}`, push: `fam_shape_push_${tag}`, part: `fam_shape_part_${tag}` };
const DS1B = '20261111100000_design_studio_persistence';
const CLUB_PROJECTS = '20261122200000_design_studio_club_projects';
// What a deploy applies to production's shape as it stood before PR #169: its two migrations, then every one after them.
const PENDING = ['20261130110000_club_manufacturing_closed_by_default', REPLAY_NAME, '20261201100000_club_design_studio_in_every_club',
  '20261201200000_design_studio_catalogue_agents', '20261201300000_restore_algorithm_telemetry_checks',
  '20261209100000_people_access_center', '20261214100000_events_center', '20261214180000_events_design',
  '20261219100000_fleao_l2_loops', '20261224200000_production_only_tables'];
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
// What only production held until this migration: eight tables, and twelve columns of "VideoAsset".
const TABLES_MIGRATION = '20261224200000_production_only_tables';
const TABLES_SQL = `prisma/migrations/${TABLES_MIGRATION}/migration.sql`;
const EIGHT = ['GPSTrackingSession', 'InjuryRecord', 'VideoAnnotation', 'VideoClip', 'VideoPlaylist', 'VideoPlaylistItem', 'VideoTranscodeJob', 'WorkloadRecord'];
const NINE = [...EIGHT, 'VideoAsset'];
const TWELVE = ['cdnBaseUrl', 'durationSec', 'heightPx', 'hlsManifestKey', 'rawStorageKey', 'tags', 'teamId', 'thumbStorageKey', 'transcodedAt', 'uploadedAt', 'uploadedBy', 'widthPx'];
const SEVEN_KEYS = ['GPSTrackingSession.GPSTrackingSession_playerId_fkey', 'InjuryRecord.InjuryRecord_playerId_fkey', 'VideoAnnotation.VideoAnnotation_clipId_fkey',
  'VideoClip.VideoClip_assetId_fkey', 'VideoPlaylistItem.VideoPlaylistItem_playlistId_fkey', 'VideoTranscodeJob.VideoTranscodeJob_assetId_fkey', 'WorkloadRecord.WorkloadRecord_playerId_fkey'];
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
type Snapshot = Record<string, Record<string, string>>;
/** The catalogue plus what it does not cover: every column (type, NOT NULL, default) and every table. */
function snapshot(db: string): Snapshot {
  const entries = (sql: string) => Object.fromEntries(psql(db, sql).rows.map((l) => { const i = l.indexOf('|'); return [l.slice(0, i), l.slice(i + 1)]; }));
  return {
    ...readCatalogue(urlFor(db), { psql: PSQL }),
    table: entries(`SELECT tablename || '|' FROM pg_tables WHERE schemaname = 'public'`),
    column: entries(`SELECT c.relname || '.' || a.attname || '|' || format_type(a.atttypid, a.atttypmod) || '|' || a.attnotnull || '|' || coalesce(pg_get_expr(d.adbin, d.adrelid), '')
      FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid JOIN pg_namespace n ON n.oid = c.relnamespace LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
      WHERE n.nspname = 'public' AND c.relkind = 'r' AND a.attnum > 0 AND NOT a.attisdropped`),
  };
}
/** What `after` lacks, holds differently or adds against `before`, as category:key. */
function changes(before: Snapshot, after: Snapshot) {
  const out = { missing: [] as string[], differs: [] as string[], extra: [] as string[] };
  for (const k of Object.keys(before)) {
    const e = before[k], a = after[k];
    for (const x of Object.keys(e)) if (!(x in a)) out.missing.push(`${k}:${x}`); else if (a[x] !== e[x]) out.differs.push(`${k}:${x}`);
    for (const x of Object.keys(a)) if (!(x in e)) out.extra.push(`${k}:${x}`);
  }
  return { missing: out.missing.sort(), differs: out.differs.sort(), extra: out.extra.sort() };
}
/** Only the entries of these tables, of the categories a schema push can hold. */
const only = (s: Snapshot, tables: string[]): Snapshot => Object.fromEntries(['table', 'column', 'constraint', 'index'].map((k) =>
  [k, Object.fromEntries(Object.entries(s[k]).filter(([x]) => tables.includes(x.split('.')[0])))]));
/** Every table's row count and checksum, on the system path, the migration ledger aside. The checksum covers each row's
 *  place and transaction (ctid, xmin), so a row rewritten with the same values counts as changed; `cols` narrows a table to those columns. */
function rowSums(db: string, cols: Record<string, string[]> = {}): Record<string, string> {
  const tables = psql(db, `SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> '_prisma_migrations' ORDER BY 1`).rows;
  const row = (t: string) => (cols[t] ? `ROW(${cols[t].map((c) => `t."${c}"`).join(', ')})::text` : 't::text');
  const { rows } = psql(db, `SELECT set_config('familista.rls_mode', 'system', true) \\g /dev/null\n${tables.map((t) =>
    `SELECT '${t}|' || count(*) || '|' || coalesce(md5(string_agg(ctid::text || xmin::text || ${row(t)}, ',' ORDER BY ctid)), '') FROM "${t}" t;`).join('\n')}`);
  return Object.fromEntries(rows.map((l) => { const i = l.indexOf('|'); return [l.slice(0, i), l.slice(i + 1)]; }));
}
const seeded = (sums: Record<string, string>) => Object.keys(sums).filter((t) => !sums[t].startsWith('0|'));
/** A club, its player and its video: the rows the eight tables hang from. */
const PARENT_ROWS = `SELECT set_config('familista.rls_mode', 'system', true) \\g /dev/null
  INSERT INTO "Club" ("id", "name", "city", "updatedAt") VALUES ('club-v-${tag}', 'V', 'X', now());
  INSERT INTO "Player" ("id", "clubId", "firstName", "lastName", "number", "position", "nationality", "flag", "dateOfBirth", "height", "weight", "updatedAt")
    SELECT 'pl-${tag}', 'club-v-${tag}', 'P', 'L', 9, (enum_range(NULL::"PlayerPosition"))[1], 'X', 'X', now(), 180, 75, now();
  INSERT INTO "VideoAsset" ("id", "clubId", "title", "updatedAt") VALUES ('va-${tag}', 'club-v-${tag}', 'match', now());`;
/** One row in each of the eight tables, and the twelve columns filled. */
const EIGHT_ROWS = `SELECT set_config('familista.rls_mode', 'system', true) \\g /dev/null
  UPDATE "VideoAsset" SET "durationSec" = 5400.5, "tags" = '{a,b}', "uploadedAt" = now(), "transcodedAt" = now(), "widthPx" = 1920, "heightPx" = 1080, "teamId" = 't',
    "cdnBaseUrl" = 'c', "hlsManifestKey" = 'h', "rawStorageKey" = 'r', "thumbStorageKey" = 's', "uploadedBy" = 'u' WHERE "id" = 'va-${tag}';
  INSERT INTO "InjuryRecord" ("id", "clubId", "playerId", "injuryDate", "bodyLocation", "updatedAt") VALUES ('r-${tag}', 'club-v-${tag}', 'pl-${tag}', now(), 'knee', now());
  INSERT INTO "WorkloadRecord" ("id", "clubId", "playerId", "weekStart", "acuteLoad", "chronicLoad", "trainingStressBalance", "acwr", "updatedAt")
    VALUES ('r-${tag}', 'club-v-${tag}', 'pl-${tag}', now(), 1, 2, 1, 0.5, now());
  INSERT INTO "GPSTrackingSession" ("id", "clubId", "playerId", "startedAt", "totalDistanceM", "maxSpeedKph", "updatedAt") VALUES ('r-${tag}', 'club-v-${tag}', 'pl-${tag}', now(), 9000, 31.5, now());
  INSERT INTO "VideoClip" ("id", "clubId", "assetId", "startSec", "endSec", "updatedAt") VALUES ('r-${tag}', 'club-v-${tag}', 'va-${tag}', 1, 2, now());
  INSERT INTO "VideoAnnotation" ("id", "clubId", "clipId", "frameTimeSec", "updatedAt") VALUES ('r-${tag}', 'club-v-${tag}', 'r-${tag}', 1.5, now());
  INSERT INTO "VideoPlaylist" ("id", "clubId", "title", "updatedAt") VALUES ('r-${tag}', 'club-v-${tag}', 'P', now());
  INSERT INTO "VideoPlaylistItem" ("id", "clubId", "playlistId", "clipId", "position", "updatedAt") VALUES ('r-${tag}', 'club-v-${tag}', 'r-${tag}', 'r-${tag}', 1, now());
  INSERT INTO "VideoTranscodeJob" ("id", "clubId", "assetId", "updatedAt") VALUES ('r-${tag}', 'club-v-${tag}', 'va-${tag}', now());`;
/** Each of the nine models read once through the Prisma client, on the system path: rows found, or Prisma's error code. */
async function readNine(db: string): Promise<Record<string, number | string>> {
  const client = new PrismaClient({ datasources: { db: { url: urlFor(db) } }, log: [] });
  const out: Record<string, number | string> = {};
  try {
    for (const m of NINE) {
      const delegate = m[0].toLowerCase() + m.slice(1);
      out[m] = await client.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(`SELECT set_config('familista.rls_mode', 'system', true)`);
        return (await (tx as unknown as Record<string, { findMany(): Promise<unknown[]> }>)[delegate].findMany()).length;
      }).catch((e: { code?: string }) => e.code ?? String(e));
    }
  } finally { await client.$disconnect(); }
  return out;
}
const attempt = (label: string, sql: string) => `DO $t$ BEGIN ${sql}; RAISE NOTICE 'R:${label}:ok'; EXCEPTION WHEN OTHERS THEN RAISE NOTICE 'R:${label}:%', SQLSTATE; END $t$;`;

suite('the production shape (schema pushed, migrations recorded without running) and its remediation, on real PostgreSQL', () => {
  let admin: PrismaClient;
  const dirs: string[] = [];
  const before: Record<string, string[]> = {};
  // the tables' migration: what each database held before it and after it
  const tables = {} as { oldBefore: Snapshot; oldAfter: Snapshot; oldRows: Record<string, string>[]; oldReads: Record<string, number | string>[];
    sameBefore: Snapshot; sameAfter: Snapshot; sameRows: Record<string, string>[]; applied: string[]; };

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

    // The tables' migration, alone, on a database built from the migrations before it and on a copy of production's shape.
    const beforeTables = stage((m) => m < TABLES_MIGRATION); dirs.push(beforeTables);
    prisma(beforeTables, DB.old, 'migrate', 'deploy');
    psql(DB.old, PARENT_ROWS);
    const assetColumns = { VideoAsset: psql(DB.old, `SELECT attname FROM pg_attribute WHERE attrelid = '"VideoAsset"'::regclass AND attnum > 0 AND NOT attisdropped ORDER BY attnum`).rows };
    tables.oldBefore = snapshot(DB.old); tables.oldRows = [rowSums(DB.old, assetColumns)]; tables.oldReads = [await readNine(DB.old)];
    prisma(all, DB.old, 'migrate', 'deploy');
    tables.oldAfter = snapshot(DB.old); tables.oldRows.push(rowSums(DB.old, assetColumns));
    // without the tables these rows are refused, and it is the reads after them that must say so, not this setup
    try { psql(DB.old, EIGHT_ROWS); } catch (e) { if (!/does not exist/.test(String(e))) throw e; }
    tables.oldReads.push(await readNine(DB.old));

    await admin.$executeRawUnsafe(`DROP DATABASE "${DB.same}"`);
    await admin.$executeRawUnsafe(`CREATE DATABASE "${DB.same}" TEMPLATE "${DB.prod}" OWNER "${ROLE}"`);
    prisma(beforeTables, DB.same, 'migrate', 'deploy');
    psql(DB.same, PARENT_ROWS); psql(DB.same, EIGHT_ROWS);
    tables.sameBefore = snapshot(DB.same); tables.sameRows = [rowSums(DB.same)];
    tables.applied = prisma(all, DB.same, 'migrate', 'deploy').split('\n').filter((l) => l.startsWith('Applying migration'));
    tables.sameAfter = snapshot(DB.same); tables.sameRows.push(rowSums(DB.same));

    prisma(all, DB.push, 'db', 'push', '--skip-generate');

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
      // what remains extra is the schema push's own: plain foreign keys, and one index
      const unexplained = v.extra.filter((x) => !/_fkey$/.test(x) && x !== 'MatchEvent.MatchEvent_analysisId_type_idx');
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

  // ── what only production held: eight tables and twelve columns, 20261224200000 ────────────────────────────────────
  it('tables: before the migration all nine models fail on a database built from the migrations; after it each one reads its row', () => {
    expect(tables.oldReads[0]).toEqual({ ...Object.fromEntries(EIGHT.map((t) => [t, 'P2021'])), VideoAsset: 'P2022' });
    expect(tables.oldReads[1]).toEqual(Object.fromEntries(NINE.map((t) => [t, 1])));
  });

  it('tables: on that database it adds the eight tables, twelve columns, 25 indexes and seven foreign keys, and changes nothing that was there', () => {
    const d = changes(tables.oldBefore, tables.oldAfter);
    expect([d.missing, d.differs]).toEqual([[], []]);
    const added = (k: string) => d.extra.filter((x) => x.startsWith(`${k}:`)).map((x) => x.slice(k.length + 1));
    expect(added('table')).toEqual(EIGHT);
    expect(added('column').filter((c) => !EIGHT.includes(c.split('.')[0]))).toEqual(TWELVE.map((c) => `VideoAsset.${c}`));
    expect(added('constraint')).toEqual([...SEVEN_KEYS, ...EIGHT.map((t) => `${t}.${t}_pkey`)].sort());
    expect(added('index').filter((i) => !/_pkey$/.test(i))).toHaveLength(25);
    expect(added('index').filter((i) => !EIGHT.includes(i.split('.')[0]))).toEqual([]);
    // the new tables come without row-level security, as production holds them; no policy, trigger, function or type is added
    expect(added('rls')).toEqual(EIGHT);
    for (const k of ['policy', 'trigger', 'function', 'enum']) expect([k, added(k)]).toEqual([k, []]);
    // the rows that were there, their old columns, not one rewritten
    expect(Object.fromEntries(Object.entries(tables.oldRows[1]).filter(([t]) => !EIGHT.includes(t)))).toEqual(tables.oldRows[0]);
    expect(seeded(tables.oldRows[0])).toEqual(expect.arrayContaining(['Club', 'Player', 'VideoAsset']));
  });

  it('tables: the nine tables equal a database pushed from the models: columns, types, defaults, indexes and foreign keys', () => {
    const [migrated, pushed] = [only(tables.oldAfter, NINE), only(snapshot(DB.push), NINE)];
    expect(Object.keys(pushed.table).sort()).toEqual([...NINE].sort());
    expect(changes(pushed, migrated)).toEqual({ missing: [], differs: [], extra: [] });
    // and the comparison does see a difference: without the migration the same tables are not equal
    expect(changes(pushed, only(tables.oldBefore, NINE)).missing).toEqual(expect.arrayContaining(['table:InjuryRecord', 'column:VideoAsset.tags']));
  });

  it('tables: from the migrations to the models, prisma migrate diff creates no table and no column', () => {
    const r = spawnSync(PRISMA, ['migrate', 'diff', '--from-url', urlFor(DB.full), '--to-schema-datamodel', 'prisma/schema.prisma', '--script'], { encoding: 'utf8', timeout: 240_000 });
    expect(r.status).toBe(0);
    expect(r.stdout).toMatch(/DROP CONSTRAINT/); // the script is there to be read: why it is never used as a migration
    expect(r.stdout.split('\n').filter((l) => /CREATE TABLE|ADD COLUMN/.test(l))).toEqual([]);
  });

  it('tables: on production’s shape the migration runs and changes no object and no row', () => {
    expect(tables.applied).toEqual([`Applying migration \`${TABLES_MIGRATION}\``]);
    expect(changes(tables.sameBefore, tables.sameAfter)).toEqual({ missing: [], differs: [], extra: [] });
    expect(tables.sameRows[1]).toEqual(tables.sameRows[0]);
    expect(seeded(tables.sameRows[0])).toEqual(expect.arrayContaining([...NINE, 'Club', 'Player', 'DesignBrandKit', 'DesignRoster', 'AlgorithmTelemetryBucket']));
    expect(Object.keys(tables.sameAfter.table)).toHaveLength(Object.keys(tables.oldAfter.table).length);
  });

  it('tables: on production’s shape it takes no lock on any table; ADD COLUMN IF NOT EXISTS would', () => {
    const locks = (sql: string) => psql(DB.same, `BEGIN;\n${sql}\nSELECT c.relname || ':' || l.mode FROM pg_locks l JOIN pg_class c ON c.oid = l.relation
      WHERE l.pid = pg_backend_pid() AND c.relnamespace = 'public'::regnamespace ORDER BY 1;\nROLLBACK;`, false).rows;
    expect(locks(fs.readFileSync(TABLES_SQL, 'utf8'))).toEqual([]);
    expect(locks('ALTER TABLE "VideoAsset" ADD COLUMN IF NOT EXISTS "tags" TEXT[];')).toContain('VideoAsset:AccessExclusiveLock');
  });

  it('tables: a database that holds only part of them receives the rest, and a second run changes nothing', async () => {
    await admin.$executeRawUnsafe(`DROP DATABASE "${DB.part}"`);
    await admin.$executeRawUnsafe(`CREATE DATABASE "${DB.part}" TEMPLATE "${DB.push}" OWNER "${ROLE}"`);
    const whole = snapshot(DB.part);
    psql(DB.part, `DROP TABLE "VideoAnnotation", "InjuryRecord"; ALTER TABLE "VideoAsset" DROP COLUMN "tags", DROP COLUMN "widthPx";
      DROP INDEX "WorkloadRecord_playerId_weekStart_key"; ALTER TABLE "VideoClip" DROP CONSTRAINT "VideoClip_assetId_fkey";`);
    expect(changes(whole, snapshot(DB.part)).missing.length).toBeGreaterThan(0);
    for (let run = 0; run < 2; run += 1) {
      psql(DB.part, fs.readFileSync(TABLES_SQL, 'utf8'));
      expect(changes(whole, snapshot(DB.part))).toEqual({ missing: [], differs: [], extra: [] });
    }
  });

  it('tables: the migration holds no statement that removes, renames or rewrites anything', () => {
    // a foreign key's own ON DELETE / ON UPDATE clause is not a statement
    const forbidden = (sql: string) => sql.replace(/\bON (DELETE|UPDATE) CASCADE\b/g, '').match(/\b(DROP|RENAME|DELETE|UPDATE|TRUNCATE|INSERT)\b/gi) ?? [];
    const sql = fs.readFileSync(TABLES_SQL, 'utf8');
    expect(sql).toMatch(/ON DELETE CASCADE ON UPDATE CASCADE/);
    expect(forbidden(sql)).toEqual([]);
    expect(forbidden('ALTER TABLE x DROP COLUMN y; DELETE FROM x; UPDATE x SET y = 1;')).toEqual(['DROP', 'DELETE', 'UPDATE']);
  });
});
