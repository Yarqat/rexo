"use client";

import { useParams } from "next/navigation";
import { ListDetail } from "@/components/campaigns/lists";

export default function ListPage() {
  const { id } = useParams<{ id: string }>();
  return <ListDetail key={id} id={id} />;
}
