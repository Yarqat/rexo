-- Campaigns: sending subdomains with their own DKIM keys and warm-up state,
-- subscriber lists with consent records, suppression, templates, campaigns,
-- the per-recipient send log and address verification.

-- CreateTable
CREATE TABLE "campaign_sending_domains" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "parent_domain_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "verified_at" TIMESTAMPTZ(6),
    "dns_records" JSONB NOT NULL DEFAULT '[]',
    "dns_checked_at" TIMESTAMPTZ(6),
    "daily_cap" INTEGER NOT NULL DEFAULT 500,
    "warmup_enabled" BOOLEAN NOT NULL DEFAULT false,
    "warmup_target" INTEGER NOT NULL DEFAULT 0,
    "warmup_day" INTEGER NOT NULL DEFAULT 1,
    "warmup_started_at" TIMESTAMPTZ(6),
    "warmup_evaluated" TEXT,
    "warmup_note" TEXT NOT NULL DEFAULT '',
    "provider_slowdown" JSONB NOT NULL DEFAULT '{}',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "campaign_sending_domains_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "campaign_dkim_keys" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "sending_domain_id" UUID NOT NULL,
    "selector" TEXT NOT NULL,
    "public_key" TEXT NOT NULL,
    "private_key_enc" TEXT NOT NULL,
    "current" BOOLEAN NOT NULL DEFAULT true,
    "published_at" TIMESTAMPTZ(6),
    "retire_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "campaign_dkim_keys_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "campaign_domain_days" (
    "sending_domain_id" UUID NOT NULL,
    "day" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "sent" INTEGER NOT NULL DEFAULT 0,
    "delivered" INTEGER NOT NULL DEFAULT 0,
    "deferred" INTEGER NOT NULL DEFAULT 0,
    "bounced" INTEGER NOT NULL DEFAULT 0,
    "complained" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "campaign_domain_days_pkey" PRIMARY KEY ("sending_domain_id","day","provider")
);

-- CreateTable
CREATE TABLE "campaign_lists" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "sending_domain_id" UUID,
    "from_name" TEXT NOT NULL DEFAULT '',
    "from_local_part" TEXT NOT NULL DEFAULT 'news',
    "postal_address" TEXT NOT NULL DEFAULT '',
    "form_key" TEXT NOT NULL,
    "redirect_url" TEXT NOT NULL DEFAULT '',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "campaign_lists_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "campaign_subscribers" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "list_id" UUID NOT NULL,
    "email" TEXT NOT NULL,
    "name" TEXT NOT NULL DEFAULT '',
    "fields" JSONB NOT NULL DEFAULT '{}',
    "status" TEXT NOT NULL DEFAULT 'subscribed',
    "consent_source" TEXT NOT NULL,
    "consent_at" TIMESTAMPTZ(6) NOT NULL,
    "consent_by" TEXT NOT NULL DEFAULT '',
    "consent_ip" TEXT,
    "consent_note" TEXT NOT NULL DEFAULT '',
    "confirmed_at" TIMESTAMPTZ(6),
    "unsubscribed_at" TIMESTAMPTZ(6),
    "soft_bounces" INTEGER NOT NULL DEFAULT 0,
    "verification" TEXT,
    "verification_detail" TEXT NOT NULL DEFAULT '',
    "verified_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "campaign_subscribers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "campaign_imports" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "list_id" UUID NOT NULL,
    "file_name" TEXT NOT NULL DEFAULT '',
    "consent_statement" TEXT NOT NULL,
    "confirmed_by" TEXT NOT NULL,
    "confirmed_by_id" UUID,
    "confirmed_ip" TEXT,
    "added" INTEGER NOT NULL DEFAULT 0,
    "skipped" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "campaign_imports_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "campaign_suppressions" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "email" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "detail" TEXT NOT NULL DEFAULT '',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "campaign_suppressions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "campaign_templates" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "subject" TEXT NOT NULL DEFAULT '',
    "html" TEXT NOT NULL DEFAULT '',
    "text" TEXT NOT NULL DEFAULT '',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "campaign_templates_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "campaigns" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "list_id" UUID NOT NULL,
    "sending_domain_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "subject" TEXT NOT NULL,
    "from_name" TEXT NOT NULL DEFAULT '',
    "from_local_part" TEXT NOT NULL,
    "reply_to" TEXT NOT NULL DEFAULT '',
    "html" TEXT NOT NULL DEFAULT '',
    "text" TEXT NOT NULL DEFAULT '',
    "status" TEXT NOT NULL DEFAULT 'draft',
    "scheduled_at" TIMESTAMPTZ(6),
    "started_at" TIMESTAMPTZ(6),
    "finished_at" TIMESTAMPTZ(6),
    "paused_reason" TEXT NOT NULL DEFAULT '',
    "waiting_reason" TEXT NOT NULL DEFAULT '',
    "track_opens" BOOLEAN NOT NULL DEFAULT false,
    "track_clicks" BOOLEAN NOT NULL DEFAULT false,
    "skip_risky" BOOLEAN NOT NULL DEFAULT false,
    "total_recipients" INTEGER NOT NULL DEFAULT 0,
    "last_tick_at" TIMESTAMPTZ(6),
    "created_by" TEXT NOT NULL DEFAULT '',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "campaigns_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "campaign_links" (
    "campaign_id" UUID NOT NULL,
    "idx" INTEGER NOT NULL,
    "url" TEXT NOT NULL,
    "clicks" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "campaign_links_pkey" PRIMARY KEY ("campaign_id","idx")
);

