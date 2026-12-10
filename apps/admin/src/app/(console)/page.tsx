"use client";

import Link from "next/link";
import {
  ArrowRight,
  Building2,
  CircleAlert,
  CircleCheck,
  Globe,
  HardDrive,
  HeartPulse,
  Inbox,
  LayoutDashboard,
  Plus,
  RotateCw,
  Send,
  type LucideIcon,
} from "lucide-react";
import { useMe } from "@/components/auth";
import { DomainStatusBadge } from "@/components/domain-parts";
import { ServiceRows, isEssential } from "@/components/services";
import { useScope } from "@/components/shell";
import { ErrorState, LoadingState, QueryView } from "@/components/states";
import { Card, CardHeader, IconButton, IconTile, LinkButton, Notice, PageHeader, cx, type Tone } from "@/components/ui";
import { api } from "@/lib/api";
import { formatCount, formatMb } from "@/lib/format";
import { useInterval, useQuery } from "@/lib/hooks";
import { can } from "@/lib/permissions";

function StatTile({
  label,
  value,
  note,
  icon,
  tone,
  href,
}: {
  label: string;
  value: string;
  note?: string;
  icon: LucideIcon;
  tone: Tone;
  href?: string;
}) {
  const inner = (
    <>
      <div className="flex items-center justify-between gap-3">
        <p className="label text-[0.6875rem] text-muted">{label}</p>
        <IconTile icon={icon} tone={tone} className="size-8 rounded-lg [&_svg]:size-4" />
      </div>
      <p className="heading nums mt-3 text-[1.75rem]">{value}</p>
      {note ? <p className="mt-1 text-sm text-muted">{note}</p> : null}
    </>
  );
  const frame = "block rounded-2xl border border-line bg-surface p-5";
  return href ? (
    <Link href={href} className={cx(frame, "transition-colors hover:border-line-strong")}>
      {inner}
    </Link>
  ) : (
    <div className={frame}>{inner}</div>
  );
}

