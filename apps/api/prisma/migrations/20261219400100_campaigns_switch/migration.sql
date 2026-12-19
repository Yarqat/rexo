-- Marketing (campaigns) on or off for the whole server: one row in
-- "settings" under the key 'campaigns' (see apps/api/src/campaigns-switch).
-- No new table and no change to any existing row.
--
-- A server that was already in use before this switch existed keeps
-- marketing on: it has an owner (bootstrap), administrators, or campaign
-- data. A brand-new database has none of these when migrations run (they
-- run before first-time setup), so nothing is written here and the API
-- seeds the value from the installer's answer (REXO_CAMPAIGNS) the first
-- time it reads it. Later runs never change a row that exists.

INSERT INTO "settings" ("key", "value")
SELECT 'campaigns', '{"enabled": true, "source": "existing-server"}'::jsonb
WHERE EXISTS (SELECT 1 FROM "bootstrap")
   OR EXISTS (SELECT 1 FROM "admins")
   OR EXISTS (SELECT 1 FROM "campaign_lists")
   OR EXISTS (SELECT 1 FROM "campaigns")
   OR EXISTS (SELECT 1 FROM "campaign_sending_domains")
ON CONFLICT ("key") DO NOTHING;
