-- Forwarding to other servers, per organisation.
--
-- Aliases may now deliver to addresses outside the organisation (Postfix
-- rewrites the sender with SRS so the forwarded mail still passes SPF), but
-- only where the organisation has switched that on. Filters in webmail
-- (Sieve redirect) follow the same switch.
CREATE TABLE "organization_mail_settings" (
    "organization_id" UUID NOT NULL,
    "allow_external_forwarding" BOOLEAN NOT NULL DEFAULT false,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "organization_mail_settings_pkey" PRIMARY KEY ("organization_id")
);

ALTER TABLE "organization_mail_settings" ADD CONSTRAINT "organization_mail_settings_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Aliases saved by the first release could point outside the organisation,
-- and they deliver today. The switch starts on for those organisations so
-- an upgrade does not quietly stop mail that is being forwarded now.
INSERT INTO "organization_mail_settings" ("organization_id", "allow_external_forwarding")
SELECT DISTINCT d."organization_id", true
FROM "aliases" a
JOIN "domains" d ON d."id" = a."domain_id"
CROSS JOIN LATERAL unnest(a."destinations") AS dest(destination)
WHERE NOT EXISTS (
  SELECT 1 FROM "domains" dd
  WHERE dd."name" = substring(dest.destination FROM '@([^@]*)$')
    AND dd."organization_id" = d."organization_id"
)
ON CONFLICT ("organization_id") DO NOTHING;

-- mail_aliases: copied from 20261211000300_catch_all_same_org. The only
-- change: a destination outside the alias's own organisation is listed only
-- while that organisation allows forwarding to other servers. Turning the
-- switch off therefore stops existing forwards at once, in Postfix itself.
CREATE OR REPLACE VIEW "mail_aliases" AS
SELECT a."source"::text AS "source", dest.destination::text AS "destination"
FROM "aliases" a
JOIN "domains" d ON d."id" = a."domain_id"
JOIN "organizations" o ON o."id" = d."organization_id"
LEFT JOIN "organization_mail_settings" s ON s."organization_id" = d."organization_id"
CROSS JOIN LATERAL unnest(a."destinations") AS dest(destination)
WHERE d."verified_at" IS NOT NULL
  AND NOT d."suspended"
  AND NOT o."suspended"
  AND (
    a."local_part" <> ''
    OR (
      d."catch_all_enabled"
      AND EXISTS (
        SELECT 1
        FROM "mailboxes" m
        JOIN "domains" md ON md."id" = m."domain_id"
        WHERE m."address" = dest.destination
          AND md."organization_id" = d."organization_id"
      )
    )
  )
  AND (
    COALESCE(s."allow_external_forwarding", false)
    OR EXISTS (
      SELECT 1 FROM "domains" od
      WHERE od."name" = substring(dest.destination FROM '@([^@]*)$')
        AND od."organization_id" = d."organization_id"
    )
  )
UNION ALL
SELECT m."address"::text AS "source", m."address"::text AS "destination"
FROM "mailboxes" m
JOIN "domains" d ON d."id" = m."domain_id"
JOIN "organizations" o ON o."id" = d."organization_id"
WHERE d."verified_at" IS NOT NULL
  AND NOT d."suspended"
  AND NOT o."suspended"
  AND d."catch_all_enabled"
  AND EXISTS (
    SELECT 1 FROM "aliases" c WHERE c."domain_id" = d."id" AND c."local_part" = ''
  );

-- mail_mailboxes: copied from 20261211000400_maildir_by_id with one column
-- added at the end. can_forward tells Dovecot whether this mailbox's own
-- filters may forward (Sieve redirect); it follows the organisation's
-- forwarding switch. The existing columns are unchanged.
CREATE OR REPLACE VIEW "mail_mailboxes" AS
SELECT
  m."address"::text                              AS "email",
  ('{BLF-CRYPT}' || m."password_hash")::text     AS "password",
  (m."quota_mb"::bigint * 1048576)::bigint       AS "quota_bytes",
  COALESCE(m."legacy_maildir", d."id"::text || '/' || m."id"::text || '/')::text AS "maildir",
  (m."can_login" AND d."verified_at" IS NOT NULL
     AND NOT d."suspended" AND NOT o."suspended") AS "can_login",
  (m."can_send" AND m."can_login" AND NOT d."suspended" AND NOT o."suspended"
     AND d."verified_at" IS NOT NULL)            AS "can_send",
  COALESCE(s."allow_external_forwarding", false) AS "can_forward"
FROM "mailboxes" m
JOIN "domains" d ON d."id" = m."domain_id"
JOIN "organizations" o ON o."id" = d."organization_id"
LEFT JOIN "organization_mail_settings" s ON s."organization_id" = d."organization_id";

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'rexo_mail') THEN
    GRANT SELECT ON "mail_domains", "mail_mailboxes", "mail_aliases", "mail_sender_logins" TO rexo_mail;
  END IF;
END
$$;
