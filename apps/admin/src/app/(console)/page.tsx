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
  Rocket,
  RotateCw,
  Send,
  type LucideIcon,
} from "lucide-react";
import { useMe } from "@/components/auth";
import { DomainStatusBadge } from "@/components/domain-parts";
import { ServiceRows, isDown } from "@/components/services";
import { useScope } from "@/components/shell";
import { ErrorState, LoadingState, QueryView } from "@/components/states";
import { Card, CardHeader, IconButton, IconTile, LinkButton, Meter, Notice, PageHeader, cx, type Tone } from "@/components/ui";
import { api } from "@/lib/api";
import { formatCount, formatUsedMb, measuredLabel } from "@/lib/format";
import { useInterval, useQuery } from "@/lib/hooks";
import { can, isOwner } from "@/lib/permissions";
import { attentionText, progressPercent, progressText, showOnDashboard } from "@/lib/setup-checklist";

function StatTile({
  label,
  value,
  note,
  icon,
  tone,
  href,
  small,
}: {
  label: string;
  value: string;
  note?: string;
  icon: LucideIcon;
  tone: Tone;
  href?: string;
  /** For a sentence such as "Not measured yet" in place of a figure. */
  small?: boolean;
}) {
  const inner = (
    <>
      <div className="flex items-center justify-between gap-3">
        <p className="label text-[0.6875rem] text-muted">{label}</p>
        <IconTile icon={icon} tone={tone} className="size-8 rounded-lg [&_svg]:size-4" />
      </div>
      <p className={cx("heading nums mt-3", small ? "text-lg text-muted" : "text-[1.75rem]")}>{value}</p>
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

  // Counted by the API over what this account administers, narrowed to the
  // organisation chosen in the top bar. The queue is the whole server's and
  // only the owner gets it, whatever is chosen.
  const stats = useQuery(`overview:${organizationId}`, () => api.overview({ organizationId: organizationId || undefined }));
  // Asked for by status, so the list and its total are exact however many domains there are.
  const domains = useQuery(`overview-pending:${organizationId}`, () =>
    api.domains.list({ status: "pending", pageSize: 5, organizationId: organizationId || undefined }),
  );
  const services = useQuery(seesServices ? "overview-services" : null, () => api.services());
  // The server owner's "Finish setting up" checklist, while steps are open and it is not hidden.
  const serverOwner = isOwner(me.roles);
  const setup = useQuery(serverOwner ? "overview-setup" : null, () => api.system.setupChecklist());
  const setupOpen = setup.data ? showOnDashboard(setup.data) : false;
  useInterval(() => services.reload(), 60_000, seesServices && !services.error);

  const scopeName = organizationId ? orgName(organizationId) : undefined;
  const unverified = domains.data?.items ?? [];
  const down = services.data?.filter(isDown) ?? [];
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
        actions={
          // Always reachable, even once hidden or finished.
          serverOwner && setup.data && !setupOpen ? (
            <LinkButton href="/get-started" variant="ghost" size="sm" icon={Rocket}>
              Setup checklist
            </LinkButton>
          ) : undefined
        }
      />

      <div className="flex flex-col gap-6">
        {setup.data && setupOpen ? (
          <Card className="flex flex-wrap items-center justify-between gap-4 p-5">
            <div className="flex min-w-0 flex-1 basis-64 items-start gap-3.5">
              <IconTile icon={Rocket} tone="brand" className="mt-0.5" />
              <div className="min-w-0 flex-1">
                <h2 className="heading text-base">Setup checklist</h2>
                <p className="prose-body mt-1 text-sm text-muted">
                  {progressText(setup.data)}. {attentionText(setup.data.items.filter((i) => i.status === "warn").length)}
                </p>
                <div className="mt-3 max-w-xs">
                  <Meter percent={progressPercent(setup.data)} label={progressText(setup.data)} />
                </div>
              </div>
            </div>
            <LinkButton href="/get-started" icon={ArrowRight}>
              Finish setting up
            </LinkButton>
          </Card>
        ) : null}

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
              {/* The setup checklist card already leads to the first domain and mailbox. */}
              {setupOpen ? null : overview.domains === 0 ? (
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

              <div
                className={cx(
                  "grid grid-cols-2 gap-3 sm:gap-4",
                  !owner ? "sm:grid-cols-3" : overview.organizationId ? "md:grid-cols-4" : "md:grid-cols-3 xl:grid-cols-5",
                )}
              >
                <StatTile label="Domains" value={formatCount(overview.domains)} icon={Globe} tone="mint" href="/domains" />
                <StatTile label="Mailboxes" value={formatCount(overview.mailboxes)} icon={Inbox} tone="violet" href="/mailboxes" />
                <StatTile
                  label="Storage used"
                  value={formatUsedMb(overview.storageUsedMb)}
                  note={
                    overview.storageUsedMb === null
                      ? overview.usageUpdatedAt
                        ? `The last figures are too old to show (${measuredLabel(overview.usageUpdatedAt)})`
                        : "The server has not measured mailboxes yet"
                      : `${scopeName ? `Across ${scopeName}'s mailboxes` : "Across all mailboxes"}${
                          measuredLabel(overview.usageUpdatedAt) ? `, ${measuredLabel(overview.usageUpdatedAt)}` : ""
                        }`
                  }
                  icon={HardDrive}
                  tone="sky"
                  small={overview.storageUsedMb === null}
                />
                {/* The queue holds every organisation's mail, so the API gives its size to the owner only, never filtered. */}
                {owner ? (
                  <StatTile
                    label="Mail queue (whole server)"
                    value={overview.queueSize === null ? "Not available" : formatCount(overview.queueSize)}
                    note={
                      overview.queueSize === null
                        ? "The mail queue could not be reached"
                        : overview.queueSize === 0
                          ? "Nothing waiting, on any organisation"
                          : "Waiting to be delivered, for all organisations"
                    }
                    icon={Send}
                    tone="sun"
                    href="/queue"
                    small={overview.queueSize === null}
                  />
                ) : null}
                {owner && !overview.organizationId ? (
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
                <p className="prose-body text-muted">Nothing waiting. No domain is waiting to be verified.</p>
              </div>
            ) : (
              <ul className="divide-y divide-line">
                {unverified.map((domain) => (
                  <li key={domain.id}>
                    <Link href={`/domains/${domain.id}`} className="flex items-center justify-between gap-3 px-5 py-3.5 hover:bg-blush/60">
                      <span className="min-w-0 truncate text-[0.95rem] font-semibold">{domain.displayName}</span>
                      <span className="flex shrink-0 items-center gap-2">
                        <DomainStatusBadge status={domain.status} />
                        <ArrowRight className="size-4 text-muted" aria-hidden />
                      </span>
                    </Link>
                  </li>
                ))}
                {domains.data.total > unverified.length ? (
                  <li className="px-5 py-3 text-sm text-muted">
                    And {formatCount(domains.data.total - unverified.length)} more.{" "}
                    <Link href="/domains" className="font-semibold text-brand-text hover:underline">
                      See all domains
                    </Link>
                  </li>
                ) : null}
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
