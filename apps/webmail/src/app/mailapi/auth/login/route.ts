import { cookies } from "next/headers";
import { normaliseLogin } from "@/lib/server/addresses";
import { cookieSecure } from "@/lib/server/env";
import { HttpError } from "@/lib/server/errors";
import { assertSameOrigin, clientIp, json, open, readJson, setSessionCookie } from "@/lib/server/http";
import { InternalApiError } from "@/lib/server/internal-api";
import { replacePreviousSession } from "@/lib/server/previous-session";
import {
  checkPassword,
  createPending,
  finishSignIn,
  passkeyChallenge,
  PENDING_COOKIE,
  PENDING_COOKIE_PATH,
  PENDING_TTL_SECONDS,
  type SignInMode,
} from "@/lib/server/sign-in";
import { recordSuccess, releaseAttempt, reserveAttempt } from "@/lib/server/throttle";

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

  // Counted before the password is checked, so parallel guesses cannot all get through.
  const state = await reserveAttempt(ip, throttleKey);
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
    throw new HttpError(401, "invalid_credentials", WRONG);
  }

  let mode: SignInMode | null;
  try {
    mode = await checkPassword(address, password);
  } catch (err) {
    await releaseAttempt(ip, throttleKey);
    if (err instanceof InternalApiError && err.status === 429) {
      throw new HttpError(429, "too_many_attempts", "Too many sign-in attempts. Wait a few minutes and try again.", undefined, err.headers);
    }
    throw new HttpError(503, "mail_server_unavailable", "The mail server is not answering, so you cannot be signed in right now. Try again in a moment.");
  }
  if (!mode) {
    throw new HttpError(401, "invalid_credentials", WRONG);
  }

  await recordSuccess(ip, address);

  // A mailbox with passkeys needs one of them as well. The checked password
  // waits, sealed, for a few minutes; the browser only gets the challenge.
  const options = await passkeyChallenge(address);
  if (options) {
    const pendingId = await createPending(address, password, mode);
    (await cookies()).set(PENDING_COOKIE, pendingId, {
      httpOnly: true,
      secure: cookieSecure(),
      sameSite: "lax",
      path: PENDING_COOKIE_PATH,
      maxAge: PENDING_TTL_SECONDS,
    });
    return json({ passkeyRequired: true, options });
  }

  const session = await finishSignIn(address, password, mode);
  // Signing in again on the same browser replaces the old session instead of leaving it behind.
  await replacePreviousSession();
  await setSessionCookie(session.id);
  return json({ address });
});
