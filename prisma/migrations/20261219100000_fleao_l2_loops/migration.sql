-- FLEAO L2 — platform approvals, the agent-governance audit chain, persistent loop runs
-- docs/fleao/L2-MIGRATION.md, decided by the Owner on 19 December 2026.
--
-- Additive only: three new enum types, four new tables, four nullable columns,
-- one unique index and one CHECK on "PlatformAuditLog", two functions and the
-- triggers below. Nothing that exists is renamed or dropped, and no statement
-- here changes an existing row: the new columns are null on every row, and the
-- CHECK holds for every row that is null in all four.
--
-- The tables are inert until code writes them. Nothing under src/ starts a loop
-- run (L2 executes in the LAB only), and the chaining worker is off unless
-- FLEAO_AUDIT_CHAIN=on.
--
-- Invariants the database keeps, on every path, the system path included:
--
--   Owner authorization (§1). A platform approval is decided only by the user
--   named in the transaction's familista.actor_id, only if that user is the
--   Owner (familista_is_platform_owner, pinned to isPlatformOwner in code), never
--   by its requester, and only before it expires. A PLATFORM run is started only
--   with the Owner as actor and requester. The system context alone is not the
--   Owner: workers and the backup runner run there too.
--
--   Gap-free sequencing (§3). A run's events are numbered exactly 1 … eventCount:
--   the insert trigger locks the run, requires seq = eventCount + 1 and
--   prev = lastHash, and advances both. Only that trigger moves them.
--
--   Tenant and scope consistency (§3). An event carries its run's scope and club
--   through two composite foreign keys, and the same CHECK binds scope to club on
--   both tables. A platform approval can name a platform run only.
--
--   Append-only evidence. Events are never updated, deleted or truncated; runs and
--   approvals are never deleted or truncated; a terminal run never changes again.
--
--   The governance chain (§2). An entry is chained once, at the head's next
--   position, after the head's last hash; a chained entry is never edited or
--   deleted, except that deleting a club or a platform admin still nulls the
--   reference (the hash covers subjectDigest, not the live columns).
--
-- What the database does not check: the content of a hash. The canonical-JSON
-- SHA-256 is computed and verified in code (src/platform/agents/trace-chain.ts,
-- verifyChainFrom). A holder of the table owner's credentials can still disable
-- a trigger or rewrite a chain consistently; external anchoring of the head is
-- L1.1's, not this migration's.

-- ── Enums ────────────────────────────────────────────────────────────────────
DO $$ BEGIN
  CREATE TYPE "PlatformApprovalKind" AS ENUM ('PLATFORM_CHANGE', 'BUDGET', 'LOOP_PROMOTION');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE "LoopRunScope" AS ENUM ('CLUB', 'PLATFORM');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE "LoopRunState" AS ENUM ('RUNNING', 'WAITING_APPROVAL', 'SUCCEEDED', 'REJECTED', 'EXPIRED', 'BUDGET_EXHAUSTED', 'REPEATED_FAILURE', 'ITERATION_LIMIT', 'STOPPED', 'CONTEXT_CHANGED', 'REFUSED');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- ── PlatformAuditLog: the chain columns ─────────────────────────────────────
ALTER TABLE "PlatformAuditLog" ADD COLUMN IF NOT EXISTS "chainPosition" BIGINT;
ALTER TABLE "PlatformAuditLog" ADD COLUMN IF NOT EXISTS "previousHash" TEXT;
ALTER TABLE "PlatformAuditLog" ADD COLUMN IF NOT EXISTS "currentHash" TEXT;
ALTER TABLE "PlatformAuditLog" ADD COLUMN IF NOT EXISTS "subjectDigest" TEXT;

