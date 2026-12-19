-- The four read-only views Postfix and Dovecot use (CONTRACTS.md section 5).
-- They are the only thing the mail services may read, so every rule about
-- who can receive, sign in or send is decided here, in one place.

-- Lowercase is enforced by the API; these constraints make sure nothing else
-- can put a mixed-case or duplicate address into the mail path.
ALTER TABLE "domains" ADD CONSTRAINT "domains_name_lowercase" CHECK ("name" = lower("name"));
ALTER TABLE "mailboxes" ADD CONSTRAINT "mailboxes_address_lowercase" CHECK ("address" = lower("address"));
ALTER TABLE "mailboxes" ADD CONSTRAINT "mailboxes_quota_not_negative" CHECK ("quota_mb" >= 0);
ALTER TABLE "aliases" ADD CONSTRAINT "aliases_source_lowercase" CHECK ("source" = lower("source"));
ALTER TABLE "aliases" ADD CONSTRAINT "aliases_has_destination" CHECK (cardinality("destinations") >= 1);

-- Domains that may receive mail: verified, not suspended, organisation not suspended.
CREATE VIEW "mail_domains" AS
SELECT d."name"::text AS "domain"
FROM "domains" d
JOIN "organizations" o ON o."id" = d."organization_id"
WHERE d."verified_at" IS NOT NULL
  AND NOT d."suspended"
  AND NOT o."suspended";

-- One row per mailbox. Suspended mailboxes stay listed with can_login = false
-- so Dovecot can tell "disabled" from "unknown user".
CREATE VIEW "mail_mailboxes" AS
SELECT
  m."address"::text                              AS "email",
  ('{BLF-CRYPT}' || m."password_hash")::text     AS "password",
  (m."quota_mb"::bigint * 1048576)::bigint       AS "quota_bytes",
  (d."name" || '/' || m."local_part" || '/')::text AS "maildir",
  (m."can_login" AND NOT d."suspended" AND NOT o."suspended") AS "can_login",
  (m."can_send" AND m."can_login" AND NOT d."suspended" AND NOT o."suspended"
     AND d."verified_at" IS NOT NULL)            AS "can_send"
FROM "mailboxes" m
JOIN "domains" d ON d."id" = m."domain_id"
JOIN "organizations" o ON o."id" = d."organization_id";

-- Address rewriting, one row per source/destination pair, for domains that
-- may receive mail. A catch-all ("@domain") is listed only while the domain
-- has catch-all switched on. Postfix prefers a catch-all over the mailbox
-- table, so domains with a catch-all also get one identity row per mailbox;
-- without it the catch-all would swallow mail for real mailboxes.
CREATE VIEW "mail_aliases" AS
SELECT a."source"::text AS "source", dest.destination::text AS "destination"
FROM "aliases" a
JOIN "domains" d ON d."id" = a."domain_id"
JOIN "organizations" o ON o."id" = d."organization_id"
CROSS JOIN LATERAL unnest(a."destinations") AS dest(destination)
WHERE d."verified_at" IS NOT NULL
  AND NOT d."suspended"
  AND NOT o."suspended"
  AND (a."local_part" <> '' OR d."catch_all_enabled")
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

-- Who may send as which address: a mailbox as itself, and as any alias that
-- points straight at it. Mailboxes that may not send are left out, so
-- Postfix's reject_sender_login_mismatch refuses them. An alias only grants
-- send-as inside its own organisation; otherwise one tenant could point an
-- alias at another tenant's mailbox and let it send under the first tenant's
-- name. Catch-alls never grant send-as.
CREATE VIEW "mail_sender_logins" AS
SELECT m."address"::text AS "sender", m."address"::text AS "login"
FROM "mailboxes" m
JOIN "domains" d ON d."id" = m."domain_id"
JOIN "organizations" o ON o."id" = d."organization_id"
WHERE m."can_send" AND m."can_login"
  AND NOT d."suspended" AND NOT o."suspended"
  AND d."verified_at" IS NOT NULL
UNION
SELECT a."source"::text AS "sender", m."address"::text AS "login"
FROM "aliases" a
JOIN "domains" ad ON ad."id" = a."domain_id"
JOIN "organizations" ao ON ao."id" = ad."organization_id"
CROSS JOIN LATERAL unnest(a."destinations") AS dest(destination)
JOIN "mailboxes" m ON m."address" = dest.destination
JOIN "domains" md ON md."id" = m."domain_id"
JOIN "organizations" mo ON mo."id" = md."organization_id"
WHERE a."local_part" <> ''
  AND ad."organization_id" = md."organization_id"
  AND ad."verified_at" IS NOT NULL AND NOT ad."suspended" AND NOT ao."suspended"
  AND md."verified_at" IS NOT NULL AND NOT md."suspended" AND NOT mo."suspended"
  AND m."can_send" AND m."can_login";

-- The mail role is created by deployment/postgres/init. It may not exist in
-- development or tests, so the grant is conditional.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'rexo_mail') THEN
    GRANT SELECT ON "mail_domains", "mail_mailboxes", "mail_aliases", "mail_sender_logins" TO rexo_mail;
  END IF;
END
$$;
