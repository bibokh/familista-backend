-- Events Center: the platform's event design, managed by the Platform Owner in Design System Control.
--
-- One row (id = 1): for each kind of event, the banner artwork and accent its events wear when their organiser
-- chose neither, and the card layout a club's Events page opens on. Reading it is open to the application (every
-- club's page draws with it; it holds no club or personal data, so it is not under row-level security, like
-- DesignProductSetting); writing it is the Platform Owner's alone, checked and audited by the service.
--
-- An event's own accent becomes optional: NULL now means "follow the platform's design", so one change by the Owner
-- restyles every event that did not choose its own look. Additive and reversible: nothing is dropped, and every
-- existing value is kept as it was.

CREATE TABLE "FamEventDesign" (
    "id" INTEGER NOT NULL DEFAULT 1,
    "defaultLayout" VARCHAR(8) NOT NULL DEFAULT 'list',
    "styles" JSONB NOT NULL DEFAULT '{}',
    "version" INTEGER NOT NULL DEFAULT 1,
    "updatedById" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FamEventDesign_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "FamEventDesign_singleton_check" CHECK ("id" = 1),
    CONSTRAINT "FamEventDesign_layout_check" CHECK ("defaultLayout" IN ('list', 'grid')),
    CONSTRAINT "FamEventDesign_styles_check" CHECK (jsonb_typeof("styles") = 'object'),
    CONSTRAINT "FamEventDesign_version_check" CHECK ("version" >= 1)
);

ALTER TABLE "FamEvent" ALTER COLUMN "accent" DROP NOT NULL;
ALTER TABLE "FamEvent" ALTER COLUMN "accent" DROP DEFAULT;