-- ── Tables ───────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS "PlatformApprovalRequest" (
    "id" TEXT NOT NULL,
    "kind" "PlatformApprovalKind" NOT NULL,
    "agentId" TEXT NOT NULL,
    "loopId" TEXT,
    "loopRunId" TEXT,
    "loopRunScope" "LoopRunScope" NOT NULL DEFAULT 'PLATFORM',
    "requesterId" TEXT NOT NULL,
    "contextDigest" TEXT NOT NULL,
    "dossier" JSONB NOT NULL,
    "status" "AIApprovalStatus" NOT NULL DEFAULT 'PENDING',
    "decidedBy" TEXT,
    "decidedAt" TIMESTAMPTZ(3),
    "rejectedReason" TEXT,
    "expiresAt" TIMESTAMPTZ(3) NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PlatformApprovalRequest_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "PlatformChainHead" (
    "id" TEXT NOT NULL,
    "nextPosition" BIGINT NOT NULL,
    "lastHash" TEXT NOT NULL,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PlatformChainHead_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "LoopRun" (
    "id" TEXT NOT NULL,
    "scope" "LoopRunScope" NOT NULL,
    "clubId" TEXT,
    "loopId" TEXT NOT NULL,
    "loopVersion" TEXT NOT NULL,
    "loopDigest" TEXT NOT NULL,
    "runKey" TEXT NOT NULL,
    "requesterId" TEXT NOT NULL,
    "requesterRole" TEXT NOT NULL,
    "contextDigest" TEXT NOT NULL,
    "state" "LoopRunState" NOT NULL,
    "endingCode" TEXT,
    "endingLevel" TEXT,
    "endingMessage" TEXT,
    "usage" JSONB NOT NULL,
    "cursor" JSONB NOT NULL,
    "signatures" TEXT[],
    "pending" JSONB,
    "eventCount" INTEGER NOT NULL DEFAULT 0,
    "lastHash" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "endedAt" TIMESTAMPTZ(3),

    CONSTRAINT "LoopRun_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "LoopRunEvent" (
    "runId" TEXT NOT NULL,
    "seq" INTEGER NOT NULL,
    "scope" "LoopRunScope" NOT NULL,
    "clubId" TEXT,
    "type" TEXT NOT NULL,
    "stepId" TEXT,
    "agentId" TEXT,
    "code" TEXT,
    "detail" TEXT NOT NULL,
    "prev" TEXT NOT NULL,
    "hash" TEXT NOT NULL,
    "at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "LoopRunEvent_pkey" PRIMARY KEY ("runId","seq")
);

-- ── Indexes ──────────────────────────────────────────────────────────────────
CREATE INDEX IF NOT EXISTS "PlatformApprovalRequest_status_expiresAt_idx" ON "PlatformApprovalRequest"("status", "expiresAt");
CREATE INDEX IF NOT EXISTS "PlatformApprovalRequest_loopRunId_idx" ON "PlatformApprovalRequest"("loopRunId");
CREATE INDEX IF NOT EXISTS "LoopRun_clubId_createdAt_idx" ON "LoopRun"("clubId", "createdAt");
CREATE INDEX IF NOT EXISTS "LoopRun_state_idx" ON "LoopRun"("state");
CREATE UNIQUE INDEX IF NOT EXISTS "LoopRun_loopId_runKey_key" ON "LoopRun"("loopId", "runKey");
CREATE UNIQUE INDEX IF NOT EXISTS "LoopRun_id_scope_key" ON "LoopRun"("id", "scope");
CREATE UNIQUE INDEX IF NOT EXISTS "LoopRun_id_clubId_key" ON "LoopRun"("id", "clubId");
-- Unique on a nullable column: every unchained entry stays null, every chained one has its own position.
CREATE UNIQUE INDEX IF NOT EXISTS "PlatformAuditLog_chainPosition_key" ON "PlatformAuditLog"("chainPosition");

-- ── Foreign keys: the event and the approval belong to their run, scope and club included ──
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = '"PlatformApprovalRequest"'::regclass AND conname = 'PlatformApprovalRequest_loopRunId_loopRunScope_fkey') THEN
  ALTER TABLE "PlatformApprovalRequest" ADD CONSTRAINT "PlatformApprovalRequest_loopRunId_loopRunScope_fkey" FOREIGN KEY ("loopRunId", "loopRunScope") REFERENCES "LoopRun"("id", "scope") ON DELETE RESTRICT ON UPDATE RESTRICT;
END IF; END $$;
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = '"LoopRunEvent"'::regclass AND conname = 'LoopRunEvent_runId_scope_fkey') THEN
  ALTER TABLE "LoopRunEvent" ADD CONSTRAINT "LoopRunEvent_runId_scope_fkey" FOREIGN KEY ("runId", "scope") REFERENCES "LoopRun"("id", "scope") ON DELETE RESTRICT ON UPDATE RESTRICT;
