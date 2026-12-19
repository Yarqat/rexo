-- Campaign sequences: automated series of messages (a welcome series, for
-- example) sent to each person as they join a list, with one enrollment per
-- person and one send-log row per person per step. Additive only.

-- CreateTable
CREATE TABLE "campaign_sequences" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "list_id" UUID NOT NULL,
    "sending_domain_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "from_name" TEXT NOT NULL DEFAULT '',
    "from_local_part" TEXT NOT NULL,
    "reply_to" TEXT NOT NULL DEFAULT '',
    "status" TEXT NOT NULL DEFAULT 'draft',
    "paused_reason" TEXT NOT NULL DEFAULT '',
    "waiting_reason" TEXT NOT NULL DEFAULT '',
    "include_imports" BOOLEAN NOT NULL DEFAULT false,
    "allow_restart" BOOLEAN NOT NULL DEFAULT false,
    "track_opens" BOOLEAN NOT NULL DEFAULT false,
    "track_clicks" BOOLEAN NOT NULL DEFAULT false,
    "window_start" INTEGER,
    "window_end" INTEGER,
    "window_days" INTEGER[] DEFAULT ARRAY[]::INTEGER[],
    "time_zone" TEXT NOT NULL DEFAULT 'UTC',
    "enroll_from" TIMESTAMPTZ(6),
    "enroll_checked_at" TIMESTAMPTZ(6),
    "people_checked_at" TIMESTAMPTZ(6),
    "activated_at" TIMESTAMPTZ(6),
    "last_tick_at" TIMESTAMPTZ(6),
    "created_by" TEXT NOT NULL DEFAULT '',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "campaign_sequences_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "campaign_sequence_steps" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "sequence_id" UUID NOT NULL,
    "position" INTEGER NOT NULL,
    "subject" TEXT NOT NULL DEFAULT '',
    "html" TEXT NOT NULL DEFAULT '',
    "text" TEXT NOT NULL DEFAULT '',
    "delay_minutes" INTEGER NOT NULL DEFAULT 0,
    "delay_unit" TEXT NOT NULL DEFAULT 'days',
    "deleted_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "campaign_sequence_steps_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "campaign_sequence_links" (
    "step_id" UUID NOT NULL,
    "idx" INTEGER NOT NULL,
    "url" TEXT NOT NULL,
    "clicks" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "campaign_sequence_links_pkey" PRIMARY KEY ("step_id","idx")
);

-- CreateTable
CREATE TABLE "campaign_sequence_enrollments" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "sequence_id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "subscriber_id" UUID,
    "email" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'active',
    "stop_reason" TEXT NOT NULL DEFAULT '',
    "round" INTEGER NOT NULL DEFAULT 1,
    "next_step_id" UUID,
    "anchor_at" TIMESTAMPTZ(6),
    "enrolled_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "ended_at" TIMESTAMPTZ(6),

    CONSTRAINT "campaign_sequence_enrollments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "campaign_sequence_messages" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "sequence_id" UUID NOT NULL,
    "step_id" UUID NOT NULL,
    "enrollment_id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "subscriber_id" UUID,
    "email" TEXT NOT NULL,
    "round" INTEGER NOT NULL DEFAULT 1,
    "provider" TEXT NOT NULL DEFAULT 'other',
    "status" TEXT NOT NULL DEFAULT 'queued',
    "delivery" TEXT NOT NULL DEFAULT 'pending',
    "bounce_type" TEXT,
    "detail" TEXT NOT NULL DEFAULT '',
    "sent_at" TIMESTAMPTZ(6),
    "delivered_at" TIMESTAMPTZ(6),
    "bounced_at" TIMESTAMPTZ(6),
    "complained_at" TIMESTAMPTZ(6),
    "unsubscribed_at" TIMESTAMPTZ(6),
    "opened_at" TIMESTAMPTZ(6),
    "open_count" INTEGER NOT NULL DEFAULT 0,
    "clicked_at" TIMESTAMPTZ(6),
    "click_count" INTEGER NOT NULL DEFAULT 0,
    "claimed_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "campaign_sequence_messages_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "campaign_sequences_organization_id_idx" ON "campaign_sequences"("organization_id");

-- CreateIndex
CREATE INDEX "campaign_sequences_status_idx" ON "campaign_sequences"("status");

-- CreateIndex
CREATE INDEX "campaign_sequence_steps_sequence_id_position_idx" ON "campaign_sequence_steps"("sequence_id", "position");

-- CreateIndex
CREATE INDEX "campaign_sequence_enrollments_sequence_id_status_anchor_at_idx" ON "campaign_sequence_enrollments"("sequence_id", "status", "anchor_at");

-- CreateIndex
CREATE INDEX "campaign_sequence_enrollments_next_step_id_status_anchor_at_idx" ON "campaign_sequence_enrollments"("next_step_id", "status", "anchor_at");

-- CreateIndex
CREATE UNIQUE INDEX "campaign_sequence_enrollments_sequence_id_email_key" ON "campaign_sequence_enrollments"("sequence_id", "email");

-- CreateIndex
CREATE INDEX "campaign_sequence_messages_sequence_id_status_idx" ON "campaign_sequence_messages"("sequence_id", "status");

-- CreateIndex
CREATE INDEX "campaign_sequence_messages_sequence_id_sent_at_idx" ON "campaign_sequence_messages"("sequence_id", "sent_at");

-- CreateIndex
CREATE INDEX "campaign_sequence_messages_step_id_idx" ON "campaign_sequence_messages"("step_id");

-- CreateIndex
CREATE UNIQUE INDEX "campaign_sequence_messages_enrollment_id_step_id_round_key" ON "campaign_sequence_messages"("enrollment_id", "step_id", "round");

-- CreateIndex
CREATE INDEX "campaign_subscribers_list_id_consent_at_idx" ON "campaign_subscribers"("list_id", "consent_at");

-- AddForeignKey
ALTER TABLE "campaign_sequences" ADD CONSTRAINT "campaign_sequences_list_id_fkey" FOREIGN KEY ("list_id") REFERENCES "campaign_lists"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "campaign_sequences" ADD CONSTRAINT "campaign_sequences_sending_domain_id_fkey" FOREIGN KEY ("sending_domain_id") REFERENCES "campaign_sending_domains"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "campaign_sequence_steps" ADD CONSTRAINT "campaign_sequence_steps_sequence_id_fkey" FOREIGN KEY ("sequence_id") REFERENCES "campaign_sequences"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "campaign_sequence_links" ADD CONSTRAINT "campaign_sequence_links_step_id_fkey" FOREIGN KEY ("step_id") REFERENCES "campaign_sequence_steps"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "campaign_sequence_enrollments" ADD CONSTRAINT "campaign_sequence_enrollments_sequence_id_fkey" FOREIGN KEY ("sequence_id") REFERENCES "campaign_sequences"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "campaign_sequence_messages" ADD CONSTRAINT "campaign_sequence_messages_sequence_id_fkey" FOREIGN KEY ("sequence_id") REFERENCES "campaign_sequences"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "campaign_sequence_messages" ADD CONSTRAINT "campaign_sequence_messages_step_id_fkey" FOREIGN KEY ("step_id") REFERENCES "campaign_sequence_steps"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "campaign_sequence_messages" ADD CONSTRAINT "campaign_sequence_messages_enrollment_id_fkey" FOREIGN KEY ("enrollment_id") REFERENCES "campaign_sequence_enrollments"("id") ON DELETE CASCADE ON UPDATE CASCADE;
