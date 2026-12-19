import { requirePassword } from "@/lib/server/encryption";
import { HttpError } from "@/lib/server/errors";
import { authed, json, readJson } from "@/lib/server/http";
import { closeImapSession } from "@/lib/server/imap";
import { internalApi } from "@/lib/server/internal-api";
import { updateSession } from "@/lib/server/session";
import { isRecoveryKey } from "@/lib/shared/encryption";

/**
 * No recovery key: new keys, so new mail can be read again. Mail encrypted
 * with the old keys stays on the server and stays unreadable.
 */
export const POST = authed(async ({ request, session }) => {
  const body = await readJson<{ password?: unknown; confirm?: unknown }>(request, 4_000);
  const password = requirePassword(body.password);
  if (body.confirm !== true) {
    throw new HttpError(400, "validation_failed", "Confirm that mail encrypted with your old keys will stay unreadable.", {
      confirm: "Tick this to confirm.",
    });
  }
  const result = await internalApi<{ recoveryKey?: unknown; foldersNotRenewed?: unknown }>(session.address, "/encryption/start-over", {
    body: { password, confirm: true, ...(session.credentialId ? { sessionCredential: session.password } : {}) },
    timeoutMs: 120_000,
  });
  if (isRecoveryKey(result?.recoveryKey)) await updateSession(session, { recoveryKey: result.recoveryKey });
  await closeImapSession(session.id);
  return json({
    recoveryKey: isRecoveryKey(result?.recoveryKey) ? result.recoveryKey : null,
    foldersNotRenewed: Array.isArray(result?.foldersNotRenewed) ? result.foldersNotRenewed.filter((f): f is string => typeof f === "string") : [],
  });
});
