-- multi-ip: several public addresses on one server. Which address each
-- organisation, domain and campaign sends from, IP pools for campaigns, the
-- function Postfix asks, and the view the host reads when the owner applies
-- the settings. Additive only: with no rows in server_ips nothing changes,
-- and a server keeps sending from its one address exactly as before.

ALTER TABLE "organizations" ADD COLUMN "sending_ip_id" UUID;
ALTER TABLE "domains" ADD COLUMN "sending_ip_id" UUID;
ALTER TABLE "campaigns" ADD COLUMN "ip_pool_id" UUID;
ALTER TABLE "campaign_messages" ADD COLUMN "send_ip" TEXT;

CREATE TABLE "server_ips" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "address" TEXT NOT NULL,
    "family" INTEGER NOT NULL,
    "label" TEXT NOT NULL DEFAULT '',
    "helo_name" TEXT NOT NULL DEFAULT '',
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "accept_incoming" BOOLEAN NOT NULL DEFAULT true,
    "purpose" TEXT NOT NULL DEFAULT 'general',
    "is_default" BOOLEAN NOT NULL DEFAULT false,
    "primary" BOOLEAN NOT NULL DEFAULT false,
    "slot" INTEGER NOT NULL,
    "health" JSONB NOT NULL DEFAULT '{}',
    "health_checked_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "server_ips_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "server_ips_family" CHECK ("family" IN (4, 6)),
    CONSTRAINT "server_ips_purpose" CHECK ("purpose" IN ('general', 'campaigns', 'both')),
    -- Slot 0 is the primary address (no Docker network of its own); 1 to 30
    -- each get a /29 inside REXO_EGRESS_NET (installer/install.sh, multi-ip).
    CONSTRAINT "server_ips_slot" CHECK ("slot" BETWEEN 0 AND 30),
    CONSTRAINT "server_ips_primary_slot" CHECK ("primary" = ("slot" = 0)),
    -- Only what the host accepts can reach it: the host checks again anyway.
    CONSTRAINT "server_ips_address_text" CHECK ("address" ~ '^[0-9a-f:.]{2,39}$'),
    CONSTRAINT "server_ips_helo_text" CHECK ("helo_name" ~ '^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+)?$' AND length("helo_name") <= 253),
    -- The server default always sends.
    CONSTRAINT "server_ips_default_enabled" CHECK (NOT "is_default" OR ("enabled" AND "family" = 4 AND "purpose" IN ('general', 'both')))
);

CREATE TABLE "ip_pools" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "name" TEXT NOT NULL,
    "rotate" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ip_pools_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ip_pool_members" (
    "pool_id" UUID NOT NULL,
    "ip_id" UUID NOT NULL,
    "position" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "ip_pool_members_pkey" PRIMARY KEY ("pool_id","ip_id")
);

CREATE UNIQUE INDEX "server_ips_address_key" ON "server_ips"("address");
CREATE UNIQUE INDEX "server_ips_slot_key" ON "server_ips"("slot");
CREATE UNIQUE INDEX "server_ips_one_default" ON "server_ips"("is_default") WHERE "is_default";
CREATE UNIQUE INDEX "server_ips_one_primary" ON "server_ips"("primary") WHERE "primary";
CREATE UNIQUE INDEX "ip_pools_name_key" ON "ip_pools"("name");
CREATE INDEX "ip_pool_members_ip_id_idx" ON "ip_pool_members"("ip_id");

