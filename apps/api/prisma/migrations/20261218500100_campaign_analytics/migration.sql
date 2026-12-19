-- Campaign reports and analytics: one row per open, click and web-version
-- view, a few per-recipient counters, the "View in browser" setting, and
-- indexes for the report and overview queries. Additive only.

-- AlterTable
ALTER TABLE "campaigns" ADD COLUMN     "web_version_link" BOOLEAN NOT NULL DEFAULT true;

-- AlterTable
ALTER TABLE "campaign_messages" ADD COLUMN     "last_opened_at" TIMESTAMPTZ(6),
ADD COLUMN     "web_viewed_at" TIMESTAMPTZ(6),
ADD COLUMN     "web_views" INTEGER NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE "campaign_events" (
    "id" BIGSERIAL NOT NULL,
    "campaign_id" UUID NOT NULL,
    "message_id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "type" TEXT NOT NULL,
    "at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "link_idx" INTEGER,
    "client" TEXT NOT NULL DEFAULT 'unknown',
    "os" TEXT NOT NULL DEFAULT 'unknown',
    "machine" BOOLEAN NOT NULL DEFAULT false,
    "machine_reason" TEXT NOT NULL DEFAULT '',

    CONSTRAINT "campaign_events_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "campaign_events_campaign_id_type_at_idx" ON "campaign_events"("campaign_id", "type", "at");

-- CreateIndex
CREATE INDEX "campaign_events_message_id_type_idx" ON "campaign_events"("message_id", "type");

-- CreateIndex
CREATE INDEX "campaign_events_organization_id_at_idx" ON "campaign_events"("organization_id", "at");

-- CreateIndex
CREATE INDEX "campaign_events_at_idx" ON "campaign_events"("at");

-- CreateIndex
CREATE INDEX "campaign_messages_organization_id_sent_at_idx" ON "campaign_messages"("organization_id", "sent_at");

-- AddForeignKey
ALTER TABLE "campaign_events" ADD CONSTRAINT "campaign_events_campaign_id_fkey" FOREIGN KEY ("campaign_id") REFERENCES "campaigns"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "campaign_events" ADD CONSTRAINT "campaign_events_message_id_fkey" FOREIGN KEY ("message_id") REFERENCES "campaign_messages"("id") ON DELETE CASCADE ON UPDATE CASCADE;
