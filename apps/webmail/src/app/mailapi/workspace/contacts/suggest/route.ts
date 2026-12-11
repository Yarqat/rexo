import { authed, clientIp, json } from "@/lib/server/http";
import { searchAddressBook } from "@/lib/server/workspace/contacts";

/**
 * Recipient suggestions from the address book, for compose:
 * `GET /mailapi/workspace/contacts/suggest?q=han` → `{ items: [{ name, email }] }`,
 * best matches first, at most 10. An empty query returns no items.
 */
export const GET = authed(async (ctx) => {
  const q = ctx.url.searchParams.get("q") ?? "";
  return json({ items: await searchAddressBook(ctx.session, q, clientIp(ctx.request)) });
});
