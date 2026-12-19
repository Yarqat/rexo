"use client";

import { usePathname, useRouter } from "next/navigation";
import { useEffect } from "react";
import { useAuth } from "@/components/auth";
import { AuthCard, AuthFrame } from "@/components/auth-frame";
import { Shell } from "@/components/shell";
import { ErrorState, FullScreenLoader } from "@/components/states";
import { campaignOnlyPath } from "@/lib/nav";
import { isCampaignOnly } from "@/lib/permissions";

/** Every page in this group needs a signed-in administrator. */
export default function ConsoleLayout({ children }: { children: React.ReactNode }) {
  const { state, refresh } = useAuth();
  const router = useRouter();
  const pathname = usePathname();
  // Someone with campaign access only has Campaigns and their own account;
  // any other page (the overview at / too) sends them to Campaigns. The API
  // refuses everything else anyway.
  const misplaced = state.status === "signed-in" && isCampaignOnly(state.me.roles) && !campaignOnlyPath(pathname);

  useEffect(() => {
    if (state.status === "needs-setup") router.replace("/setup");
    if (state.status === "signed-out") {
      router.replace(pathname === "/" ? "/login" : `/login?next=${encodeURIComponent(pathname)}`);
    }
    if (misplaced) router.replace("/campaigns");
  }, [state.status, router, pathname, misplaced]);

  if (state.status === "signed-in" && !misplaced) return <Shell>{children}</Shell>;
  if (state.status === "error") {
    return (
      <AuthFrame title="Cannot reach the server">
        <AuthCard>
          <ErrorState error={state.error} onRetry={() => void refresh()} compact />
        </AuthCard>
      </AuthFrame>
    );
  }
  return <FullScreenLoader label="Loading the admin panel" />;
}
