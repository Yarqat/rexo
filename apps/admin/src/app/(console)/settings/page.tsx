"use client";

import { SlidersHorizontal } from "lucide-react";
import { useMe } from "@/components/auth";
import { MarketingSwitchCard } from "@/components/marketing";
import { DeniedState } from "@/components/states";
import { Card, PageHeader } from "@/components/ui";
import { can } from "@/lib/permissions";

/** Server-wide choices, owner only. */
export default function ServerSettingsPage() {
  const me = useMe();
  const allowed = can(me.roles, "services");
  return (
    <>
      <PageHeader icon={SlidersHorizontal} tone="violet" title="Server settings" description="Choices that apply to the whole server and every organisation on it." />
      {allowed ? (
        <div className="flex flex-col gap-6">
          <MarketingSwitchCard />
        </div>
      ) : (
        <Card>
          <DeniedState what="Only the server owner can change server settings." />
        </Card>
      )}
    </>
  );
}
