-- Campaign segments (send to part of a list) and subject-line tests.
-- Additive only: a new table, new columns with defaults, and new indexes.

-- CreateTable
CREATE TABLE "campaign_segments" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "list_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "match" TEXT NOT NULL DEFAULT 'all',
    "conditions" JSONB NOT NULL DEFAULT '[]',
    "created_by" TEXT NOT NULL DEFAULT '',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "campaign_segments_pkey" PRIMARY KEY ("id")
);

-- AlterTable
ALTER TABLE "campaigns"
    ADD COLUMN "segment_id" UUID,
    ADD COLUMN "segment_name" TEXT NOT NULL DEFAULT '',
    ADD COLUMN "ab_enabled" BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN "ab_variants" JSONB NOT NULL DEFAULT '[]',
    ADD COLUMN "ab_test_percent" INTEGER NOT NULL DEFAULT 20,
    ADD COLUMN "ab_wait_hours" INTEGER NOT NULL DEFAULT 4,
    ADD COLUMN "ab_winner_by" TEXT NOT NULL DEFAULT 'clicks',
    ADD COLUMN "ab_phase" TEXT NOT NULL DEFAULT '',
    ADD COLUMN "ab_decide_at" TIMESTAMPTZ(6),
    ADD COLUMN "ab_winner" INTEGER,
    ADD COLUMN "ab_winner_reason" TEXT NOT NULL DEFAULT '',
    ADD COLUMN "ab_decided_at" TIMESTAMPTZ(6);

-- AlterTable
ALTER TABLE "campaign_messages"
    ADD COLUMN "variant" INTEGER,
    ADD COLUMN "in_test_group" BOOLEAN NOT NULL DEFAULT false;

-- CreateIndex
CREATE INDEX "campaign_segments_list_id_idx" ON "campaign_segments"("list_id");

-- CreateIndex
CREATE INDEX "campaign_segments_organization_id_idx" ON "campaign_segments"("organization_id");

-- CreateIndex: engagement conditions look up a person's earlier campaign messages.
CREATE INDEX "campaign_messages_organization_id_email_idx" ON "campaign_messages"("organization_id", "email");

-- AddForeignKey
ALTER TABLE "campaign_segments" ADD CONSTRAINT "campaign_segments_list_id_fkey" FOREIGN KEY ("list_id") REFERENCES "campaign_lists"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "campaigns" ADD CONSTRAINT "campaigns_segment_id_fkey" FOREIGN KEY ("segment_id") REFERENCES "campaign_segments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
