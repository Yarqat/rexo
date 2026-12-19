-- Things that happened (a domain was verified, a mailbox was created, ...),
-- one row each, for webhooks and activity views to read. No foreign keys on
-- purpose: an event must outlive whatever it describes.
CREATE TABLE "events" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "type" TEXT NOT NULL,
    "organization_id" UUID,
    "domain_id" UUID,
    "data" JSONB NOT NULL DEFAULT '{}',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "events_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "events_created_at_idx" ON "events"("created_at");

CREATE INDEX "events_type_idx" ON "events"("type");
