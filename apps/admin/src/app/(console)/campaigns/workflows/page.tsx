"use client";

import { WorkflowsPanel } from "@/components/campaigns/workflows/list";
import { useScope } from "@/components/shell";

export default function WorkflowsPage() {
  const { organizationId } = useScope();
  return <WorkflowsPanel key={organizationId} />;
}
