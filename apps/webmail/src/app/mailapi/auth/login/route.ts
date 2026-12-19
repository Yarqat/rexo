import { assertSameOrigin, open, readJson } from "@/lib/server/http";
import { passwordStep } from "@/lib/server/sign-in-steps";

/**
 * Signs in from the sign-in page. Replaces this browser's active session
 * (and any other session for the same mailbox); other mailboxes signed in on
 * this browser stay signed in.
 */
export const POST = open(async (request) => {
  assertSameOrigin(request);
  const body = await readJson<{ address?: unknown; password?: unknown }>(request, 10_000);
  return passwordStep(request, body, "login");
});
