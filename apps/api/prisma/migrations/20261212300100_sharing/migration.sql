-- Sharing: shared mailboxes, delegation of a personal mailbox, and groups
-- (distribution lists).
--
-- Postfix and Dovecot still read nothing but views. This migration changes
-- three of the four contract views (mail_mailboxes, mail_aliases,
-- mail_sender_logins; each copied from the newest migration that touched it,
-- including 20261212200100_mail_rules for the first two)
-- and adds five read-only views for the Dovecot ACL sync, Dovecot's
-- shared-mailbox list and the Postfix group policy service.

-- --- Tables -------------------------------------------------------------------

-- A shared mailbox (support@, billing@) is an ordinary mailbox that nobody
-- signs in to. People reach it through the rights below.
ALTER TABLE "mailboxes" ADD COLUMN "shared" BOOLEAN NOT NULL DEFAULT false;

-- Rights one mailbox has on another: members of a shared mailbox, and
-- delegates of a personal one. Writing implies reading; a row always grants
-- something.
CREATE TABLE "mailbox_grants" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "mailbox_id" UUID NOT NULL,
    "grantee_id" UUID NOT NULL,
    "can_read" BOOLEAN NOT NULL DEFAULT false,
    "can_write" BOOLEAN NOT NULL DEFAULT false,
    "can_send_as" BOOLEAN NOT NULL DEFAULT false,
    "can_send_on_behalf" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "mailbox_grants_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "mailbox_grants_not_self" CHECK ("mailbox_id" <> "grantee_id"),
    CONSTRAINT "mailbox_grants_write_needs_read" CHECK (NOT "can_write" OR "can_read"),
    CONSTRAINT "mailbox_grants_grants_something" CHECK ("can_read" OR "can_send_as" OR "can_send_on_behalf")
);
CREATE UNIQUE INDEX "mailbox_grants_mailbox_id_grantee_id_key" ON "mailbox_grants"("mailbox_id", "grantee_id");
CREATE INDEX "mailbox_grants_grantee_id_idx" ON "mailbox_grants"("grantee_id");
ALTER TABLE "mailbox_grants" ADD CONSTRAINT "mailbox_grants_mailbox_id_fkey"
    FOREIGN KEY ("mailbox_id") REFERENCES "mailboxes"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "mailbox_grants" ADD CONSTRAINT "mailbox_grants_grantee_id_fkey"
    FOREIGN KEY ("grantee_id") REFERENCES "mailboxes"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TYPE "group_sender_policy" AS ENUM ('anyone', 'members', 'organization', 'list');

-- A group address (team@) delivers to its member mailboxes and nested groups.
CREATE TABLE "distribution_groups" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "domain_id" UUID NOT NULL,
    "local_part" TEXT NOT NULL,
    "address" TEXT NOT NULL,
    "name" TEXT NOT NULL DEFAULT '',
    "sender_policy" "group_sender_policy" NOT NULL DEFAULT 'organization',
    "moderated" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "distribution_groups_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "distribution_groups_address_lowercase" CHECK ("address" = lower("address"))
);
CREATE UNIQUE INDEX "distribution_groups_address_key" ON "distribution_groups"("address");
CREATE UNIQUE INDEX "distribution_groups_domain_id_local_part_key" ON "distribution_groups"("domain_id", "local_part");
CREATE INDEX "distribution_groups_domain_id_idx" ON "distribution_groups"("domain_id");
ALTER TABLE "distribution_groups" ADD CONSTRAINT "distribution_groups_domain_id_fkey"
    FOREIGN KEY ("domain_id") REFERENCES "domains"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Exactly one of member_mailbox_id and member_group_id is set.
