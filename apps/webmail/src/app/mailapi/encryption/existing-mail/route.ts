import { requirePassword } from "@/lib/server/encryption";
import { authed, json, readJson } from "@/lib/server/http";
import { internalApi } from "@/lib/server/internal-api";
import type { EncryptionStatus } from "@/lib/shared/encryption";

/**
 * Encrypts the mail stored before encrypted storage was on. The person types
 * their password, which is what opens their key for the mail server.
 */
export const POST = authed(async ({ request, session }) => {
  const body = await readJson<{ password?: unknown }>(request, 4_000);
  const password = requirePassword(body.password);
  return json(await internalApi<EncryptionStatus>(session.address, "/encryption/existing-mail", { body: { credential: password }, timeoutMs: 30_000 }));
});
