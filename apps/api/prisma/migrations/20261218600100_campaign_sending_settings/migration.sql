-- campaigns: sending settings. Several lists and segments with exclusions,
-- a frequency cap, preview text, time zones (also per person), quiet hours,
-- sending speed, a resend to people who did not open, UTM tags, and
-- organisation defaults. Additive only.

-- Each person's own time zone, when known (sign-up form, import or API).
ALTER TABLE "campaign_subscribers" ADD COLUMN "time_zone" TEXT NOT NULL DEFAULT '';

ALTER TABLE "campaigns" ADD COLUMN "audience_summary" JSONB NOT NULL DEFAULT '{}',
ADD COLUMN "footer_text" TEXT NOT NULL DEFAULT '',
ADD COLUMN "frequency_cap_hours" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN "local_delivery" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN "max_per_hour" INTEGER,
ADD COLUMN "preheader" TEXT NOT NULL DEFAULT '',
ADD COLUMN "resend_after_days" INTEGER NOT NULL DEFAULT 3,
ADD COLUMN "resend_enabled" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN "resend_of_id" UUID,
ADD COLUMN "resend_subject" TEXT NOT NULL DEFAULT '',
ADD COLUMN "send_at_local" TEXT NOT NULL DEFAULT '',
ADD COLUMN "spread_hours" INTEGER,
ADD COLUMN "time_zone" TEXT NOT NULL DEFAULT 'UTC',
ADD COLUMN "utm_campaign" TEXT NOT NULL DEFAULT '',
ADD COLUMN "utm_domains" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN "utm_enabled" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN "utm_medium" TEXT NOT NULL DEFAULT '',
ADD COLUMN "utm_source" TEXT NOT NULL DEFAULT '';

-- Delivery in each person's time zone: the message waits until then.
ALTER TABLE "campaign_messages" ADD COLUMN "send_after" TIMESTAMPTZ(6);

-- More lists or segments a campaign goes to, and those it must not reach.
CREATE TABLE "campaign_audiences" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "campaign_id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "mode" TEXT NOT NULL,
    "list_id" UUID NOT NULL,
    "segment_id" UUID,
    "position" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "campaign_audiences_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "campaign_audiences_mode_check" CHECK ("mode" IN ('include', 'exclude'))
);

CREATE TABLE "campaign_org_settings" (
    "organization_id" UUID NOT NULL,
    "from_name" TEXT NOT NULL DEFAULT '',
    "from_local_part" TEXT NOT NULL DEFAULT '',
    "reply_to" TEXT NOT NULL DEFAULT '',
    "postal_address" TEXT NOT NULL DEFAULT '',
    "footer_text" TEXT NOT NULL DEFAULT '',
    "time_zone" TEXT NOT NULL DEFAULT 'UTC',
    "frequency_cap_hours" INTEGER NOT NULL DEFAULT 0,
    "quiet_hours_enabled" BOOLEAN NOT NULL DEFAULT false,
    "quiet_start" INTEGER NOT NULL DEFAULT 1260,
    "quiet_end" INTEGER NOT NULL DEFAULT 480,
    "track_clicks" BOOLEAN NOT NULL DEFAULT false,
    "track_opens" BOOLEAN NOT NULL DEFAULT false,
    "utm_enabled" BOOLEAN NOT NULL DEFAULT false,
    "utm_source" TEXT NOT NULL DEFAULT 'newsletter',
    "utm_medium" TEXT NOT NULL DEFAULT 'email',
    "utm_campaign" TEXT NOT NULL DEFAULT '',
    "utm_domains" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "updated_by" TEXT NOT NULL DEFAULT '',
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "campaign_org_settings_pkey" PRIMARY KEY ("organization_id")
);

CREATE INDEX "campaign_audiences_campaign_id_idx" ON "campaign_audiences"("campaign_id");
CREATE INDEX "campaign_audiences_list_id_idx" ON "campaign_audiences"("list_id");
CREATE INDEX "campaign_audiences_segment_id_idx" ON "campaign_audiences"("segment_id");
-- One automatic resend per campaign, even with two API processes.
CREATE UNIQUE INDEX "campaigns_resend_of_id_key" ON "campaigns"("resend_of_id");
CREATE INDEX "campaign_messages_organization_id_email_sent_at_idx" ON "campaign_messages"("organization_id", "email", "sent_at");

ALTER TABLE "campaigns" ADD CONSTRAINT "campaigns_resend_of_id_fkey" FOREIGN KEY ("resend_of_id") REFERENCES "campaigns"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "campaign_audiences" ADD CONSTRAINT "campaign_audiences_campaign_id_fkey" FOREIGN KEY ("campaign_id") REFERENCES "campaigns"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "campaign_audiences" ADD CONSTRAINT "campaign_audiences_list_id_fkey" FOREIGN KEY ("list_id") REFERENCES "campaign_lists"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "campaign_audiences" ADD CONSTRAINT "campaign_audiences_segment_id_fkey" FOREIGN KEY ("segment_id") REFERENCES "campaign_segments"("id") ON DELETE CASCADE ON UPDATE CASCADE;
