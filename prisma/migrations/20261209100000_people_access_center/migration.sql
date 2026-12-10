-- People & Access Control Center.
--
-- Additive only. Two nullable columns on "RefreshToken" (no default, so adding
-- them rewrites no row and takes no long lock) and one new table. Nothing that
-- exists is altered, renamed or dropped; a build that predates this migration
-- reads and writes the same rows as before.

ALTER TABLE "RefreshToken" ADD COLUMN IF NOT EXISTS "ipAddress" TEXT;
ALTER TABLE "RefreshToken" ADD COLUMN IF NOT EXISTS "userAgent" VARCHAR(512);

CREATE TABLE IF NOT EXISTS "AccessPolicyVersion" (
    "id" TEXT NOT NULL,
    "key" VARCHAR(64) NOT NULL,
    "version" INTEGER NOT NULL,
    "value" JSONB NOT NULL,
    "reason" TEXT NOT NULL,
    "changedBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "AccessPolicyVersion_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "AccessPolicyVersion_key_version_key" ON "AccessPolicyVersion"("key", "version");
CREATE INDEX IF NOT EXISTS "AccessPolicyVersion_key_createdAt_idx" ON "AccessPolicyVersion"("key", "createdAt");
