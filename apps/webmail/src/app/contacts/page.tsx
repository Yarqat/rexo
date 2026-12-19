import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { ContactsApp } from "@/components/workspace/contacts-app";
import { currentSession } from "@/lib/server/http";

export const metadata: Metadata = { title: "Contacts" };

export default async function Page() {
  let signedIn = false;
  try {
    signedIn = (await currentSession()) !== null;
  } catch {
    // Redis is away: the page loads and shows its own "could not reach the server" state.
    signedIn = true;
  }
  if (!signedIn) redirect("/login");
  return <ContactsApp />;
}
