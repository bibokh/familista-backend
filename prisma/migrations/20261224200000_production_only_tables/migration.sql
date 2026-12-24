-- Eight tables and twelve "VideoAsset" columns that only production holds
-- ─────────────────────────────────────────────────────────────────────────────
-- Production's schema was pushed from the Prisma models before the migrations
-- were its history. Eight tables and twelve columns of "VideoAsset" arrived that
-- way and no migration creates them, so every database built from the migrations
-- (CI, the restore drill's self-test, a new environment) lacks them, and nine
-- models fail there on the first read.
--
-- This creates them, their 25 indexes and their 7 foreign keys, each only where
-- it is absent, and nothing else. On production, where all of them exist, it
-- changes no object and no row.
--
--   · The catalogue is asked before anything is created. ADD COLUMN IF NOT EXISTS
--     and CREATE INDEX IF NOT EXISTS lock the table even when there is nothing to
--     do; a catalogue lookup does not, so production's tables are never locked.
--   · Nothing here can fail with "already exists": render-start.sh refuses to
--     start on that error from the first row-level-security migration on.
--   · It was not taken as `prisma migrate diff` writes it: that script also
--     removes 29 foreign keys, 5 indexes and 5 defaults that only SQL declares.
--   · The new tables have no row-level security of their own yet, exactly as they
--     stand in production. That is a separate change.
--
-- Rollback: none, on purpose. Production held these tables before this migration
-- and they may hold real data, so nothing may ever remove them; reverting the code
-- is enough.
-- Tests: tests/production-shape-remediation.integration.test.ts

DO $create$
DECLARE
  o record;
  missing text;
BEGIN
  -- ── the twelve columns, in one statement, only those that are absent ───────
  SELECT string_agg(format('ADD COLUMN %I %s', c.name, c.type), ', ' ORDER BY c.name) INTO missing
    FROM (VALUES
      ('cdnBaseUrl', 'TEXT'),
      ('durationSec', 'DOUBLE PRECISION'),
      ('heightPx', 'INTEGER'),
      ('hlsManifestKey', 'TEXT'),
      ('rawStorageKey', 'TEXT'),
      ('tags', 'TEXT[]'),
      ('teamId', 'TEXT'),
      ('thumbStorageKey', 'TEXT'),
      ('transcodedAt', 'TIMESTAMP(3)'),
      ('uploadedAt', 'TIMESTAMP(3)'),
      ('uploadedBy', 'TEXT'),
      ('widthPx', 'INTEGER')
    ) AS c(name, type)
   WHERE NOT EXISTS (SELECT 1 FROM pg_attribute a
                      WHERE a.attrelid = 'public."VideoAsset"'::regclass AND a.attname = c.name AND NOT a.attisdropped);
  IF missing IS NOT NULL THEN
    EXECUTE 'ALTER TABLE public."VideoAsset" ' || missing;
  END IF;

  -- ── the eight tables ───────────────────────────────────────────────────────
  IF to_regclass('public."InjuryRecord"') IS NULL THEN
    CREATE TABLE public."InjuryRecord" (
        "id" TEXT NOT NULL,
        "clubId" TEXT NOT NULL,
        "playerId" TEXT NOT NULL,
        "recordedBy" TEXT,
        "injuryDate" TIMESTAMP(3) NOT NULL,
        "bodyLocation" TEXT NOT NULL,
        "bodyLocationCode" TEXT,
        "osicsCategory" TEXT,
        "mechanism" TEXT NOT NULL DEFAULT 'UNKNOWN',
        "severity" TEXT,
        "isContactInjury" BOOLEAN NOT NULL DEFAULT false,
        "isRecurrence" BOOLEAN NOT NULL DEFAULT false,
        "matchId" TEXT,
        "trainingId" TEXT,
        "workloadAtInjury" DOUBLE PRECISION,
        "notes" TEXT,
        "returnDate" TIMESTAMP(3),
        "daysAbsent" INTEGER,
        "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "updatedAt" TIMESTAMP(3) NOT NULL,

        CONSTRAINT "InjuryRecord_pkey" PRIMARY KEY ("id")
    );
  END IF;

  IF to_regclass('public."WorkloadRecord"') IS NULL THEN
    CREATE TABLE public."WorkloadRecord" (
        "id" TEXT NOT NULL,
        "clubId" TEXT NOT NULL,
        "playerId" TEXT NOT NULL,
        "weekStart" TIMESTAMP(3) NOT NULL,
        "acuteLoad" DOUBLE PRECISION NOT NULL,
        "chronicLoad" DOUBLE PRECISION NOT NULL,
        "trainingStressBalance" DOUBLE PRECISION NOT NULL,
        "acwr" DOUBLE PRECISION NOT NULL,
        "monotony" DOUBLE PRECISION NOT NULL DEFAULT 0,
        "strain" DOUBLE PRECISION NOT NULL DEFAULT 0,
        "isHighRisk" BOOLEAN NOT NULL DEFAULT false,
        "injuryRiskScore" DOUBLE PRECISION NOT NULL DEFAULT 0,
        "riskFlags" JSONB,
        "computedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "updatedAt" TIMESTAMP(3) NOT NULL,

        CONSTRAINT "WorkloadRecord_pkey" PRIMARY KEY ("id")
    );
  END IF;

  IF to_regclass('public."GPSTrackingSession"') IS NULL THEN
    CREATE TABLE public."GPSTrackingSession" (
        "id" TEXT NOT NULL,
        "clubId" TEXT NOT NULL,
        "playerId" TEXT NOT NULL,
        "matchId" TEXT,
        "trainingSessionId" TEXT,
        "deviceSerial" TEXT,
        "startedAt" TIMESTAMP(3) NOT NULL,
        "endedAt" TIMESTAMP(3),
        "durationMin" DOUBLE PRECISION NOT NULL DEFAULT 0,
        "totalDistanceM" DOUBLE PRECISION NOT NULL,
        "highSpeedDistanceM" DOUBLE PRECISION NOT NULL DEFAULT 0,
        "veryHighSpeedDistM" DOUBLE PRECISION NOT NULL DEFAULT 0,
        "sprintDistanceM" DOUBLE PRECISION NOT NULL DEFAULT 0,
        "maxSpeedKph" DOUBLE PRECISION NOT NULL,
        "avgSpeedKph" DOUBLE PRECISION NOT NULL DEFAULT 0,
        "accelerations" INTEGER NOT NULL DEFAULT 0,
        "decelerations" INTEGER NOT NULL DEFAULT 0,
        "highAccelerations" INTEGER NOT NULL DEFAULT 0,
        "playerLoad" DOUBLE PRECISION NOT NULL DEFAULT 0,
        "zoneBreakdown" JSONB,
        "heartRateAvg" DOUBLE PRECISION,
        "heartRateMax" DOUBLE PRECISION,
        "hrZoneBreakdown" JSONB,
        "rawDataRef" TEXT,
        "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "updatedAt" TIMESTAMP(3) NOT NULL,

        CONSTRAINT "GPSTrackingSession_pkey" PRIMARY KEY ("id")
    );
  END IF;

  IF to_regclass('public."VideoClip"') IS NULL THEN
    CREATE TABLE public."VideoClip" (
        "id" TEXT NOT NULL,
        "assetId" TEXT NOT NULL,
        "clubId" TEXT NOT NULL,
        "title" TEXT,
        "description" TEXT,
        "startSec" DOUBLE PRECISION NOT NULL,
        "endSec" DOUBLE PRECISION NOT NULL,
        "durationSec" DOUBLE PRECISION,
        "eventId" TEXT,
        "teamId" TEXT,
        "playerId" TEXT,
        "matchId" TEXT,
        "shareToken" TEXT,
        "shareExpiresAt" TIMESTAMP(3),
        "sharedWithIds" TEXT[],
        "tags" TEXT[],
        "createdBy" TEXT,
        "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "updatedAt" TIMESTAMP(3) NOT NULL,

        CONSTRAINT "VideoClip_pkey" PRIMARY KEY ("id")
    );
  END IF;

  IF to_regclass('public."VideoAnnotation"') IS NULL THEN
    CREATE TABLE public."VideoAnnotation" (
        "id" TEXT NOT NULL,
        "clipId" TEXT NOT NULL,
        "clubId" TEXT NOT NULL,
        "frameTimeSec" DOUBLE PRECISION NOT NULL,
        "shape" TEXT NOT NULL DEFAULT 'TEXT',
        "x" DOUBLE PRECISION NOT NULL DEFAULT 0.5,
        "y" DOUBLE PRECISION NOT NULL DEFAULT 0.5,
        "x2" DOUBLE PRECISION,
        "y2" DOUBLE PRECISION,
        "points" JSONB,
        "color" TEXT NOT NULL DEFAULT '#FF0000',
        "text" TEXT,
        "labelText" TEXT,
        "strokeWidth" DOUBLE PRECISION NOT NULL DEFAULT 2,
        "opacity" DOUBLE PRECISION NOT NULL DEFAULT 1.0,
        "durationSec" DOUBLE PRECISION,
        "createdBy" TEXT,
        "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "updatedAt" TIMESTAMP(3) NOT NULL,

        CONSTRAINT "VideoAnnotation_pkey" PRIMARY KEY ("id")
    );
  END IF;

  IF to_regclass('public."VideoPlaylist"') IS NULL THEN
    CREATE TABLE public."VideoPlaylist" (
        "id" TEXT NOT NULL,
        "clubId" TEXT NOT NULL,
        "title" TEXT NOT NULL,
        "description" TEXT,
        "teamId" TEXT,
        "clipIds" TEXT[],
        "createdBy" TEXT,
        "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "updatedAt" TIMESTAMP(3) NOT NULL,

        CONSTRAINT "VideoPlaylist_pkey" PRIMARY KEY ("id")
    );
  END IF;

  IF to_regclass('public."VideoPlaylistItem"') IS NULL THEN
    CREATE TABLE public."VideoPlaylistItem" (
        "id" TEXT NOT NULL,
        "playlistId" TEXT NOT NULL,
        "clipId" TEXT NOT NULL,
        "position" INTEGER NOT NULL,
        "clubId" TEXT NOT NULL,
        "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "updatedAt" TIMESTAMP(3) NOT NULL,

        CONSTRAINT "VideoPlaylistItem_pkey" PRIMARY KEY ("id")
    );
  END IF;

  IF to_regclass('public."VideoTranscodeJob"') IS NULL THEN
    CREATE TABLE public."VideoTranscodeJob" (
        "id" TEXT NOT NULL,
        "assetId" TEXT NOT NULL,
        "clubId" TEXT NOT NULL,
        "status" TEXT NOT NULL DEFAULT 'QUEUED',
        "priority" INTEGER NOT NULL DEFAULT 5,
        "retryCount" INTEGER NOT NULL DEFAULT 0,
        "workerRef" TEXT,
        "errorMsg" TEXT,
        "queuedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "startedAt" TIMESTAMP(3),
        "completedAt" TIMESTAMP(3),
        "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "updatedAt" TIMESTAMP(3) NOT NULL,

        CONSTRAINT "VideoTranscodeJob_pkey" PRIMARY KEY ("id")
    );
  END IF;

  -- ── their indexes ──────────────────────────────────────────────────────────
  FOR o IN SELECT * FROM (VALUES
    ('InjuryRecord', 'InjuryRecord_clubId_idx', '', '"clubId"'),
    ('InjuryRecord', 'InjuryRecord_playerId_injuryDate_idx', '', '"playerId", "injuryDate"'),
    ('InjuryRecord', 'InjuryRecord_returnDate_idx', '', '"returnDate"'),
    ('WorkloadRecord', 'WorkloadRecord_clubId_idx', '', '"clubId"'),
    ('WorkloadRecord', 'WorkloadRecord_playerId_idx', '', '"playerId"'),
    ('WorkloadRecord', 'WorkloadRecord_isHighRisk_idx', '', '"isHighRisk"'),
    ('WorkloadRecord', 'WorkloadRecord_playerId_weekStart_key', 'UNIQUE ', '"playerId", "weekStart"'),
    ('GPSTrackingSession', 'GPSTrackingSession_clubId_idx', '', '"clubId"'),
    ('GPSTrackingSession', 'GPSTrackingSession_playerId_startedAt_idx', '', '"playerId", "startedAt"'),
    ('VideoClip', 'VideoClip_shareToken_key', 'UNIQUE ', '"shareToken"'),
    ('VideoClip', 'VideoClip_assetId_idx', '', '"assetId"'),
    ('VideoClip', 'VideoClip_clubId_idx', '', '"clubId"'),
    ('VideoClip', 'VideoClip_shareToken_idx', '', '"shareToken"'),
    ('VideoClip', 'VideoClip_matchId_idx', '', '"matchId"'),
    ('VideoClip', 'VideoClip_playerId_idx', '', '"playerId"'),
    ('VideoAnnotation', 'VideoAnnotation_clipId_frameTimeSec_idx', '', '"clipId", "frameTimeSec"'),
    ('VideoAnnotation', 'VideoAnnotation_clubId_idx', '', '"clubId"'),
    ('VideoPlaylist', 'VideoPlaylist_clubId_idx', '', '"clubId"'),
    ('VideoPlaylist', 'VideoPlaylist_teamId_idx', '', '"teamId"'),
    ('VideoPlaylistItem', 'VideoPlaylistItem_playlistId_position_idx', '', '"playlistId", "position"'),
    ('VideoPlaylistItem', 'VideoPlaylistItem_clubId_idx', '', '"clubId"'),
    ('VideoPlaylistItem', 'VideoPlaylistItem_playlistId_clipId_key', 'UNIQUE ', '"playlistId", "clipId"'),
    ('VideoTranscodeJob', 'VideoTranscodeJob_status_priority_queuedAt_idx', '', '"status", "priority", "queuedAt"'),
    ('VideoTranscodeJob', 'VideoTranscodeJob_assetId_idx', '', '"assetId"'),
    ('VideoTranscodeJob', 'VideoTranscodeJob_clubId_idx', '', '"clubId"')
  ) AS v(tbl, name, uniq, cols)
  LOOP
    IF to_regclass(format('public.%I', o.name)) IS NULL THEN
      EXECUTE format('CREATE %sINDEX %I ON public.%I (%s)', o.uniq, o.name, o.tbl, o.cols);
    END IF;
  END LOOP;

  -- ── their foreign keys: absent when no foreign key stands on that column ───
  FOR o IN SELECT * FROM (VALUES
    ('InjuryRecord', 'InjuryRecord_playerId_fkey', 'playerId', 'Player'),
    ('WorkloadRecord', 'WorkloadRecord_playerId_fkey', 'playerId', 'Player'),
    ('GPSTrackingSession', 'GPSTrackingSession_playerId_fkey', 'playerId', 'Player'),
    ('VideoClip', 'VideoClip_assetId_fkey', 'assetId', 'VideoAsset'),
    ('VideoAnnotation', 'VideoAnnotation_clipId_fkey', 'clipId', 'VideoClip'),
    ('VideoPlaylistItem', 'VideoPlaylistItem_playlistId_fkey', 'playlistId', 'VideoPlaylist'),
    ('VideoTranscodeJob', 'VideoTranscodeJob_assetId_fkey', 'assetId', 'VideoAsset')
  ) AS v(tbl, name, col, ref)
  LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_constraint k
                    WHERE k.conrelid = format('public.%I', o.tbl)::regclass AND k.contype = 'f'
                      AND k.conkey = ARRAY[(SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = k.conrelid AND a.attname = o.col)]) THEN
      EXECUTE format('ALTER TABLE public.%I ADD CONSTRAINT %I FOREIGN KEY (%I) REFERENCES public.%I ("id") ON DELETE CASCADE ON UPDATE CASCADE',
        o.tbl, o.name, o.col, o.ref);
    END IF;
  END LOOP;
END
$create$;
