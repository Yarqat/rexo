import { assertSameOrigin, open, readJson } from "@/lib/server/http";
import { passkeyStep } from "@/lib/server/sign-in-steps";

/** Second step of signing in (or of adding a mailbox): the passkey answer for the password checked a moment ago. */
export const POST = open(async (request) => {
  assertSameOrigin(request);
  const body = await readJson<{ response?: unknown }>(request, 64_000);
  return passkeyStep(request, body, ["login", "add"]);
});
