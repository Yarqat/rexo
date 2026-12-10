"use client";

import { CircleAlert, CircleCheck, HeartPulse, RotateCw } from "lucide-react";
import { useMe } from "@/components/auth";
import { ServiceRows, isEssential, serviceLabel } from "@/components/services";
import { DeniedState, EmptyState, QueryView } from "@/components/states";
import { Button, Card, Notice, PageHeader } from "@/components/ui";
import { api } from "@/lib/api";
import { useInterval, useQuery } from "@/lib/hooks";
import { can } from "@/lib/permissions";

export default function ServicesPage() {
  const me = useMe();
  const allowed = can(me.roles, "services");
  const services = useQuery(allowed ? "services" : null, () => api.services());
  useInterval(() => services.reload(), 30_000, allowed && !services.error);

  return (
    <>
      <PageHeader
        icon={HeartPulse}
        tone="pink"
        title="Services"
        description="The programs that make up this mail server, and whether each one is running. This page checks again every 30 seconds."
        actions={
          allowed ? (
            <Button variant="outline" icon={RotateCw} busy={services.refreshing} onClick={services.reload}>
              Check again
            </Button>
          ) : undefined
        }
      />
      {!allowed ? (
        <Card>
          <DeniedState what="Only the server owner can see service health." />
        </Card>
      ) : (
        <QueryView
          query={services}
          loading={
            <Card>
              <div role="status" className="px-5 py-14 text-center text-sm text-muted">
                Checking services…
              </div>
            </Card>
          }
        >
          {(list) => {
            const down = list.filter((service) => service.status === "down" && isEssential(service.name));
            return (
              <div className="flex flex-col gap-5">
                {list.length === 0 ? null : down.length === 0 ? (
                  <Notice tone="pass" icon={CircleCheck} title="Everything mail needs is running" />
                ) : (
                  <Notice
                    tone="danger"
                    icon={CircleAlert}
                    title={`Not running: ${down.map((service) => serviceLabel(service.name)).join(", ")}`}
                  >
                    On the server, run <code className="font-mono text-xs">rexo status</code> to see more, and{" "}
                    <code className="font-mono text-xs">rexo logs</code> followed by the service name to read its messages.{" "}
                    <code className="font-mono text-xs">rexo restart</code> restarts everything.
                  </Notice>
                )}
                <Card className="overflow-hidden">
                  {list.length === 0 ? (
                    <EmptyState icon={HeartPulse} tone="neutral" title="No services reported">
                      The server did not list any services. Try again in a moment.
                    </EmptyState>
                  ) : (
                    <ServiceRows services={list} detailed />
                  )}
                </Card>
              </div>
            );
          }}
        </QueryView>
      )}
    </>
  );
}
