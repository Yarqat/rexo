-- Identity: app passwords for mail apps, passkeys, webhooks and single
-- sign-on for administrators.

-- --- App passwords -------------------------------------------------------------

-- Per-organisation sign-in rules. A missing row means the defaults.
CREATE TABLE "organization_identity_settings" (
    "organization_id" UUID NOT NULL,
    -- When true the mailbox password works only in webmail; mail apps need
    -- an app password.
    "require_app_passwords" BOOLEAN NOT NULL DEFAULT false,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "organization_identity_settings_pkey" PRIMARY KEY ("organization_id"),
    CONSTRAINT "organization_identity_settings_organization_id_fkey" FOREIGN KEY ("organization_id")
      REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- Extra passwords a mailbox can sign in to IMAP and SMTP with.
--   kind 'app':     made by the person in webmail settings for one mail app.
--   kind 'webmail': made by webmail at sign-in while the organisation
--                   requires app passwords (webmail then never hands the
--                   mailbox password itself to Dovecot); expires.
CREATE TABLE "mailbox_app_passwords" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "mailbox_id" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    -- The first four characters of the password. Dovecot finds the row with
    -- them, because a passdb query must return at most one row per sign-in.
    "lookup" TEXT NOT NULL,
    -- Bare bcrypt hash ($2b$...); the view adds Dovecot's {BLF-CRYPT} prefix.
    "secret_hash" TEXT NOT NULL,
    -- SHA-256 (hex) of the mailbox's password hash when this row was made.
    -- When the mailbox password changes the two no longer match and the view
    -- leaves the row out, so a changed password also shuts out every app
    -- password made with the old one.
    "password_fingerprint" TEXT NOT NULL,
    "expires_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "mailbox_app_passwords_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "mailbox_app_passwords_mailbox_id_fkey" FOREIGN KEY ("mailbox_id")
      REFERENCES "mailboxes"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "mailbox_app_passwords_kind" CHECK ("kind" IN ('app', 'webmail')),
    CONSTRAINT "mailbox_app_passwords_lookup_format" CHECK ("lookup" ~ '^[a-z0-9]{4}$')
);

CREATE UNIQUE INDEX "mailbox_app_passwords_mailbox_id_lookup_key" ON "mailbox_app_passwords"("mailbox_id", "lookup");
CREATE INDEX "mailbox_app_passwords_expires_at_idx" ON "mailbox_app_passwords"("expires_at");

-- --- Passkeys --------------------------------------------------------------------

-- A WebAuthn credential belongs to exactly one administrator or one mailbox.
CREATE TABLE "webauthn_credentials" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "admin_id" UUID,
    "mailbox_id" UUID,
    -- base64url credential id, as browsers send it.
    "credential_id" TEXT NOT NULL,
    -- COSE public key.
    "public_key" BYTEA NOT NULL,
    "counter" BIGINT NOT NULL DEFAULT 0,
    "transports" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "device_type" TEXT NOT NULL,
    "backed_up" BOOLEAN NOT NULL DEFAULT false,
    "name" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_used_at" TIMESTAMPTZ(6),

    CONSTRAINT "webauthn_credentials_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "webauthn_credentials_admin_id_fkey" FOREIGN KEY ("admin_id")
      REFERENCES "admins"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "webauthn_credentials_mailbox_id_fkey" FOREIGN KEY ("mailbox_id")
      REFERENCES "mailboxes"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "webauthn_credentials_one_owner" CHECK (("admin_id" IS NULL) <> ("mailbox_id" IS NULL))
);

CREATE UNIQUE INDEX "webauthn_credentials_credential_id_key" ON "webauthn_credentials"("credential_id");
CREATE INDEX "webauthn_credentials_admin_id_idx" ON "webauthn_credentials"("admin_id");
CREATE INDEX "webauthn_credentials_mailbox_id_idx" ON "webauthn_credentials"("mailbox_id");

-- --- Webhooks --------------------------------------------------------------------

-- organization_id NULL means server-wide (owners only): every event.
CREATE TABLE "webhook_endpoints" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID,
    "url" TEXT NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "event_types" TEXT[] NOT NULL,
    -- SecretBox ciphertext of the signing secret.
    "secret_enc" TEXT NOT NULL,
    "secret_last4" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "disabled_reason" TEXT,
    "disabled_at" TIMESTAMPTZ(6),
    "consecutive_failures" INTEGER NOT NULL DEFAULT 0,
    "failing_since" TIMESTAMPTZ(6),
    "created_by" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "webhook_endpoints_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "webhook_endpoints_organization_id_fkey" FOREIGN KEY ("organization_id")
      REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "webhook_endpoints_organization_id_idx" ON "webhook_endpoints"("organization_id");

