import { cookies } from "next/headers";
import { cookieSecure } from "@/lib/server/env";
import { HttpError } from "@/lib/server/errors";
import { assertSameOrigin, clientIp, json, open, readJson, setSessionCookie } from "@/lib/server/http";
import { parsePasskeyResponse } from "@/lib/server/identity-input";
import { replacePreviousSession } from "@/lib/server/previous-session";
import { finishSignIn, PENDING_COOKIE, PENDING_COOKIE_PATH, takePending, verifyPasskey } from "@/lib/server/sign-in";
import { recordSuccess, reserveAttempt } from "@/lib/server/throttle";

const EXPIRED = "Your sign-in took too long or was already used. Enter your password again.";

/** Second step of signing in: the passkey answer for the password checked a moment ago. */
export const POST = open(async (request) => {
  assertSameOrigin(request);
  const body = await readJson<{ response?: unknown }>(request, 64_000);
  const jar = await cookies();
  const pendingId = jar.get(PENDING_COOKIE)?.value;
  // Whatever happens next, this pending sign-in is finished: a second try needs the password again.
  jar.set(PENDING_COOKIE, "", { httpOnly: true, secure: cookieSecure(), sameSite: "lax", path: PENDING_COOKIE_PATH, maxAge: 0 });

  const response = parsePasskeyResponse(body.response);
  const pending = await takePending(pendingId);
  if (!pending) throw new HttpError(401, "sign_in_expired", EXPIRED);

  // Counted against the mailbox like a password attempt, so passkey answers cannot be tried endlessly.
  const ip = clientIp(request);
  const state = await reserveAttempt(ip, pending.address);
  if (state.blocked) {
    const minutes = Math.ceil(state.retryAfter / 60);
    throw new HttpError(429, "too_many_attempts", `Too many sign-in attempts. Wait ${minutes} ${minutes === 1 ? "minute" : "minutes"} and try again.`, undefined, {
      "retry-after": String(state.retryAfter),
    });
  }

  if (!(await verifyPasskey(pending.address, response))) {
    throw new HttpError(401, "invalid_passkey", "That passkey was not accepted. Enter your password and try again, with a passkey you added to this mailbox.");
  }
  await recordSuccess(ip, pending.address);

  const session = await finishSignIn(pending.address, pending.password, pending.mode);
  await replacePreviousSession();
  await setSessionCookie(session.id);
  return json({ address: pending.address });
});
