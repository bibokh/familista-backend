-- Design Studio: the catalogue, workspace overrides and the design agents
-- ─────────────────────────────────────────────────────────────────────────────
-- 1. Six AIAgent values for the Design Studio's agents. They run through the
--    platform's one agent runtime (workers/ai-agent.worker.ts) under the Agent
--    Registry's manifests; none holds a tool that orders, pays or messages.
-- 2. DesignMaterial and DesignProductSetting: the platform's catalogue, written
--    by the Platform Owner alone (Design System Control), each change audited.
--    Platform data, with no tenant column, so no row-level security.
-- 3. DesignWorkspaceSetting: one club's or one creator's override of a
--    product's settings, under row-level security like every other design table
--    (familista_rls_owner_ok), with exactly one owner held by SQL.
-- Nothing is seeded: an empty catalogue says it is empty.
ALTER TYPE "AIAgent" ADD VALUE 'DESIGN_INTELLIGENCE';
ALTER TYPE "AIAgent" ADD VALUE 'DESIGN_BRAND';
ALTER TYPE "AIAgent" ADD VALUE 'DESIGN_QUALITY';
ALTER TYPE "AIAgent" ADD VALUE 'DESIGN_MATERIALS';
ALTER TYPE "AIAgent" ADD VALUE 'DESIGN_PRICING';
ALTER TYPE "AIAgent" ADD VALUE 'DESIGN_ANALYTICS';

-- CreateTable
CREATE TABLE "DesignMaterial" (
    "id" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "composition" TEXT,
    "weightGsm" INTEGER,
    "forms" TEXT[],
    "printMethods" TEXT[],
    "properties" TEXT[],
    "unitCostMinor" INTEGER,
    "currency" TEXT,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "synthetic" BOOLEAN NOT NULL DEFAULT false,
    "updatedById" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DesignMaterial_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DesignProductSetting" (
    "id" TEXT NOT NULL,
    "templateKey" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "sizes" TEXT[],
    "materialKeys" TEXT[],
    "basePriceMinor" INTEGER,
    "currency" TEXT,
    "minQuantity" INTEGER,
    "updatedById" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DesignProductSetting_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DesignWorkspaceSetting" (
    "id" TEXT NOT NULL,
    "clubId" TEXT,
    "creatorId" TEXT,
    "templateKey" TEXT NOT NULL,
    "enabled" BOOLEAN,
    "materialKeys" TEXT[],
    "basePriceMinor" INTEGER,
    "updatedById" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DesignWorkspaceSetting_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "DesignMaterial_key_key" ON "DesignMaterial"("key");

-- CreateIndex
CREATE UNIQUE INDEX "DesignProductSetting_templateKey_key" ON "DesignProductSetting"("templateKey");

-- CreateIndex
CREATE UNIQUE INDEX "DesignWorkspaceSetting_clubId_templateKey_key" ON "DesignWorkspaceSetting"("clubId", "templateKey");

-- CreateIndex
CREATE UNIQUE INDEX "DesignWorkspaceSetting_creatorId_templateKey_key" ON "DesignWorkspaceSetting"("creatorId", "templateKey");

-- AddForeignKey
ALTER TABLE "DesignWorkspaceSetting" ADD CONSTRAINT "DesignWorkspaceSetting_clubId_fkey" FOREIGN KEY ("clubId") REFERENCES "Club"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- AddForeignKey
ALTER TABLE "DesignWorkspaceSetting" ADD CONSTRAINT "DesignWorkspaceSetting_creatorId_fkey" FOREIGN KEY ("creatorId") REFERENCES "CreatorAccount"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Exactly one owner; a key the catalogue can name; prices and counts that are not negative.
ALTER TABLE "DesignWorkspaceSetting" ADD CONSTRAINT "DesignWorkspaceSetting_one_owner" CHECK (("clubId" IS NULL) <> ("creatorId" IS NULL));
ALTER TABLE "DesignWorkspaceSetting" ADD CONSTRAINT "DesignWorkspaceSetting_price_ok" CHECK ("basePriceMinor" IS NULL OR "basePriceMinor" >= 0);
ALTER TABLE "DesignProductSetting" ADD CONSTRAINT "DesignProductSetting_values_ok" CHECK (("basePriceMinor" IS NULL OR "basePriceMinor" >= 0) AND ("minQuantity" IS NULL OR "minQuantity" >= 1));
ALTER TABLE "DesignMaterial" ADD CONSTRAINT "DesignMaterial_values_ok" CHECK ("key" ~ '^[a-z0-9][a-z0-9-]{1,47}$' AND "category" IN ('FABRIC', 'TRIM', 'PRINT') AND ("unitCostMinor" IS NULL OR "unitCostMinor" >= 0) AND ("weightGsm" IS NULL OR "weightGsm" BETWEEN 1 AND 2000));

-- Row-level security: a club or a creator reaches its own overrides only; the Owner's system path reaches every row.
ALTER TABLE "DesignWorkspaceSetting" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "DesignWorkspaceSetting" FORCE ROW LEVEL SECURITY;
CREATE POLICY "DesignWorkspaceSetting_tenant_isolation" ON "DesignWorkspaceSetting" FOR ALL
  USING (public.familista_rls_owner_ok("clubId", "creatorId")) WITH CHECK (public.familista_rls_owner_ok("clubId", "creatorId"));
