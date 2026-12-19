import { createHash, randomBytes } from "node:crypto";
import { deriveKey, open, seal } from "./crypto";
import { encryptionAtSignIn } from "./encryption";
import { internalApiToken } from "./env";
import { HttpError } from "./errors";
import { closeImapSession, verifyCredentials } from "./imap";
import { internalApi, InternalApiError } from "./internal-api";
import { KEY_PREFIX, redis } from "./redis";
import { createSession, destroySession, type Session } from "./session";

/**
 * How a mailbox's password gets it into webmail.
 *
 * - "imap": Dovecot accepted the typed password; it is kept in the session.
 * - "minted": Dovecot refused it because the organisation requires app
 *   passwords for mail apps, but the API confirmed it is the mailbox's own
 *   password. Webmail then asks the API for a sign-in credential of its own
 *   and keeps that in the session instead, so the mailbox password is never
 *   stored and never accepted by Dovecot from mail apps.
 */
export type SignInMode = "imap" | "minted";

/** "login" from the sign-in page; "add" adds another mailbox next to those already signed in. */
export type SignInPurpose = "login" | "add";

export interface PendingSignIn {
  address: string;
  password: string;
  mode: SignInMode;
  createdAt: number;
  purpose: SignInPurpose;
}

export const PENDING_COOKIE = "rexo_mail_pending";
export const PENDING_TTL_SECONDS = 5 * 60;
export const PENDING_COOKIE_PATH = "/mailapi/auth";
/** Adding a mailbox: the passkey answer may come to /mailapi/accounts/add or /mailapi/auth/passkey. */
export const PENDING_ADD_COOKIE = "rexo_mail_pending_add";
export const PENDING_ADD_COOKIE_PATH = "/mailapi";

const PENDING_ID = /^[A-Za-z0-9_-]{43}$/;
/** The API's ids are UUIDs; anything else never goes into a URL. */
const CREDENTIAL_ID = /^[0-9a-fA-F-]{8,64}$/;

/** WebAuthn options as the API sends them; passed to the browser untouched. */
export type PasskeyOptions = Record<string, unknown>;

/* ------------------------------ Password check ---------------------------- */

/**
 * Finds out whether `password` lets `address` into webmail, and how.
 * Returns null for a wrong password (and for anything the API cannot vouch
 * for). Throws only when the mail server itself cannot check sign-ins.
 *
 * Dovecot also accepts app passwords, which are meant for mail apps only.
 * Webmail can add app passwords and passkeys, so a leaked app password must
 * not open it: when the API is there, it has to confirm that the password
 * Dovecot accepted is the mailbox's own.
 */
export async function checkPassword(address: string, password: string): Promise<SignInMode | null> {
  const imapAccepted = await verifyCredentials(address, password);
  // Without the internal API there are no app passwords, so Dovecot's answer
  // is the whole answer.
  if (!internalApiToken()) return imapAccepted ? "imap" : null;
  let result: { valid?: unknown; requireAppPasswords?: unknown };
  try {
    result = await internalApi<{ valid?: unknown; requireAppPasswords?: unknown }>(address, "/identity/password-check", {
      body: { password },
    });
  } catch (err) {
    // A throttled check must not turn into "wrong password" silently: say so.
    if (err instanceof InternalApiError && err.status === 429) throw err;
    // Dovecot took the password but the API cannot say whether it is the
    // mailbox's own or an app password: stop rather than guess.
    if (imapAccepted && !(err instanceof InternalApiError && err.upstreamCode === "mailbox_unavailable")) {
      throw new HttpError(
        503,
        "sign_in_unavailable",
        "Your password could not be checked right now. Try again in a moment; if it continues, tell your administrator.",
      );
    }
    // Unknown mailbox (403 mailbox_unavailable), API away, anything else:
    // the same answer as a wrong password, so nothing about the mailbox leaks.
    return null;
  }
  if (result?.valid !== true) return null;
  if (imapAccepted) return "imap";
  return result.requireAppPasswords === true ? "minted" : null;
}

/* --------------------------------- Passkeys -------------------------------- */

/**
 * Asks the API whether this mailbox has passkeys, and if so for the
 * options the browser needs to use one. Returns null when none is needed.
 *
 * When webmail has no internal-API token at all, the API cannot hold any
 * passkeys for this server's mailboxes, so there is nothing to ask and sign-in
 * goes ahead with the password alone. When the token is set but the API does
 * not answer, sign-in stops: going ahead would let a password alone past a
 * mailbox that has chosen a passkey as its second step.
 */
export async function passkeyChallenge(address: string): Promise<PasskeyOptions | null> {
  if (!internalApiToken()) return null;
  let result: { required?: unknown; options?: unknown };
  try {
    result = await internalApi(address, "/identity/passkeys/authentication-options", { body: {} });
  } catch {
    throw new HttpError(
      503,
      "sign_in_unavailable",
      "Your password is right, but sign-in cannot be finished right now. Try again in a moment; if it continues, tell your administrator.",
    );
  }
  if (result?.required !== true) return null;
  if (!result.options || typeof result.options !== "object") {
    throw new HttpError(503, "sign_in_unavailable", "Sign-in with your passkey is not available right now. Try again in a moment.");
  }
  return result.options as PasskeyOptions;
}

