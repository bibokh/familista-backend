-- Rollback of 20261201300000_restore_algorithm_telemetry_checks.
--
-- Removes only the checks that migration added: those whose COMMENT says they were
-- restored by it. On a database built from the migrations (where
-- 20261007100000_algorithm_runtime_telemetry created the checks itself) it removes
-- nothing. It changes no row and no index (the indexes existed before).
--
-- Prisma has no down migrations. To roll back on a live database, run, as the
-- schema owner:
--   npx prisma db execute --schema prisma/schema.prisma --file prisma/migrations/20261201300000_restore_algorithm_telemetry_checks/down.sql
-- The ledger row stays (the migration is idempotent). To restore the checks again,
-- run the same command with migration.sql.

DO $rollback$
DECLARE
  c record;
  removed int := 0;
BEGIN
  IF to_regclass('public."AlgorithmTelemetryBucket"') IS NULL THEN
    RETURN;
  END IF;
  FOR c IN SELECT k.conname FROM pg_constraint k
            WHERE k.conrelid = 'public."AlgorithmTelemetryBucket"'::regclass AND k.contype = 'c'
              AND obj_description(k.oid, 'pg_constraint') = 'restored by 20261201300000_restore_algorithm_telemetry_checks'
  LOOP
    EXECUTE format('ALTER TABLE public."AlgorithmTelemetryBucket" DROP CONSTRAINT %I', c.conname);
    removed := removed + 1;
  END LOOP;
  RAISE NOTICE 'algorithm telemetry checks removed by the rollback: %', removed;
END
$rollback$;
