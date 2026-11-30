-- Club manufacturing: off unless the Platform Owner turns it on
-- ─────────────────────────────────────────────────────────────────────────────
-- A manufacturing request starts a supplier conversation, so the part fails
-- closed. The code now treats a missing "club_design_manufacturing" flag as off
-- and its catalogue default is off; this sets the same default on a flag row that
-- already exists (seeded from the earlier catalogue, whose default was on).
--
-- Only the global default changes. A club the Owner turned manufacturing on for
-- (Club releases: OrganizationLimits.featuresEnabled) and any plan listed in
-- "enabledForPlans" keep it. Where the row does not exist, nothing happens.
UPDATE "FeatureFlag"
   SET "defaultEnabled" = false, "updatedAt" = CURRENT_TIMESTAMP
 WHERE "key" = 'club_design_manufacturing' AND "defaultEnabled";
