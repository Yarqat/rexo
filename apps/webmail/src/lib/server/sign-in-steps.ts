import { cookies } from "next/headers";
import { assertRoomFor, commitNewSession } from "./accounts";
import { normaliseLogin } from "./addresses";
import { cookieSecure } from "./env";
import { HttpError } from "./errors";
import { clientIp, json } from "./http";
import { parsePasskeyResponse } from "./identity-input";
import { InternalApiError } from "./internal-api";
import {
  checkPassword,
  createPending,
  finishSignIn,
  passkeyChallenge,
  PENDING_ADD_COOKIE,
  PENDING_ADD_COOKIE_PATH,
  PENDING_COOKIE,
  PENDING_COOKIE_PATH,
  PENDING_TTL_SECONDS,
  takePending,
  verifyPasskey,
  type SignInMode,
  type SignInPurpose,
} from "./sign-in";
import { recordSuccess, releaseAttempt, reserveAttempt } from "./throttle";

/*
 * The steps of signing in to one mailbox, shared by the sign-in page and by
 * "Add another mailbox": the same throttle, password check, passkey step and
 * webmail credential, so adding a mailbox never asks for less than signing in.
 */

// One message for every kind of wrong sign-in, so the form cannot be used to find out which mailboxes exist.
const WRONG = "That address and password do not match. Check both and try again.";
const EXPIRED = "Your sign-in took too long or was already used. Enter your password again.";

function pendingCookie(purpose: SignInPurpose): { name: string; path: string } {
  return purpose === "add" ? { name: PENDING_ADD_COOKIE, path: PENDING_ADD_COOKIE_PATH } : { name: PENDING_COOKIE, path: PENDING_COOKIE_PATH };
}

function throttled(retryAfter: number): HttpError {
  const minutes = Math.ceil(retryAfter / 60);
  return new HttpError(429, "too_many_attempts", `Too many sign-in attempts. Wait ${minutes} ${minutes === 1 ? "minute" : "minutes"} and try again.`, undefined, {
    "retry-after": String(retryAfter),
  });
}

/** First step: address and password. Answers `{ address }` or `{ passkeyRequired, options }`. */
export async function passwordStep(request: Request, body: { address?: unknown; password?: unknown }, purpose: SignInPurpose): Promise<Response> {
  const typed = typeof body.address === "string" ? body.address : "";
  const password = typeof body.password === "string" ? body.password : "";
  const ip = clientIp(request);
  const address = normaliseLogin(typed);
  // Throttle on what was typed even when it is not a valid address, so garbage cannot dodge the count.
  const throttleKey = address ?? typed.slice(0, 254);

  // Over the limit is refused before anything is checked or counted.
  if (purpose === "add" && address) await assertRoomFor(address);

  // Counted before the password is checked, so parallel guesses cannot all get through.
  const state = await reserveAttempt(ip, throttleKey);
  if (state.blocked) throw throttled(state.retryAfter);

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
  if (!mode) throw new HttpError(401, "invalid_credentials", WRONG);

  await recordSuccess(ip, address);

  // A mailbox with passkeys needs one of them as well. The checked password
  // waits, sealed, for a few minutes; the browser only gets the challenge.
  const options = await passkeyChallenge(address);
  if (options) {
    const pendingId = await createPending(address, password, mode, purpose);
    const cookie = pendingCookie(purpose);
    (await cookies()).set(cookie.name, pendingId, {
      httpOnly: true,
      secure: cookieSecure(),
      sameSite: "lax",
      path: cookie.path,
      maxAge: PENDING_TTL_SECONDS,
    });
    return json({ passkeyRequired: true, options });
  }

  const session = await finishSignIn(address, password, mode);
  await commitNewSession(session, purpose);
  return json({ address });
}

/**
 * Second step: the passkey answer for the password checked a moment ago.
 * `accept` says which pending sign-ins this route may finish; what the
 * finished session does (replace, or add) comes from the sealed record.
 */
export async function passkeyStep(request: Request, body: { response?: unknown }, accept: SignInPurpose[]): Promise<Response> {
  const jar = await cookies();
  const candidates = accept.map(pendingCookie);
  const ids = candidates.map((c) => jar.get(c.name)?.value).filter((v): v is string => !!v);
  // Whatever happens next, these pending sign-ins are finished: a second try needs the password again.
  for (const c of candidates) {
    if (jar.get(c.name)?.value) jar.set(c.name, "", { httpOnly: true, secure: cookieSecure(), sameSite: "lax", path: c.path, maxAge: 0 });
  }

  const response = parsePasskeyResponse(body.response);
  let pending = null;
  for (const id of ids) {
    pending = await takePending(id);
    if (pending) break;
  }
  if (!pending || !accept.includes(pending.purpose)) throw new HttpError(401, "sign_in_expired", EXPIRED);

  // Counted against the mailbox like a password attempt, so passkey answers cannot be tried endlessly.
  const ip = clientIp(request);
  const state = await reserveAttempt(ip, pending.address);
  if (state.blocked) throw throttled(state.retryAfter);

  if (!(await verifyPasskey(pending.address, response))) {
    throw new HttpError(401, "invalid_passkey", "That passkey was not accepted. Enter your password and try again, with a passkey you added to this mailbox.");
  }
  await recordSuccess(ip, pending.address);

  if (pending.purpose === "add") await assertRoomFor(pending.address);
  const session = await finishSignIn(pending.address, pending.password, pending.mode);
  await commitNewSession(session, pending.purpose);
  return json({ address: pending.address });
}
