"use client";

import { useParams, useRouter } from "next/navigation";
import { Mails, SendHorizontal } from "lucide-react";
import { useState } from "react";
import { DeletedNotice, SharedMailboxDetailView } from "@/components/sharing/shared-mailboxes";
import { DetailView } from "@/components/states";
import { Badge, PageHeader } from "@/components/ui";
import { api } from "@/lib/api";
import type { DeletedSharedMailbox } from "@/lib/api/types";
import { useQuery } from "@/lib/hooks";

const BACK = { href: "/shared-mailboxes", label: "Shared mailboxes" };

export default function SharedMailboxPage() {
  const params = useParams<{ id: string }>();
  const router = useRouter();
  const sharedId = params.id;
  const [deleted, setDeleted] = useState<DeletedSharedMailbox | null>(null);
  const query = useQuery(deleted ? null : `shared-mailbox:${sharedId}`, () => api.sharedMailboxes.get(sharedId));

  if (deleted) {
    return (
      <>
        <PageHeader icon={Mails} tone="mint" title="Shared mailbox deleted" back={BACK} />
        <DeletedNotice deleted={deleted} onDismiss={() => router.push(BACK.href)} />
      </>
    );
  }

  return (
    <DetailView query={query} title="Shared mailbox" icon={Mails} back={BACK}>
      {(shared) => (
        <>
          <PageHeader
            icon={Mails}
            tone="mint"
            title={shared.address}
            description={shared.displayName || undefined}
            badge={
              shared.canSend ? null : (
                <Badge tone="warn" icon={SendHorizontal}>
                  Sending blocked
                </Badge>
              )
            }
            back={BACK}
          />
          <SharedMailboxDetailView shared={shared} onChanged={query.reload} onDeleted={setDeleted} />
        </>
      )}
    </DetailView>
  );
}