END IF; END $$;
-- Checked whenever clubId is set (MATCH SIMPLE), so a club's event belongs to a run of the same club.
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = '"LoopRunEvent"'::regclass AND conname = 'LoopRunEvent_runId_clubId_fkey') THEN
  ALTER TABLE "LoopRunEvent" ADD CONSTRAINT "LoopRunEvent_runId_clubId_fkey" FOREIGN KEY ("runId", "clubId") REFERENCES "LoopRun"("id", "clubId") ON DELETE RESTRICT ON UPDATE RESTRICT;
END IF; END $$;

-- ── CHECKs ───────────────────────────────────────────────────────────────────
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = '"PlatformApprovalRequest"'::regclass AND conname = 'PlatformApprovalRequest_not_self_check') THEN
  ALTER TABLE "PlatformApprovalRequest" ADD CONSTRAINT "PlatformApprovalRequest_not_self_check" CHECK ("decidedBy" IS NULL OR "decidedBy" <> "requesterId");
END IF; END $$;
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = '"PlatformApprovalRequest"'::regclass AND conname = 'PlatformApprovalRequest_expiry_check') THEN
  ALTER TABLE "PlatformApprovalRequest" ADD CONSTRAINT "PlatformApprovalRequest_expiry_check" CHECK ("expiresAt" > "createdAt" AND "expiresAt" <= "createdAt" + interval '24 hours');
END IF; END $$;
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = '"PlatformApprovalRequest"'::regclass AND conname = 'PlatformApprovalRequest_platform_run_check') THEN
  ALTER TABLE "PlatformApprovalRequest" ADD CONSTRAINT "PlatformApprovalRequest_platform_run_check" CHECK ("loopRunScope" = 'PLATFORM');
END IF; END $$;
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = '"PlatformApprovalRequest"'::regclass AND conname = 'PlatformApprovalRequest_decision_check') THEN
  ALTER TABLE "PlatformApprovalRequest" ADD CONSTRAINT "PlatformApprovalRequest_decision_check" CHECK (
    ("status" IN ('APPROVED', 'REJECTED', 'EXECUTED')) = ("decidedBy" IS NOT NULL AND "decidedAt" IS NOT NULL)
    AND ("rejectedReason" IS NULL OR "status" = 'REJECTED'));
END IF; END $$;
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = '"PlatformChainHead"'::regclass AND conname = 'PlatformChainHead_shape_check') THEN
  ALTER TABLE "PlatformChainHead" ADD CONSTRAINT "PlatformChainHead_shape_check" CHECK ("id" = 'platform' AND "nextPosition" >= 1 AND "lastHash" ~ '^[0-9a-f]{64}$');
END IF; END $$;
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = '"LoopRun"'::regclass AND conname = 'LoopRun_scope_club_check') THEN
  ALTER TABLE "LoopRun" ADD CONSTRAINT "LoopRun_scope_club_check" CHECK (("scope" = 'PLATFORM') = ("clubId" IS NULL));
END IF; END $$;
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = '"LoopRun"'::regclass AND conname = 'LoopRun_ended_check') THEN
  ALTER TABLE "LoopRun" ADD CONSTRAINT "LoopRun_ended_check" CHECK (("state" IN ('RUNNING', 'WAITING_APPROVAL')) = ("endedAt" IS NULL));
END IF; END $$;
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = '"LoopRun"'::regclass AND conname = 'LoopRun_shape_check') THEN
  ALTER TABLE "LoopRun" ADD CONSTRAINT "LoopRun_shape_check" CHECK (
    "eventCount" >= 0 AND "lastHash" ~ '^[0-9a-f]{64}$' AND "runKey" ~ '^[a-z0-9][a-z0-9-]{0,62}$');
END IF; END $$;
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = '"LoopRunEvent"'::regclass AND conname = 'LoopRunEvent_scope_club_check') THEN
  ALTER TABLE "LoopRunEvent" ADD CONSTRAINT "LoopRunEvent_scope_club_check" CHECK (("scope" = 'PLATFORM') = ("clubId" IS NULL));
END IF; END $$;
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = '"LoopRunEvent"'::regclass AND conname = 'LoopRunEvent_shape_check') THEN
  ALTER TABLE "LoopRunEvent" ADD CONSTRAINT "LoopRunEvent_shape_check" CHECK (
    "seq" >= 1 AND "prev" ~ '^[0-9a-f]{64}$' AND "hash" ~ '^[0-9a-f]{64}$');
