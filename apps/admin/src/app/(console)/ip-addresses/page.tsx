"use client";

import { Network, RotateCw } from "lucide-react";
import { useEffect, useState } from "react";
import { useMe } from "@/components/auth";
import { AddressesCard } from "@/components/network/addresses";
import { ApplyCard, AssignmentsCard, PoolsCard } from "@/components/network/setup";
import { WarnError } from "@/components/network/sends-from";
import { DeniedState, QueryView } from "@/components/states";
import { useToast } from "@/components/toast";
import { Button, Card, PageHeader } from "@/components/ui";
import { api, toApiError } from "@/lib/api";
import type { ApiError } from "@/lib/api/client";
import type { NetworkApply } from "@/lib/api/network";
import { DOCS_URL } from "@/lib/help";
import { useQuery } from "@/lib/hooks";
import { marketingOn } from "@/lib/marketing";
import { applyInProgress, applyPollDelay } from "@/lib/network";
import { can } from "@/lib/permissions";

export default function IpAddressesPage() {
  const me = useMe();
  const toast = useToast();
  const allowed = can(me.roles, "services");
  const campaignsOn = marketingOn(me);
  const overview = useQuery(allowed ? "network" : null, () => api.network.overview());
  const [live, setLive] = useState<NetworkApply | null>(null);
  const [busy, setBusy] = useState<"apply" | "detect" | null>(null);
  const [error, setError] = useState<ApiError | undefined>();
  const apply = live ?? overview.data?.apply ?? null;
  const reload = overview.reload;

  // While the host works, ask for the status every few seconds; reload everything once it is done.
  useEffect(() => {
    if (!apply || !applyInProgress(apply.state)) return;
    let failures = 0;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const tick = async () => {
      try {
        const next = await api.network.applyStatus();
        failures = 0;
        if (stopped) return;
        setLive(next);
        if (!applyInProgress(next.state)) {
          setLive(null);
          reload();
          return;
        }
      } catch {
        failures += 1;
      }
      if (!stopped) timer = setTimeout(() => void tick(), applyPollDelay("running", failures) ?? 5000);
    };
    timer = setTimeout(() => void tick(), applyPollDelay(apply.state) ?? 2000);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [apply, reload]);

  const ask = async (kind: "apply" | "detect") => {
    setBusy(kind);
    setError(undefined);
    try {
      setLive(kind === "apply" ? await api.network.apply() : await api.network.detect());
      toast(kind === "apply" ? "Sent to the server. This page shows how it goes." : "The server is looking for its addresses.");
    } catch (caught) {
      setError(toApiError(caught));
    } finally {
      setBusy(null);
    }
  };

  return (
    <>
      <PageHeader
        icon={Network}
        tone="sky"
        title="IP addresses"
        description={
          <>
            Send from more than one public address: name each one, choose which organisations, domains and campaigns use it, and keep reputations apart.{" "}
            <a href={`${DOCS_URL}/ip-addresses`} target="_blank" rel="noopener noreferrer" className="font-semibold text-brand-text underline underline-offset-2">
              How it works
            </a>
          </>
        }
        actions={
          allowed ? (
            <Button variant="outline" icon={RotateCw} busy={overview.refreshing} onClick={overview.reload}>
              Refresh
            </Button>
          ) : undefined
        }
      />
      {!allowed ? (
        <Card>
          <DeniedState what="Only the server owner can manage the server's addresses." />
        </Card>
      ) : (
        <QueryView query={overview}>
          {(data) => (
            <div className="flex flex-col gap-6">
              <ApplyCard apply={apply ?? data.apply} onApply={() => void ask("apply")} busy={busy === "apply"} error={busy === null ? error : undefined} />
              <AddressesCard
                ips={data.ips}
                detected={data.detected}
                detectedAt={data.detectedAt}
                apply={apply ?? data.apply}
                hostname={data.hostname}
                onChanged={overview.reload}
                onDetect={() => void ask("detect")}
                detecting={busy === "detect" || ((apply ?? data.apply).kind === "detect" && applyInProgress((apply ?? data.apply).state))}
              />
              <AssignmentsCard
                ips={data.ips}
                pools={data.pools}
                organizations={data.organizations}
                domains={data.domains}
                campaigns={data.campaigns}
                serverRelay={data.serverRelay}
                onChanged={overview.reload}
                campaignsOn={campaignsOn}
              />
              {/* IP pools exist for campaigns: hidden while marketing is off (the API refuses them too). */}
              {campaignsOn ? <PoolsCard pools={data.pools} ips={data.ips} onChanged={overview.reload} /> : null}
              {error && busy === null && !apply ? <WarnError error={error} /> : null}
            </div>
          )}
        </QueryView>
      )}
    </>
  );
}
