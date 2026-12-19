-- Campaign workflows: a trigger and a tree of steps (emails, waits,
-- branches, splits, goals and actions), subscriber tags, the signals
-- triggers start on, and the outbox for webhook and notification steps.
--
-- Every sequence (20261218300100) becomes an equivalent linear workflow
-- with the same id: each message becomes an email step with the same id,
-- preceded by a wait step when it had a delay; people, messages, tracked
-- links and their counts move across with their ids, so links in messages
-- already sent (unsubscribe, click, open, bounce tokens) keep working.
-- The sequence tables are dropped at the end, inside the same migration.

-- CreateTable
CREATE TABLE "campaign_workflows" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "list_id" UUID NOT NULL,
    "sending_domain_id" UUID,
    "name" TEXT NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "from_name" TEXT NOT NULL DEFAULT '',
    "from_local_part" TEXT NOT NULL DEFAULT '',
    "reply_to" TEXT NOT NULL DEFAULT '',
    "status" TEXT NOT NULL DEFAULT 'draft',
    "paused_reason" TEXT NOT NULL DEFAULT '',
    "waiting_reason" TEXT NOT NULL DEFAULT '',
    "trigger_type" TEXT NOT NULL DEFAULT 'list_join',
    "trigger" JSONB NOT NULL DEFAULT '{}',
    "root_step_id" UUID,
    "version" INTEGER NOT NULL DEFAULT 1,
    "allow_reentry" BOOLEAN NOT NULL DEFAULT false,
    "max_visits" INTEGER NOT NULL DEFAULT 1,
    "segment_id" UUID,
    "exit_on_segment_leave" BOOLEAN NOT NULL DEFAULT false,
    "track_opens" BOOLEAN NOT NULL DEFAULT false,
    "track_clicks" BOOLEAN NOT NULL DEFAULT false,
    "window_start" INTEGER,
    "window_end" INTEGER,
    "window_days" INTEGER[] DEFAULT ARRAY[]::INTEGER[],
    "time_zone" TEXT NOT NULL DEFAULT 'UTC',
    "enroll_from" TIMESTAMPTZ(6),
    "trigger_checked_at" TIMESTAMPTZ(6),
    "trigger_checked_day" TEXT NOT NULL DEFAULT '',
    "people_checked_at" TIMESTAMPTZ(6),
    "activated_at" TIMESTAMPTZ(6),
    "last_tick_at" TIMESTAMPTZ(6),
    "created_by" TEXT NOT NULL DEFAULT '',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "campaign_workflows_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "campaign_workflow_steps" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "workflow_id" UUID NOT NULL,
    "type" TEXT NOT NULL,
    "name" TEXT NOT NULL DEFAULT '',
    "config" JSONB NOT NULL DEFAULT '{}',
    "design" JSONB,
    "next" JSONB NOT NULL DEFAULT '{}',
    "deleted_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "campaign_workflow_steps_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "campaign_workflow_links" (
    "step_id" UUID NOT NULL,
    "idx" INTEGER NOT NULL,
    "url" TEXT NOT NULL,
    "clicks" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "campaign_workflow_links_pkey" PRIMARY KEY ("step_id","idx")
);