END IF; END $$;
-- Every row that exists today is null in all four columns, so this holds for it.
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = '"PlatformAuditLog"'::regclass AND conname = 'PlatformAuditLog_chain_check') THEN
  ALTER TABLE "PlatformAuditLog" ADD CONSTRAINT "PlatformAuditLog_chain_check" CHECK (
    ("chainPosition" IS NULL AND "previousHash" IS NULL AND "currentHash" IS NULL AND "subjectDigest" IS NULL)
    OR ("chainPosition" >= 1 AND "previousHash" ~ '^[0-9a-f]{64}$' AND "currentHash" ~ '^[0-9a-f]{64}$'
        AND "subjectDigest" ~ '^[0-9a-f]{64}$'));
END IF; END $$;

-- ── Who is acting, and whether they are the Owner ───────────────────────────
-- The verified user of runAsOwner (src/security/db-context.ts), or null. Every
-- other context sets the setting to '' (dbSettings), so it never leaks between
-- transactions.
CREATE OR REPLACE FUNCTION public.familista_rls_actor() RETURNS text
  LANGUAGE sql STABLE PARALLEL SAFE
AS $$ SELECT NULLIF(current_setting('familista.actor_id', true), '') $$;

-- Exactly what isPlatformOwner accepts in code (src/platform/access-levels.ts):
-- a user whose role is SUPER_ADMIN, or an active PlatformAdmin row with role
-- PLATFORM_OWNER. tests/fleao-l2-db.integration.test.ts pins the two together.
CREATE OR REPLACE FUNCTION public.familista_is_platform_owner(user_id text) RETURNS boolean
  LANGUAGE sql STABLE PARALLEL SAFE
AS $$
  SELECT COALESCE(user_id <> '' AND (
           EXISTS (SELECT 1 FROM "User" u WHERE u."id" = user_id AND u."role"::text = 'SUPER_ADMIN')
        OR EXISTS (SELECT 1 FROM "PlatformAdmin" a
                    WHERE a."userId" = user_id AND a."isActive" AND a."role"::text = 'PLATFORM_OWNER')), false)
$$;

-- ── Platform approvals: the Owner decides, nobody deletes ───────────────────
CREATE OR REPLACE FUNCTION public.familista_platform_approval_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  actor text := public.familista_rls_actor();
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'PlatformApprovalRequest_guard: an approval is evidence and is never deleted' USING ERRCODE = 'insufficient_privilege';
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NEW."status" <> 'PENDING' OR NEW."decidedBy" IS NOT NULL OR NEW."decidedAt" IS NOT NULL OR NEW."rejectedReason" IS NOT NULL THEN
      RAISE EXCEPTION 'PlatformApprovalRequest_guard: a request is inserted PENDING, with no decision' USING ERRCODE = 'check_violation';
    END IF;
    -- The database's clock, so the 24-hour bound cannot be moved by a client's createdAt.
    NEW."createdAt" := now();
    RETURN NEW;
  END IF;

  IF ROW(NEW."id", NEW."kind", NEW."agentId", NEW."loopId", NEW."loopRunId", NEW."loopRunScope", NEW."requesterId",
         NEW."contextDigest", NEW."dossier", NEW."expiresAt", NEW."createdAt")
     IS DISTINCT FROM
     ROW(OLD."id", OLD."kind", OLD."agentId", OLD."loopId", OLD."loopRunId", OLD."loopRunScope", OLD."requesterId",
         OLD."contextDigest", OLD."dossier", OLD."expiresAt", OLD."createdAt") THEN
    RAISE EXCEPTION 'PlatformApprovalRequest_guard: only the status and the decision of a request change' USING ERRCODE = 'check_violation';
  END IF;

  IF NEW."status" = OLD."status" THEN
    IF ROW(NEW."decidedBy", NEW."decidedAt", NEW."rejectedReason") IS DISTINCT FROM ROW(OLD."decidedBy", OLD."decidedAt", OLD."rejectedReason") THEN
      RAISE EXCEPTION 'PlatformApprovalRequest_guard: a decision changes only with the status' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;

  IF OLD."status" = 'PENDING' AND NEW."status" IN ('APPROVED', 'REJECTED') THEN
    IF actor IS NULL OR NEW."decidedBy" IS DISTINCT FROM actor THEN
      RAISE EXCEPTION 'PlatformApprovalRequest_guard: a decision is made by the Owner in person (decidedBy must be the acting user)' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF NOT public.familista_is_platform_owner(actor) THEN
      RAISE EXCEPTION 'PlatformApprovalRequest_guard: only the platform Owner decides a platform approval' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF actor = OLD."requesterId" THEN
      RAISE EXCEPTION 'PlatformApprovalRequest_guard: the requester cannot decide their own request' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF now() >= OLD."expiresAt" THEN
      RAISE EXCEPTION 'PlatformApprovalRequest_guard: the request expired before it was decided' USING ERRCODE = 'check_violation';
    END IF;
    NEW."decidedAt" := now();
    RETURN NEW;
  END IF;

  IF OLD."status" = 'PENDING' AND NEW."status" = 'EXPIRED' THEN
    IF now() < OLD."expiresAt" THEN
      RAISE EXCEPTION 'PlatformApprovalRequest_guard: a request expires only once its expiry has passed' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW."decidedBy" IS NOT NULL OR NEW."decidedAt" IS NOT NULL OR NEW."rejectedReason" IS NOT NULL THEN
      RAISE EXCEPTION 'PlatformApprovalRequest_guard: an expired request has no decider' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;

  IF OLD."status" = 'APPROVED' AND NEW."status" = 'EXECUTED' THEN
    IF ROW(NEW."decidedBy", NEW."decidedAt", NEW."rejectedReason") IS DISTINCT FROM ROW(OLD."decidedBy", OLD."decidedAt", OLD."rejectedReason") THEN
      RAISE EXCEPTION 'PlatformApprovalRequest_guard: executing an approval keeps its decision' USING ERRCODE = 'check_violation';
    END IF;
    IF now() >= OLD."expiresAt" THEN
      RAISE EXCEPTION 'PlatformApprovalRequest_guard: an expired approval is never applied' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;

  RAISE EXCEPTION 'PlatformApprovalRequest_guard: % to % is not an allowed change', OLD."status", NEW."status" USING ERRCODE = 'check_violation';
