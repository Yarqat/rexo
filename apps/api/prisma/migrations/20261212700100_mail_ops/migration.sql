-- mail-ops: MTA-STS policies, DMARC and TLS reports, held mail (quarantine)
-- and outbound relays. Every per-domain row goes when its domain goes.

-- MTA-STS policy per domain. "none" is the mode for withdrawing a policy:
-- senders are told to forget it before it is switched off.
CREATE TABLE "mta_sts_policies" (
    "domain_id" UUID NOT NULL,
    "mode" TEXT NOT NULL DEFAULT 'off',
    "extra_mx" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "mta_sts_policies_pkey" PRIMARY KEY ("domain_id"),
    CONSTRAINT "mta_sts_policies_mode_check" CHECK ("mode" IN ('off', 'testing', 'enforce', 'none')),
    CONSTRAINT "mta_sts_policies_domain_id_fkey" FOREIGN KEY ("domain_id") REFERENCES "domains"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- One DMARC aggregate report as received; the rows below hold its records.
-- (domain, reporter, report id) is unique so a report sent twice is stored once.
CREATE TABLE "dmarc_reports" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "domain_id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "reporter_org" TEXT NOT NULL,
    "reporter_email" TEXT NOT NULL DEFAULT '',
    "report_id" TEXT NOT NULL,
    "range_begin" TIMESTAMPTZ(6) NOT NULL,
    "range_end" TIMESTAMPTZ(6) NOT NULL,
    "policy_domain" TEXT NOT NULL,
    "policy_p" TEXT NOT NULL DEFAULT '',
    "policy_sp" TEXT NOT NULL DEFAULT '',
    "policy_adkim" TEXT NOT NULL DEFAULT '',
    "policy_aspf" TEXT NOT NULL DEFAULT '',
    "policy_pct" INTEGER,
    "messages" INTEGER NOT NULL DEFAULT 0,
    "passed" INTEGER NOT NULL DEFAULT 0,
    "failed" INTEGER NOT NULL DEFAULT 0,
    "received_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "dmarc_reports_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "dmarc_reports_domain_id_fkey" FOREIGN KEY ("domain_id") REFERENCES "domains"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "dmarc_reports_domain_id_reporter_org_report_id_key" ON "dmarc_reports"("domain_id", "reporter_org", "report_id");
CREATE INDEX "dmarc_reports_domain_id_range_begin_idx" ON "dmarc_reports"("domain_id", "range_begin");
CREATE INDEX "dmarc_reports_received_at_idx" ON "dmarc_reports"("received_at");

-- One row per <record> of a report: a sending address and what happened to
-- its messages. "day" is the report's start date, for daily totals.
CREATE TABLE "dmarc_report_records" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "report_id" UUID NOT NULL,
    "domain_id" UUID NOT NULL,
    "day" DATE NOT NULL,
    "source_ip" TEXT NOT NULL,
    "count" INTEGER NOT NULL,
    "disposition" TEXT NOT NULL DEFAULT '',
    "dkim_aligned" BOOLEAN NOT NULL DEFAULT false,
    "spf_aligned" BOOLEAN NOT NULL DEFAULT false,
    "header_from" TEXT NOT NULL DEFAULT '',
    "envelope_from" TEXT NOT NULL DEFAULT '',
    "dkim_domain" TEXT NOT NULL DEFAULT '',
    "dkim_result" TEXT NOT NULL DEFAULT '',
    "spf_domain" TEXT NOT NULL DEFAULT '',
    "spf_result" TEXT NOT NULL DEFAULT '',

    CONSTRAINT "dmarc_report_records_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "dmarc_report_records_report_id_fkey" FOREIGN KEY ("report_id") REFERENCES "dmarc_reports"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "dmarc_report_records_domain_id_day_idx" ON "dmarc_report_records"("domain_id", "day");
CREATE INDEX "dmarc_report_records_report_id_idx" ON "dmarc_report_records"("report_id");

-- One TLS report (RFC 8460), summarised: totals and the failure kinds seen.
CREATE TABLE "tls_reports" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "domain_id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "reporter_org" TEXT NOT NULL,
    "reporter_contact" TEXT NOT NULL DEFAULT '',
    "report_id" TEXT NOT NULL,
    "range_start" TIMESTAMPTZ(6) NOT NULL,
    "range_end" TIMESTAMPTZ(6) NOT NULL,
    "success" INTEGER NOT NULL DEFAULT 0,
    "failure" INTEGER NOT NULL DEFAULT 0,
    "policies" JSONB NOT NULL DEFAULT '[]',
    "received_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "tls_reports_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "tls_reports_domain_id_fkey" FOREIGN KEY ("domain_id") REFERENCES "domains"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "tls_reports_domain_id_reporter_org_report_id_key" ON "tls_reports"("domain_id", "reporter_org", "report_id");
CREATE INDEX "tls_reports_domain_id_range_start_idx" ON "tls_reports"("domain_id", "range_start");
CREATE INDEX "tls_reports_received_at_idx" ON "tls_reports"("received_at");

-- What a domain does with mail Rspamd would refuse as spam.
CREATE TABLE "quarantine_policies" (
    "domain_id" UUID NOT NULL,
    "mode" TEXT NOT NULL DEFAULT 'refuse',
    "user_release" BOOLEAN NOT NULL DEFAULT false,
    "digest" BOOLEAN NOT NULL DEFAULT false,
    "retention_days" INTEGER NOT NULL DEFAULT 14,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "quarantine_policies_pkey" PRIMARY KEY ("domain_id"),
    CONSTRAINT "quarantine_policies_mode_check" CHECK ("mode" IN ('refuse', 'hold')),
    CONSTRAINT "quarantine_policies_retention_check" CHECK ("retention_days" BETWEEN 1 AND 30),
    CONSTRAINT "quarantine_policies_domain_id_fkey" FOREIGN KEY ("domain_id") REFERENCES "domains"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- A message Postfix holds for review, and what became of it. The message
-- itself stays in Postfix's hold queue; this is the index the admin panel
-- lists. Postfix reuses short queue ids over time, so an id is unique only
-- among messages still held.
CREATE TABLE "quarantine_messages" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "queue_id" TEXT NOT NULL,
    "domain_id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "sender" TEXT NOT NULL DEFAULT '',
    "recipients" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "subject" TEXT NOT NULL DEFAULT '',
    "score" DOUBLE PRECISION,
    "size" INTEGER NOT NULL DEFAULT 0,
    "received_at" TIMESTAMPTZ(6) NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'held',
    "decided_at" TIMESTAMPTZ(6),
    "decided_by" TEXT,
    "digest_sent_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "quarantine_messages_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "quarantine_messages_status_check" CHECK ("status" IN ('held', 'released', 'deleted', 'expired', 'gone')),
    CONSTRAINT "quarantine_messages_domain_id_fkey" FOREIGN KEY ("domain_id") REFERENCES "domains"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "quarantine_messages_held_queue_id_key" ON "quarantine_messages"("queue_id") WHERE "status" = 'held';
CREATE INDEX "quarantine_messages_domain_id_status_received_at_idx" ON "quarantine_messages"("domain_id", "status", "received_at");
CREATE INDEX "quarantine_messages_organization_id_status_idx" ON "quarantine_messages"("organization_id", "status");

-- Outbound relay (smarthost): one for the whole server (domain_id NULL) and
-- at most one per domain. The password is sealed with REXO_SECRET_KEY.
CREATE TABLE "relay_hosts" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "domain_id" UUID,
    "host" TEXT NOT NULL,
    "port" INTEGER NOT NULL,
    "tls_mode" TEXT NOT NULL,
    "username" TEXT,
    "password_enc" TEXT,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "last_test_at" TIMESTAMPTZ(6),
    "last_test_ok" BOOLEAN,
    "last_test_message" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "relay_hosts_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "relay_hosts_tls_mode_check" CHECK ("tls_mode" IN ('starttls', 'tls')),
    CONSTRAINT "relay_hosts_port_check" CHECK ("port" BETWEEN 1 AND 65535),
    CONSTRAINT "relay_hosts_domain_id_fkey" FOREIGN KEY ("domain_id") REFERENCES "domains"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "relay_hosts_domain_id_key" ON "relay_hosts"("domain_id");
-- At most one server-wide relay.
CREATE UNIQUE INDEX "relay_hosts_server_key" ON "relay_hosts"((true)) WHERE "domain_id" IS NULL;
