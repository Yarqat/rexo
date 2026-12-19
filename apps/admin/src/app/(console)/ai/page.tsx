"use client";

import Link from "next/link";
import { Globe, ShieldCheck, Sparkles } from "lucide-react";
import { ProvidersPanel } from "@/components/ai/providers";
import { UsagePanel } from "@/components/ai/usage";
import { useScope } from "@/components/shell";
import { EmptyState } from "@/components/states";
import { ListCard, type Column } from "@/components/table";
import { Badge, Notice, PageHeader } from "@/components/ui";
import { api } from "@/lib/api";
import type { AiDomain } from "@/lib/api/ai-types";
import { useListControls, useQuery } from "@/lib/hooks";

function DomainsCard() {
  const { organizationId } = useScope();
  const controls = useListControls();
  const params = { page: controls.page, pageSize: controls.pageSize, q: controls.q || undefined, organizationId: organizationId || undefined };
  const list = useQuery(`ai-domains:${JSON.stringify(params)}`, () => api.ai.domains.list(params));

  const columns: Column<AiDomain>[] = [
    {
      id: "domain",
      header: "Domain",
      cell: (d) => (
        <div className="min-w-0">
          <Link href={`/ai/domains/${d.domainId}`} className="font-semibold hover:text-brand-text hover:underline">
            {d.domainName}
          </Link>
          {d.enabled && d.provider ? (
            <p className="truncate text-[0.8125rem] text-muted">
              {d.provider.name} · <span className="font-mono">{d.model}</span>
            </p>
          ) : null}
        </div>
      ),
    },
    {
      id: "state",
      header: "AI drafting",
      cell: (d) => (d.enabled ? <Badge tone="pass">On</Badge> : <Badge>Off</Badge>),
    },
    {
      id: "training",
      header: "Training",
      hideBelow: "md",
      cell: (d) => (
        <span className="text-muted">
          {d.counts.savedAnswers} saved answer{d.counts.savedAnswers === 1 ? "" : "s"}, {d.counts.examples} example{d.counts.examples === 1 ? "" : "s"}
        </span>
      ),
    },
    {
      id: "open",
      header: "Settings",
      align: "right",
      cell: (d) => (
        <Link href={`/ai/domains/${d.domainId}`} className="text-sm font-semibold text-brand-text hover:underline">
          {d.canManage ? "Set up" : "Training"}
        </Link>
      ),
    },
  ];

  return (
    <ListCard
      query={list}
      controls={controls}
      columns={columns}
      rowKey={(d) => d.domainId}
      caption="AI drafting by domain"
      searchLabel="Search domains"
      empty={
        <EmptyState icon={Globe} title="No domains yet">
          Add a domain first. AI drafting is then set up for each domain separately.
        </EmptyState>
      }
    />
  );
}

export default function AiPage() {
  return (
    <>
      <PageHeader
        icon={Sparkles}
        tone="violet"
        title="AI drafting"
        description="Let people draft and polish replies with an AI model, in your organisation's own tone. It is off for every domain until you switch it on, and it never sends anything by itself: people always review a draft and press Send."
      />
      <div className="flex flex-col gap-6">
        <Notice tone="sky" icon={ShieldCheck} title="Where mail content goes">
          When someone asks for a draft, the message they are answering and the text they have written are sent to the provider chosen for their domain. Each domain&apos;s page names
          that provider, and webmail shows the same notice next to the AI buttons. To keep mail on your own network, use a model you run yourself, for example with Ollama.
        </Notice>
        <ProvidersPanel />
        <section aria-labelledby="ai-domains-heading" className="flex flex-col gap-3">
          <h2 id="ai-domains-heading" className="heading text-lg">
            Domains
          </h2>
          <DomainsCard />
        </section>
        <UsagePanel />
      </div>
    </>
  );
}
