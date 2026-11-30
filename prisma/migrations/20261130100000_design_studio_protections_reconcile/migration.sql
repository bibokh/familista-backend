-- Design Studio — DS-1b's database protections, where a database does not have them
-- ─────────────────────────────────────────────────────────────────────────────
-- 20261111100000_design_studio_persistence created, beside its tables, the rules
-- only SQL can hold: three shape checks, a guard that keeps a project's owner and
-- history, and the triggers that make a saved revision immutable. Production's
-- DesignProject was found without one of them ("DesignProject_context_active",
-- 42704 on 27 November), so the others cannot be assumed either.
--
-- This creates each one only where it is absent, exactly as DS-1b wrote it, and
-- touches nothing that exists: where every protection is already in place (every
-- database built from the migrations) it does nothing.
--
-- All or nothing, per check, and never a failed migration (a failed migration
-- stops the deploy): a check is added only when no existing row breaks it, and
-- then it is fully validated. Where rows break it, it is not added at all — no
-- NOT VALID half-measure — and a warning names the check and the number of rows;
-- the restore drill's audit then reports it MISSING with that count, for the
-- Owner to decide. The rows are counted on the system path, because both tables
-- force row-level security and the migration's own role would otherwise see none.
-- No row is changed or removed.
--
-- "DesignProject_owner_shape" and "DesignProject_context_active" are not here:
-- 20261125100000_creator_tenancy re-creates both. familista_design_project_guard
-- is not re-created either: that migration replaced it with its current version.

-- the immutable revision: a saved revision is never changed or removed while its project exists
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
                  WHERE n.nspname = 'public' AND p.proname = 'familista_design_revision_guard') THEN
    EXECUTE $f$
      CREATE FUNCTION public.familista_design_revision_guard() RETURNS trigger
      LANGUAGE plpgsql AS $b$
      BEGIN
        IF TG_OP = 'DELETE' THEN
          IF NOT EXISTS (SELECT 1 FROM "DesignProject" WHERE "id" = OLD."projectId") THEN
            RETURN OLD;
          END IF;
        END IF;
        RAISE EXCEPTION 'familista: % on "DesignRevision" is refused — a saved revision is never changed; restore it as a new one', TG_OP
          USING ERRCODE = 'insufficient_privilege';
      END
      $b$
    $f$;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = '"DesignRevision"'::regclass AND tgname = 'DesignRevision_immutable') THEN
    CREATE TRIGGER "DesignRevision_immutable"
      BEFORE UPDATE OR DELETE ON "DesignRevision"
      FOR EACH ROW EXECUTE FUNCTION public.familista_design_revision_guard();
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = '"DesignRevision"'::regclass AND tgname = 'DesignRevision_no_truncate') THEN
    CREATE TRIGGER "DesignRevision_no_truncate"
      BEFORE TRUNCATE ON "DesignRevision"
      FOR EACH STATEMENT EXECUTE FUNCTION public.familista_design_revision_guard();
  END IF;

  -- a project keeps its owner and its history (the function is creator_tenancy's current version)
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = '"DesignProject"'::regclass AND tgname = 'DesignProject_guard') THEN
    CREATE TRIGGER "DesignProject_guard"
      BEFORE UPDATE ON "DesignProject"
      FOR EACH ROW EXECUTE FUNCTION familista_design_project_guard();
  END IF;
END
$$;

-- the shape checks: each added, validated, only where no existing row breaks it; otherwise reported and left out
DO $$
DECLARE
  c record;
  breaking bigint;
BEGIN
  PERFORM set_config('familista.rls_mode', 'system', true);
  FOR c IN
    SELECT * FROM (VALUES
      ('DesignProject', 'DesignProject_shape',
       $s$char_length("name") BETWEEN 1 AND 120 AND "templateKey" ~ '^[a-z0-9][a-z0-9.-]{0,79}$' AND "templateVersion" >= 1 AND "headRevision" >= 1$s$),
      ('DesignRevision', 'DesignRevision_shape',
       $s$"number" >= 1 AND "sha256" ~ '^[0-9a-f]{64}$' AND "bytes" BETWEEN 1 AND 524288 AND "formatVersion" >= 1 AND jsonb_typeof("document") = 'object'$s$),
      ('DesignRevision', 'DesignRevision_kind_shape',
       $s$("kind" = 'CREATE' AND "number" = 1 AND "restoredFrom" IS NULL) OR ("kind" = 'SAVE' AND "number" > 1 AND "restoredFrom" IS NULL) OR ("kind" = 'RESTORE' AND "number" > 1 AND "restoredFrom" >= 1 AND "restoredFrom" < "number")$s$)
    ) AS t(tbl, name, expr)
  LOOP
    CONTINUE WHEN EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = format('%I', c.tbl)::regclass AND conname = c.name);
    EXECUTE format('SELECT count(*) FROM %I WHERE (%s) IS FALSE', c.tbl, c.expr) INTO breaking;
    IF breaking > 0 THEN
      RAISE WARNING 'familista: % not added — % existing row(s) of % break it; nothing was changed', c.name, breaking, c.tbl;
      CONTINUE;
    END IF;
    BEGIN
      EXECUTE format('ALTER TABLE %I ADD CONSTRAINT %I CHECK (%s)', c.tbl, c.name, c.expr);
    EXCEPTION WHEN check_violation THEN
      RAISE WARNING 'familista: % not added — an existing row of % breaks it; nothing was changed', c.name, c.tbl;
    END;
  END LOOP;
END
$$;
