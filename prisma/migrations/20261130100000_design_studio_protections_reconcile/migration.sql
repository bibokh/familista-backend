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
-- A migration that fails stops the deploy, so nothing here may fail on existing
-- rows: a missing check is added NOT VALID (enforced on every new and changed row
-- at once) and then validated; if an existing row does not meet it, a warning is
-- raised and the check stays NOT VALID for the Owner to review. No row is read
-- into the application, changed or removed.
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

-- the shape checks: added NOT VALID where absent, then validated; a row that does not meet one is reported, not failed on
DO $$
DECLARE
  c record;
BEGIN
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
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = format('%I', c.tbl)::regclass AND conname = c.name) THEN
      EXECUTE format('ALTER TABLE %I ADD CONSTRAINT %I CHECK (%s) NOT VALID', c.tbl, c.name, c.expr);
      BEGIN
        EXECUTE format('ALTER TABLE %I VALIDATE CONSTRAINT %I', c.tbl, c.name);
      EXCEPTION WHEN check_violation THEN
        RAISE WARNING 'familista: % on % is in force for new and changed rows, but an existing row does not meet it; left NOT VALID for review', c.name, c.tbl;
      END;
    END IF;
  END LOOP;
END
$$;
