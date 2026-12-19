"use client";

import { CampaignPeoplePanel } from "@/components/campaigns/people";
import { useScope } from "@/components/shell";

export default function CampaignPeoplePage() {
  const { organizationId } = useScope();
  return <CampaignPeoplePanel key={organizationId} />;
}
