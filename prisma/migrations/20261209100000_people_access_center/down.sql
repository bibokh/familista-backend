-- Rollback of 20261209100000_people_access_center.
--
-- Prisma has no down migrations. To roll back on a live database, run, as the
-- schema owner, after deploying a build that predates the migration:
--   npx prisma db execute --schema prisma/schema.prisma --file prisma/migrations/20261209100000_people_access_center/down.sql
-- then remove the ledger row so a later deploy applies it again:
--   DELETE FROM _prisma_migrations WHERE migration_name = '20261209100000_people_access_center';
--
-- What it loses: the session origin recorded since the migration (the sessions
-- themselves stay valid) and the policy history (every policy returns to the
-- default in code, which is what the earlier build enforces anyway).

DROP TABLE IF EXISTS "AccessPolicyVersion";
ALTER TABLE "RefreshToken" DROP COLUMN IF EXISTS "userAgent";
ALTER TABLE "RefreshToken" DROP COLUMN IF EXISTS "ipAddress";
