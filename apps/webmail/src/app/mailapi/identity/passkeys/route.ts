import { HttpError } from "@/lib/server/errors";
import { authed, json, readJson } from "@/lib/server/http";
import { parseId, parseName, parsePasskeyResponse, parsePassword } from "@/lib/server/identity-input";
import { internalApi } from "@/lib/server/internal-api";
import type { Passkey, PasskeyList } from "@/lib/shared/identity";

export const GET = authed(async ({ session }) => {
  return json(await internalApi<PasskeyList>(session.address, "/identity/passkeys"));
});

/** Saves a passkey the browser just created with the options from /passkeys/options. */
export const POST = authed(async ({ request, session }) => {
  const body = await readJson<{ name?: unknown; response?: unknown }>(request, 64_000);
  const name = parseName(body.name);
  const response = parsePasskeyResponse(body.response);
  return json(await internalApi<Passkey>(session.address, "/identity/passkeys", { body: { name, response } }), 201);
});

/**
 * Removes a passkey. Needs the mailbox password typed again, so somebody at
 * an unlocked computer cannot quietly take away the second sign-in step.
 */
export const DELETE = authed(async ({ request, session }) => {
  const body = await readJson<{ id?: unknown; password?: unknown }>(request, 4_000);
  const id = parseId(body.id);
  const password = parsePassword(body.password);
  const check = await internalApi<{ valid?: unknown }>(session.address, "/identity/password-check", { body: { password } });
  if (check?.valid !== true) {
    throw new HttpError(400, "wrong_password", "The passkey was not removed: the password is not correct.", { password: "This password is not correct." });
  }
  await internalApi(session.address, `/identity/passkeys/${id}`, { method: "DELETE" });
  return json({ ok: true });
});
