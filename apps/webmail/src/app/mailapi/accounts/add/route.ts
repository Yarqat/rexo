import { authed, readJson } from "@/lib/server/http";
import { passkeyStep, passwordStep } from "@/lib/server/sign-in-steps";

/**
 * Adds another mailbox to this browser and makes it active. It takes the
 * same steps as signing in: `{ address, password }` first, answered with
 * `{ address }` or `{ passkeyRequired, options }`; then, for a mailbox with
 * passkeys, `{ response }` here (or at /mailapi/auth/passkey). Being signed in
 * to one mailbox never lets another in.
 */
export const POST = authed(async ({ request }) => {
  const body = await readJson<{ address?: unknown; password?: unknown; response?: unknown }>(request, 64_000);
  if (body.response !== undefined) return passkeyStep(request, body, ["add"]);
  return passwordStep(request, body, "add");
});
