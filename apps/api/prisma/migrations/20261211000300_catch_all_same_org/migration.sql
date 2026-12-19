-- A catch-all receives every message for addresses that do not exist, which
-- is mostly spam. Passing that on to another server, or to another tenant,
-- would hurt this server's reputation or leak one organisation's mail into
-- another's. The API only lets a catch-all name mailboxes in its own
-- organisation; this makes Postfix see the same rule even for rows written
-- before it existed or by something other than the API.
--
-- Ordinary aliases are unchanged: rows saved by earlier versions keep
-- delivering as they did.
CREATE OR REPLACE VIEW "mail_aliases" AS
SELECT a."source"::text AS "source", dest.destination::text AS "destination"
FROM "aliases" a
JOIN "domains" d ON d."id" = a."domain_id"
JOIN "organizations" o ON o."id" = d."organization_id"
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
