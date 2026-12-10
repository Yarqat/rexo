"use client";

import { usePathname, useRouter } from "next/navigation";
import { useEffect } from "react";
import { useAuth } from "@/components/auth";
import { AuthCard, AuthFrame } from "@/components/auth-frame";
import { Shell } from "@/components/shell";
import { ErrorState, FullScreenLoader } from "@/components/states";

/** Every page in this group needs a signed-in administrator. */
export default function ConsoleLayout({ children }: { children: React.ReactNode }) {
  const { state, refresh } = useAuth();
  const router = useRouter();
  const pathname = usePathname();

  useEffect(() => {
    if (state.status === "needs-setup") router.replace("/setup");
    if (state.status === "signed-out") {
      router.replace(pathname === "/" ? "/login" : `/login?next=${encodeURIComponent(pathname)}`);
    }
  }, [state.status, router, pathname]);

  if (state.status === "signed-in") return <Shell>{children}</Shell>;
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