/** True when the API accepted the passkey answer for this mailbox. */
export async function verifyPasskey(address: string, response: Record<string, unknown>): Promise<boolean> {
  try {
    await internalApi(address, "/identity/passkeys/verify", { body: { response } });
    return true;
  } catch (err) {
    if (err instanceof InternalApiError && (err.upstreamCode === "invalid_passkey" || err.upstreamStatus === 400 || err.upstreamStatus === 404)) {
      return false;
    }
    throw new HttpError(503, "sign_in_unavailable", "Your passkey could not be checked right now. Try again in a moment.");
  }
}

/* ----------------------------- Pending sign-ins ---------------------------- */

function pendingKey(id: string): string {
  return `${KEY_PREFIX}pending:${createHash("sha256").update(id).digest("hex")}`;
}

function pendingSealKey(id: string): Buffer {
  return deriveKey("pending/v1", Buffer.from(id, "utf8"));
}

/**
 * Holds a checked password for the few minutes between the password and the
 * passkey. Sealed exactly like a session (key from the id, Redis key a hash
 * of it), so a copy of Redis alone reveals nothing.
 */
export async function createPending(address: string, password: string, mode: SignInMode, purpose: SignInPurpose = "login"): Promise<string> {
  const id = randomBytes(32).toString("base64url");
  const stored: PendingSignIn = { address, password, mode, createdAt: Date.now(), purpose };
  const key = pendingKey(id);
  await redis().set(key, seal(pendingSealKey(id), Buffer.from(JSON.stringify(stored), "utf8"), key), "EX", PENDING_TTL_SECONDS);
  return id;
}

/** Reads and deletes in one step: a pending sign-in can be finished once, whatever happens. */
export async function takePending(id: string | undefined): Promise<PendingSignIn | null> {
  if (!id || !PENDING_ID.test(id)) return null;
  const key = pendingKey(id);
  const sealed = await redis().getdelBuffer(key);
  if (!sealed) return null;
  const plain = open(pendingSealKey(id), sealed, key);
  if (!plain) return null;
  try {
    const stored = JSON.parse(plain.toString("utf8")) as PendingSignIn;
    if (typeof stored.address !== "string" || typeof stored.password !== "string" || (stored.mode !== "imap" && stored.mode !== "minted")) {
      return null;
    }
    if (Date.now() - stored.createdAt > PENDING_TTL_SECONDS * 1000) return null;
    return { ...stored, purpose: stored.purpose === "add" ? "add" : "login" };
  } catch {
    return null;
  }
}

/* --------------------------------- Sessions -------------------------------- */

export interface MintedCredential {
  id: string;
  secret: string;
  expiresAt: string;
}

/** Creates the webmail session once every step has passed. */
export async function finishSignIn(address: string, password: string, mode: SignInMode): Promise<Session> {
  // encrypted-storage: first, so a credential minted below can open the new keys too.
  const recoveryKey = await encryptionAtSignIn(address, password);
  if (mode === "imap") return createSession(address, password, { recoveryKey });

  let minted: MintedCredential;
  try {
    minted = await internalApi<MintedCredential>(address, "/identity/webmail-credentials", { body: { password } });
  } catch {
    throw new HttpError(503, "sign_in_unavailable", "Sign-in cannot be finished right now. Try again in a moment; if it continues, tell your administrator.");
  }
  if (typeof minted?.secret !== "string" || typeof minted.id !== "string" || !CREDENTIAL_ID.test(minted.id)) {
    throw new HttpError(503, "sign_in_unavailable", "Sign-in cannot be finished right now. Try again in a moment.");
  }
  // Prove the mail server takes the new credential before handing out a
  // session that would fail on its first request.
  let accepted = false;
  try {
    accepted = await verifyCredentials(address, minted.secret);
  } catch {
    accepted = false;
  }
  if (!accepted) {
    await revokeCredential(address, minted.id);
    throw new HttpError(503, "mail_server_unavailable", "The mail server did not accept the sign-in. Try again in a moment; if it continues, tell your administrator.");
  }
  return createSession(address, minted.secret, { credentialId: minted.id, recoveryKey });
}

/**
 * Asks the API for a new webmail sign-in credential with the (new) mailbox
 * password and checks the mail server takes it. Used after the person
 * changed their password, which ends every credential made with the old one.
 */
export async function mintCredential(address: string, password: string): Promise<MintedCredential> {
  const minted = await internalApi<MintedCredential>(address, "/identity/webmail-credentials", { body: { password } });
  if (typeof minted?.secret !== "string" || typeof minted.id !== "string" || !CREDENTIAL_ID.test(minted.id)) {
    throw new HttpError(503, "sign_in_unavailable", "Your password was changed, but webmail could not sign in again with it. Sign out and sign in with your new password.");
  }
  const accepted = await verifyCredentials(address, minted.secret).catch(() => false);
  if (!accepted) {
    await revokeCredential(address, minted.id);
    throw new HttpError(503, "sign_in_unavailable", "Your password was changed, but webmail could not sign in again with it. Sign out and sign in with your new password.");
  }
  return minted;
}

/** Withdraws a credential the API issued for a webmail session. Never fails the caller. */
export async function revokeCredential(address: string, credentialId: string | undefined): Promise<void> {
  if (!credentialId || !CREDENTIAL_ID.test(credentialId)) return;
  await internalApi(address, `/identity/webmail-credentials/${credentialId}`, { method: "DELETE" }).catch(() => {});
}

/** Ends a session completely: the session, its IMAP connections and any credential issued for it. */
export async function endSession(session: Session): Promise<void> {
  await revokeCredential(session.address, session.credentialId);
  await destroySession(session.id);
  await closeImapSession(session.id);
}
