"use client";

import Link from "next/link";
import { CircleAlert, CircleCheck, Forward, RotateCw } from "lucide-react";
import { useMe } from "@/components/auth";
import { RelayEditor, RelaySendingOnlyNote, RelayTestBadge } from "@/components/mail-ops/relay-form";
import { DeniedState, QueryView } from "@/components/states";
import { Badge, Button, Card, CardHeader, Notice, PageHeader } from "@/components/ui";
import { api } from "@/lib/api";
import type { RelayOverview } from "@/lib/api";
import { relativeTime } from "@/lib/format";
import { useQuery } from "@/lib/hooks";
import { can } from "@/lib/permissions";

function SyncNotice({ sync, hasRelays }: { sync: RelayOverview["sync"]; hasRelays: boolean }) {
  if (!hasRelays && sync.applied) return null;
  if (sync.applied) {
    return (
      <Notice tone="pass" icon={CircleCheck} title="The mail server is using these relay settings">
        {sync.checkedAt ? `Last checked ${relativeTime(sync.checkedAt)}.` : null}
      </Notice>
    );
  }
  return (
    <Notice tone="warn" icon={CircleAlert} title="The mail server is not using these settings yet">
      {sync.message ?? "They are applied within a few minutes."} The settings are kept and applied automatically once the mail server can
      be reached.
    </Notice>
  );
}

export default function RelayPage() {
  const me = useMe();
  const allowed = can(me.roles, "relay");
  const overview = useQuery(allowed ? "relay" : null, () => api.relay.overview());

  return (
    <>
      <PageHeader
        icon={Forward}
        tone="sky"
        title="Outbound relay"
        description="Send mail leaving this server through another mail service (a smarthost) instead of delivering it directly. Domains can also have a relay of their own, set on each domain's Settings tab."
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
          <DeniedState what="Only the server owner can change the server-wide relay." />
        </Card>
      ) : (
        <QueryView query={overview}>
          {(data) => (
            <div className="flex flex-col gap-6">
              <SyncNotice sync={data.sync} hasRelays={data.server !== null || data.domains.length > 0} />
              <RelaySendingOnlyNote />
              <Card>
                <CardHeader
                  title="Server-wide relay"
                  description={
                    data.server
                      ? `Mail from every domain without a relay of its own leaves through ${data.server.host}.`
                      : "None set: mail is delivered directly to the receiving servers."
                  }
                />
                <div className="p-5">
                  <RelayEditor
                    relay={data.server}
                    canEdit
                    what="the server-wide relay"
                    defaultFrom={`postmaster@${typeof window === "undefined" ? "this server" : window.location.hostname}`}
                    onSave={(input) => api.relay.save(input)}
                    onRemove={() => api.relay.remove()}
                    onTest={(input) => api.relay.test(input)}
                    onChanged={overview.reload}
                  />
                </div>
              </Card>
              <Card>
                <CardHeader title="Domains with their own relay" description="These domains send through their own relay instead of the server-wide one." />
                {data.domains.length === 0 ? (
                  <p className="px-5 py-6 text-sm text-muted">No domain has its own relay.</p>
                ) : (
                  <ul className="divide-y divide-line">
                    {data.domains.map((relay) => (
                      <li key={relay.id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-4">
                        <div className="min-w-0">
                          {relay.domainId ? (
                            <Link href={`/domains/${relay.domainId}#settings`} className="font-semibold hover:text-brand-text">
                              {relay.domainName ?? "Unknown domain"}
                            </Link>
                          ) : null}
                          <p className="break-all font-mono text-[0.8125rem] text-muted">
                            {relay.host}:{relay.port}
                          </p>
                        </div>
                        <span className="flex flex-wrap gap-2">
                          {!relay.enabled ? <Badge tone="warn">Switched off</Badge> : null}
                          <RelayTestBadge relay={relay} />
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </Card>
            </div>
          )}
        </QueryView>
      )}
    </>
  );
}
