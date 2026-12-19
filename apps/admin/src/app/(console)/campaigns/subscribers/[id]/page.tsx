"use client";

import { useParams } from "next/navigation";
import { SubscriberProfile } from "@/components/campaigns/profile";

export default function SubscriberPage() {
  const { id } = useParams<{ id: string }>();
  return <SubscriberProfile key={id} id={id} />;
}