END
$$;

DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = '"PlatformApprovalRequest"'::regclass AND tgname = 'PlatformApprovalRequest_guard') THEN
  CREATE TRIGGER "PlatformApprovalRequest_guard" BEFORE INSERT OR UPDATE OR DELETE ON "PlatformApprovalRequest"
    FOR EACH ROW EXECUTE FUNCTION public.familista_platform_approval_guard();
END IF; END $$;

-- ── Loop runs: identity immutable, the chain head moves only with an event, terminal is final ──
CREATE OR REPLACE FUNCTION public.familista_loop_run_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  actor text := public.familista_rls_actor();
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'LoopRun_guard: a run is evidence and is never deleted' USING ERRCODE = 'insufficient_privilege';
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NEW."state" NOT IN ('RUNNING', 'WAITING_APPROVAL') THEN
      RAISE EXCEPTION 'LoopRun_guard: a run starts RUNNING or WAITING_APPROVAL' USING ERRCODE = 'check_violation';
    END IF;
    -- The genesis is the hash of the contract, as lab/orchestrator/loop-execution.ts LOOP_RUN_GENESIS.
    IF NEW."eventCount" <> 0 OR NEW."lastHash" <> encode(sha256(convert_to('familista.loop-run/v1', 'UTF8')), 'hex') THEN
      RAISE EXCEPTION 'LoopRun_guard: a run starts with no events, at the contract''s genesis' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW."scope" = 'PLATFORM'
       AND (actor IS NULL OR NEW."requesterId" IS DISTINCT FROM actor OR NOT public.familista_is_platform_owner(actor)) THEN
      RAISE EXCEPTION 'LoopRun_guard: a platform run is started only by the Owner, in person, as its requester' USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN NEW;
  END IF;

  IF ROW(NEW."id", NEW."scope", NEW."clubId", NEW."loopId", NEW."loopVersion", NEW."loopDigest", NEW."runKey",
         NEW."requesterId", NEW."requesterRole", NEW."contextDigest", NEW."createdAt")
     IS DISTINCT FROM
     ROW(OLD."id", OLD."scope", OLD."clubId", OLD."loopId", OLD."loopVersion", OLD."loopDigest", OLD."runKey",
         OLD."requesterId", OLD."requesterRole", OLD."contextDigest", OLD."createdAt") THEN
    RAISE EXCEPTION 'LoopRun_guard: a run''s identity never changes' USING ERRCODE = 'check_violation';
  END IF;
  IF ROW(NEW."eventCount", NEW."lastHash") IS DISTINCT FROM ROW(OLD."eventCount", OLD."lastHash") AND pg_trigger_depth() < 2 THEN
    RAISE EXCEPTION 'LoopRun_guard: eventCount and lastHash move only when an event is appended' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF OLD."state" NOT IN ('RUNNING', 'WAITING_APPROVAL') AND NEW IS DISTINCT FROM OLD THEN
    RAISE EXCEPTION 'LoopRun_guard: a run in a terminal state (%) is final', OLD."state" USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;

DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = '"LoopRun"'::regclass AND tgname = 'LoopRun_guard') THEN
  CREATE TRIGGER "LoopRun_guard" BEFORE INSERT OR UPDATE OR DELETE ON "LoopRun"
    FOR EACH ROW EXECUTE FUNCTION public.familista_loop_run_guard();
END IF; END $$;

-- ── Run events: gap-free, linked, and only on a live run ────────────────────
CREATE OR REPLACE FUNCTION public.familista_loop_run_event_append() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  run_count integer;
  run_hash text;
  run_state "LoopRunState";
BEGIN
  -- Writers to one run are serialized here; a second one waits, then sees the count moved on.
  SELECT r."eventCount", r."lastHash", r."state" INTO run_count, run_hash, run_state
    FROM "LoopRun" r WHERE r."id" = NEW."runId" FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'LoopRunEvent_append: no run % in this context', NEW."runId" USING ERRCODE = 'foreign_key_violation';
  END IF;
  IF run_state NOT IN ('RUNNING', 'WAITING_APPROVAL') THEN
    RAISE EXCEPTION 'LoopRunEvent_append: the run is in a terminal state (%)', run_state USING ERRCODE = 'check_violation';
  END IF;
  IF NEW."seq" IS DISTINCT FROM run_count + 1 THEN
    RAISE EXCEPTION 'LoopRunEvent_append: seq must be % (eventCount + 1), got %', run_count + 1, NEW."seq" USING ERRCODE = 'check_violation';
  END IF;
  IF NEW."prev" IS DISTINCT FROM run_hash THEN
    RAISE EXCEPTION 'LoopRunEvent_append: prev must be the run''s lastHash' USING ERRCODE = 'check_violation';
  END IF;
  UPDATE "LoopRun" SET "eventCount" = NEW."seq", "lastHash" = NEW."hash" WHERE "id" = NEW."runId";
  RETURN NEW;
END
$$;

DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = '"LoopRunEvent"'::regclass AND tgname = 'LoopRunEvent_append') THEN
  CREATE TRIGGER "LoopRunEvent_append" BEFORE INSERT ON "LoopRunEvent"
    FOR EACH ROW EXECUTE FUNCTION public.familista_loop_run_event_append();
END IF; END $$;
-- Append-only on every path, with the audit trail's own refusal (20261003100000_audit_append_only).
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = '"LoopRunEvent"'::regclass AND tgname = 'LoopRunEvent_append_only') THEN
  CREATE TRIGGER "LoopRunEvent_append_only" BEFORE UPDATE OR DELETE ON "LoopRunEvent"
    FOR EACH ROW EXECUTE FUNCTION familista_audit_refuse();
END IF; END $$;
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = '"LoopRunEvent"'::regclass AND tgname = 'LoopRunEvent_no_truncate') THEN
  CREATE TRIGGER "LoopRunEvent_no_truncate" BEFORE TRUNCATE ON "LoopRunEvent"
    FOR EACH STATEMENT EXECUTE FUNCTION familista_audit_refuse();
END IF; END $$;
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = '"LoopRun"'::regclass AND tgname = 'LoopRun_no_truncate') THEN
  CREATE TRIGGER "LoopRun_no_truncate" BEFORE TRUNCATE ON "LoopRun"
    FOR EACH STATEMENT EXECUTE FUNCTION familista_audit_refuse();
END IF; END $$;
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = '"PlatformApprovalRequest"'::regclass AND tgname = 'PlatformApprovalRequest_no_truncate') THEN
  CREATE TRIGGER "PlatformApprovalRequest_no_truncate" BEFORE TRUNCATE ON "PlatformApprovalRequest"
    FOR EACH STATEMENT EXECUTE FUNCTION familista_audit_refuse();
END IF; END $$;

