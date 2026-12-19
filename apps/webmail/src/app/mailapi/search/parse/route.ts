import { authed, json } from "@/lib/server/http";
import { parseSearch } from "@/lib/server/search-syntax";

/** `?q=`: the search text split into terms, so the page can show them as chips. */
export const GET = authed(async ({ url }) => {
  return json({ terms: parseSearch((url.searchParams.get("q") ?? "").slice(0, 1000)) });
});
