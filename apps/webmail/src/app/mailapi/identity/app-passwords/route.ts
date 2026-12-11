import { authed, json, readJson } from "@/lib/server/http";
import { parseId, parseName } from "@/lib/server/identity-input";
import { internalApi } from "@/lib/server/internal-api";
import type { AppPasswordList, CreatedAppPassword } from "@/lib/shared/identity";

/** The signed-in mailbox's app passwords (never their values). */
export const GET = authed(async ({ session }) => {
  return json(await internalApi<AppPasswordList>(session.address, "/identity/app-passwords"));
});

/** Makes a new app password; its value is in this answer only. */
export const POST = authed(async ({ request, session }) => {
  const body = await readJson<{ name?: unknown }>(request, 4_000);
  const name = parseName(body.name);
  return json(await internalApi<CreatedAppPassword>(session.address, "/identity/app-passwords", { body: { name } }), 201);
});

/** Revokes one app password: mail apps using it can no longer sign in. */
export const DELETE = authed(async ({ url, session }) => {
  const id = parseId(url.searchParams.get("id"));
  await internalApi(session.address, `/identity/app-passwords/${id}`, { method: "DELETE" });
  return json({ ok: true });
});
