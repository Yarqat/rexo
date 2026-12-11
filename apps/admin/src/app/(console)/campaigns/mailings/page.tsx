"use client";

import { CampaignsPanel } from "@/components/campaigns/campaigns";
import { useScope } from "@/components/shell";

export default function CampaignsPage() {
  const { organizationId } = useScope();
  return <CampaignsPanel key={organizationId} />;
}
