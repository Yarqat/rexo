"use client";

import { CampaignSettingsPanel } from "@/components/campaigns/settings/org-settings";
import { useScope } from "@/components/shell";

export default function CampaignSettingsPage() {
  const { organizationId } = useScope();
  return <CampaignSettingsPanel key={organizationId} />;
}
