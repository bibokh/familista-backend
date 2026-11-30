-- Club Design Studio: in every Club Workspace
-- ─────────────────────────────────────────────────────────────────────────────
-- The Platform Owner's decision (30 November 2026): every club has its own,
-- isolated Design Studio, existing clubs and new ones alike, with no club named
-- anywhere. The code treats a missing "club_design_studio" flag as on; this sets
-- the same default on a flag row that already exists (seeded off before).
--
-- A club the Owner switched off in Club releases (OrganizationLimits.featuresDisabled)
-- stays off. Manufacturing is unchanged: closed until the Owner releases it.
UPDATE "FeatureFlag"
   SET "defaultEnabled" = true, "updatedAt" = CURRENT_TIMESTAMP
 WHERE "key" = 'club_design_studio' AND NOT "defaultEnabled";