-- CreateTable
CREATE TABLE "campaign_workflow_runs" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "workflow_id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "subscriber_id" UUID,
    "email" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'active',
    "stop_reason" TEXT NOT NULL DEFAULT '',
    "round" INTEGER NOT NULL DEFAULT 1,
    "step_id" UUID,
    "visit" INTEGER NOT NULL DEFAULT 1,
    "arrived_at" TIMESTAMPTZ(6),
    "due_at" TIMESTAMPTZ(6),
    "jump_to" UUID,
    "jump_reason" TEXT NOT NULL DEFAULT '',
    "context" JSONB NOT NULL DEFAULT '{}',
    "trigger_key" TEXT NOT NULL DEFAULT '',
    "enrolled_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "ended_at" TIMESTAMPTZ(6),

    CONSTRAINT "campaign_workflow_runs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "campaign_workflow_visits" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "run_id" UUID NOT NULL,
    "workflow_id" UUID NOT NULL,
    "step_id" UUID NOT NULL,
    "round" INTEGER NOT NULL,
    "visit" INTEGER NOT NULL,
    "entered_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "left_at" TIMESTAMPTZ(6),
    "outcome" TEXT NOT NULL DEFAULT '',
    "detail" TEXT NOT NULL DEFAULT '',

    CONSTRAINT "campaign_workflow_visits_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "campaign_workflow_messages" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "workflow_id" UUID NOT NULL,
    "step_id" UUID NOT NULL,
    "run_id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "sending_domain_id" UUID,
    "subscriber_id" UUID,
    "email" TEXT NOT NULL,
    "round" INTEGER NOT NULL DEFAULT 1,
    "visit" INTEGER NOT NULL DEFAULT 1,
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

    CONSTRAINT "campaign_workflow_messages_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "campaign_workflow_clicks" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "message_id" UUID NOT NULL,
    "idx" INTEGER NOT NULL,
    "url" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "campaign_workflow_clicks_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "campaign_workflow_actions" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "workflow_id" UUID NOT NULL,
    "step_id" UUID NOT NULL,
    "run_id" UUID NOT NULL,
    "visit_id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "target" TEXT NOT NULL,
    "allow_internal" BOOLEAN NOT NULL DEFAULT false,
    "payload" JSONB NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'queued',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "next_attempt_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "status_code" INTEGER,
    "error" TEXT NOT NULL DEFAULT '',
    "claimed_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "done_at" TIMESTAMPTZ(6),

    CONSTRAINT "campaign_workflow_actions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "campaign_workflow_settings" (
    "organization_id" UUID NOT NULL,
    "allow_internal_webhooks" BOOLEAN NOT NULL DEFAULT false,
    "secret_enc" TEXT NOT NULL DEFAULT '',
    "secret_last4" TEXT NOT NULL DEFAULT '',
    "updated_by" TEXT NOT NULL DEFAULT '',
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "campaign_workflow_settings_pkey" PRIMARY KEY ("organization_id")
);

-- CreateTable
CREATE TABLE "campaign_workflow_signals" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "subscriber_id" UUID,
    "email" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "name" TEXT NOT NULL DEFAULT '',
    "value" TEXT NOT NULL DEFAULT '',
    "data" JSONB NOT NULL DEFAULT '{}',
    "campaign_id" UUID,
    "origin_workflow_id" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "campaign_workflow_signals_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "campaign_tags" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "campaign_tags_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "campaign_subscriber_tags" (
    "subscriber_id" UUID NOT NULL,
    "tag_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "campaign_subscriber_tags_pkey" PRIMARY KEY ("subscriber_id","tag_id")
);

-- CreateIndex
CREATE INDEX "campaign_workflows_organization_id_idx" ON "campaign_workflows"("organization_id");

-- CreateIndex
CREATE INDEX "campaign_workflows_status_idx" ON "campaign_workflows"("status");

-- CreateIndex
CREATE INDEX "campaign_workflow_steps_workflow_id_idx" ON "campaign_workflow_steps"("workflow_id");

-- CreateIndex
CREATE INDEX "campaign_workflow_runs_workflow_id_status_due_at_idx" ON "campaign_workflow_runs"("workflow_id", "status", "due_at");

-- CreateIndex
CREATE INDEX "campaign_workflow_runs_step_id_status_idx" ON "campaign_workflow_runs"("step_id", "status");

-- CreateIndex
CREATE INDEX "campaign_workflow_runs_subscriber_id_idx" ON "campaign_workflow_runs"("subscriber_id");

-- CreateIndex
CREATE UNIQUE INDEX "campaign_workflow_runs_workflow_id_email_key" ON "campaign_workflow_runs"("workflow_id", "email");

-- CreateIndex
CREATE INDEX "campaign_workflow_visits_run_id_entered_at_idx" ON "campaign_workflow_visits"("run_id", "entered_at");

-- CreateIndex
CREATE INDEX "campaign_workflow_visits_step_id_outcome_idx" ON "campaign_workflow_visits"("step_id", "outcome");

-- CreateIndex
CREATE UNIQUE INDEX "campaign_workflow_visits_run_id_step_id_round_visit_key" ON "campaign_workflow_visits"("run_id", "step_id", "round", "visit");

-- CreateIndex
CREATE INDEX "campaign_workflow_messages_workflow_id_status_idx" ON "campaign_workflow_messages"("workflow_id", "status");

-- CreateIndex
CREATE INDEX "campaign_workflow_messages_workflow_id_sent_at_idx" ON "campaign_workflow_messages"("workflow_id", "sent_at");

-- CreateIndex
CREATE INDEX "campaign_workflow_messages_step_id_idx" ON "campaign_workflow_messages"("step_id");

-- CreateIndex
CREATE UNIQUE INDEX "campaign_workflow_messages_run_id_step_id_round_visit_key" ON "campaign_workflow_messages"("run_id", "step_id", "round", "visit");

