import { requirePassword, requireRecoveryKey } from "@/lib/server/encryption";
import { authed, json, readJson } from "@/lib/server/http";
import { closeImapSession } from "@/lib/server/imap";
import { internalApi } from "@/lib/server/internal-api";
import type { EncryptionStatus } from "@/lib/shared/encryption";

/**
 * After an administrator reset the password: the recovery key opens the
 * encrypted mail again, and from then on the current password does too.
 */
export const POST = authed(async ({ request, session }) => {
  const body = await readJson<{ recoveryKey?: unknown; password?: unknown }>(request, 4_000);
  const recoveryKey = requireRecoveryKey(body.recoveryKey);
  const password = requirePassword(body.password);
  const status = await internalApi<EncryptionStatus>(session.address, "/encryption/recover", {
    body: {
      recoveryKey,
      password,
      // While the organisation requires app passwords this session signs in
      // with a credential of its own, which needs its own way to the key.
      ...(session.credentialId ? { sessionCredential: session.password } : {}),
    },
    timeoutMs: 30_000,
  });
  // Connections opened while the mail was locked have no key; new ones will.
  await closeImapSession(session.id);
  return json(status);
});
