-- Events Center — tournaments, challenges, talent days, camps, offers, rewards,
-- administrative and social events, in every club's workspace.
--
-- Additive only: eight new enum types, five new values on "UserNotificationKind"
-- (added, never used in this file, so the transaction rule for new enum values
-- does not bite), four new tables and their indexes and keys. Nothing that
-- exists is altered, renamed or dropped.
--
-- Invariants the database keeps whatever the application does:
--   · a platform event has no owning club and a club event has one;
--   · a platform event is never club-internal;
--   · an event ends after it starts, and registration closes after it opens;
--   · capacity, the per-club limit and the age bands are sane, and the
--     counters kept under the registration lock never go below zero.
--
-- Row-level security (the pilot's switch and function, unchanged):
--   · "FamEventRegistration", "FamEventResult", "FamEventAward" belong to the
--     participant's club and are isolated by it both ways, like every
--     club-private table (familista_rls_club_ok("clubId")).
--   · "FamEvent" is read by its organising club, and by every other club only
--     once it is published, not a draft, and either the platform's or a club
--     event the Owner approved for publication. Which of those clubs it is
--     targeted at is the application's decision (src/events-center/visibility.ts);
--     the database guarantees that a draft, a scheduled publication and another
--     club's internal event never leave their club. It is written only by its
--     organising club, and a platform event (no club) only on a named system path.
--
-- Idempotent on purpose. Production's schema was pushed from the Prisma models
-- and its migrations recorded without running (20261130120000 replays them), so
-- a deploy can meet these types, tables and indexes already in place, without
-- the checks, the keys or the row-level security a push does not create. Every
-- statement is therefore guarded: it creates what is missing and leaves what is
-- there, and on a fresh database it builds exactly what it did before.

-- CreateEnum
DO $$ BEGIN
  CREATE TYPE "FamEventScope" AS ENUM ('PLATFORM', 'CLUB');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- CreateEnum
DO $$ BEGIN
  CREATE TYPE "FamEventCategory" AS ENUM ('TOURNAMENT', 'TRAINING_CHALLENGE', 'TALENT_DISCOVERY', 'AI_TACTICAL_CHALLENGE', 'FRIENDLY_MATCH', 'TRAINING_CAMP', 'COMMERCIAL_OFFER', 'REWARDS_CERTIFICATES', 'ADMINISTRATIVE_SOCIAL', 'CUSTOM');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- CreateEnum
DO $$ BEGIN
  CREATE TYPE "FamEventStatus" AS ENUM ('DRAFT', 'SCHEDULED', 'REGISTRATION_OPEN', 'ACTIVE', 'COMPLETED', 'CANCELLED', 'ARCHIVED');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- CreateEnum
DO $$ BEGIN
  CREATE TYPE "FamEventParticipation" AS ENUM ('INDIVIDUAL', 'TEAM', 'CLUB');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- CreateEnum
DO $$ BEGIN
  CREATE TYPE "FamEventVisibility" AS ENUM ('CLUB_INTERNAL', 'TARGETED', 'PUBLIC');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- CreateEnum
DO $$ BEGIN
  CREATE TYPE "FamEventPublication" AS ENUM ('NONE', 'PENDING', 'APPROVED', 'REJECTED');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- CreateEnum
DO $$ BEGIN
  CREATE TYPE "FamEventRegistrationStatus" AS ENUM ('REGISTERED', 'WAITLISTED', 'WITHDRAWN', 'REJECTED');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- CreateEnum
DO $$ BEGIN
  CREATE TYPE "FamEventAwardKind" AS ENUM ('CERTIFICATE', 'REWARD');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;


ALTER TYPE "UserNotificationKind" ADD VALUE IF NOT EXISTS 'EVENT_PUBLISHED';
ALTER TYPE "UserNotificationKind" ADD VALUE IF NOT EXISTS 'EVENT_REGISTRATION';
ALTER TYPE "UserNotificationKind" ADD VALUE IF NOT EXISTS 'EVENT_REMINDER';
ALTER TYPE "UserNotificationKind" ADD VALUE IF NOT EXISTS 'EVENT_UPDATED';
ALTER TYPE "UserNotificationKind" ADD VALUE IF NOT EXISTS 'EVENT_RESULT';

-- CreateTable
CREATE TABLE IF NOT EXISTS "FamEvent" (
    "id" TEXT NOT NULL,
    "scope" "FamEventScope" NOT NULL,
    "ownerClubId" TEXT,
    "category" "FamEventCategory" NOT NULL,
    "status" "FamEventStatus" NOT NULL DEFAULT 'DRAFT',
    "participation" "FamEventParticipation" NOT NULL DEFAULT 'TEAM',
    "visibility" "FamEventVisibility" NOT NULL DEFAULT 'CLUB_INTERNAL',
    "publication" "FamEventPublication" NOT NULL DEFAULT 'NONE',
    "publicationNote" VARCHAR(500),
    "title" VARCHAR(140) NOT NULL,
    "subtitle" VARCHAR(200),
    "description" TEXT,
    "location" VARCHAR(160),
    "online" BOOLEAN NOT NULL DEFAULT false,
    "timezone" VARCHAR(64),
    "startsAt" TIMESTAMP(3) NOT NULL,
    "endsAt" TIMESTAMP(3) NOT NULL,
    "registrationOpensAt" TIMESTAMP(3),
    "registrationClosesAt" TIMESTAMP(3),
    "publishedAt" TIMESTAMP(3),
    "announcedAt" TIMESTAMP(3),
    "capacity" INTEGER,
    "maxPerClub" INTEGER,
    "waitlist" BOOLEAN NOT NULL DEFAULT true,
    "registeredCount" INTEGER NOT NULL DEFAULT 0,
    "waitlistCount" INTEGER NOT NULL DEFAULT 0,
    "ageMin" INTEGER,
    "ageMax" INTEGER,
    "targetClubIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "targetCountries" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "targetTeamIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "rewards" JSONB,
    "accent" VARCHAR(16) NOT NULL DEFAULT 'amber',
    "artwork" VARCHAR(32),
    "reminderHours" INTEGER DEFAULT 24,
    "notifyOnPublish" BOOLEAN NOT NULL DEFAULT true,
    "reminderSentAt" TIMESTAMP(3),
    "competitionId" TEXT,
    "createdById" TEXT,
    "updatedById" TEXT,
    "cancelledAt" TIMESTAMP(3),
    "cancelReason" VARCHAR(500),
    "completedAt" TIMESTAMP(3),
    "archivedAt" TIMESTAMP(3),
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "FamEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "FamEventRegistration" (
    "id" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "clubId" TEXT NOT NULL,
    "participantType" "FamEventParticipation" NOT NULL,
    "participantKey" VARCHAR(80) NOT NULL,
    "teamId" TEXT,
    "playerId" TEXT,
    "status" "FamEventRegistrationStatus" NOT NULL DEFAULT 'REGISTERED',
    "waitlistedAt" TIMESTAMP(3),
    "note" VARCHAR(500),
    "registeredById" TEXT,
    "withdrawnById" TEXT,
    "withdrawnAt" TIMESTAMP(3),
    "withdrawReason" VARCHAR(500),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "FamEventRegistration_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "FamEventResult" (
    "id" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "registrationId" TEXT NOT NULL,
    "clubId" TEXT NOT NULL,
    "rank" INTEGER,
    "score" DOUBLE PRECISION,
    "scoreUnit" VARCHAR(16),
    "note" VARCHAR(300),
    "recordedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "FamEventResult_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "FamEventAward" (
    "id" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "registrationId" TEXT NOT NULL,
    "clubId" TEXT NOT NULL,
    "kind" "FamEventAwardKind" NOT NULL,
    "title" VARCHAR(120) NOT NULL,
    "detail" VARCHAR(300),
    "serial" VARCHAR(32) NOT NULL,
    "issuedById" TEXT,
    "issuedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revokedAt" TIMESTAMP(3),

    CONSTRAINT "FamEventAward_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "FamEvent_status_startsAt_idx" ON "FamEvent"("status", "startsAt");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "FamEvent_ownerClubId_status_startsAt_idx" ON "FamEvent"("ownerClubId", "status", "startsAt");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "FamEvent_scope_status_startsAt_idx" ON "FamEvent"("scope", "status", "startsAt");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "FamEvent_category_startsAt_idx" ON "FamEvent"("category", "startsAt");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "FamEvent_publication_idx" ON "FamEvent"("publication");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "FamEvent_publishedAt_idx" ON "FamEvent"("publishedAt");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "FamEvent_targetClubIds_idx" ON "FamEvent" USING GIN ("targetClubIds");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "FamEventRegistration_eventId_status_createdAt_idx" ON "FamEventRegistration"("eventId", "status", "createdAt");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "FamEventRegistration_clubId_status_idx" ON "FamEventRegistration"("clubId", "status");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "FamEventRegistration_teamId_idx" ON "FamEventRegistration"("teamId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "FamEventRegistration_playerId_idx" ON "FamEventRegistration"("playerId");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "FamEventRegistration_eventId_participantKey_key" ON "FamEventRegistration"("eventId", "participantKey");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "FamEventResult_registrationId_key" ON "FamEventResult"("registrationId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "FamEventResult_eventId_rank_idx" ON "FamEventResult"("eventId", "rank");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "FamEventResult_clubId_idx" ON "FamEventResult"("clubId");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "FamEventAward_serial_key" ON "FamEventAward"("serial");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "FamEventAward_eventId_idx" ON "FamEventAward"("eventId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "FamEventAward_clubId_idx" ON "FamEventAward"("clubId");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "FamEventAward_registrationId_kind_title_key" ON "FamEventAward"("registrationId", "kind", "title");

-- AddForeignKey
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = '"FamEvent"'::regclass AND conname = 'FamEvent_ownerClubId_fkey') THEN
  ALTER TABLE "FamEvent" ADD CONSTRAINT "FamEvent_ownerClubId_fkey" FOREIGN KEY ("ownerClubId") REFERENCES "Club"("id") ON DELETE CASCADE ON UPDATE CASCADE;
END IF; END $$;

-- AddForeignKey
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = '"FamEventRegistration"'::regclass AND conname = 'FamEventRegistration_eventId_fkey') THEN
  ALTER TABLE "FamEventRegistration" ADD CONSTRAINT "FamEventRegistration_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "FamEvent"("id") ON DELETE CASCADE ON UPDATE CASCADE;
END IF; END $$;

-- AddForeignKey
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = '"FamEventRegistration"'::regclass AND conname = 'FamEventRegistration_clubId_fkey') THEN
  ALTER TABLE "FamEventRegistration" ADD CONSTRAINT "FamEventRegistration_clubId_fkey" FOREIGN KEY ("clubId") REFERENCES "Club"("id") ON DELETE CASCADE ON UPDATE CASCADE;
END IF; END $$;

-- AddForeignKey
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = '"FamEventRegistration"'::regclass AND conname = 'FamEventRegistration_teamId_fkey') THEN
  ALTER TABLE "FamEventRegistration" ADD CONSTRAINT "FamEventRegistration_teamId_fkey" FOREIGN KEY ("teamId") REFERENCES "Team"("id") ON DELETE SET NULL ON UPDATE CASCADE;
