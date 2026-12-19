"use client";

import { SendingDomainsPanel } from "@/components/campaigns/sending-domains";
import { useScope } from "@/components/shell";

export default function SendingDomainsPage() {
  const { organizationId } = useScope();
  return <SendingDomainsPanel key={organizationId} />;
}
