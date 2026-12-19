-- Encrypted storage (zero-access encryption at rest) with Dovecot's
-- mail_crypt plugin, folder keys and a user key protected by a password.
--
-- How the keys fit together (deployment/dovecot/conf.d/35-encrypted-storage.conf
-- has the Dovecot side):
--
--   - Dovecot keeps, per mailbox, an EC key pair (the "user key") in the
--     mailbox's dovecot-attributes file. New mail is encrypted to folder keys
--     that are encrypted to the user key's public half, so delivery never
--     needs a password.
--   - The user key's private half is encrypted by Dovecot with a random
--     mailbox secret, K (64 hex characters). K is never stored as is.
--   - K is stored wrapped (pgp_sym_encrypt, AES-256, iterated and salted
--     SHA-256) once per credential that may open the mail: the mailbox
--     password, each app password, and the person's recovery key. Each wrap
--     is keyed with SHA-256 (hex) of that credential, which is exactly what
--     Dovecot computes as %{password | sha256} at sign-in.
--   - At an IMAP sign-in Dovecot's passdb query unwraps K with
--     rexo_mail_crypt_unwrap() and hands it to the mail process as
--     crypt_user_key_password. A wrong password unwraps nothing.
--
-- Changing the password only re-wraps K. An administrator's password reset
-- cannot re-wrap it (the old password is unknown): the password wrap is
-- dropped and only the recovery key can bring the mail back.
--
-- Nothing changes for a mailbox without keys: the views below return no
-- row for it, so Dovecot gets no extra settings and loads no extra plugin.

-- pgcrypto is a trusted extension (PostgreSQL 13+): the database owner, the
-- API's own role, may create it.
CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA public;

-- --- Tables -------------------------------------------------------------------

