"use client";

import { Mails } from "lucide-react";
import { useScope } from "@/components/shell";
import { SharedMailboxesPanel } from "@/components/sharing/shared-mailboxes";
import { PageHeader } from "@/components/ui";

export default function SharedMailboxesPage() {
  const { organizationId } = useScope();
  return (
    <>
      <PageHeader
        icon={Mails}
        tone="mint"
        title="Shared mailboxes"
        description="Inboxes such as support@ or billing@ that several people work from. Nobody signs in to them: you choose who may read, organise and send from each one."
      />
      <SharedMailboxesPanel key={organizationId} />
    </>
  );
}
