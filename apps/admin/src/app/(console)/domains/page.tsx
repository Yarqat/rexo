"use client";

import { Globe, Plus } from "lucide-react";
import { useMe } from "@/components/auth";
import { DomainList } from "@/components/domain-list";
import { useScope } from "@/components/shell";
import { LinkButton, PageHeader } from "@/components/ui";
import { can } from "@/lib/permissions";

export default function DomainsPage() {
  const me = useMe();
  const { organizationId, organizations, orgName } = useScope();
  const canAdd = can(me.roles, "domains.manage");
  const addHref = organizationId ? `/domains/new?organization=${encodeURIComponent(organizationId)}` : "/domains/new";

  return (
    <>
      <PageHeader
        icon={Globe}
        tone="mint"
        title="Domains"
        description="The domains this server handles mail for. Each one must be verified and have the right DNS records before mail flows."
        actions={
          canAdd ? (
            <LinkButton href={addHref} icon={Plus}>
              Add domain
            </LinkButton>
          ) : undefined
        }
      />
      <DomainList
        key={organizationId}
        organizationId={organizationId}
        // The column only helps when several organisations are mixed together.
        orgName={!organizationId && organizations.length > 1 ? orgName : undefined}
        canAdd={canAdd}
      />
    </>
  );
}