-- ── The governance chain: one head, moved only by a chained entry ───────────
CREATE OR REPLACE FUNCTION public.familista_platform_chain_head_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' OR pg_trigger_depth() < 2 THEN
    RAISE EXCEPTION 'PlatformChainHead_guard: the chain head moves only when an entry is chained' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF TG_OP = 'INSERT' AND (NEW."nextPosition" <> 1
     OR NEW."lastHash" <> encode(sha256(convert_to('familista.platform-audit/v1', 'UTF8')), 'hex')) THEN
    RAISE EXCEPTION 'PlatformChainHead_guard: the chain starts at position 1, at the contract''s genesis' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;

DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = '"PlatformChainHead"'::regclass AND tgname = 'PlatformChainHead_guard') THEN
  CREATE TRIGGER "PlatformChainHead_guard" BEFORE INSERT OR UPDATE OR DELETE ON "PlatformChainHead"
    FOR EACH ROW EXECUTE FUNCTION public.familista_platform_chain_head_guard();
END IF; END $$;
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = '"PlatformChainHead"'::regclass AND tgname = 'PlatformChainHead_no_truncate') THEN
  CREATE TRIGGER "PlatformChainHead_no_truncate" BEFORE TRUNCATE ON "PlatformChainHead"
    FOR EACH STATEMENT EXECUTE FUNCTION familista_audit_refuse();
END IF; END $$;

-- An entry is written unchained, as every PlatformAuditLog row is today, and is
-- chained afterwards by one UPDATE that sets the four columns: in the writer's
-- own transaction (approvals, runs) or after the commit (the emergency stop,
-- which must never wait on the chain; ARCHITECTURE §4.6). Entries outside the
-- chain behave exactly as before.
CREATE OR REPLACE FUNCTION public.familista_platform_audit_chain_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  head_next bigint;
  head_hash text;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW."chainPosition" IS NOT NULL OR NEW."previousHash" IS NOT NULL OR NEW."currentHash" IS NOT NULL OR NEW."subjectDigest" IS NOT NULL THEN
      RAISE EXCEPTION 'PlatformAuditLog_chain_guard: an entry is written unchained and chained afterwards' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;

  IF TG_OP = 'DELETE' THEN
    IF OLD."chainPosition" IS NOT NULL THEN
      RAISE EXCEPTION 'PlatformAuditLog_chain_guard: a chained entry is never deleted' USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN OLD;
  END IF;

  -- The entry's content, which neither chaining nor anything after it may change.
  IF ROW(NEW."id", NEW."userId", NEW."creatorId", NEW."action", NEW."category", NEW."resourceType", NEW."resourceId",
         NEW."metadata", NEW."ipAddress", NEW."userAgent", NEW."result", NEW."message", NEW."createdAt")
     IS DISTINCT FROM
     ROW(OLD."id", OLD."userId", OLD."creatorId", OLD."action", OLD."category", OLD."resourceType", OLD."resourceId",
         OLD."metadata", OLD."ipAddress", OLD."userAgent", OLD."result", OLD."message", OLD."createdAt")
     AND (OLD."chainPosition" IS NOT NULL OR NEW."chainPosition" IS NOT NULL) THEN
    RAISE EXCEPTION 'PlatformAuditLog_chain_guard: a chained entry is never edited' USING ERRCODE = 'insufficient_privilege';
  END IF;

  IF OLD."chainPosition" IS NOT NULL THEN
    -- Already chained: only a referential SET NULL of the club or the admin.
    IF ROW(NEW."chainPosition", NEW."previousHash", NEW."currentHash", NEW."subjectDigest")
         IS DISTINCT FROM ROW(OLD."chainPosition", OLD."previousHash", OLD."currentHash", OLD."subjectDigest")
       OR (NEW."clubId" IS DISTINCT FROM OLD."clubId" AND NEW."clubId" IS NOT NULL)
       OR (NEW."adminId" IS DISTINCT FROM OLD."adminId" AND NEW."adminId" IS NOT NULL) THEN
      RAISE EXCEPTION 'PlatformAuditLog_chain_guard: a chained entry is never edited' USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW."chainPosition" IS NULL THEN
    RETURN NEW;  -- an entry outside the chain: unchanged behaviour (the CHECK keeps the four columns together)
  END IF;

  -- Chaining it now.
  IF ROW(NEW."clubId", NEW."adminId") IS DISTINCT FROM ROW(OLD."clubId", OLD."adminId") THEN
    RAISE EXCEPTION 'PlatformAuditLog_chain_guard: chaining changes nothing but the chain columns' USING ERRCODE = 'check_violation';
  END IF;
  INSERT INTO "PlatformChainHead" ("id", "nextPosition", "lastHash")
    VALUES ('platform', 1, encode(sha256(convert_to('familista.platform-audit/v1', 'UTF8')), 'hex'))
    ON CONFLICT ("id") DO NOTHING;
  SELECT h."nextPosition", h."lastHash" INTO head_next, head_hash
    FROM "PlatformChainHead" h WHERE h."id" = 'platform' FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'PlatformAuditLog_chain_guard: the chain head is not reachable in this context' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW."chainPosition" <> head_next THEN
    RAISE EXCEPTION 'PlatformAuditLog_chain_guard: chainPosition must be % (the head''s next), got %', head_next, NEW."chainPosition" USING ERRCODE = 'check_violation';
  END IF;
  IF NEW."previousHash" IS DISTINCT FROM head_hash THEN
    RAISE EXCEPTION 'PlatformAuditLog_chain_guard: previousHash must be the head''s lastHash' USING ERRCODE = 'check_violation';
  END IF;
  UPDATE "PlatformChainHead" SET "nextPosition" = head_next + 1, "lastHash" = NEW."currentHash", "updatedAt" = now()
    WHERE "id" = 'platform';
  RETURN NEW;
