import { accountSignedOut, findSignedIn, signOutOf, signOutOfAll } from "@/lib/server/accounts";
import { authed, json, readJson, requireString } from "@/lib/server/http";

/**
 * `{ address }` signs out of that mailbox only (its session, and its webmail
 * credential when the organisation requires app passwords); the next mailbox
 * becomes active if it was the active one. No address signs out of all.
 * Answers `{ ok: true, active: address | null }`.
 */
export const POST = authed(async ({ request }) => {
  const hasBody = (request.headers.get("content-type") ?? "").toLowerCase().startsWith("application/json");
  const body = hasBody ? await readJson<{ address?: unknown }>(request, 10_000) : {};
  if (body.address === undefined || body.address === null || body.address === "") {
    await signOutOfAll();
    return json({ ok: true, active: null });
  }
  const target = await findSignedIn(requireString(body.address, "address", 320).trim());
  if (!target) throw accountSignedOut();
  const active = await signOutOf(target);
  return json({ ok: true, active: active?.address ?? null });
});