END IF; END $$;

-- AddForeignKey
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = '"FamEventRegistration"'::regclass AND conname = 'FamEventRegistration_playerId_fkey') THEN
  ALTER TABLE "FamEventRegistration" ADD CONSTRAINT "FamEventRegistration_playerId_fkey" FOREIGN KEY ("playerId") REFERENCES "Player"("id") ON DELETE SET NULL ON UPDATE CASCADE;
END IF; END $$;

-- AddForeignKey
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = '"FamEventResult"'::regclass AND conname = 'FamEventResult_eventId_fkey') THEN
  ALTER TABLE "FamEventResult" ADD CONSTRAINT "FamEventResult_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "FamEvent"("id") ON DELETE CASCADE ON UPDATE CASCADE;
END IF; END $$;

-- AddForeignKey
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = '"FamEventResult"'::regclass AND conname = 'FamEventResult_registrationId_fkey') THEN
  ALTER TABLE "FamEventResult" ADD CONSTRAINT "FamEventResult_registrationId_fkey" FOREIGN KEY ("registrationId") REFERENCES "FamEventRegistration"("id") ON DELETE CASCADE ON UPDATE CASCADE;
END IF; END $$;

-- AddForeignKey
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = '"FamEventAward"'::regclass AND conname = 'FamEventAward_eventId_fkey') THEN
  ALTER TABLE "FamEventAward" ADD CONSTRAINT "FamEventAward_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "FamEvent"("id") ON DELETE CASCADE ON UPDATE CASCADE;
