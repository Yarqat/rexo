-- Send through: a campaign sending domain's mail can go through an outside
-- provider (Amazon SES, Mailgun, SendGrid, ...) instead of leaving from this
-- server. The provider's bounces, complaints and unsubscribes come back
-- through a webhook per sending domain. Additive only: with no rows here
-- every sending domain sends exactly as before.

CREATE TABLE "campaign_sending_providers" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "sending_domain_id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "region" TEXT NOT NULL DEFAULT '',
    "host" TEXT NOT NULL,
    "port" INTEGER NOT NULL,
    "tls_mode" TEXT NOT NULL,
    "username" TEXT NOT NULL,
    "password_enc" TEXT NOT NULL,
    "options" JSONB NOT NULL DEFAULT '{}',
    "webhook_token" TEXT NOT NULL,
    "webhook_password_enc" TEXT,
    "signing_key_enc" TEXT,
    "public_key" TEXT,
    "topic_arn" TEXT,
    "last_test_at" TIMESTAMPTZ(6),
    "last_test_ok" BOOLEAN,
    "last_test_stage" TEXT,
    "last_test_message" TEXT,
    "last_event_at" TIMESTAMPTZ(6),
    "last_event_type" TEXT,
    "event_count" INTEGER NOT NULL DEFAULT 0,
    "last_rejected_at" TIMESTAMPTZ(6),
    "last_rejected_reason" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "campaign_sending_providers_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "campaign_sending_providers_kind" CHECK ("kind" IN ('ses', 'mailgun', 'sendgrid', 'brevo', 'mailjet', 'sparkpost', 'postmark', 'elasticemail', 'smtp2go', 'mailersend', 'smtp')),
    CONSTRAINT "campaign_sending_providers_tls" CHECK ("tls_mode" IN ('starttls', 'tls')),
    CONSTRAINT "campaign_sending_providers_port" CHECK ("port" BETWEEN 1 AND 65535),
    -- Only what the mail-ops agent accepts in a Postfix map.
    CONSTRAINT "campaign_sending_providers_host_text" CHECK ("host" ~ '^[a-z0-9]([a-z0-9.-]{0,251}[a-z0-9])?$'),
    CONSTRAINT "campaign_sending_providers_token_text" CHECK ("webhook_token" ~ '^[0-9a-f]{48}$')
);

CREATE UNIQUE INDEX "campaign_sending_providers_sending_domain_id_key" ON "campaign_sending_providers"("sending_domain_id");
CREATE UNIQUE INDEX "campaign_sending_providers_webhook_token_key" ON "campaign_sending_providers"("webhook_token");
CREATE INDEX "campaign_sending_providers_organization_id_idx" ON "campaign_sending_providers"("organization_id");

ALTER TABLE "campaign_sending_providers" ADD CONSTRAINT "campaign_sending_providers_sending_domain_id_fkey"
    FOREIGN KEY ("sending_domain_id") REFERENCES "campaign_sending_domains"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "campaign_provider_events" (
    "provider_id" UUID NOT NULL,
    "key" TEXT NOT NULL,
    "received_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "campaign_provider_events_pkey" PRIMARY KEY ("provider_id","key")
);

CREATE INDEX "campaign_provider_events_received_at_idx" ON "campaign_provider_events"("received_at");

ALTER TABLE "campaign_provider_events" ADD CONSTRAINT "campaign_provider_events_provider_id_fkey"
    FOREIGN KEY ("provider_id") REFERENCES "campaign_sending_providers"("id") ON DELETE CASCADE ON UPDATE CASCADE;