-- CreateTable
CREATE TABLE "campaign_messages" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "campaign_id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "subscriber_id" UUID,
    "email" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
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

    CONSTRAINT "campaign_messages_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "campaign_verification_settings" (
    "organization_id" UUID NOT NULL,
    "provider" TEXT NOT NULL,
    "api_key_enc" TEXT NOT NULL,
    "api_key_last4" TEXT NOT NULL,
    "updated_by" TEXT NOT NULL DEFAULT '',
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "campaign_verification_settings_pkey" PRIMARY KEY ("organization_id")
);

-- CreateTable
CREATE TABLE "campaign_verification_runs" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "list_id" UUID NOT NULL,
    "provider" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'queued',
    "total" INTEGER NOT NULL DEFAULT 0,
    "checked" INTEGER NOT NULL DEFAULT 0,
    "good" INTEGER NOT NULL DEFAULT 0,
    "risky" INTEGER NOT NULL DEFAULT 0,
    "bad" INTEGER NOT NULL DEFAULT 0,
    "error" TEXT NOT NULL DEFAULT '',
    "created_by" TEXT NOT NULL DEFAULT '',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finished_at" TIMESTAMPTZ(6),

    CONSTRAINT "campaign_verification_runs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "campaign_sending_domains_name_key" ON "campaign_sending_domains"("name");

-- CreateIndex
CREATE INDEX "campaign_sending_domains_organization_id_idx" ON "campaign_sending_domains"("organization_id");

-- CreateIndex
CREATE INDEX "campaign_sending_domains_parent_domain_id_idx" ON "campaign_sending_domains"("parent_domain_id");

-- CreateIndex
CREATE UNIQUE INDEX "campaign_dkim_keys_sending_domain_id_selector_key" ON "campaign_dkim_keys"("sending_domain_id", "selector");

-- CreateIndex
CREATE UNIQUE INDEX "campaign_lists_form_key_key" ON "campaign_lists"("form_key");

-- CreateIndex
CREATE INDEX "campaign_lists_organization_id_idx" ON "campaign_lists"("organization_id");

-- CreateIndex
CREATE INDEX "campaign_subscribers_organization_id_email_idx" ON "campaign_subscribers"("organization_id", "email");

-- CreateIndex
CREATE UNIQUE INDEX "campaign_subscribers_list_id_email_key" ON "campaign_subscribers"("list_id", "email");

-- CreateIndex
CREATE INDEX "campaign_imports_list_id_idx" ON "campaign_imports"("list_id");

-- CreateIndex
CREATE UNIQUE INDEX "campaign_suppressions_organization_id_email_key" ON "campaign_suppressions"("organization_id", "email");

-- CreateIndex
CREATE INDEX "campaign_templates_organization_id_idx" ON "campaign_templates"("organization_id");

-- CreateIndex
CREATE INDEX "campaigns_organization_id_idx" ON "campaigns"("organization_id");

-- CreateIndex
CREATE INDEX "campaigns_status_idx" ON "campaigns"("status");

-- CreateIndex
CREATE INDEX "campaign_messages_campaign_id_status_idx" ON "campaign_messages"("campaign_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "campaign_messages_campaign_id_email_key" ON "campaign_messages"("campaign_id", "email");

-- CreateIndex
CREATE INDEX "campaign_verification_runs_list_id_idx" ON "campaign_verification_runs"("list_id");

-- AddForeignKey
ALTER TABLE "campaign_sending_domains" ADD CONSTRAINT "campaign_sending_domains_parent_domain_id_fkey" FOREIGN KEY ("parent_domain_id") REFERENCES "domains"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "campaign_dkim_keys" ADD CONSTRAINT "campaign_dkim_keys_sending_domain_id_fkey" FOREIGN KEY ("sending_domain_id") REFERENCES "campaign_sending_domains"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "campaign_domain_days" ADD CONSTRAINT "campaign_domain_days_sending_domain_id_fkey" FOREIGN KEY ("sending_domain_id") REFERENCES "campaign_sending_domains"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "campaign_lists" ADD CONSTRAINT "campaign_lists_sending_domain_id_fkey" FOREIGN KEY ("sending_domain_id") REFERENCES "campaign_sending_domains"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "campaign_subscribers" ADD CONSTRAINT "campaign_subscribers_list_id_fkey" FOREIGN KEY ("list_id") REFERENCES "campaign_lists"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "campaigns" ADD CONSTRAINT "campaigns_list_id_fkey" FOREIGN KEY ("list_id") REFERENCES "campaign_lists"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "campaigns" ADD CONSTRAINT "campaigns_sending_domain_id_fkey" FOREIGN KEY ("sending_domain_id") REFERENCES "campaign_sending_domains"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "campaign_links" ADD CONSTRAINT "campaign_links_campaign_id_fkey" FOREIGN KEY ("campaign_id") REFERENCES "campaigns"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "campaign_messages" ADD CONSTRAINT "campaign_messages_campaign_id_fkey" FOREIGN KEY ("campaign_id") REFERENCES "campaigns"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Sending subdomains Postfix accepts bounce reports for. Postfix lists them
-- in relay_domains and hands mail for bounces+<token>@ and fbl@ to the API.
-- Only verified subdomains of verified, active domains appear here.
CREATE VIEW "mail_campaign_domains" AS
SELECT s."name" AS "domain"
FROM "campaign_sending_domains" s
JOIN "domains" d ON d."id" = s."parent_domain_id"
JOIN "organizations" o ON o."id" = d."organization_id"
WHERE s."verified_at" IS NOT NULL
  AND d."verified_at" IS NOT NULL
  AND NOT d."suspended"
  AND NOT o."suspended";

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'rexo_mail') THEN
    GRANT SELECT ON "mail_campaign_domains" TO rexo_mail;
  END IF;
END
$$;