-- One row per event and endpoint. The unique key makes queueing the same
-- event twice a no-op, which is what lets the event reader re-read a window.
CREATE TABLE "webhook_deliveries" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "endpoint_id" UUID NOT NULL,
    -- No foreign key: an event row may outlive or predate cleanups.
    "event_id" UUID NOT NULL,
    "event_type" TEXT NOT NULL,
    "event_created_at" TIMESTAMPTZ(6) NOT NULL,
    -- The JSON body that is sent, fixed when the delivery is queued.
    "payload" JSONB NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "next_attempt_at" TIMESTAMPTZ(6),
    "last_status_code" INTEGER,
    "last_error" TEXT,
    "delivered_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "webhook_deliveries_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "webhook_deliveries_endpoint_id_fkey" FOREIGN KEY ("endpoint_id")
      REFERENCES "webhook_endpoints"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "webhook_deliveries_status" CHECK ("status" IN ('pending', 'delivered', 'failed'))
);

CREATE UNIQUE INDEX "webhook_deliveries_endpoint_id_event_id_key" ON "webhook_deliveries"("endpoint_id", "event_id");
CREATE INDEX "webhook_deliveries_endpoint_id_status_idx" ON "webhook_deliveries"("endpoint_id", "status", "event_created_at");
CREATE INDEX "webhook_deliveries_created_at_idx" ON "webhook_deliveries"("created_at");

-- --- Single sign-on --------------------------------------------------------------

CREATE TABLE "sso_providers" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "kind" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    -- Everything except the secret (issuer, client id, LDAP URL, ...).
    "config" JSONB NOT NULL DEFAULT '{}',
    -- SecretBox ciphertext of the OIDC client secret or LDAP bind password.
    "secret_enc" TEXT,
    "secret_last4" TEXT,
    "auto_provision" BOOLEAN NOT NULL DEFAULT false,
    "provision_organization_id" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "sso_providers_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "sso_providers_kind" CHECK ("kind" IN ('oidc', 'ldap')),
    CONSTRAINT "sso_providers_provision_organization_id_fkey" FOREIGN KEY ("provision_organization_id")
      REFERENCES "organizations"("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- --- Mail views ------------------------------------------------------------------

-- mail_mailboxes: copied from 20261212300100_sharing (the newest migration
-- that touched it), so a shared mailbox still cannot sign in or send itself
-- and mail-rules' can_forward column stays last.
-- The only change: "password" is NULL while the mailbox's organisation
-- requires app passwords, so Dovecot refuses the mailbox password itself and
-- moves on to the app-password passdb (deployment/dovecot/conf.d/40-identity.conf).
-- Webmail then signs in with a credential of kind 'webmail' (see
-- mailbox_app_passwords).
CREATE OR REPLACE VIEW "mail_mailboxes" AS
SELECT
  m."address"::text                              AS "email",
  (CASE WHEN COALESCE(s."require_app_passwords", false) THEN NULL
        ELSE '{BLF-CRYPT}' || m."password_hash" END)::text AS "password",
  (m."quota_mb"::bigint * 1048576)::bigint       AS "quota_bytes",
  COALESCE(m."legacy_maildir", d."id"::text || '/' || m."id"::text || '/')::text AS "maildir",
  (m."can_login" AND NOT m."shared" AND d."verified_at" IS NOT NULL
     AND NOT d."suspended" AND NOT o."suspended") AS "can_login",
  (m."can_send" AND m."can_login" AND NOT m."shared" AND NOT d."suspended" AND NOT o."suspended"
     AND d."verified_at" IS NOT NULL)            AS "can_send",
  COALESCE(ms."allow_external_forwarding", false) AS "can_forward"
FROM "mailboxes" m
JOIN "domains" d ON d."id" = m."domain_id"
JOIN "organizations" o ON o."id" = d."organization_id"
LEFT JOIN "organization_identity_settings" s ON s."organization_id" = o."id"
LEFT JOIN "organization_mail_settings" ms ON ms."organization_id" = d."organization_id";

-- mail_app_passwords: app passwords Dovecot accepts, one row per
-- (email, lookup). Only for mailboxes that can sign in (same rule as
-- mail_mailboxes, so never a shared mailbox), not expired, and made with
-- the current mailbox password.
CREATE VIEW "mail_app_passwords" AS
SELECT
  v."email"                                      AS "email",
  p."lookup"::text                               AS "lookup",
  ('{BLF-CRYPT}' || p."secret_hash")::text       AS "password"
FROM "mailbox_app_passwords" p
JOIN "mailboxes" m ON m."id" = p."mailbox_id"
JOIN "mail_mailboxes" v ON v."email" = m."address"
WHERE v."can_login"
  AND (p."expires_at" IS NULL OR p."expires_at" > now())
  AND p."password_fingerprint" = encode(sha256(convert_to(m."password_hash", 'UTF8')), 'hex');

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'rexo_mail') THEN
    GRANT SELECT ON "mail_domains", "mail_mailboxes", "mail_aliases", "mail_sender_logins" TO rexo_mail;
    GRANT SELECT ON "mail_app_passwords" TO rexo_mail;
  END IF;
END
$$;
