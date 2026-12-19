"use client";

import { CampaignAnalyticsPanel } from "@/components/campaigns/analytics";
import { useScope } from "@/components/shell";

export default function CampaignAnalyticsPage() {
  const { organizationId } = useScope();
  return <CampaignAnalyticsPanel key={organizationId} />;
}
