import { cookies } from "next/headers";
import { normaliseLogin } from "@/lib/server/addresses";
import { HttpError } from "@/lib/server/errors";
import { assertSameOrigin, clientIp, json, open, readJson, setSessionCookie } from "@/lib/server/http";
import { closeImapSession, verifyCredentials } from "@/lib/server/imap";
import { createSession, destroySession, SESSION_COOKIE } from "@/lib/server/session";
import { checkThrottle, recordFailure, recordSuccess } from "@/lib/server/throttle";

// One message for every kind of wrong sign-in, so the form cannot be used to find out which mailboxes exist.
const WRONG = "That address and password do not match. Check both and try again.";

export const POST = open(async (request) => {
  assertSameOrigin(request);
  const body = await readJson<{ address?: unknown; password?: unknown }>(request, 10_000);
  const typed = typeof body.address === "string" ? body.address : "";
  const password = typeof body.password === "string" ? body.password : "";
  const ip = clientIp(request);
  const address = normaliseLogin(typed);
  // Throttle on what was typed even when it is not a valid address, so garbage cannot dodge the count.
  const throttleKey = address ?? typed.slice(0, 254);

  const state = await checkThrottle(ip, throttleKey);
  if (state.blocked) {
    const minutes = Math.ceil(state.retryAfter / 60);
    throw new HttpError(
      429,
      "too_many_attempts",
      `Too many sign-in attempts. Wait ${minutes} ${minutes === 1 ? "minute" : "minutes"} and try again.`,
      undefined,
      { "retry-after": String(state.retryAfter) },
    );
  }

  if (!address || password.length === 0 || password.length > 1024) {
    await recordFailure(ip, throttleKey);
    throw new HttpError(401, "invalid_credentials", WRONG);
  }

  let ok: boolean;
  try {
    ok = await verifyCredentials(address, password);
  } catch {
    throw new HttpError(503, "mail_server_unavailable", "The mail server is not answering, so you cannot be signed in right now. Try again in a moment.");
  }
  if (!ok) {
    await recordFailure(ip, throttleKey);
    throw new HttpError(401, "invalid_credentials", WRONG);
  }

  await recordSuccess(address);
  // Signing in again on the same browser replaces the old session instead of leaving it behind.
  const previous = (await cookies()).get(SESSION_COOKIE)?.value;
  if (previous) {
    await destroySession(previous);
    await closeImapSession(previous);
  }
  const session = await createSession(address, password);
  await setSessionCookie(session.id);
  return json({ address });
});
