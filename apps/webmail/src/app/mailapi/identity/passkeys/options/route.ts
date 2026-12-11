import { authed, json } from "@/lib/server/http";
import { internalApi } from "@/lib/server/internal-api";

/** Options for the browser to create a new passkey for this mailbox. */
export const POST = authed(async ({ session }) => {
  return json(await internalApi<Record<string, unknown>>(session.address, "/identity/passkeys/registration-options", { body: {} }));
});