-- CreateIndex
CREATE INDEX "campaign_workflow_clicks_message_id_idx" ON "campaign_workflow_clicks"("message_id");

-- CreateIndex
CREATE UNIQUE INDEX "campaign_workflow_actions_visit_id_key" ON "campaign_workflow_actions"("visit_id");

-- CreateIndex
CREATE INDEX "campaign_workflow_actions_status_next_attempt_at_idx" ON "campaign_workflow_actions"("status", "next_attempt_at");

-- CreateIndex
CREATE INDEX "campaign_workflow_actions_step_id_status_idx" ON "campaign_workflow_actions"("step_id", "status");

-- CreateIndex
CREATE INDEX "campaign_workflow_signals_organization_id_kind_created_at_idx" ON "campaign_workflow_signals"("organization_id", "kind", "created_at");

-- CreateIndex
CREATE INDEX "campaign_workflow_signals_created_at_idx" ON "campaign_workflow_signals"("created_at");

-- CreateIndex
CREATE UNIQUE INDEX "campaign_tags_organization_id_key_key" ON "campaign_tags"("organization_id", "key");

-- CreateIndex
CREATE INDEX "campaign_subscriber_tags_tag_id_created_at_idx" ON "campaign_subscriber_tags"("tag_id", "created_at");

-- AddForeignKey
ALTER TABLE "campaign_workflows" ADD CONSTRAINT "campaign_workflows_list_id_fkey" FOREIGN KEY ("list_id") REFERENCES "campaign_lists"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "campaign_workflows" ADD CONSTRAINT "campaign_workflows_sending_domain_id_fkey" FOREIGN KEY ("sending_domain_id") REFERENCES "campaign_sending_domains"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "campaign_workflows" ADD CONSTRAINT "campaign_workflows_segment_id_fkey" FOREIGN KEY ("segment_id") REFERENCES "campaign_segments"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "campaign_workflow_steps" ADD CONSTRAINT "campaign_workflow_steps_workflow_id_fkey" FOREIGN KEY ("workflow_id") REFERENCES "campaign_workflows"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "campaign_workflow_links" ADD CONSTRAINT "campaign_workflow_links_step_id_fkey" FOREIGN KEY ("step_id") REFERENCES "campaign_workflow_steps"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "campaign_workflow_runs" ADD CONSTRAINT "campaign_workflow_runs_workflow_id_fkey" FOREIGN KEY ("workflow_id") REFERENCES "campaign_workflows"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "campaign_workflow_visits" ADD CONSTRAINT "campaign_workflow_visits_run_id_fkey" FOREIGN KEY ("run_id") REFERENCES "campaign_workflow_runs"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "campaign_workflow_visits" ADD CONSTRAINT "campaign_workflow_visits_step_id_fkey" FOREIGN KEY ("step_id") REFERENCES "campaign_workflow_steps"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "campaign_workflow_messages" ADD CONSTRAINT "campaign_workflow_messages_workflow_id_fkey" FOREIGN KEY ("workflow_id") REFERENCES "campaign_workflows"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "campaign_workflow_messages" ADD CONSTRAINT "campaign_workflow_messages_step_id_fkey" FOREIGN KEY ("step_id") REFERENCES "campaign_workflow_steps"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "campaign_workflow_messages" ADD CONSTRAINT "campaign_workflow_messages_run_id_fkey" FOREIGN KEY ("run_id") REFERENCES "campaign_workflow_runs"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "campaign_workflow_clicks" ADD CONSTRAINT "campaign_workflow_clicks_message_id_fkey" FOREIGN KEY ("message_id") REFERENCES "campaign_workflow_messages"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "campaign_workflow_actions" ADD CONSTRAINT "campaign_workflow_actions_workflow_id_fkey" FOREIGN KEY ("workflow_id") REFERENCES "campaign_workflows"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "campaign_subscriber_tags" ADD CONSTRAINT "campaign_subscriber_tags_subscriber_id_fkey" FOREIGN KEY ("subscriber_id") REFERENCES "campaign_subscribers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "campaign_subscriber_tags" ADD CONSTRAINT "campaign_subscriber_tags_tag_id_fkey" FOREIGN KEY ("tag_id") REFERENCES "campaign_tags"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- ---------------------------------------------------------------------------
-- Move sequences into workflows.
-- ---------------------------------------------------------------------------

