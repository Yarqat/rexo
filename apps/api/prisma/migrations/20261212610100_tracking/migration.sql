-- Email tracking: opens and link clicks for messages whose sender asked for
-- them. Nothing here is granted to rexo_mail; Postfix and Dovecot never read
-- these tables. No full address or user agent is stored.

-- CreateTable
CREATE TABLE "tracking_messages" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "public_id" TEXT NOT NULL,
    "mailbox_id" UUID NOT NULL,
    "mailbox_address" TEXT NOT NULL,
    "organization_id" UUID,
    "domain_id" UUID,
    "message_id" TEXT NOT NULL,
    "track_opens" BOOLEAN NOT NULL DEFAULT false,
    "track_clicks" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "tracking_messages_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "tracking_links" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tracking_message_id" UUID NOT NULL,
    "index" INTEGER NOT NULL,
    "url" TEXT NOT NULL,

    CONSTRAINT "tracking_links_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "tracking_events" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tracking_message_id" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "link_index" INTEGER,
    "client" TEXT NOT NULL,
    "likely_automatic" BOOLEAN NOT NULL DEFAULT false,
    "network_hash" TEXT NOT NULL,
    "at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "tracking_events_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "tracking_messages_public_id_key" ON "tracking_messages"("public_id");

-- CreateIndex
CREATE INDEX "tracking_messages_message_id_idx" ON "tracking_messages"("message_id");

-- CreateIndex
CREATE INDEX "tracking_messages_created_at_idx" ON "tracking_messages"("created_at");

-- CreateIndex
CREATE UNIQUE INDEX "tracking_messages_mailbox_id_message_id_key" ON "tracking_messages"("mailbox_id", "message_id");

-- CreateIndex
CREATE UNIQUE INDEX "tracking_links_tracking_message_id_index_key" ON "tracking_links"("tracking_message_id", "index");

-- CreateIndex
CREATE INDEX "tracking_events_tracking_message_id_at_idx" ON "tracking_events"("tracking_message_id", "at");

-- CreateIndex
CREATE INDEX "tracking_events_at_idx" ON "tracking_events"("at");

-- AddForeignKey
ALTER TABLE "tracking_links" ADD CONSTRAINT "tracking_links_tracking_message_id_fkey" FOREIGN KEY ("tracking_message_id") REFERENCES "tracking_messages"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tracking_events" ADD CONSTRAINT "tracking_events_tracking_message_id_fkey" FOREIGN KEY ("tracking_message_id") REFERENCES "tracking_messages"("id") ON DELETE CASCADE ON UPDATE CASCADE;