END
$$;

DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = '"PlatformAuditLog"'::regclass AND tgname = 'PlatformAuditLog_chain_guard') THEN
  CREATE TRIGGER "PlatformAuditLog_chain_guard" BEFORE INSERT OR UPDATE OR DELETE ON "PlatformAuditLog"
    FOR EACH ROW EXECUTE FUNCTION public.familista_platform_audit_chain_guard();
END IF; END $$;

-- ── Row-level security, forced from creation ────────────────────────────────
-- The pilot's helper, unchanged: familista_rls_club_ok(NULL) is the system path
-- only, and a club reaches its own rows only. The Stage 3 rollback file
-- (scripts/rls/rls-enforcement-off.sql) covers these tables as it covers the rest.
ALTER TABLE "PlatformApprovalRequest" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "PlatformApprovalRequest" FORCE ROW LEVEL SECURITY;
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_policy WHERE polrelid = '"PlatformApprovalRequest"'::regclass AND polname = 'PlatformApprovalRequest_system') THEN
  CREATE POLICY "PlatformApprovalRequest_system" ON "PlatformApprovalRequest" FOR ALL
    USING (public.familista_rls_club_ok(NULL)) WITH CHECK (public.familista_rls_club_ok(NULL));
END IF; END $$;

ALTER TABLE "PlatformChainHead" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "PlatformChainHead" FORCE ROW LEVEL SECURITY;
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_policy WHERE polrelid = '"PlatformChainHead"'::regclass AND polname = 'PlatformChainHead_system') THEN
  CREATE POLICY "PlatformChainHead_system" ON "PlatformChainHead" FOR ALL
    USING (public.familista_rls_club_ok(NULL)) WITH CHECK (public.familista_rls_club_ok(NULL));
END IF; END $$;

ALTER TABLE "LoopRun" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "LoopRun" FORCE ROW LEVEL SECURITY;
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_policy WHERE polrelid = '"LoopRun"'::regclass AND polname = 'LoopRun_club_isolation') THEN
  CREATE POLICY "LoopRun_club_isolation" ON "LoopRun" FOR ALL
    USING (public.familista_rls_club_ok("clubId")) WITH CHECK (public.familista_rls_club_ok("clubId"));
END IF; END $$;

-- SELECT and INSERT only: with no UPDATE or DELETE policy, the append-only rule holds twice over.
ALTER TABLE "LoopRunEvent" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "LoopRunEvent" FORCE ROW LEVEL SECURITY;
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_policy WHERE polrelid = '"LoopRunEvent"'::regclass AND polname = 'LoopRunEvent_club_read') THEN
  CREATE POLICY "LoopRunEvent_club_read" ON "LoopRunEvent" FOR SELECT
    USING (public.familista_rls_club_ok("clubId"));
END IF; END $$;
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_policy WHERE polrelid = '"LoopRunEvent"'::regclass AND polname = 'LoopRunEvent_club_insert') THEN
  CREATE POLICY "LoopRunEvent_club_insert" ON "LoopRunEvent" FOR INSERT
    WITH CHECK (public.familista_rls_club_ok("clubId"));
END IF; END $$;