END IF; END $$;

-- AddForeignKey
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = '"FamEventAward"'::regclass AND conname = 'FamEventAward_registrationId_fkey') THEN
  ALTER TABLE "FamEventAward" ADD CONSTRAINT "FamEventAward_registrationId_fkey" FOREIGN KEY ("registrationId") REFERENCES "FamEventRegistration"("id") ON DELETE CASCADE ON UPDATE CASCADE;
END IF; END $$;

-- ── Invariants ───────────────────────────────────────────────────────────────
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = '"FamEvent"'::regclass AND conname = 'FamEvent_scope_owner_check') THEN
  ALTER TABLE "FamEvent" ADD CONSTRAINT "FamEvent_scope_owner_check"
    CHECK (("scope" = 'PLATFORM' AND "ownerClubId" IS NULL) OR ("scope" = 'CLUB' AND "ownerClubId" IS NOT NULL));
END IF; END $$;
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = '"FamEvent"'::regclass AND conname = 'FamEvent_platform_not_internal_check') THEN
  ALTER TABLE "FamEvent" ADD CONSTRAINT "FamEvent_platform_not_internal_check"
    CHECK ("scope" = 'CLUB' OR "visibility" <> 'CLUB_INTERNAL');
END IF; END $$;
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = '"FamEvent"'::regclass AND conname = 'FamEvent_window_check') THEN
  ALTER TABLE "FamEvent" ADD CONSTRAINT "FamEvent_window_check" CHECK ("endsAt" > "startsAt");
