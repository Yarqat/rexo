"use client";

import { useParams } from "next/navigation";
import { SendingDomainDetail } from "@/components/campaigns/sending-domains";

export default function SendingDomainPage() {
  const { id } = useParams<{ id: string }>();
  return <SendingDomainDetail key={id} id={id} />;
}
