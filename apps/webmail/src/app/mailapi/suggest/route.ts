import { after } from "next/server";
import { indexAge, refreshContactIndex, STALE_AFTER_MS, suggestContacts } from "@/lib/server/contacts/index";
import { authed, json } from "@/lib/server/http";

/** How long the very first request waits for the index to be built before answering with what there is. */
const FIRST_BUILD_WAIT_MS = 2500;

/**
 * Address suggestions from the mailbox's own history. An empty `q` only
 * makes sure the index is fresh (the compose window asks this when it opens),
 * so the first letters typed already get answers.
 */
export const GET = authed(async ({ url, session, imap }) => {
  const query = (url.searchParams.get("q") ?? "").replace(/[\r\n\0]+/g, " ").trim().slice(0, 100);
  const age = await indexAge(session.address);
  const refresh = () => refreshContactIndex(imap, session.address).catch(() => {});

  if (age === null) {
    const building = refresh();
    if (query) await Promise.race([building, new Promise((resolve) => setTimeout(resolve, FIRST_BUILD_WAIT_MS))]);
  } else if (age > STALE_AFTER_MS) {
    after(refresh);
  }

  return json({ items: query ? await suggestContacts(session.address, query) : [] });
});