export default function OverviewPage() {
  const me = useMe();
  const { organizationId, orgName } = useScope();
  const owner = can(me.roles, "organizations");
  const seesServices = can(me.roles, "services");
  const managesDomains = can(me.roles, "domains.manage");

  const stats = useQuery(`overview:${organizationId}`, () => api.overview({ organizationId: organizationId || undefined }));
  const domains = useQuery(`overview-domains:${organizationId}`, () =>
    api.domains.list({ pageSize: 50, organizationId: organizationId || undefined }),
  );
  const services = useQuery(seesServices ? "overview-services" : null, () => api.services());
  useInterval(() => services.reload(), 60_000, seesServices && !services.error);

  const scopeName = organizationId ? orgName(organizationId) : undefined;
  const unverified = domains.data?.items.filter((domain) => domain.status === "pending") ?? [];
  const down = services.data?.filter((service) => service.status === "down" && isEssential(service.name)) ?? [];
  const firstName = me.admin.name.trim().split(/\s+/)[0];

  return (
    <>
      <PageHeader
        icon={LayoutDashboard}
        title="Overview"
        description={
          scopeName
            ? `What ${scopeName} has on this server right now.`
            : `${firstName ? `Hello ${firstName}. ` : ""}This is what your mail server is looking after right now.`
        }
      />

      <div className="flex flex-col gap-6">
        {down.length > 0 ? (
          <Notice tone="danger" icon={CircleAlert} title={`${down.length === 1 ? "A service is" : `${down.length} services are`} not running`}>
            Mail may be delayed or unavailable until this is fixed.{" "}
            <Link href="/services" className="font-semibold underline">
              See what is wrong
            </Link>
          </Notice>
        ) : null}

        <QueryView query={stats} loading={<LoadingState label="Loading figures" compact />} compact>
          {(overview) => (
            <>
              {overview.domains === 0 ? (
                <Card className="flex flex-wrap items-center justify-between gap-4 p-5">
                  <div className="min-w-0 flex-1 basis-64">
                    <h2 className="heading text-base">Start by adding a domain</h2>
                    <p className="prose-body mt-1 text-sm text-muted">
                      {managesDomains
                        ? "Mail needs a domain, such as example.org. Adding one takes a few minutes and a visit to your DNS provider."
                        : "No domains have been assigned to your account yet. Ask the server owner to add one for you."}
                    </p>
                  </div>
                  {managesDomains ? (
                    <LinkButton href="/domains/new" icon={Plus}>
                      Add a domain
                    </LinkButton>
                  ) : null}
                </Card>
              ) : overview.mailboxes === 0 ? (
                <Card className="flex flex-wrap items-center justify-between gap-4 p-5">
                  <div className="min-w-0 flex-1 basis-64">
                    <h2 className="heading text-base">Create your first mailbox</h2>
                    <p className="prose-body mt-1 text-sm text-muted">
                      Your domain is added, but nobody has an address on it yet.
                    </p>
                  </div>
                  <LinkButton href="/mailboxes" icon={Plus}>
                    Go to mailboxes
                  </LinkButton>
                </Card>
              ) : null}

              <div className={cx("grid grid-cols-2 gap-3 sm:gap-4", owner && !organizationId ? "md:grid-cols-3 xl:grid-cols-5" : "lg:grid-cols-4")}>
                <StatTile label="Domains" value={formatCount(overview.domains)} icon={Globe} tone="mint" href="/domains" />
                <StatTile label="Mailboxes" value={formatCount(overview.mailboxes)} icon={Inbox} tone="violet" href="/mailboxes" />
                <StatTile label="Storage used" value={formatMb(overview.storageUsedMb)} note="Across all mailboxes" icon={HardDrive} tone="sky" />
                <StatTile
                  label="Mail queue"
                  value={formatCount(overview.queueSize)}
                  note={overview.queueSize === 0 ? "Nothing waiting" : "Waiting to be delivered"}
                  icon={Send}
                  tone="sun"
                  href={can(me.roles, "queue") ? "/queue" : undefined}
                />
                {owner && !organizationId ? (
                  <StatTile
                    label="Organisations"
                    value={formatCount(overview.organizations)}
                    icon={Building2}
                    tone="brand"
                    href="/organizations"
                  />
                ) : null}
              </div>
            </>
          )}
        </QueryView>

        <div className="grid gap-6 lg:grid-cols-2">
          <Card className="overflow-hidden">
            <CardHeader
              title="Domains to finish"
              description="Domains that cannot be used for mail until you prove they are yours."
            />
            {domains.error ? (
              <ErrorState error={domains.error} onRetry={domains.reload} compact />
            ) : !domains.data ? (
              <LoadingState compact />
            ) : unverified.length === 0 ? (
              <div className="flex items-start gap-3 px-5 py-6 text-sm">
                <CircleCheck className="mt-0.5 size-4 shrink-0 text-pass" aria-hidden />
                <p className="prose-body text-muted">
                  {domains.data.total === 0
                    ? "No domains have been added yet."
                    : domains.data.total > domains.data.items.length
                      ? `None of the first ${domains.data.items.length} domains is waiting. Open Domains to check the rest.`
                      : "Nothing waiting. Every domain has been verified."}
                </p>
              </div>
            ) : (
              <ul className="divide-y divide-line">
                {unverified.map((domain) => (
                  <li key={domain.id}>
                    <Link href={`/domains/${domain.id}`} className="flex items-center justify-between gap-3 px-5 py-3.5 hover:bg-blush/60">
                      <span className="min-w-0 truncate text-[0.95rem] font-semibold">{domain.name}</span>
                      <span className="flex shrink-0 items-center gap-2">
                        <DomainStatusBadge status={domain.status} />
                        <ArrowRight className="size-4 text-muted" aria-hidden />
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </Card>

          {seesServices ? (
            <Card className="overflow-hidden">
              <CardHeader
                title="Services"
                description="The programs that make up this mail server."
                actions={
                  <>
                    <IconButton icon={RotateCw} label="Check services again" busy={services.refreshing} onClick={services.reload} />
                    <LinkButton href="/services" variant="outline" size="sm" icon={HeartPulse}>
                      Details
                    </LinkButton>
                  </>
                }
              />
              <QueryView query={services} compact>
                {(list) =>
                  list.length === 0 ? (
                    <p className="px-5 py-6 text-sm text-muted">The server did not report any services.</p>
                  ) : (
                    <ServiceRows services={list} />
                  )
                }
              </QueryView>
            </Card>
          ) : null}
        </div>
      </div>
    </>
  );
}
