-- campaigns: a deadline for "I'll choose" subject-line tests, workflow
-- emails counted by the frequency cap (and an optional cap for workflows),
-- and when a campaign was paused. Additive only.

-- "I'll choose": hours to wait for a choice before the subject that is ahead
-- is sent; NULL keeps waiting. Campaigns that exist already keep waiting, as
-- they did when they were set up; new campaigns get 24 hours by default.
ALTER TABLE "campaigns" ADD COLUMN "ab_choose_hours" INTEGER;
ALTER TABLE "campaigns" ALTER COLUMN "ab_choose_hours" SET DEFAULT 24;
ALTER TABLE "campaigns" ADD COLUMN "ab_decided_by" TEXT NOT NULL DEFAULT '';
ALTER TABLE "campaigns" ADD COLUMN "paused_at" TIMESTAMPTZ(6);

-- Winners decided before this migration: by the metric, or by an administrator.
UPDATE "campaigns" SET "ab_decided_by" = CASE WHEN "ab_winner_by" = 'manual' THEN 'admin' ELSE 'automatic' END
WHERE "ab_enabled" AND "ab_winner" IS NOT NULL;

-- A paused campaign's pause starts now, as far as the deadline is concerned.
UPDATE "campaigns" SET "paused_at" = now() WHERE "status" = 'paused';

-- Workflows may skip an email when the person got other marketing mail lately; off by default.
ALTER TABLE "campaign_workflows" ADD COLUMN "frequency_cap_hours" INTEGER NOT NULL DEFAULT 0;

-- The frequency cap looks up what an address got from the organisation lately.
CREATE INDEX "campaign_workflow_messages_organization_id_email_sent_at_idx" ON "campaign_workflow_messages"("organization_id", "email", "sent_at");
