"use client";

import { TemplatesPanel } from "@/components/campaigns/misc";
import { useScope } from "@/components/shell";

export default function TemplatesPage() {
  const { organizationId } = useScope();
  return <TemplatesPanel key={organizationId} />;
}
