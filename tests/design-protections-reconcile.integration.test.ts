/**
 * 20261130100000_design_studio_protections_reconcile, on real PostgreSQL.
 *
 * Production's DesignProject was found without one of DS-1b's SQL-only rules, so the others cannot be assumed. This
 * migration re-creates whichever are absent. Every scenario here runs as the database's owner — a role that is NOT a
 * superuser, as on Render, so forced row-level security applies to it — inside BEGIN … ROLLBACK, so each one starts
 * from the same freshly migrated database:
 *
 *   complete database          the migration changes nothing (same objects, same oids)
 *   production's shape         every absent protection is created, validated and enforced; rows are unchanged;
 *                              row-level security still isolates clubs
 *   a row that breaks a check  that check is not added at all (no NOT VALID), the others are, a warning names it,
 *                              and the migration does not fail (a failed migration stops the deploy)
 *   rolling back the code      the previous release's `prisma migrate deploy` accepts the schema with nothing to apply
 */
import { spawnSync } from 'child_process';
import { randomBytes } from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { PrismaClient } from '@prisma/client';
import { pgConnection, pgEnv } from '../src/security/backup/backup-config';

const ADMIN_URL = process.env.DESIGN_PROTECT_DB_DATABASE_URL ?? '';
if (!ADMIN_URL && process.env.DESIGN_PROTECT_DB_REQUIRED === '1') {
  throw new Error('DESIGN_PROTECT_DB_REQUIRED=1 but DESIGN_PROTECT_DB_DATABASE_URL is not set');
}
const suite = ADMIN_URL ? describe : describe.skip;
const PSQL = process.env.BACKUP_PSQL || 'psql';
const MIGRATION = 'prisma/migrations/20261130100000_design_studio_protections_reconcile';
const RECONCILE = () => fs.readFileSync(`${MIGRATION}/migration.sql`, 'utf8');

const tag = randomBytes(4).toString('hex');
const ROLE = `fam_dsp_owner_${tag}`;
const PASSWORD = `pw_${randomBytes(12).toString('hex')}`;
const DB = `fam_dsp_${tag}`;
const CLUB_A = `club-a-${tag}`;
const CLUB_B = `club-b-${tag}`;

function urlFor(database: string, user?: string, password?: string): string {
  const u = new URL(ADMIN_URL);
  u.pathname = `/${database}`;
  if (user) { u.username = user; u.password = password ?? ''; }
  return u.toString();
}

// What production lacks (or may): DS-1b's three shape checks, its three triggers and the revision guard function.
const DROP_DS1B = `
ALTER TABLE "DesignProject" DROP CONSTRAINT "DesignProject_shape";
ALTER TABLE "DesignRevision" DROP CONSTRAINT "DesignRevision_shape";
ALTER TABLE "DesignRevision" DROP CONSTRAINT "DesignRevision_kind_shape";
DROP TRIGGER "DesignRevision_immutable" ON "DesignRevision";
DROP TRIGGER "DesignRevision_no_truncate" ON "DesignRevision";
DROP TRIGGER "DesignProject_guard" ON "DesignProject";
DROP FUNCTION public.familista_design_revision_guard();
`;
const REL = `('"DesignProject"'::regclass, '"DesignRevision"'::regclass)`;
// One line per object: name and state; the rows' fingerprint read on the system path.
const REPORT = (label: string) => `
SELECT '${label}:con:' || conname || ':' || CASE WHEN convalidated THEN 'valid' ELSE 'not-valid' END || ':' || oid FROM pg_constraint WHERE conrelid IN ${REL} AND contype = 'c';
SELECT '${label}:trg:' || tgname || ':' || oid FROM pg_trigger WHERE tgrelid IN ${REL} AND NOT tgisinternal;
SELECT '${label}:fn:' || proname || ':' || oid FROM pg_proc WHERE proname = 'familista_design_revision_guard';
SELECT set_config('familista.rls_mode', 'system', true) \\g /dev/null
SELECT '${label}:rows:' || md5(coalesce((SELECT string_agg(p::text, ',' ORDER BY p.id) FROM "DesignProject" p), '')
  || coalesce((SELECT string_agg(r::text, ',' ORDER BY r.id) FROM "DesignRevision" r), ''));
`;
// Each attempt in its own block: the outcome is printed as a NOTICE, the transaction carries on.
const attempt = (name: string, sql: string) => `DO $t$ BEGIN
  BEGIN ${sql}; RAISE NOTICE 'R:${name}:allowed';
  EXCEPTION WHEN insufficient_privilege OR check_violation THEN RAISE NOTICE 'R:${name}:refused';
  END; END $t$;`;

