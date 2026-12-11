import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { CalendarApp } from "@/components/workspace/calendar-app";
import { currentSession } from "@/lib/server/http";

export const metadata: Metadata = { title: "Calendar" };

export default async function Page() {
  let signedIn = false;
  try {
    signedIn = (await currentSession()) !== null;
  } catch {
    // Redis is away: the page loads and shows its own "could not reach the server" state.
    signedIn = true;
  }
  if (!signedIn) redirect("/login");
  return <CalendarApp />;
}