INSERT INTO "campaign_workflows" (
    "id", "organization_id", "list_id", "sending_domain_id", "name", "from_name", "from_local_part", "reply_to",
    "status", "paused_reason", "waiting_reason", "trigger_type", "trigger", "allow_reentry", "max_visits",
    "track_opens", "track_clicks", "window_start", "window_end", "window_days", "time_zone",
    "enroll_from", "trigger_checked_at", "people_checked_at", "activated_at", "last_tick_at",
    "created_by", "created_at", "updated_at")
SELECT s."id", s."organization_id", s."list_id", s."sending_domain_id", s."name", s."from_name", s."from_local_part", s."reply_to",
    s."status", s."paused_reason", s."waiting_reason", 'list_join',
    jsonb_build_object('type', 'list_join', 'includeImports', s."include_imports"),
    s."allow_restart", 1,
    s."track_opens", s."track_clicks", s."window_start", s."window_end", s."window_days", s."time_zone",
    s."enroll_from", s."enroll_checked_at", s."people_checked_at", s."activated_at", s."last_tick_at",
    s."created_by", s."created_at", s."updated_at"
FROM "campaign_sequences" s;

-- One row per sequence step: its place among the steps not deleted, and a
-- new id for the wait step in front of it when it had a delay.
CREATE TEMP TABLE "rexo_seq_steps" AS
SELECT st."id" AS "step_id", st."sequence_id", st."deleted_at", st."delay_minutes", st."delay_unit", st."created_at", st."updated_at",
    CASE WHEN st."deleted_at" IS NULL
        THEN row_number() OVER (PARTITION BY st."sequence_id", (st."deleted_at" IS NULL) ORDER BY st."position", st."created_at", st."id")
    END AS "pos",
    CASE WHEN st."deleted_at" IS NULL AND st."delay_minutes" > 0 THEN gen_random_uuid() END AS "wait_id"
FROM "campaign_sequence_steps" st;

-- Email steps keep the sequence step's id; each leads to the next step's wait (or the next step).
INSERT INTO "campaign_workflow_steps" ("id", "workflow_id", "type", "name", "config", "next", "deleted_at", "created_at", "updated_at")
SELECT m."step_id", m."sequence_id", 'email', '',
    jsonb_build_object('subject', st."subject", 'preheader', '', 'html', st."html", 'text', st."text"),
    jsonb_build_object('next', (
        SELECT coalesce(n."wait_id", n."step_id") FROM "rexo_seq_steps" n
        WHERE n."sequence_id" = m."sequence_id" AND n."pos" = m."pos" + 1)),
    m."deleted_at", m."created_at", m."updated_at"
FROM "rexo_seq_steps" m
JOIN "campaign_sequence_steps" st ON st."id" = m."step_id";

-- The delays become wait steps, in the unit they were entered in.
INSERT INTO "campaign_workflow_steps" ("id", "workflow_id", "type", "name", "config", "next", "created_at", "updated_at")
SELECT m."wait_id", m."sequence_id", 'wait', '',
    CASE
        WHEN m."delay_unit" = 'days' AND m."delay_minutes" % 1440 = 0
            THEN jsonb_build_object('kind', 'duration', 'amount', m."delay_minutes" / 1440, 'unit', 'days')
        WHEN m."delay_unit" IN ('days', 'hours') AND m."delay_minutes" % 60 = 0
            THEN jsonb_build_object('kind', 'duration', 'amount', m."delay_minutes" / 60, 'unit', 'hours')
        ELSE jsonb_build_object('kind', 'duration', 'amount', m."delay_minutes", 'unit', 'minutes')
    END,
    jsonb_build_object('next', m."step_id"),
    m."created_at", m."updated_at"
FROM "rexo_seq_steps" m
WHERE m."wait_id" IS NOT NULL;

UPDATE "campaign_workflows" w
SET "root_step_id" = (
    SELECT coalesce(m."wait_id", m."step_id") FROM "rexo_seq_steps" m
    WHERE m."sequence_id" = w."id" AND m."pos" = 1);

INSERT INTO "campaign_workflow_links" ("step_id", "idx", "url", "clicks")
SELECT "step_id", "idx", "url", "clicks" FROM "campaign_sequence_links";

-- People. Someone waiting for a step waits at the step's wait (or at the
-- step itself) from the same moment; someone whose message is still on its
-- way stays at that message's email step until it is settled.
INSERT INTO "campaign_workflow_runs" (
    "id", "workflow_id", "organization_id", "subscriber_id", "email", "status", "stop_reason", "round",
    "step_id", "visit", "arrived_at", "due_at", "enrolled_at", "ended_at")
