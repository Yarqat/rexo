-- Mailbox access controls: separate sign-in switches for webmail, mail apps
-- (IMAP) and sending from apps (SMTP), and a switch that refuses incoming
-- mail.
--
-- "can_login" stays: it is the mailbox's overall sign-in switch, kept equal
-- to "any of the three switches is on" by the API. A row written by older
-- code with can_login = false still blocks every kind of sign-in, because
-- each per-channel column in the view below requires it too.

ALTER TABLE "mailboxes"
  ADD COLUMN "login_webmail" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN "login_imap" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN "login_smtp" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN "can_receive" BOOLEAN NOT NULL DEFAULT true;

-- A mailbox that could not sign in before cannot sign in anywhere now.
UPDATE "mailboxes"
SET "login_webmail" = false, "login_imap" = false, "login_smtp" = false
WHERE NOT "can_login";

-- mail_mailboxes: copied from 20261212800100_identity (the newest migration
-- that touched it). The existing columns are unchanged except can_login,
-- which is now also false when all three sign-in switches are off. Four
-- columns are added at the end:
--   can_webmail, can_imap, can_smtp: the sign-in switches, with the same
--     conditions as can_login (Dovecot's access_controls passdb in
--     dovecot.conf reads them);
--   can_receive: false refuses incoming mail (through mail_receive_refused,
--     which Postfix reads).
CREATE OR REPLACE VIEW "mail_mailboxes" AS
SELECT
  m."address"::text                              AS "email",
  (CASE WHEN COALESCE(s."require_app_passwords", false) THEN NULL
        ELSE '{BLF-CRYPT}' || m."password_hash" END)::text AS "password",
  (m."quota_mb"::bigint * 1048576)::bigint       AS "quota_bytes",
  COALESCE(m."legacy_maildir", d."id"::text || '/' || m."id"::text || '/')::text AS "maildir",
  (m."can_login" AND (m."login_webmail" OR m."login_imap" OR m."login_smtp")
     AND NOT m."shared" AND d."verified_at" IS NOT NULL
     AND NOT d."suspended" AND NOT o."suspended") AS "can_login",
  (m."can_send" AND m."can_login" AND NOT m."shared" AND NOT d."suspended" AND NOT o."suspended"
     AND d."verified_at" IS NOT NULL)            AS "can_send",
  COALESCE(ms."allow_external_forwarding", false) AS "can_forward",
  (m."can_login" AND m."login_webmail" AND NOT m."shared" AND d."verified_at" IS NOT NULL
     AND NOT d."suspended" AND NOT o."suspended") AS "can_webmail",
  (m."can_login" AND m."login_imap" AND NOT m."shared" AND d."verified_at" IS NOT NULL
     AND NOT d."suspended" AND NOT o."suspended") AS "can_imap",
  (m."can_login" AND m."login_smtp" AND NOT m."shared" AND d."verified_at" IS NOT NULL
     AND NOT d."suspended" AND NOT o."suspended") AS "can_smtp",
  m."can_receive"                                AS "can_receive"
FROM "mailboxes" m
JOIN "domains" d ON d."id" = m."domain_id"
JOIN "organizations" o ON o."id" = d."organization_id"
LEFT JOIN "organization_identity_settings" s ON s."organization_id" = o."id"
LEFT JOIN "organization_mail_settings" ms ON ms."organization_id" = d."organization_id";

-- mail_receive_refused: addresses Postfix refuses during the SMTP
-- conversation (receive-refused.cf in deployment/postfix/entrypoint.sh).
--   1. Mailboxes whose "Receive mail" switch is off.
--   2. Aliases and groups whose every destination is such a mailbox. When
--      only some destinations refuse, the alias still takes the mail and
--      Postfix leaves the refusing ones out when it expands it (aliases.cf).
--      A destination that is not a mailbox here (another alias, a group, an
--      address elsewhere) counts as accepting.
-- Catch-alls ("@domain") are never listed: Postfix never asks for them here,
-- and an address that only the catch-all would take is refused as unknown
-- when every catch-all destination refuses.
CREATE VIEW "mail_receive_refused" AS
SELECT m."address"::text AS "address"
FROM "mailboxes" m
WHERE NOT m."can_receive"
UNION ALL
SELECT a."source"::text AS "address"
FROM "mail_aliases" a
LEFT JOIN "mailboxes" m ON m."address" = a."destination"
WHERE a."source" <> a."destination"
  AND a."source" NOT LIKE '@%'
GROUP BY a."source"
HAVING bool_and(COALESCE(NOT m."can_receive", false));

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'rexo_mail') THEN
    GRANT SELECT ON "mail_domains", "mail_mailboxes", "mail_aliases", "mail_sender_logins" TO rexo_mail;
    GRANT SELECT ON "mail_app_passwords" TO rexo_mail;
    GRANT SELECT ON "mail_receive_refused" TO rexo_mail;
  END IF;
END
$$;
