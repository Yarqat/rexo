"use client";

import { useParams } from "next/navigation";
import { MailSearch } from "lucide-react";
import { RecipientStateBadge, Timeline } from "@/components/delivery/trace-parts";
import { trackingLine } from "@/lib/tracking";
import { useScope } from "@/components/shell";
import { DetailView } from "@/components/states";
import { Card, CardHeader, CopyButton, DefinitionList, PageHeader } from "@/components/ui";
import { api } from "@/lib/api";
import { formatDateTime } from "@/lib/format";
import { useQuery } from "@/lib/hooks";

export default function TraceMessagePage() {
  const params = useParams<{ id: string }>();
  const { orgName } = useScope();
  const query = useQuery(params.id ? `delivery-message:${params.id}` : null, () => api.delivery.message(params.id));
  const back = { href: "/delivery", label: "Message trace" };

  return (
    <DetailView query={query} title="Message" icon={MailSearch} back={back}>
      {(message) => (
        <>
          <PageHeader icon={MailSearch} tone="sky" title={message.sender || "Bounce notice"} back={back} description={`Queue id ${message.queueId}`} />
          <Card className="mb-6 p-5">
            <DefinitionList
              items={[
                { term: "Sender", value: message.sender || "None (a bounce notice)" },
                { term: "Signed in as", value: message.login ?? "Not signed in (mail from another server)" },
                {
                  term: "Message-ID",
                  value: message.messageId ? (
                    <span className="flex items-start gap-2">
                      <span className="min-w-0 break-all font-mono text-[0.8125rem]">{`<${message.messageId}>`}</span>
                      <CopyButton value={`<${message.messageId}>`} label="Copy the Message-ID" />
                    </span>
                  ) : (
                    "Not known"
                  ),
                },
                { term: "Queue id", value: <span className="font-mono">{message.queueId}</span> },
                { term: "First seen", value: formatDateTime(message.firstAt) },
                { term: "Last update", value: formatDateTime(message.lastAt) },
                ...(message.organizationId ? [{ term: "Organisation", value: orgName(message.organizationId) ?? "Another organisation" }] : []),
                // tracking: only for messages whose sender chose to track them.
                ...(message.tracking ? [{ term: "Tracking", value: trackingLine(message.tracking) }] : []),
              ]}
            />
          </Card>
          <div className="grid gap-4">
            {message.recipients.map((recipient) => (
              <Card key={recipient.address} as="section">
                <CardHeader
                  title={recipient.address || "Everyone still waiting"}
                  description={
                    <>
                      {recipient.origAddress ? <>Sent to {recipient.origAddress}, which leads here. </> : null}
                      {recipient.reason}
                    </>
                  }
                  actions={<RecipientStateBadge recipient={recipient} />}
                />
                <div className="px-5 py-4">
                  <Timeline events={recipient.events} />
                </div>
              </Card>
            ))}
          </div>
        </>
      )}
    </DetailView>
  );
}
