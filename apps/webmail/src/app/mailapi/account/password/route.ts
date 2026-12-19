import { refreshCredential } from "@/lib/server/background-credential";
import { requirePassword } from "@/lib/server/encryption";
import { authed, json, readJson } from "@/lib/server/http";
import { closeImapSession } from "@/lib/server/imap";
import { internalApi } from "@/lib/server/internal-api";
import { updateSession } from "@/lib/server/session";
import { mintCredential, revokeCredential } from "@/lib/server/sign-in";

/**
 * The person changes their own password. The API checks the current one,
 * and protects the key to their encrypted mail (if they have encrypted
 * storage) with the new one in the same step. This session carries on with
 * the new password; mail apps and other browsers need it from now on.
 */
export const POST = authed(async ({ request, session }) => {
  const body = await readJson<{ currentPassword?: unknown; newPassword?: unknown }>(request, 4_000);
  const currentPassword = requirePassword(body.currentPassword, "currentPassword");
  const newPassword = requirePassword(body.newPassword, "newPassword");
  await internalApi(session.address, "/account/password", { body: { currentPassword, newPassword }, timeoutMs: 30_000 });

  let next = session;
  if (session.credentialId) {
    // Every credential made with the old password stopped working with it.
    await revokeCredential(session.address, session.credentialId);
    const minted = await mintCredential(session.address, newPassword);
    next = await updateSession(session, { password: minted.secret, credentialId: minted.id });
  } else {
    next = await updateSession(session, { password: newPassword });
  }
  await closeImapSession(session.id);
  await refreshCredential(next).catch(() => {});
  return json({ ok: true });
});
