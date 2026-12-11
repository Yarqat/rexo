-- AI drafting: provider credentials, per-domain settings and training,
-- per-organisation monthly limits, and usage totals (counts only, never
-- message content). Everything is off until an administrator turns it on
-- for a domain.

-- A provider an administrator has set up. organization_id is NULL for a
-- server-wide provider (owner only); otherwise it belongs to one
-- organisation. The key is stored encrypted (SecretBox) and never returned.
CREATE TABLE "ai_providers" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID,
    "kind" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "api_key_enc" TEXT,
    "api_key_last4" TEXT,
    "base_url" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ai_providers_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "ai_providers_organization_id_idx" ON "ai_providers"("organization_id");

ALTER TABLE "ai_providers" ADD CONSTRAINT "ai_providers_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- One row per domain that has ever had AI settings. No row means off.
CREATE TABLE "ai_domain_settings" (
    "domain_id" UUID NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "provider_id" UUID,
    "model" TEXT NOT NULL DEFAULT '',
    "learn_from_sent" BOOLEAN NOT NULL DEFAULT false,
    "learn_from_sent_count" INTEGER NOT NULL DEFAULT 10,
    "tone" TEXT NOT NULL DEFAULT '',
    "signature" TEXT NOT NULL DEFAULT '',
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ai_domain_settings_pkey" PRIMARY KEY ("domain_id")
);

CREATE INDEX "ai_domain_settings_provider_id_idx" ON "ai_domain_settings"("provider_id");

ALTER TABLE "ai_domain_settings" ADD CONSTRAINT "ai_domain_settings_domain_id_fkey" FOREIGN KEY ("domain_id") REFERENCES "domains"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ai_domain_settings" ADD CONSTRAINT "ai_domain_settings_provider_id_fkey" FOREIGN KEY ("provider_id") REFERENCES "ai_providers"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Canned replies a domain's users can insert, and the assistant may draw on.
CREATE TABLE "ai_saved_answers" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "domain_id" UUID NOT NULL,
    "title" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ai_saved_answers_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "ai_saved_answers_domain_id_idx" ON "ai_saved_answers"("domain_id");

ALTER TABLE "ai_saved_answers" ADD CONSTRAINT "ai_saved_answers_domain_id_fkey" FOREIGN KEY ("domain_id") REFERENCES "domains"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Example replies showing how the domain writes (optionally with the message they answered).
CREATE TABLE "ai_example_replies" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "domain_id" UUID NOT NULL,
    "incoming" TEXT NOT NULL DEFAULT '',
    "reply" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ai_example_replies_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "ai_example_replies_domain_id_idx" ON "ai_example_replies"("domain_id");

ALTER TABLE "ai_example_replies" ADD CONSTRAINT "ai_example_replies_domain_id_fkey" FOREIGN KEY ("domain_id") REFERENCES "domains"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Monthly limits set by the owner for one organisation. No row: the
-- server-wide default (settings key "ai.default_limits") applies. NULL in a
-- column means no limit.
CREATE TABLE "ai_org_limits" (
    "organization_id" UUID NOT NULL,
    "monthly_requests" INTEGER,
    "monthly_tokens" BIGINT,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ai_org_limits_pkey" PRIMARY KEY ("organization_id")
);

ALTER TABLE "ai_org_limits" ADD CONSTRAINT "ai_org_limits_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Totals per organisation, domain and calendar month (UTC). Counts and
-- token totals only. A deleted domain keeps its rows (domain_id becomes
-- NULL, the name stays) so the organisation's monthly total is unchanged.
CREATE TABLE "ai_usage" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "domain_id" UUID,
    "domain_name" TEXT NOT NULL,
    "month" DATE NOT NULL,
    "requests" INTEGER NOT NULL DEFAULT 0,
    "failed_requests" INTEGER NOT NULL DEFAULT 0,
    "input_tokens" BIGINT NOT NULL DEFAULT 0,
    "output_tokens" BIGINT NOT NULL DEFAULT 0,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ai_usage_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "ai_usage_organization_id_domain_id_month_key" ON "ai_usage"("organization_id", "domain_id", "month");
CREATE INDEX "ai_usage_month_idx" ON "ai_usage"("month");

ALTER TABLE "ai_usage" ADD CONSTRAINT "ai_usage_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ai_usage" ADD CONSTRAINT "ai_usage_domain_id_fkey" FOREIGN KEY ("domain_id") REFERENCES "domains"("id") ON DELETE SET NULL ON UPDATE CASCADE;
