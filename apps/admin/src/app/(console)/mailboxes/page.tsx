"use client";

import { Inbox } from "lucide-react";
import { MailboxesPanel } from "@/components/mailboxes";
import { useScope } from "@/components/shell";
import { PageHeader } from "@/components/ui";

export default function MailboxesPage() {
  const { organizationId } = useScope();
  return (
    <>
      <PageHeader
        icon={Inbox}
        tone="violet"
        title="Mailboxes"
        description="Every email address with its own inbox, password and storage. Open one to change its details, block it, or reset its password."
      />
      {/* Switching organisation starts the list again from page one. */}
      <MailboxesPanel key={organizationId} />
    </>
  );
}