SELECT e."id", e."sequence_id", e."organization_id", e."subscriber_id", e."email", e."status", e."stop_reason", e."round",
    CASE
        WHEN e."status" <> 'active' THEN NULL
        WHEN e."anchor_at" IS NULL AND pending."step_id" IS NOT NULL THEN pending."step_id"
        ELSE coalesce(nxt."wait_id", nxt."step_id")
    END,
    1,
    CASE
        WHEN e."status" <> 'active' THEN NULL
        WHEN e."anchor_at" IS NULL AND pending."step_id" IS NOT NULL THEN pending."created_at"
        ELSE coalesce(e."anchor_at", CURRENT_TIMESTAMP)
    END,
    CASE
        WHEN e."status" <> 'active' THEN NULL
        WHEN e."anchor_at" IS NULL AND pending."step_id" IS NOT NULL THEN NULL
        ELSE coalesce(e."anchor_at", CURRENT_TIMESTAMP)
    END,
    e."enrolled_at", e."ended_at"
FROM "campaign_sequence_enrollments" e
LEFT JOIN "rexo_seq_steps" nxt ON nxt."step_id" = e."next_step_id"
LEFT JOIN LATERAL (
    SELECT msg."step_id", msg."created_at" FROM "campaign_sequence_messages" msg
    WHERE msg."enrollment_id" = e."id" AND msg."round" = e."round" AND msg."status" IN ('queued', 'sending')
    ORDER BY msg."created_at" DESC LIMIT 1
) pending ON TRUE;

-- Active people with nowhere left to go have finished.
UPDATE "campaign_workflow_runs"
SET "status" = 'finished', "stop_reason" = 'ended', "ended_at" = CURRENT_TIMESTAMP, "due_at" = NULL
WHERE "status" = 'active' AND "step_id" IS NULL;

INSERT INTO "campaign_workflow_messages" (
    "id", "workflow_id", "step_id", "run_id", "organization_id", "sending_domain_id", "subscriber_id", "email", "round", "visit",
    "provider", "status", "delivery", "bounce_type", "detail", "sent_at", "delivered_at", "bounced_at", "complained_at",
    "unsubscribed_at", "opened_at", "open_count", "clicked_at", "click_count", "claimed_at", "created_at")
SELECT msg."id", msg."sequence_id", msg."step_id", msg."enrollment_id", msg."organization_id", s."sending_domain_id", msg."subscriber_id",
    msg."email", msg."round", 1,
    msg."provider", msg."status", msg."delivery", msg."bounce_type", msg."detail", msg."sent_at", msg."delivered_at", msg."bounced_at",
    msg."complained_at", msg."unsubscribed_at", msg."opened_at", msg."open_count", msg."clicked_at", msg."click_count", msg."claimed_at",
    msg."created_at"
FROM "campaign_sequence_messages" msg
JOIN "campaign_sequences" s ON s."id" = msg."sequence_id";

-- The path so far, for the activity log and the step figures: one visit per message...
INSERT INTO "campaign_workflow_visits" ("run_id", "workflow_id", "step_id", "round", "visit", "entered_at", "left_at", "outcome", "detail")
SELECT msg."run_id", msg."workflow_id", msg."step_id", msg."round", 1, msg."created_at",
    CASE WHEN msg."status" IN ('sent', 'failed', 'skipped') THEN coalesce(msg."sent_at", msg."created_at") END,
    CASE WHEN msg."status" IN ('sent', 'failed', 'skipped') THEN 'next' ELSE '' END,
    CASE msg."status" WHEN 'sent' THEN 'Sent' WHEN 'failed' THEN 'Not sent' WHEN 'skipped' THEN 'Left out' ELSE '' END
FROM "campaign_workflow_messages" msg;

-- ...and one for the step each active person is at now.
INSERT INTO "campaign_workflow_visits" ("run_id", "workflow_id", "step_id", "round", "visit", "entered_at")
SELECT r."id", r."workflow_id", r."step_id", r."round", 1, coalesce(r."arrived_at", CURRENT_TIMESTAMP)
FROM "campaign_workflow_runs" r
WHERE r."status" = 'active' AND r."step_id" IS NOT NULL
ON CONFLICT ("run_id", "step_id", "round", "visit") DO NOTHING;

DROP TABLE "rexo_seq_steps";

-- ---------------------------------------------------------------------------
-- The sequence tables are no longer used.
-- ---------------------------------------------------------------------------

DROP TABLE "campaign_sequence_messages";
DROP TABLE "campaign_sequence_enrollments";
DROP TABLE "campaign_sequence_links";
DROP TABLE "campaign_sequence_steps";
DROP TABLE "campaign_sequences";
