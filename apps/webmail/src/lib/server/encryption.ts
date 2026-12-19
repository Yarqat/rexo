import { isRecoveryKey, type EncryptionStatus } from "@/lib/shared/encryption";
import { internalApiToken } from "./env";
import { HttpError } from "./errors";
import { internalApi } from "./internal-api";

/*
 * Encrypted storage (zero-access encryption at rest). The mail server
 * encrypts; the API keeps the key secret wrapped by the person's own
 * credentials; webmail only passes the person's password along when they
 * type it, and shows the recovery key once.
 */

/**
 * Right after a sign-in, with the password that was just checked: the API
 * makes the mailbox's keys when its organisation has switched encrypted
 * storage on, and returns a recovery key while the person has not saved one.
 * Never stops a sign-in: without an answer the keys are made next time.
 */
export async function encryptionAtSignIn(address: string, password: string): Promise<string | undefined> {
  if (!internalApiToken()) return undefined;
  try {
    const result = await internalApi<{ recoveryKey?: unknown }>(address, "/encryption/sign-in", { body: { password }, timeoutMs: 60_000 });
    return isRecoveryKey(result?.recoveryKey) ? result.recoveryKey : undefined;
  } catch {
    return undefined;
  }
}

export async function encryptionStatus(address: string, withCounts: boolean): Promise<EncryptionStatus> {
  return internalApi<EncryptionStatus>(address, "/encryption", { query: withCounts ? { counts: 1 } : undefined, timeoutMs: withCounts ? 60_000 : undefined });
}

/** A password typed into one of the encrypted-storage screens. */
export function requirePassword(value: unknown, field = "password"): string {
  if (typeof value !== "string" || value.length === 0) {
    throw new HttpError(400, "validation_failed", "Enter your password.", { [field]: "Enter your password." });
  }
  if (value.length > 1024) throw new HttpError(400, "validation_failed", "That password is too long.", { [field]: "That password is too long." });
  return value;
}

/** A recovery key as typed or pasted; the API reads it however it was written. */
export function requireRecoveryKey(value: unknown): string {
  const text = typeof value === "string" ? value.trim() : "";
  if (!text) throw new HttpError(400, "validation_failed", "Enter your recovery key.", { recoveryKey: "Enter your recovery key." });
  if (text.length > 200) throw new HttpError(400, "validation_failed", "That is not a recovery key.", { recoveryKey: "That is not a recovery key." });
  return text;
}