CREATE TABLE "distribution_group_members" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "group_id" UUID NOT NULL,
    "member_mailbox_id" UUID,
    "member_group_id" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "distribution_group_members_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "distribution_group_members_one_kind" CHECK (num_nonnulls("member_mailbox_id", "member_group_id") = 1),
    CONSTRAINT "distribution_group_members_not_self" CHECK ("member_group_id" IS NULL OR "member_group_id" <> "group_id")
);
CREATE UNIQUE INDEX "distribution_group_members_group_id_member_mailbox_id_key" ON "distribution_group_members"("group_id", "member_mailbox_id");
CREATE UNIQUE INDEX "distribution_group_members_group_id_member_group_id_key" ON "distribution_group_members"("group_id", "member_group_id");
CREATE INDEX "distribution_group_members_member_mailbox_id_idx" ON "distribution_group_members"("member_mailbox_id");
CREATE INDEX "distribution_group_members_member_group_id_idx" ON "distribution_group_members"("member_group_id");
ALTER TABLE "distribution_group_members" ADD CONSTRAINT "distribution_group_members_group_id_fkey"
    FOREIGN KEY ("group_id") REFERENCES "distribution_groups"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "distribution_group_members" ADD CONSTRAINT "distribution_group_members_member_mailbox_id_fkey"
    FOREIGN KEY ("member_mailbox_id") REFERENCES "mailboxes"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "distribution_group_members" ADD CONSTRAINT "distribution_group_members_member_group_id_fkey"
    FOREIGN KEY ("member_group_id") REFERENCES "distribution_groups"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- For sender policy 'list': full addresses, or '@domain' for a whole domain.
CREATE TABLE "distribution_group_senders" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "group_id" UUID NOT NULL,
    "address" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "distribution_group_senders_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "distribution_group_senders_address_lowercase" CHECK ("address" = lower("address"))
);
CREATE UNIQUE INDEX "distribution_group_senders_group_id_address_key" ON "distribution_group_senders"("group_id", "address");
ALTER TABLE "distribution_group_senders" ADD CONSTRAINT "distribution_group_senders_group_id_fkey"
    FOREIGN KEY ("group_id") REFERENCES "distribution_groups"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Moderators may always send, are never held, and release held messages.
CREATE TABLE "distribution_group_moderators" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "group_id" UUID NOT NULL,
    "mailbox_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "distribution_group_moderators_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "distribution_group_moderators_group_id_mailbox_id_key" ON "distribution_group_moderators"("group_id", "mailbox_id");
CREATE INDEX "distribution_group_moderators_mailbox_id_idx" ON "distribution_group_moderators"("mailbox_id");
ALTER TABLE "distribution_group_moderators" ADD CONSTRAINT "distribution_group_moderators_group_id_fkey"
    FOREIGN KEY ("group_id") REFERENCES "distribution_groups"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "distribution_group_moderators" ADD CONSTRAINT "distribution_group_moderators_mailbox_id_fkey"
    FOREIGN KEY ("mailbox_id") REFERENCES "mailboxes"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- --- Contract views (changed) -------------------------------------------------

-- From 20261212200100_mail_rules (the newest migration that touched it),
-- keeping its can_forward column last. Changed: a shared mailbox can neither
-- sign in nor send as itself (`AND NOT m."shared"`). Its mail is still
-- delivered and its home is still listed for Dovecot.
CREATE OR REPLACE VIEW "mail_mailboxes" AS
SELECT
  m."address"::text                              AS "email",
  ('{BLF-CRYPT}' || m."password_hash")::text     AS "password",
  (m."quota_mb"::bigint * 1048576)::bigint       AS "quota_bytes",
  COALESCE(m."legacy_maildir", d."id"::text || '/' || m."id"::text || '/')::text AS "maildir",
  (m."can_login" AND NOT m."shared" AND d."verified_at" IS NOT NULL
     AND NOT d."suspended" AND NOT o."suspended") AS "can_login",
  (m."can_send" AND m."can_login" AND NOT m."shared" AND NOT d."suspended" AND NOT o."suspended"
     AND d."verified_at" IS NOT NULL)            AS "can_send",
  COALESCE(s."allow_external_forwarding", false) AS "can_forward"
FROM "mailboxes" m
JOIN "domains" d ON d."id" = m."domain_id"
JOIN "organizations" o ON o."id" = d."organization_id"
LEFT JOIN "organization_mail_settings" s ON s."organization_id" = d."organization_id";

-- From 20261212200100_mail_rules (the newest migration that touched it),
-- keeping its rule that a destination outside the alias's organisation is
-- listed only while that organisation allows forwarding to other servers.
-- Changed: a third branch lists each group's direct members (mailboxes, and
-- the addresses of nested groups, which Postfix expands in turn). Only
-- members in the group's own organisation are listed. The API refuses group
-- cycles; Postfix's own recursion limit is the last line of defence.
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
  )
