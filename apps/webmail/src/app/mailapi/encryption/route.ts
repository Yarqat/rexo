import { encryptionStatus } from "@/lib/server/encryption";
import { internalApiToken } from "@/lib/server/env";
import { authed, json } from "@/lib/server/http";
import { NO_ENCRYPTION, type EncryptionStatus } from "@/lib/shared/encryption";

/**
 * Encrypted storage for the signed-in mailbox. `?counts=1` (settings) also
 * asks how many messages are still stored unencrypted. A recovery key the
 * person has not confirmed saving is included until they do.
 */
export const GET = authed(async ({ url, session }) => {
  if (!internalApiToken()) return json(NO_ENCRYPTION);
  const status = await encryptionStatus(session.address, url.searchParams.get("counts") === "1");
  const body: EncryptionStatus = { ...status, ...(session.recoveryKey && !status.recoveryKeySaved ? { recoveryKey: session.recoveryKey } : {}) };
  return json(body);
});
