-- A mailbox's folder on disk used to be <domain>/<local part>/. Deleting a
-- mailbox or domain leaves its mail on disk, so whoever later added the same
-- domain name (in any organisation, even before verifying it) and the same
-- local part opened the old mail. Folders are now named after the domain's
-- and mailbox's ids, which are never reused: <domain id>/<mailbox id>/.
--
-- Mailboxes that exist at upgrade time keep the folder their mail is already
-- in, recorded in legacy_maildir. Nothing else ever writes that column, so a
-- mailbox created from now on always gets a fresh folder.
ALTER TABLE "mailboxes" ADD COLUMN "legacy_maildir" TEXT;

UPDATE "mailboxes" m
SET "legacy_maildir" = d."name" || '/' || m."local_part" || '/'
FROM "domains" d
WHERE d."id" = m."domain_id";

-- Sign-in now also needs the domain to be verified. Until then nobody has
-- shown they own the name, and a mailbox on it must not be usable.
-- Same columns, names and types as before, so Dovecot's queries are unchanged.
CREATE OR REPLACE VIEW "mail_mailboxes" AS
SELECT
  m."address"::text                              AS "email",
  ('{BLF-CRYPT}' || m."password_hash")::text     AS "password",
  (m."quota_mb"::bigint * 1048576)::bigint       AS "quota_bytes",
  COALESCE(m."legacy_maildir", d."id"::text || '/' || m."id"::text || '/')::text AS "maildir",
  (m."can_login" AND d."verified_at" IS NOT NULL
     AND NOT d."suspended" AND NOT o."suspended") AS "can_login",
  (m."can_send" AND m."can_login" AND NOT d."suspended" AND NOT o."suspended"
     AND d."verified_at" IS NOT NULL)            AS "can_send"
FROM "mailboxes" m
JOIN "domains" d ON d."id" = m."domain_id"
JOIN "organizations" o ON o."id" = d."organization_id";

-- CREATE OR REPLACE keeps the view's existing grants; granting again keeps
-- this migration correct on its own, as the first view migration does.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'rexo_mail') THEN
    GRANT SELECT ON "mail_domains", "mail_mailboxes", "mail_aliases", "mail_sender_logins" TO rexo_mail;
  END IF;
END
$$;
