"use client";

import { SuppressionsPanel } from "@/components/campaigns/misc";
import { useScope } from "@/components/shell";

export default function SuppressionsPage() {
  const { organizationId } = useScope();
  return <SuppressionsPanel key={organizationId} />;
}
