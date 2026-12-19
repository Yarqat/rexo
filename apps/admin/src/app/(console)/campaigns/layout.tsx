"use client";

import { useMe } from "@/components/auth";
import { MarketingOff } from "@/components/marketing";
import { marketingOn } from "@/lib/marketing";

/**
 * Every campaign page. While the owner has turned marketing off, an address
 * typed or bookmarked here shows why the page is closed instead of a page
 * whose every request the API refuses (409 campaigns_off).
 */
export default function CampaignsLayout({ children }: { children: React.ReactNode }) {
  const me = useMe();
  if (!marketingOn(me)) return <MarketingOff />;
  return <>{children}</>;
}
