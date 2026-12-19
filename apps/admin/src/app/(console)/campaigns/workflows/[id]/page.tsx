"use client";

import { useParams } from "next/navigation";
import { WorkflowDetail } from "@/components/campaigns/workflows/detail";

export default function WorkflowPage() {
  const { id } = useParams<{ id: string }>();
  return <WorkflowDetail key={id} id={id} />;
}
