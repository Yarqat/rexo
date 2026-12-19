import { authed, json } from "@/lib/server/http";
import { internalApi } from "@/lib/server/internal-api";
import { updateSession } from "@/lib/server/session";
import type { EncryptionStatus } from "@/lib/shared/encryption";

/** The person saved their recovery key: webmail forgets it, and stops asking. */
export const POST = authed(async ({ session }) => {
  const status = await internalApi<EncryptionStatus>(session.address, "/encryption/recovery-key/confirm", { method: "POST", body: {} });
  await updateSession(session, { recoveryKey: null });
  return json(status);
});
