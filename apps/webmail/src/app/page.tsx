import { redirect } from "next/navigation";
import { Suspense } from "react";
import { MailApp } from "@/components/mail-app";
import { currentSession } from "@/lib/server/http";

export default async function Page() {
  let signedIn = false;
  try {
    signedIn = (await currentSession()) !== null;
  } catch {
    // Redis is away: the app shell loads and shows its own "could not reach the server" state.
    signedIn = true;
  }
  if (!signedIn) redirect("/login");
  return (
    <Suspense fallback={null}>
      <MailApp />
    </Suspense>
  );
}
