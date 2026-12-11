"use client";

import { VerificationPanel } from "@/components/campaigns/misc";
import { useScope } from "@/components/shell";

export default function VerificationPage() {
  const { organizationId } = useScope();
  return <VerificationPanel key={organizationId} />;
}
