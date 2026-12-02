-- Restore the algorithm telemetry checks that production never received
-- ─────────────────────────────────────────────────────────────────────────────
-- 20261007100000_algorithm_runtime_telemetry created "AlgorithmTelemetryBucket"
-- and eight CHECK constraints that keep free text out of it: a registry key, a
-- workflow name from a closed list, a 64-character hex fingerprint, an error
-- class name, a UTC hour, sane counts, bounded histograms. In production the
-- table had already been created by a schema push, so render-start.sh recorded
-- that migration as applied without running it (the restore drill lists it among
-- the migrations recorded without running). A schema push cannot create a CHECK
-- constraint, no later migration creates these, and the replay of PR #169
-- (20261130120000) did not cover this migration. So production has the table
-- and, almost certainly, none of the eight checks.
--
-- What this does, for each of the eight, by name:
--   · present and validated  → nothing (a database built from the migrations);
--   · present, not validated → VALIDATE is attempted;
--   · absent                 → added NOT VALID, which enforces it for every new
--                              row at once, then VALIDATE is attempted over the
--                              rows already there, and the constraint is marked
--                              as restored here (its COMMENT) so the rollback
--                              removes only what this migration added.
-- A VALIDATE that existing rows refuse is not an error: the check stays NOT
-- VALID — still enforced for every new row — and a WARNING names it with the
-- number of rows that break it. No row is changed or deleted, ever.
-- Any other failure is a WARNING naming the check and its SQLSTATE; nothing here
-- fails the migration (a failed migration would block every later deploy), and
-- the restore drill reports which checks are present
-- (scripts/restore-drill-ci.js, "Algorithm telemetry protections").
--
-- The two indexes are created only if absent, by name (a schema push names them
-- exactly as the original migration did, so on production these are no-ops).
--
-- Rollback: down.sql in this folder (removes only the checks marked restored here).
-- Tests: tests/production-shape-remediation.integration.test.ts (production's
-- state as the drill reports it, the restore, the rollback and the re-apply),
-- tests/algorithm-telemetry-restore.unit.test.ts (the eight expressions are the
-- original migration's, the drill's, and nothing here writes a row).

DO $restore$
DECLARE
  c record;
  breaking bigint;
  restored int := 0;
BEGIN
  IF to_regclass('public."AlgorithmTelemetryBucket"') IS NULL THEN
    RAISE WARNING 'AlgorithmTelemetryBucket does not exist; no telemetry check restored';
    RETURN;
  END IF;

  FOR c IN SELECT * FROM (VALUES
    ('AlgorithmTelemetryBucket_key_shape',
      $e$"algorithmKey" ~ '^[a-z0-9-]{1,64}$'$e$),
    ('AlgorithmTelemetryBucket_version_shape',
      $e$"version" ~ '^v[0-9]+(\.[0-9]+){0,2}$'$e$),
    ('AlgorithmTelemetryBucket_fingerprint_shape',
      $e$"fingerprint" ~ '^([0-9a-f]{64}|unavailable)$'$e$),
    ('AlgorithmTelemetryBucket_source_shape',
      $e$"source" ~ '^[a-z0-9-]+(\.[a-z0-9-]+)*$' AND length("source") <= 64$e$),
    ('AlgorithmTelemetryBucket_failure_kind_shape',
      $e$"lastFailureKind" IS NULL OR "lastFailureKind" ~ '^[A-Za-z][A-Za-z0-9]{0,63}(:P[0-9]{4})?$'$e$),
    ('AlgorithmTelemetryBucket_hour_aligned',
      $e$("bucketStart" AT TIME ZONE 'UTC') = date_trunc('hour', "bucketStart" AT TIME ZONE 'UTC')$e$),
    ('AlgorithmTelemetryBucket_counts_sane',
      $e$"executions" >= 0 AND "failures" >= 0 AND "failures" <= "executions" AND "outputs" >= 0 AND "outOfContract" >= 0 AND "outOfContract" <= "outputs" AND "latencySumUs" >= 0 AND "latencyMaxUs" >= 0 AND "qualityOk" >= 0 AND "qualityPartial" >= 0 AND "qualityEmpty" >= 0 AND "freshnessFresh" >= 0 AND "freshnessStale" >= 0$e$),
    ('AlgorithmTelemetryBucket_bins_bounded',
      $e$"latencyBins" IS NOT NULL AND "outputBins" IS NOT NULL AND cardinality("latencyBins") <= 32 AND cardinality("outputBins") <= 32$e$)
  ) AS v(name, expr)
  LOOP
    BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_constraint
                      WHERE conrelid = 'public."AlgorithmTelemetryBucket"'::regclass AND conname = c.name) THEN
        EXECUTE format('ALTER TABLE public."AlgorithmTelemetryBucket" ADD CONSTRAINT %I CHECK (%s) NOT VALID', c.name, c.expr);
        EXECUTE format('COMMENT ON CONSTRAINT %I ON public."AlgorithmTelemetryBucket" IS %L',
          c.name, 'restored by 20261201300000_restore_algorithm_telemetry_checks');
        restored := restored + 1;
      END IF;
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING '% was not restored (SQLSTATE %): %', c.name, SQLSTATE, SQLERRM;
      CONTINUE;
    END;

    IF EXISTS (SELECT 1 FROM pg_constraint
                WHERE conrelid = 'public."AlgorithmTelemetryBucket"'::regclass AND conname = c.name AND NOT convalidated) THEN
      BEGIN
        EXECUTE format('ALTER TABLE public."AlgorithmTelemetryBucket" VALIDATE CONSTRAINT %I', c.name);
      EXCEPTION
        WHEN check_violation THEN
          EXECUTE format('SELECT count(*) FROM public."AlgorithmTelemetryBucket" WHERE (%s) IS FALSE', c.expr) INTO breaking;
          RAISE WARNING '% is enforced for new rows but not validated: % existing row(s) break it; no row was changed', c.name, breaking;
        WHEN OTHERS THEN
          RAISE WARNING '% could not be validated (SQLSTATE %): %', c.name, SQLSTATE, SQLERRM;
      END;
    END IF;
  END LOOP;

  RAISE NOTICE 'algorithm telemetry checks restored by this migration: %', restored;
END
$restore$;

CREATE INDEX IF NOT EXISTS "AlgorithmTelemetryBucket_bucketStart_idx"
  ON "AlgorithmTelemetryBucket"("bucketStart");
CREATE UNIQUE INDEX IF NOT EXISTS "AlgorithmTelemetryBucket_algorithmKey_version_fingerprint_s_key"
  ON "AlgorithmTelemetryBucket"("algorithmKey", "version", "fingerprint", "source", "bucketStart");