ALTER TABLE "organizations" ADD CONSTRAINT "organizations_sending_ip_id_fkey" FOREIGN KEY ("sending_ip_id") REFERENCES "server_ips"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "domains" ADD CONSTRAINT "domains_sending_ip_id_fkey" FOREIGN KEY ("sending_ip_id") REFERENCES "server_ips"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "campaigns" ADD CONSTRAINT "campaigns_ip_pool_id_fkey" FOREIGN KEY ("ip_pool_id") REFERENCES "ip_pools"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "ip_pool_members" ADD CONSTRAINT "ip_pool_members_pool_id_fkey" FOREIGN KEY ("pool_id") REFERENCES "ip_pools"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ip_pool_members" ADD CONSTRAINT "ip_pool_members_ip_id_fkey" FOREIGN KEY ("ip_id") REFERENCES "server_ips"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- What Postfix asks for each message leaving the server
-- (sender_dependent_default_transport_maps in deployment/postfix/main.cf,
-- through deployment/postfix/outbound-ips.sh): the address to send from,
-- most specific choice first. NULL means "no choice": Postfix then uses its
-- default transport, which is the server default address.
--
--   1. A campaign message (envelope sender bounces+<message id><mac>@...):
--      the address the API picked for it from the campaign's IP pool.
--   2. The sender's domain (a campaign sending subdomain counts as its
--      parent domain).
--   3. That domain's organisation.
--
-- Only enabled IPv4 addresses of the right purpose are ever returned.
-- Outbound relays are asked before this (main.cf), so a relay always wins.
--
-- SECURITY DEFINER so the read-only mail role can call it without being able
-- to read any of these tables: it learns one address per sender, nothing
-- else. plpgsql, so the message id is only cast after the pattern matched:
-- an ordinary sender can never make the lookup fail.
CREATE FUNCTION "mail_sender_ip"(p_local TEXT, p_domain TEXT) RETURNS TEXT
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  hex TEXT;
  result TEXT;
  dom TEXT := lower(coalesce(p_domain, ''));
BEGIN
  hex := substring(lower(coalesce(p_local, '')) FROM '^bounces\+([0-9a-f]{32})[0-9a-f]{12}$');
  IF hex IS NOT NULL THEN
    SELECT ip."address" INTO result
    FROM "campaign_messages" m
    JOIN "server_ips" ip ON ip."address" = m."send_ip"
    WHERE m."id" = hex::uuid
      AND ip."enabled" AND ip."family" = 4 AND ip."purpose" IN ('campaigns', 'both');
    IF result IS NOT NULL THEN
      RETURN result;
    END IF;
  END IF;

  SELECT coalesce(dip."address", oip."address") INTO result
  FROM "domains" d
  JOIN "organizations" o ON o."id" = d."organization_id"
  LEFT JOIN "server_ips" dip ON dip."id" = d."sending_ip_id"
    AND dip."enabled" AND dip."family" = 4 AND dip."purpose" IN ('general', 'both')
  LEFT JOIN "server_ips" oip ON oip."id" = o."sending_ip_id"
    AND oip."enabled" AND oip."family" = 4 AND oip."purpose" IN ('general', 'both')
  WHERE d."id" = coalesce(
    (SELECT x."id" FROM "domains" x WHERE x."name" = dom),
    (SELECT s."parent_domain_id" FROM "campaign_sending_domains" s WHERE s."name" = dom)
  );
  RETURN result;
END
$$;

REVOKE ALL ON FUNCTION "mail_sender_ip"(TEXT, TEXT) FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'rexo_mail') THEN
    GRANT EXECUTE ON FUNCTION "mail_sender_ip"(TEXT, TEXT) TO rexo_mail;
  END IF;
END
$$;

-- What the host reads when the owner applies the settings (installer/rexo,
-- network-from-panel), one line per IPv4 address:
--   ip|<slot>|<address>|<helo name>|<sends 0/1>|<incoming 0/1>|<default 0/1>
-- The primary address's HELO name is empty: it is always the server's host
-- name. The API compares these lines with the ones the host last applied
-- (run/network-status.json) to show whether changes are waiting. A function
-- rather than a view so it stays out of the mail views' list; only its
-- owner and the database superuser (the host) may run it.
CREATE FUNCTION "host_network_config"() RETURNS TABLE ("slot" INTEGER, "line" TEXT)
LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
SELECT
  ip."slot",
  concat_ws('|',
    'ip',
    ip."slot"::text,
    ip."address",
    CASE WHEN ip."primary" THEN '' ELSE ip."helo_name" END,
    CASE WHEN ip."enabled" THEN '1' ELSE '0' END,
    CASE WHEN ip."accept_incoming" THEN '1' ELSE '0' END,
    CASE WHEN ip."is_default" THEN '1' ELSE '0' END
  )
FROM "server_ips" ip
WHERE ip."family" = 4
ORDER BY ip."slot"
$$;

REVOKE ALL ON FUNCTION "host_network_config"() FROM PUBLIC;
