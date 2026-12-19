-- FLEAO L2 — the schema rollback of 20261219100000_fleao_l2_loops
-- ─────────────────────────────────────────────────────────────────────────────
-- Not a migration by itself, and nothing runs it. The rollback order is the one
-- docs/fleao/L2-MIGRATION.md §5 sets:
--
--   1. revert the code (the tables are inert without it; no schema change);
--   2. export the run, approval and chain history first, on the system path
--      (pg_dump --enable-row-security, the existing backup runner): this file
--      destroys it;
--   3. only then, under its own D2 approval, copy this file to
--      prisma/migrations/<timestamp>_fleao_l2_rollback/migration.sql, open a PR,
--      and deploy it through CI like any other migration.
--
-- It drops what the migration added and nothing else: the shared refusal
-- function familista_audit_refuse() belongs to 20261003100000 and stays.
-- tests/fleao-l2-db.integration.test.ts runs this exact file, then re-applies the
-- migration on top of it.

DROP TRIGGER IF EXISTS "PlatformAuditLog_chain_guard" ON "PlatformAuditLog";

DROP TABLE IF EXISTS "LoopRunEvent";
DROP TABLE IF EXISTS "PlatformApprovalRequest";
DROP TABLE IF EXISTS "LoopRun";
DROP TABLE IF EXISTS "PlatformChainHead";

ALTER TABLE "PlatformAuditLog" DROP CONSTRAINT IF EXISTS "PlatformAuditLog_chain_check";
DROP INDEX IF EXISTS "PlatformAuditLog_chainPosition_key";
ALTER TABLE "PlatformAuditLog" DROP COLUMN IF EXISTS "chainPosition";
ALTER TABLE "PlatformAuditLog" DROP COLUMN IF EXISTS "previousHash";
ALTER TABLE "PlatformAuditLog" DROP COLUMN IF EXISTS "currentHash";
ALTER TABLE "PlatformAuditLog" DROP COLUMN IF EXISTS "subjectDigest";

DROP FUNCTION IF EXISTS public.familista_platform_audit_chain_guard();
DROP FUNCTION IF EXISTS public.familista_platform_chain_head_guard();
DROP FUNCTION IF EXISTS public.familista_loop_run_event_append();
DROP FUNCTION IF EXISTS public.familista_loop_run_guard();
DROP FUNCTION IF EXISTS public.familista_platform_approval_guard();
DROP FUNCTION IF EXISTS public.familista_is_platform_owner(text);
DROP FUNCTION IF EXISTS public.familista_rls_actor();

DROP TYPE IF EXISTS "LoopRunState";
DROP TYPE IF EXISTS "LoopRunScope";
DROP TYPE IF EXISTS "PlatformApprovalKind";
