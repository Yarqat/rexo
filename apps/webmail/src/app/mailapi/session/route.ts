import type { SessionInfo } from "@/lib/shared/types";
import { mailAppPorts, maxAttachmentBytes, publicHostname } from "@/lib/server/env";
import { authed, json, setSessionCookie } from "@/lib/server/http";
import { loadSettings } from "@/lib/server/settings";
import { trackingAllowed } from "@/lib/server/tracking";

export const GET = authed(async ({ session, request }) => {
  // The cookie's lifetime slides along with the session in Redis.
  await setSessionCookie(session.id);
  const info: SessionInfo = {
    address: session.address,
    csrf: session.csrf,
    settings: await loadSettings(session.address),
    mailApp: {
      // Without REXO_HOSTNAME the best guess is the name this page was opened on.
      host: publicHostname() || (request.headers.get("x-forwarded-host") ?? request.headers.get("host") ?? "").split(":")[0]!,
      ...mailAppPorts(),
    },
    maxAttachmentBytes: maxAttachmentBytes(),
    trackingAllowed: await trackingAllowed(session.address),
  };
  return json(info);
});
