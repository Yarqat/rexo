"use client";

import Link from "next/link";
import { Globe, Plus } from "lucide-react";
import { useState } from "react";
import { api } from "@/lib/api";
import type { Domain, DomainStatus } from "@/lib/api/types";
import { formatCount, formatDate } from "@/lib/format";
import { useListControls, useQuery } from "@/lib/hooks";
import { DomainStatusBadge } from "./domain-parts";
import { EmptyState } from "./states";
import { FilterSelect, ListCard, type Column } from "./table";
import { LinkButton } from "./ui";

/** Searchable, paged list of domains, optionally limited to one organisation. */
export function DomainList({
  organizationId,
  orgName,
  canAdd,
}: {
  organizationId?: string;
  /** When given, an Organisation column is shown. */
  orgName?: (id: string) => string | undefined;
  canAdd: boolean;
}) {
  const controls = useListControls();
  const [status, setStatus] = useState<DomainStatus | "">("");
  const params = {
    page: controls.page,
    pageSize: controls.pageSize,
    q: controls.q || undefined,
    organizationId: organizationId || undefined,
    status: status || undefined,
  };
  const list = useQuery(`domains:${JSON.stringify(params)}`, () => api.domains.list(params));
  const addHref = organizationId ? `/domains/new?organization=${encodeURIComponent(organizationId)}` : "/domains/new";

  const columns: Column<Domain>[] = [
    {
      id: "name",
      header: "Domain",
      cell: (domain) => (
        <div className="min-w-0">
          <Link href={`/domains/${domain.id}`} className="block max-w-[58vw] truncate rounded font-semibold hover:text-brand-text sm:max-w-xs">
            {domain.displayName}
          </Link>
          <p className="nums mt-0.5 text-[0.8125rem] text-muted sm:hidden">
            {formatCount(domain.counts.mailboxes)} mailbox{domain.counts.mailboxes === 1 ? "" : "es"}
          </p>
        </div>
      ),
    },
    ...(orgName
      ? [
          {
            id: "organization",
            header: "Organisation",
            hideBelow: "lg",
            cell: (domain: Domain) => <span className="text-muted">{orgName(domain.organizationId) ?? "Unknown"}</span>,
          } satisfies Column<Domain>,
        ]
      : []),
    { id: "mailboxes", header: "Mailboxes", hideBelow: "sm", cell: (domain) => <span className="nums">{formatCount(domain.counts.mailboxes)}</span> },
    { id: "aliases", header: "Aliases", hideBelow: "md", cell: (domain) => <span className="nums">{formatCount(domain.counts.aliases)}</span> },
    { id: "created", header: "Added", hideBelow: "lg", cell: (domain) => <span className="text-muted">{formatDate(domain.createdAt)}</span> },
    { id: "status", header: "Status", align: "right", cell: (domain) => <DomainStatusBadge status={domain.status} /> },
  ];

  return (
    <ListCard
      query={list}
      controls={controls}
      columns={columns}
      rowKey={(domain) => domain.id}
      caption="Domains"
      searchLabel="Search domains"
      filtered={Boolean(status)}
      filters={
        <FilterSelect
          label="Show domains that are"
          value={status}
          onChange={(value) => {
            setStatus(value as DomainStatus | "");
            controls.setPage(1);
          }}
          options={[
            { value: "", label: "Any status" },
            { value: "verified", label: "Verified" },
            { value: "pending", label: "Not verified yet" },
            { value: "suspended", label: "Suspended" },
          ]}
        />
      }
      empty={
        <EmptyState
          icon={Globe}
          tone="mint"
          title="No domains yet"
          action={
            canAdd ? (
              <LinkButton href={addHref} icon={Plus}>
                Add a domain
              </LinkButton>
            ) : undefined
          }
        >
          {canAdd
            ? "A domain is the part after the @ sign, such as example.org. Add one to start creating mailboxes."
            : "No domains have been assigned to your account. Ask the server owner to add one for you."}
        </EmptyState>
      }
    />
  );
}