END IF; END $$;
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = '"FamEvent"'::regclass AND conname = 'FamEvent_registration_window_check') THEN
  ALTER TABLE "FamEvent" ADD CONSTRAINT "FamEvent_registration_window_check"
    CHECK ("registrationOpensAt" IS NULL OR "registrationClosesAt" IS NULL OR "registrationClosesAt" > "registrationOpensAt");
END IF; END $$;
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = '"FamEvent"'::regclass AND conname = 'FamEvent_limits_check') THEN
  ALTER TABLE "FamEvent" ADD CONSTRAINT "FamEvent_limits_check"
    CHECK (("capacity" IS NULL OR "capacity" > 0) AND ("maxPerClub" IS NULL OR "maxPerClub" > 0)
       AND "registeredCount" >= 0 AND "waitlistCount" >= 0
       AND ("capacity" IS NULL OR "registeredCount" <= "capacity"));
END IF; END $$;
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = '"FamEvent"'::regclass AND conname = 'FamEvent_age_check') THEN
  ALTER TABLE "FamEvent" ADD CONSTRAINT "FamEvent_age_check"
    CHECK (("ageMin" IS NULL OR "ageMin" BETWEEN 5 AND 99) AND ("ageMax" IS NULL OR "ageMax" BETWEEN 5 AND 99)
       AND ("ageMin" IS NULL OR "ageMax" IS NULL OR "ageMin" <= "ageMax"));