UNION ALL
SELECT g."address"::text AS "source", COALESCE(mm."address", mg."address")::text AS "destination"
FROM "distribution_groups" g
JOIN "domains" d ON d."id" = g."domain_id"
JOIN "organizations" o ON o."id" = d."organization_id"
JOIN "distribution_group_members" gm ON gm."group_id" = g."id"
LEFT JOIN "mailboxes" mm ON mm."id" = gm."member_mailbox_id"
LEFT JOIN "domains" mmd ON mmd."id" = mm."domain_id"
LEFT JOIN "distribution_groups" mg ON mg."id" = gm."member_group_id"
LEFT JOIN "domains" mgd ON mgd."id" = mg."domain_id"
WHERE d."verified_at" IS NOT NULL
  AND NOT d."suspended"
  AND NOT o."suspended"
  AND COALESCE(mmd."organization_id", mgd."organization_id") = d."organization_id";

-- From 20261211000100_mail_views. Changed: a shared mailbox never appears as
-- a login (nobody signs in as it), and a third branch lets a mailbox send as
-- another mailbox it has been granted "send as" or "send on behalf" for. Both
-- rights use the other mailbox's address as the envelope sender, so replies
-- and bounces go back to it; webmail adds a Sender header for "on behalf".
-- Both mailboxes must be in the same organisation, the grantee must be able
-- to send, and the other mailbox must not have had its sending suspended.
CREATE OR REPLACE VIEW "mail_sender_logins" AS
SELECT m."address"::text AS "sender", m."address"::text AS "login"
FROM "mailboxes" m
JOIN "domains" d ON d."id" = m."domain_id"
JOIN "organizations" o ON o."id" = d."organization_id"
WHERE m."can_send" AND m."can_login" AND NOT m."shared"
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
  AND m."can_send" AND m."can_login" AND NOT m."shared"
UNION
SELECT owner."address"::text AS "sender", grantee."address"::text AS "login"
FROM "mailbox_grants" gr
JOIN "mailboxes" owner ON owner."id" = gr."mailbox_id"
JOIN "domains" od ON od."id" = owner."domain_id"
JOIN "organizations" oo ON oo."id" = od."organization_id"
JOIN "mailboxes" grantee ON grantee."id" = gr."grantee_id"
JOIN "domains" gd ON gd."id" = grantee."domain_id"
JOIN "organizations" go ON go."id" = gd."organization_id"
WHERE (gr."can_send_as" OR gr."can_send_on_behalf")
  AND od."organization_id" = gd."organization_id"
  AND owner."can_send"
  AND od."verified_at" IS NOT NULL AND NOT od."suspended" AND NOT oo."suspended"
  AND gd."verified_at" IS NOT NULL AND NOT gd."suspended" AND NOT go."suspended"
  AND grantee."can_send" AND grantee."can_login" AND NOT grantee."shared";

-- --- New views --------------------------------------------------------------

-- Dovecot ACL entries: who may open which other mailbox, with Dovecot's
-- rights letters (lookup, read, write flags, write seen; writing adds
-- insert, post, delete flag, expunge, create and delete folders). Read by the
-- sync loop in the Dovecot container, which writes them into the owner's
-- dovecot-acl files. Only grantees that can sign in are listed, so
-- suspending a person removes their access everywhere.
CREATE VIEW "mail_acl" AS
SELECT owner."address"::text AS "owner",
       grantee."address"::text AS "grantee",
       (CASE WHEN gr."can_write" THEN 'lrwstipekx' ELSE 'lrws' END)::text AS "rights"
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
  AND grantee."can_login" AND NOT grantee."shared";

-- Dovecot's shared-mailbox list (acl_sharing_map, SQL dict): from_user has
-- shared mailboxes with to_user. Same rows as mail_acl, so the list and the
-- rights never disagree. `dummy` is the dictionary value, always '1'.
CREATE VIEW "mail_shared_boxes" AS
SELECT "owner" AS "from_user", "grantee" AS "to_user", '1'::text AS "dummy"
FROM "mail_acl";

-- Mailboxes shared with everyone. Rexo never does that; the view exists
-- because Dovecot looks the key up whenever it lists shared mailboxes.
CREATE VIEW "mail_shared_anyone" AS
SELECT NULL::text AS "from_user", NULL::text AS "dummy"
WHERE false;

