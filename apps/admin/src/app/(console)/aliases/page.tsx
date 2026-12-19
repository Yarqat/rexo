"use client";

import { AtSign } from "lucide-react";
import { AliasesPanel } from "@/components/aliases";
import { useMe } from "@/components/auth";
import { ForwardingCard } from "@/components/mail-rules/forwarding-card";
import { useScope } from "@/components/shell";
import { PageHeader } from "@/components/ui";

export default function AliasesPage() {
  const { organizationId, organizations } = useScope();
  const me = useMe();
  // mail-rules: the forwarding switch of the organisation being looked at,
  // when there is exactly one (chosen in the switcher, or the only one).
  const forwardingOrg = organizations.find((o) => o.id === organizationId) ?? (organizations.length === 1 ? organizations[0] : undefined);
  const canEditForwarding =
    !!forwardingOrg && me.roles.some((r) => r.role === "owner" || (r.role === "org_admin" && r.organizationId === forwardingOrg.id));
  return (
    <>
      <PageHeader
        icon={AtSign}
        tone="sky"
        title="Aliases"
        description="Extra addresses that pass their mail on to one or more mailboxes, such as sales@ or info@."
      />
      <div className="flex flex-col gap-6">
        <AliasesPanel key={organizationId} />
        {forwardingOrg ? <ForwardingCard key={forwardingOrg.id} organizationId={forwardingOrg.id} organizationName={forwardingOrg.name} canEdit={canEditForwarding} /> : null}
      </div>
    </>
  );
}
