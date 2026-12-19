"use client";

import Link from "next/link";
import { CircleAlert, Network } from "lucide-react";
import { useState } from "react";
import { useMe } from "@/components/auth";
import { useToast } from "@/components/toast";
import { Card, CardHeader, Notice, SelectField, Spinner } from "@/components/ui";
import { api, toApiError } from "@/lib/api";
import type { ApiError } from "@/lib/api/client";
import type { CampaignPool, SendsFromState } from "@/lib/api/network";
import { useQuery } from "@/lib/hooks";
import { sendsFromLabel } from "@/lib/network";
import { can } from "@/lib/permissions";

/** An API error in amber: these pages keep red out of the way. */
export function WarnError({ error }: { error?: ApiError }) {
  if (!error) return null;
  const extra = Object.values(error.fields ?? {});
  return (
    <Notice tone="warn" icon={CircleAlert} title={error.message}>
      {extra.length > 0 ? (
        <ul className="list-disc pl-4">
          {extra.map((message) => (
            <li key={message}>{message}</li>
          ))}
        </ul>
      ) : null}
    </Notice>
  );
}

const FOLLOW = "__follow__";

/**
 * "Sends from" on the domain and organisation pages: which of the server's
 * addresses this one's mail leaves from. Owner only, like the IP addresses
 * page; nothing is shown to anyone else.
 */
export function SendsFromCard({ kind, id }: { kind: "domain" | "organization"; id: string }) {
  const me = useMe();
  const toast = useToast();
  const owner = can(me.roles, "services");
  const state = useQuery(owner ? `sends-from:${kind}:${id}` : null, () => (kind === "domain" ? api.network.domain(id) : api.network.organization(id)));
  const options = useQuery(owner ? "network-options" : null, () => api.network.options());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | undefined>();
  if (!owner) return null;

  const save = async (value: string) => {
    setBusy(true);
    setError(undefined);
    try {
      const ipId = value === FOLLOW ? null : value;
      await (kind === "domain" ? api.network.assignDomain(id, ipId) : api.network.assignOrganization(id, ipId));
      toast(ipId ? "Saved. Apply the change on Server, IP addresses if that address is new to the mail server." : "Saved.");
      state.reload();
    } catch (caught) {
      setError(toApiError(caught));
    } finally {
      setBusy(false);
    }
  };

  const data: SendsFromState | undefined = state.data;
  const ips = options.data?.ips ?? [];
  const follow = kind === "domain" ? "The organisation's choice, or the server default" : "The server default";
  return (
    <Card>
      <CardHeader
        title="Sends from"
        description={
          kind === "domain"
            ? "The server address this domain's mail leaves from. A choice here wins over the organisation's."
            : "The server address this organisation's mail leaves from. A domain can choose its own."
        }
      />
      <div className="flex flex-col gap-4 p-5">
        {!data || !options.data ? (
          <p className="flex items-center gap-2 text-sm text-muted">
            <Spinner /> Loading…
          </p>
        ) : ips.length <= 1 && !data.ipId ? (
          <p className="prose-body text-sm text-muted">
            This server has one address{data.effectiveAddress ? ` (${data.effectiveAddress})` : ""}, so all mail leaves from it. Add more on{" "}
            <Link href="/ip-addresses" className="font-semibold text-brand-text underline underline-offset-2">
              Server, IP addresses
            </Link>
            .
          </p>
        ) : (
          <>
            <SelectField
              label="Address"
              value={data.ipId ?? FOLLOW}
              disabled={busy}
              onChange={(value) => void save(value)}
              options={[
                { value: FOLLOW, label: follow },
                ...ips.map((ip) => ({ value: ip.id, label: `${ip.address}${ip.label ? `  ${ip.label}` : ""}${ip.isDefault ? " (server default)" : ""}` })),
              ]}
              hint={
                data.effectiveAddress ? (
                  <>
                    Mail leaves from <span className="font-mono text-ink">{data.effectiveAddress}</span>, {sendsFromLabel(data.effectiveFrom)}.
                  </>
                ) : undefined
              }
            />
            {data.relay ? (
              <Notice tone="sky" icon={Network} title={`Mail leaves through the relay ${data.relay}`}>
                An outbound relay wins over every address, so this choice only takes effect if the relay is removed.
              </Notice>
            ) : null}
          </>
        )}
        <WarnError error={error ?? state.error ?? options.error} />
      </div>
    </Card>
  );
}

/**
 * "IP pool" in the campaign editor's Delivery section. Saved straight away,
 * on its own: pools belong to the server owner, the rest of the form to
 * whoever runs the campaign.
 */
export function CampaignPoolField({ campaignId }: { campaignId: string }) {
  const me = useMe();
  const toast = useToast();
  const owner = can(me.roles, "services");
  const state = useQuery(owner ? `campaign-pool:${campaignId}` : null, () => api.network.campaign(campaignId));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | undefined>();
  if (!owner) return null;
  const data: CampaignPool | undefined = state.data;
  if (!data) return null;
  if (data.pools.length === 0 && !data.poolId) {
    return (
      <p className="prose-body text-sm text-muted">
        IP pool: none. To send campaigns from addresses of their own, create a pool on{" "}
        <Link href="/ip-addresses#pools" className="font-semibold text-brand-text underline underline-offset-2">
          Server, IP addresses
        </Link>
        .
      </p>
    );
  }
  return (
    <div className="flex flex-col gap-3">
      <SelectField
        label="IP pool"
        value={data.poolId ?? FOLLOW}
        disabled={busy}
        onChange={async (value) => {
          setBusy(true);
          setError(undefined);
          try {
            await api.network.assignCampaign(campaignId, value === FOLLOW ? null : value);
            toast("The IP pool was saved.");
            state.reload();
          } catch (caught) {
            setError(toApiError(caught));
          } finally {
            setBusy(false);
          }
        }}
        options={[{ value: FOLLOW, label: "None: the sending domain's address" }, ...data.pools.map((p) => ({ value: p.id, label: p.name }))]}
        hint={
          data.poolId
            ? "Each message goes from an address of the pool. Saved at once; it applies to messages not sent yet."
            : data.effectiveAddress
              ? `Without a pool, messages leave from ${data.effectiveAddress} (${sendsFromLabel(data.effectiveFrom)}).`
              : undefined
        }
      />
      <WarnError error={error} />
    </div>
  );
}