-- Per-organisation switch. No row means off.
CREATE TABLE "organization_encryption_settings" (
    "organization_id" UUID NOT NULL,
    "encrypted_storage" BOOLEAN NOT NULL DEFAULT false,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "organization_encryption_settings_pkey" PRIMARY KEY ("organization_id"),
    CONSTRAINT "organization_encryption_settings_organization_id_fkey" FOREIGN KEY ("organization_id")
      REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- Per-mailbox choice and key state. No row means "follow the organisation,
-- no keys yet".
CREATE TABLE "mailbox_encryption" (
    "mailbox_id" UUID NOT NULL,
    -- NULL follows the organisation; 'on' or 'off' is this mailbox's own choice.
    "choice" TEXT,
    -- SHA-256 (hex) of 'rexo-mail-crypt-check:' || K. Set when Dovecot holds
    -- keys for this mailbox; lets the API tell a right K from a wrong one.
    "key_check" TEXT,
    -- K wrapped with the mailbox password. NULL after an administrator reset.
    "password_wrap" BYTEA,
    -- K wrapped with the recovery key the person was shown.
    "recovery_wrap" BYTEA,
    -- When the person said they saved the recovery key.
    "recovery_saved_at" TIMESTAMPTZ(6),
    "keys_created_at" TIMESTAMPTZ(6),
    -- Set by an administrator's password reset; cleared by the recovery key.
    "locked_at" TIMESTAMPTZ(6),
    -- How many times new keys replaced lost ones ("start over").
    "generation" INTEGER NOT NULL DEFAULT 0,
    -- The latest "encrypt existing mail" job: id, state, detail, times.
    "existing_job" JSONB,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "mailbox_encryption_pkey" PRIMARY KEY ("mailbox_id"),
    CONSTRAINT "mailbox_encryption_mailbox_id_fkey" FOREIGN KEY ("mailbox_id")
      REFERENCES "mailboxes"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "mailbox_encryption_choice" CHECK ("choice" IS NULL OR "choice" IN ('on', 'off')),
    CONSTRAINT "mailbox_encryption_check_format" CHECK ("key_check" IS NULL OR "key_check" ~ '^[0-9a-f]{64}$'),
    CONSTRAINT "mailbox_encryption_wraps_need_keys" CHECK ("key_check" IS NOT NULL OR ("password_wrap" IS NULL AND "recovery_wrap" IS NULL))
);

-- K wrapped with this app password (or webmail sign-in credential), so mail
-- apps can open encrypted mail too. NULL for mailboxes without keys.
ALTER TABLE "mailbox_app_passwords" ADD COLUMN "key_wrap" BYTEA;

-- --- Unwrapping ---------------------------------------------------------------

-- Returns K, or NULL for a wrong secret, a missing wrap or damaged data. Never
-- raises: an error would fail the whole sign-in query and could put the
-- statement (which holds the hashed password) in the server log.
CREATE FUNCTION "rexo_mail_crypt_unwrap"(wrap BYTEA, secret TEXT) RETURNS TEXT
LANGUAGE plpgsql
STABLE
STRICT
SET search_path = public, pg_temp
AS $$
DECLARE
  k TEXT;
BEGIN
  k := pgp_sym_decrypt(wrap, secret);
  IF k ~ '^[0-9a-f]{64}$' THEN
    RETURN k;
  END IF;
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RETURN NULL;
END
$$;

-- --- Views for Dovecot ----------------------------------------------------------

-- One row per mailbox that has keys. Dovecot's passdb and userdb queries
-- (deployment/dovecot/dovecot.conf) join it to mail_mailboxes:
--   password_wrap    unwrapped at an IMAP sign-in into crypt_user_key_password
--   write_algorithm  crypt_write_algorithm: set while encryption is on, NULL
--                    when it was turned off (new mail is then stored as it
--                    comes, and earlier encrypted mail stays readable)
-- A shared mailbox never has keys (nobody signs in to it).
CREATE VIEW "mail_crypt_users" AS
SELECT
  m."address"::text AS "email",
  e."password_wrap" AS "password_wrap",
  (CASE
     WHEN NOT m."shared" AND (CASE e."choice" WHEN 'on' THEN true WHEN 'off' THEN false
                                ELSE COALESCE(s."encrypted_storage", false) END)
     THEN 'aes-256-gcm-sha256'
   END)::text AS "write_algorithm"
FROM "mailbox_encryption" e
JOIN "mailboxes" m ON m."id" = e."mailbox_id"
JOIN "domains" d ON d."id" = m."domain_id"
LEFT JOIN "organization_encryption_settings" s ON s."organization_id" = d."organization_id"
WHERE e."key_check" IS NOT NULL;

-- mail_app_passwords: copied from 20261212800100_identity (the only migration
-- that made it). Added: key_wrap, last, for the second passdb's
-- crypt_user_key_password.
CREATE OR REPLACE VIEW "mail_app_passwords" AS
SELECT
  v."email"                                      AS "email",
  p."lookup"::text                               AS "lookup",
  ('{BLF-CRYPT}' || p."secret_hash")::text       AS "password",
  p."key_wrap"                                   AS "key_wrap"
FROM "mailbox_app_passwords" p
JOIN "mailboxes" m ON m."id" = p."mailbox_id"
JOIN "mail_mailboxes" v ON v."email" = m."address"
WHERE v."can_login"
  AND (p."expires_at" IS NULL OR p."expires_at" > now())
  AND p."password_fingerprint" = encode(sha256(convert_to(m."password_hash", 'UTF8')), 'hex');

-- mail_acl: copied from 20261212300100_sharing (the only migration that made
-- it). Two changes, because Dovecot cannot share mail_crypt keys between
-- Rexo mailboxes:
--   - A mailbox with encryption keys is never opened by anyone else: its mail
--     is encrypted to its own keys, so delegates would only see unreadable
--     data. Its rows are left out.
--   - A mailbox with keys may still read a shared mailbox, but only read
--     ('lrws'): whatever it saved there would be encrypted to its own keys
--     and nobody else could open it.
CREATE OR REPLACE VIEW "mail_acl" AS
SELECT owner."address"::text AS "owner",
       grantee."address"::text AS "grantee",
       (CASE WHEN gr."can_write" AND NOT EXISTS (
               SELECT 1 FROM "mailbox_encryption" ge
               WHERE ge."mailbox_id" = grantee."id" AND ge."key_check" IS NOT NULL)
             THEN 'lrwstipekx' ELSE 'lrws' END)::text AS "rights"
FROM "mailbox_grants" gr
JOIN "mailboxes" owner ON owner."id" = gr."mailbox_id"
JOIN "domains" od ON od."id" = owner."domain_id"
JOIN "organizations" oo ON oo."id" = od."organization_id"
JOIN "mailboxes" grantee ON grantee."id" = gr."grantee_id"
JOIN "domains" gd ON gd."id" = grantee."domain_id"
JOIN "organizations" go ON go."id" = gd."organization_id"
WHERE gr."can_read"
  AND od."organization_id" = gd."organization_id"
  AND od."verified_at" IS NOT NULL AND NOT od."suspended" AND NOT oo."suspended"
  AND gd."verified_at" IS NOT NULL AND NOT gd."suspended" AND NOT go."suspended"
  AND grantee."can_login" AND NOT grantee."shared"
  AND NOT EXISTS (
    SELECT 1 FROM "mailbox_encryption" oe
    WHERE oe."mailbox_id" = owner."id" AND oe."key_check" IS NOT NULL);

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'rexo_mail') THEN
    GRANT SELECT ON "mail_crypt_users" TO rexo_mail;
    GRANT SELECT ON "mail_app_passwords", "mail_acl" TO rexo_mail;
    GRANT EXECUTE ON FUNCTION "rexo_mail_crypt_unwrap"(BYTEA, TEXT) TO rexo_mail;
  END IF;
END
$$;
