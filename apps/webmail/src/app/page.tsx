import { redirect } from "next/navigation";
import { Suspense } from "react";
import { MailApp } from "@/components/mail-app";
import { currentSession } from "@/lib/server/http";

async function isSignedIn(): Promise<boolean> {
  // The development preview answers mail requests in the browser and has no session to check.
  if (process.env.NODE_ENV === "development" && process.env.NEXT_PUBLIC_WEBMAIL_PREVIEW === "1") return true;
  try {
    return (await currentSession()) !== null;
  } catch {
    // Redis is away: the app shell loads and shows its own "could not reach the server" state.
    return true;
  }
}

export default async function Page() {
  if (!(await isSignedIn())) redirect("/login");
  return (
    <Suspense fallback={null}>
      <MailApp />
    </Suspense>
  );
}