-- Groups that receive mail, with who may send to them. Read by the Postfix
-- policy service for every recipient.
CREATE VIEW "mail_group_policies" AS
SELECT g."address"::text AS "address",
       g."sender_policy"::text AS "policy",
       g."moderated" AS "moderated"
FROM "distribution_groups" g
JOIN "domains" d ON d."id" = g."domain_id"
JOIN "organizations" o ON o."id" = d."organization_id"
WHERE d."verified_at" IS NOT NULL AND NOT d."suspended" AND NOT o."suspended";

-- Envelope senders a group accepts, one row per (group, sender). `sender` is
-- a full address, or '@domain' for an allowed-senders entry covering a whole
-- domain. `moderator` rows are never held for moderation. Internal senders
-- are taken from mail_sender_logins, so they are exactly the addresses a
-- mailbox can actually send from after signing in (Postfix refuses those
-- addresses from anyone who has not signed in).
--   members:      every address a member mailbox may send as, including
--                 members of nested groups (cycles are cut by the path check)
--   organization: every address any mailbox in the group's organisation may
--                 send as
--   list:         the allowed-senders entries
--   (any policy)  every address a moderator may send as, marked moderator
CREATE VIEW "mail_group_senders" AS
WITH RECURSIVE "expanded"("root_id", "group_id", "path") AS (
  SELECT g."id", g."id", ARRAY[g."id"]
  FROM "distribution_groups" g
  UNION ALL
  SELECT e."root_id", m."member_group_id", e."path" || m."member_group_id"
  FROM "expanded" e
  JOIN "distribution_group_members" m ON m."group_id" = e."group_id"
  WHERE m."member_group_id" IS NOT NULL
    AND NOT (m."member_group_id" = ANY (e."path"))
    AND cardinality(e."path") < 20
),
"member_mailboxes"("group_id", "address") AS (
  SELECT DISTINCT e."root_id", mb."address"
  FROM "expanded" e
  JOIN "distribution_group_members" m ON m."group_id" = e."group_id"
  JOIN "mailboxes" mb ON mb."id" = m."member_mailbox_id"
  JOIN "domains" mbd ON mbd."id" = mb."domain_id"
  JOIN "distribution_groups" rg ON rg."id" = e."root_id"
  JOIN "domains" rgd ON rgd."id" = rg."domain_id"
  WHERE mbd."organization_id" = rgd."organization_id"
)
SELECT g."address"::text AS "address", sl."sender"::text AS "sender", false AS "moderator"
FROM "distribution_groups" g
JOIN "member_mailboxes" mm ON mm."group_id" = g."id"
JOIN "mail_sender_logins" sl ON sl."login" = mm."address"
WHERE g."sender_policy" = 'members'
UNION
SELECT g."address"::text, sl."sender"::text, false
FROM "distribution_groups" g
JOIN "domains" gd ON gd."id" = g."domain_id"
JOIN "domains" md ON md."organization_id" = gd."organization_id"
JOIN "mailboxes" mb ON mb."domain_id" = md."id"
JOIN "mail_sender_logins" sl ON sl."login" = mb."address"
WHERE g."sender_policy" = 'organization'
UNION
SELECT g."address"::text, s."address"::text, false
FROM "distribution_groups" g
JOIN "distribution_group_senders" s ON s."group_id" = g."id"
WHERE g."sender_policy" = 'list'
UNION
SELECT g."address"::text, sl."sender"::text, true
FROM "distribution_groups" g
JOIN "domains" gd ON gd."id" = g."domain_id"
JOIN "distribution_group_moderators" gm ON gm."group_id" = g."id"
JOIN "mailboxes" mb ON mb."id" = gm."mailbox_id"
JOIN "domains" md ON md."id" = mb."domain_id" AND md."organization_id" = gd."organization_id"
JOIN "mail_sender_logins" sl ON sl."login" = mb."address";

-- The mail role is created by deployment/postgres/init and may not exist in
-- development, hence the condition. CREATE OR REPLACE keeps existing grants;
-- they are repeated so this migration stands on its own.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'rexo_mail') THEN
    GRANT SELECT ON "mail_domains", "mail_mailboxes", "mail_aliases", "mail_sender_logins" TO rexo_mail;
    GRANT SELECT ON "mail_acl", "mail_shared_boxes", "mail_shared_anyone", "mail_group_policies", "mail_group_senders" TO rexo_mail;
  END IF;
END
$$;
