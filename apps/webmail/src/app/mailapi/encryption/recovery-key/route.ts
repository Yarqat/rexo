import { requirePassword } from "@/lib/server/encryption";
import { authed, json, readJson } from "@/lib/server/http";
import { internalApi } from "@/lib/server/internal-api";
import { updateSession } from "@/lib/server/session";
import { isRecoveryKey } from "@/lib/shared/encryption";

/** A new recovery key; the old one stops working. Needs the password, which opens the key. */
export const POST = authed(async ({ request, session }) => {
  const body = await readJson<{ password?: unknown }>(request, 4_000);
  const password = requirePassword(body.password);
  const result = await internalApi<{ recoveryKey?: unknown }>(session.address, "/encryption/recovery-key", { body: { password }, timeoutMs: 30_000 });
  if (!isRecoveryKey(result?.recoveryKey)) throw new Error("the API did not return a recovery key");
  // Kept (sealed) in the session until the person confirms, so a reload shows it again.
  await updateSession(session, { recoveryKey: result.recoveryKey });
  return json({ recoveryKey: result.recoveryKey });
});
