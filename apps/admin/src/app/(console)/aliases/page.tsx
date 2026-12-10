"use client";

import { AtSign } from "lucide-react";
import { AliasesPanel } from "@/components/aliases";
import { useScope } from "@/components/shell";
import { PageHeader } from "@/components/ui";

export default function AliasesPage() {
  const { organizationId } = useScope();
  return (
    <>
      <PageHeader
        icon={AtSign}
        tone="sky"
        title="Aliases"
        description="Extra addresses that pass their mail on to one or more mailboxes, such as sales@ or info@."
      />
      <AliasesPanel key={organizationId} />
    </>
  );
}