END IF; END $$;
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = '"FamEventRegistration"'::regclass AND conname = 'FamEventRegistration_participant_check') THEN
  ALTER TABLE "FamEventRegistration" ADD CONSTRAINT "FamEventRegistration_participant_check"
    CHECK (("participantType" = 'INDIVIDUAL' AND "playerId" IS NOT NULL)
        OR ("participantType" = 'TEAM' AND "teamId" IS NOT NULL)
        OR ("participantType" = 'CLUB')
        OR "status" = 'WITHDRAWN');
END IF; END $$;

-- ── Row-level security ───────────────────────────────────────────────────────
ALTER TABLE "FamEvent" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "FamEvent" FORCE ROW LEVEL SECURITY;
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_policy WHERE polrelid = '"FamEvent"'::regclass AND polname = 'FamEvent_club_read') THEN
  CREATE POLICY "FamEvent_club_read" ON "FamEvent" FOR SELECT
    USING (public.familista_rls_club_ok("ownerClubId")
        OR (current_setting('familista.rls_mode', true) = 'club'
            AND "status" <> 'DRAFT'
            AND "publishedAt" IS NOT NULL AND "publishedAt" <= now()
            AND ("ownerClubId" IS NULL OR ("visibility" <> 'CLUB_INTERNAL' AND "publication" = 'APPROVED'))));
END IF; END $$;
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_policy WHERE polrelid = '"FamEvent"'::regclass AND polname = 'FamEvent_club_insert') THEN
  CREATE POLICY "FamEvent_club_insert" ON "FamEvent" FOR INSERT
    WITH CHECK (public.familista_rls_club_ok("ownerClubId"));
END IF; END $$;
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_policy WHERE polrelid = '"FamEvent"'::regclass AND polname = 'FamEvent_club_update') THEN
  CREATE POLICY "FamEvent_club_update" ON "FamEvent" FOR UPDATE
    USING (public.familista_rls_club_ok("ownerClubId"))
    WITH CHECK (public.familista_rls_club_ok("ownerClubId"));
END IF; END $$;
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_policy WHERE polrelid = '"FamEvent"'::regclass AND polname = 'FamEvent_club_delete') THEN
  CREATE POLICY "FamEvent_club_delete" ON "FamEvent" FOR DELETE
    USING (public.familista_rls_club_ok("ownerClubId"));
END IF; END $$;

ALTER TABLE "FamEventRegistration" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "FamEventRegistration" FORCE ROW LEVEL SECURITY;
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_policy WHERE polrelid = '"FamEventRegistration"'::regclass AND polname = 'FamEventRegistration_club_isolation') THEN
  CREATE POLICY "FamEventRegistration_club_isolation" ON "FamEventRegistration" FOR ALL
    USING (public.familista_rls_club_ok("clubId"))
    WITH CHECK (public.familista_rls_club_ok("clubId"));
END IF; END $$;

ALTER TABLE "FamEventResult" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "FamEventResult" FORCE ROW LEVEL SECURITY;
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_policy WHERE polrelid = '"FamEventResult"'::regclass AND polname = 'FamEventResult_club_isolation') THEN
  CREATE POLICY "FamEventResult_club_isolation" ON "FamEventResult" FOR ALL
    USING (public.familista_rls_club_ok("clubId"))
    WITH CHECK (public.familista_rls_club_ok("clubId"));
END IF; END $$;

ALTER TABLE "FamEventAward" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "FamEventAward" FORCE ROW LEVEL SECURITY;
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_policy WHERE polrelid = '"FamEventAward"'::regclass AND polname = 'FamEventAward_club_isolation') THEN
  CREATE POLICY "FamEventAward_club_isolation" ON "FamEventAward" FOR ALL
    USING (public.familista_rls_club_ok("clubId"))
    WITH CHECK (public.familista_rls_club_ok("clubId"));
END IF; END $$;
