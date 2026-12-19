-- Delivery status: what Postfix did with each message (from its log, sent
-- by the delivery agent in the Postfix container), read receipts webmail
-- found, and the opt-in "opened" signal. Nothing here is granted to
-- rexo_mail; Postfix and Dovecot never read these tables.

-- CreateTable
CREATE TABLE "delivery_messages" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "queue_id" TEXT NOT NULL,
    "message_id" TEXT,
    "sender" TEXT NOT NULL DEFAULT '',
    "login" TEXT,
    "organization_id" UUID,
    "domain_id" UUID,
    "first_at" TIMESTAMPTZ(6) NOT NULL,
    "last_at" TIMESTAMPTZ(6) NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "delivery_messages_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "delivery_events" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "delivery_message_id" UUID NOT NULL,
    "queue_id" TEXT NOT NULL,
    "message_id" TEXT,
    "sender" TEXT NOT NULL DEFAULT '',
    "recipient" TEXT NOT NULL,
    "orig_recipient" TEXT,
    "status" TEXT NOT NULL,
    "dsn" TEXT,
    "detail" TEXT NOT NULL DEFAULT '',
    "relay" TEXT,
    "delay_seconds" DOUBLE PRECISION,
    "at" TIMESTAMPTZ(6) NOT NULL,
    "organization_id" UUID,
    "domain_id" UUID,
    "dedupe_key" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "delivery_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "delivery_read_receipts" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "mailbox_id" UUID NOT NULL,
    "message_id" TEXT NOT NULL,
    "recipient" TEXT NOT NULL,
    "disposition" TEXT NOT NULL,
    "at" TIMESTAMPTZ(6) NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "delivery_read_receipts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "delivery_read_signals" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "mailbox_id" UUID NOT NULL,
    "message_id" TEXT NOT NULL,
    "token_hash" TEXT NOT NULL,
    "first_opened_at" TIMESTAMPTZ(6),
    "last_opened_at" TIMESTAMPTZ(6),
    "opens" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "delivery_read_signals_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "delivery_messages_queue_id_last_at_idx" ON "delivery_messages"("queue_id", "last_at");

-- CreateIndex
CREATE INDEX "delivery_messages_message_id_idx" ON "delivery_messages"("message_id");

-- CreateIndex
CREATE INDEX "delivery_messages_sender_idx" ON "delivery_messages"("sender");

-- CreateIndex
CREATE INDEX "delivery_messages_login_idx" ON "delivery_messages"("login");

-- CreateIndex
CREATE INDEX "delivery_messages_organization_id_last_at_idx" ON "delivery_messages"("organization_id", "last_at");

-- CreateIndex
CREATE INDEX "delivery_messages_domain_id_last_at_idx" ON "delivery_messages"("domain_id", "last_at");

-- CreateIndex
CREATE INDEX "delivery_messages_last_at_idx" ON "delivery_messages"("last_at");

-- CreateIndex
CREATE UNIQUE INDEX "delivery_events_dedupe_key_key" ON "delivery_events"("dedupe_key");

-- CreateIndex
CREATE INDEX "delivery_events_delivery_message_id_recipient_at_idx" ON "delivery_events"("delivery_message_id", "recipient", "at");

-- CreateIndex
CREATE INDEX "delivery_events_recipient_idx" ON "delivery_events"("recipient");

-- CreateIndex
CREATE INDEX "delivery_events_at_idx" ON "delivery_events"("at");

-- CreateIndex
CREATE INDEX "delivery_read_receipts_created_at_idx" ON "delivery_read_receipts"("created_at");

-- CreateIndex
CREATE UNIQUE INDEX "delivery_read_receipts_mailbox_id_message_id_recipient_key" ON "delivery_read_receipts"("mailbox_id", "message_id", "recipient");

-- CreateIndex
CREATE UNIQUE INDEX "delivery_read_signals_token_hash_key" ON "delivery_read_signals"("token_hash");

-- CreateIndex
CREATE INDEX "delivery_read_signals_created_at_idx" ON "delivery_read_signals"("created_at");

-- CreateIndex
CREATE UNIQUE INDEX "delivery_read_signals_mailbox_id_message_id_key" ON "delivery_read_signals"("mailbox_id", "message_id");

-- AddForeignKey
ALTER TABLE "delivery_events" ADD CONSTRAINT "delivery_events_delivery_message_id_fkey" FOREIGN KEY ("delivery_message_id") REFERENCES "delivery_messages"("id") ON DELETE CASCADE ON UPDATE CASCADE;
