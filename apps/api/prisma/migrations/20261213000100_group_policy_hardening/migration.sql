-- Group rules: moderators are recognised by the mailbox they signed in as,
-- and aliases cannot route around another organisation's group rules.
--
-- mail_aliases: copied from 20261212300100_sharing; the only change is the
-- NOT EXISTS condition on the first branch.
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
  -- Postfix checks a group's sender rules and moderation only for the
  -- address a message was sent to, not for addresses reached by alias
  -- expansion. An alias in one organisation must not become a way around
  -- another organisation's group rules.
  AND NOT EXISTS (
    SELECT 1
    FROM "distribution_groups" xg
    JOIN "domains" xd ON xd."id" = xg."domain_id"
    WHERE xg."address" = dest.destination
      AND xd."organization_id" <> d."organization_id"
      AND (xg."sender_policy" <> 'anyone' OR xg."moderated")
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

-- Who may moderate each group, as the mailbox they sign in with. The policy
-- service compares this with the SMTP sign-in name, never with the envelope
-- sender: several people can be allowed to send as one address (a shared
-- mailbox, an alias with several destinations, a delegate), and only the
-- moderator themselves may skip moderation.
CREATE OR REPLACE VIEW "mail_group_moderators" AS
SELECT g."address"::text AS "address", mb."address"::text AS "login"
FROM "distribution_groups" g
JOIN "domains" gd ON gd."id" = g."domain_id"
JOIN "distribution_group_moderators" gm ON gm."group_id" = g."id"
JOIN "mailboxes" mb ON mb."id" = gm."mailbox_id"
JOIN "domains" md ON md."id" = mb."domain_id" AND md."organization_id" = gd."organization_id";

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'rexo_mail') THEN
    GRANT SELECT ON "mail_domains", "mail_mailboxes", "mail_aliases", "mail_sender_logins" TO rexo_mail;
    GRANT SELECT ON "mail_group_moderators" TO rexo_mail;
  END IF;
END
$$;