suite('DS-1b database protections, re-created where absent (real PostgreSQL)', () => {
  let admin: PrismaClient;
  let owner: PrismaClient;

  /** A script as the owner, in BEGIN … ROLLBACK; its rows (stdout) and its notices and warnings (stderr). */
  const scenario = (body: string) => {
    const file = path.join(os.tmpdir(), `fam-dsp-${tag}-${randomBytes(3).toString('hex')}.sql`);
    fs.writeFileSync(file, `BEGIN;\n${body}\nROLLBACK;\n`);
    try {
      const out = spawnSync(PSQL, ['-X', '-q', '-At', '-v', 'ON_ERROR_STOP=1', '-f', file], { env: pgEnv(pgConnection(urlFor(DB, ROLE, PASSWORD), 'DSP_DB')), encoding: 'utf8' });
      if (out.status !== 0) throw new Error(`psql failed (exit ${out.status}): ${out.stderr}`);
      return { rows: out.stdout.split('\n').filter(Boolean), log: out.stderr };
    } finally { fs.rmSync(file, { force: true }); }
  };
  const pick = (rows: string[], label: string) => rows.filter((r) => r.startsWith(`${label}:`)).map((r) => r.slice(label.length + 1));
  const names = (rows: string[], label: string) => pick(rows, label).filter((r) => !r.startsWith('rows:')).map((r) => r.split(':').slice(0, -1).join(':')).sort(); // the oid dropped
  const outcome = (log: string, name: string) => (log.match(new RegExp(`R:${name}:(allowed|refused)`)) || [])[1];

  beforeAll(async () => {
    admin = new PrismaClient({ datasources: { db: { url: ADMIN_URL } } });
    await admin.$executeRawUnsafe(`CREATE ROLE "${ROLE}" LOGIN NOSUPERUSER NOBYPASSRLS PASSWORD '${PASSWORD}'`);
    await admin.$executeRawUnsafe(`CREATE DATABASE "${DB}" OWNER "${ROLE}"`);
    const url = urlFor(DB, ROLE, PASSWORD);
    const migrate = spawnSync('npx', ['prisma', 'migrate', 'deploy', '--schema=prisma/schema.prisma'], {
      env: { ...process.env, DATABASE_URL: url, DIRECT_URL: url }, encoding: 'utf8', timeout: 180_000,
    });
    if (migrate.status !== 0) throw new Error(`prisma migrate deploy failed (exit ${migrate.status}): ${migrate.stderr}`);
    owner = new PrismaClient({ datasources: { db: { url } } });
    // Fixtures on the system path (both tables force row-level security): a PLATFORM design with two revisions and
    // one CLUB design for each of two clubs.
    await owner.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(`SELECT set_config('familista.rls_mode', 'system', true)`);
      for (const [id, name] of [[CLUB_A, 'A'], [CLUB_B, 'B']]) await tx.club.create({ data: { id, name: `DSP ${name}`, city: 'Test' } });
      await tx.$executeRawUnsafe(`INSERT INTO "DesignProject" ("id","ownerKind","clubId","name","templateKey","templateVersion","headRevision","origin","createdById","updatedAt") VALUES
        ('p-plat-${tag}','PLATFORM',NULL,'Home kit','jersey.classic',1,2,'EDITOR','u-owner',now()),
        ('p-a-${tag}','CLUB','${CLUB_A}','Club A kit','jersey.classic',1,1,'EDITOR','u-a',now()),
        ('p-b-${tag}','CLUB','${CLUB_B}','Club B kit','jersey.classic',1,1,'EDITOR','u-b',now())`);
      await tx.$executeRawUnsafe(`INSERT INTO "DesignRevision" ("id","projectId","number","kind","document","sha256","bytes","formatVersion","authorUserId") VALUES
        ('r1-${tag}','p-plat-${tag}',1,'CREATE','{"v":1}','${'a'.repeat(64)}',7,1,'u-owner'),
        ('r2-${tag}','p-plat-${tag}',2,'SAVE','{"v":2}','${'b'.repeat(64)}',7,1,'u-owner'),
        ('r3-${tag}','p-a-${tag}',1,'CREATE','{"v":1}','${'c'.repeat(64)}',7,1,'u-a'),
        ('r4-${tag}','p-b-${tag}',1,'CREATE','{"v":1}','${'d'.repeat(64)}',7,1,'u-b')`);
    });
  }, 240_000);

  afterAll(async () => {
    await owner?.$disconnect();
    await admin?.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${DB}" WITH (FORCE)`).catch(() => undefined);
    await admin?.$executeRawUnsafe(`DROP ROLE IF EXISTS "${ROLE}"`).catch(() => undefined);
    await admin?.$disconnect();
  });

  it('on a database built from the migrations it changes nothing: same protections, same objects, same rows', () => {
    const { rows } = scenario(`${REPORT('before')}\n${RECONCILE()}\n${REPORT('after')}`);
    expect(pick(rows, 'after')).toEqual(pick(rows, 'before'));
    expect(names(rows, 'after')).toEqual([
      'con:DesignProject_context_active:valid', 'con:DesignProject_owner_shape:valid', 'con:DesignProject_shape:valid',
      'con:DesignRevision_kind_shape:valid', 'con:DesignRevision_shape:valid',
      'fn:familista_design_revision_guard', 'trg:DesignProject_guard', 'trg:DesignRevision_immutable', 'trg:DesignRevision_no_truncate',
    ].sort());
  });

  it("in production's shape it creates every absent protection, validated and enforced, and keeps every row", () => {
    const { rows, log } = scenario(`${DROP_DS1B}\n${REPORT('before')}\n${RECONCILE()}\n${REPORT('after')}
      SELECT set_config('familista.rls_mode', 'system', true) \\g /dev/null
      ${attempt('revision-update', `UPDATE "DesignRevision" SET "bytes" = 8 WHERE "id" = 'r1-${tag}'`)}
      ${attempt('revision-delete', `DELETE FROM "DesignRevision" WHERE "id" = 'r1-${tag}'`)}
      ${attempt('owner-change', `UPDATE "DesignProject" SET "createdById" = 'someone-else' WHERE "id" = 'p-plat-${tag}'`)}
      ${attempt('club-move', `UPDATE "DesignProject" SET "clubId" = '${CLUB_B}' WHERE "id" = 'p-a-${tag}'`)}
      ${attempt('bad-template-key', `UPDATE "DesignProject" SET "templateKey" = 'Bad_Key' WHERE "id" = 'p-plat-${tag}'`)}
      ${attempt('bad-revision-kind', `INSERT INTO "DesignRevision" ("id","projectId","number","kind","document","sha256","bytes","formatVersion","authorUserId") VALUES ('rx-${tag}','p-plat-${tag}',3,'CREATE','{}','${'e'.repeat(64)}',2,1,'u')`)}
      ${attempt('rename', `UPDATE "DesignProject" SET "name" = 'Renamed' WHERE "id" = 'p-plat-${tag}'`)}`);
    expect(names(rows, 'before')).toEqual(['con:DesignProject_context_active:valid', 'con:DesignProject_owner_shape:valid']);
    expect(names(rows, 'after')).toEqual(names(scenario(REPORT('x')).rows, 'x'));
    expect(pick(rows, 'after').filter((r) => r.includes(':not-valid'))).toEqual([]);
    expect(pick(rows, 'after').find((r) => r.startsWith('rows:'))).toBe(pick(rows, 'before').find((r) => r.startsWith('rows:')));
    for (const refusedOne of ['revision-update', 'revision-delete', 'owner-change', 'club-move', 'bad-template-key', 'bad-revision-kind']) {
      expect([refusedOne, outcome(log, refusedOne)]).toEqual([refusedOne, 'refused']);
    }
    expect(outcome(log, 'rename')).toBe('allowed');
  });

  it('keeps row-level security as it was: no context sees nothing, a club sees its own design only', () => {
    const { rows } = scenario(`${DROP_DS1B}\n${RECONCILE()}
      SELECT set_config('familista.rls_mode', '', true) \\g /dev/null
      SELECT 'none:' || count(*) FROM "DesignProject";
      SELECT set_config('familista.rls_mode', 'club', true), set_config('familista.club_id', '${CLUB_A}', true) \\g /dev/null
      SELECT 'clubA:' || string_agg("id", ',') FROM "DesignProject";
      SELECT 'clubA-revisions:' || count(*) FROM "DesignRevision";`);
    expect(rows).toEqual(expect.arrayContaining(['none:0', `clubA:p-a-${tag}`, 'clubA-revisions:1']));
  });

  it('where an existing row breaks a check, that check is not added at all, the rest are, and nothing fails', () => {
    const { rows, log } = scenario(`${DROP_DS1B}
      SELECT set_config('familista.rls_mode', 'system', true) \\g /dev/null
      UPDATE "DesignProject" SET "templateKey" = 'Bad_Key' WHERE "id" = 'p-plat-${tag}';
      SELECT set_config('familista.rls_mode', '', true) \\g /dev/null
      ${RECONCILE()}\n${REPORT('after')}`);
    const after = names(rows, 'after');
    expect(after).not.toContain('con:DesignProject_shape:valid');
    expect(after).not.toContain('con:DesignProject_shape:not-valid');
    expect(after).toEqual(expect.arrayContaining(['con:DesignRevision_shape:valid', 'con:DesignRevision_kind_shape:valid',
      'trg:DesignRevision_immutable', 'trg:DesignRevision_no_truncate', 'trg:DesignProject_guard']));
    expect(log).toMatch(/DesignProject_shape not added — 1 existing row\(s\) of DesignProject break it; nothing was changed/);
  });

  it("rolls back safely: the previous release's migrate deploy accepts the schema with nothing to apply", () => {
    const url = urlFor(DB, ROLE, PASSWORD);
    const applied = spawnSync('npx', ['prisma', 'migrate', 'deploy', '--schema=prisma/schema.prisma'], { env: { ...process.env, DATABASE_URL: url, DIRECT_URL: url }, encoding: 'utf8', timeout: 180_000 });
    expect(applied.status).toBe(0);
    const previous = fs.mkdtempSync(path.join(os.tmpdir(), `fam-dsp-prev-${tag}-`));
    try {
      fs.cpSync('prisma', path.join(previous, 'prisma'), { recursive: true });
      fs.rmSync(path.join(previous, MIGRATION), { recursive: true, force: true });
      const out = spawnSync(path.resolve('node_modules/.bin/prisma'), ['migrate', 'deploy', '--schema=prisma/schema.prisma'], { cwd: previous, env: { ...process.env, DATABASE_URL: url, DIRECT_URL: url }, encoding: 'utf8', timeout: 180_000 });
      expect([out.status, out.stdout + out.stderr]).toEqual([0, expect.stringMatching(/No pending migrations to apply/)]);
    } finally { fs.rmSync(previous, { recursive: true, force: true }); }
  }, 240_000);
});
