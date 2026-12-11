"use client";

import { ListsPanel } from "@/components/campaigns/lists";
import { useScope } from "@/components/shell";

export default function ListsPage() {
  const { organizationId } = useScope();
  return <ListsPanel key={organizationId} />;
}
