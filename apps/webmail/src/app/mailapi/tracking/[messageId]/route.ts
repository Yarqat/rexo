import type { TrackingDetail } from "@/lib/shared/tracking";
import { HttpError } from "@/lib/server/errors";
import { authed, json } from "@/lib/server/http";
import { trackingDetail } from "@/lib/server/tracking";

/** The path segment after /mailapi/tracking/, decoded; "" when it is missing or not valid percent-encoding. */
function messageIdFrom(url: URL): string {
  const parts = url.pathname.split("/").filter(Boolean);
  const index = parts.indexOf("tracking");
  const raw = index === -1 ? "" : (parts[index + 1] ?? "");
  try {
    return decodeURIComponent(raw);
  } catch {
    return "";
  }
}

/**
 * Everything about one of the signed-in mailbox's own tracked messages:
 * counts, each link with its clicks, and the latest 200 events. A message
 * the mailbox did not send (or did not track) is "not found".
 */
export const GET = authed(async ({ url, session }) => {
  const messageId = messageIdFrom(url);
  if (!messageId) throw new HttpError(404, "not_found", "There is no tracking for this message.");
  const detail: TrackingDetail = await trackingDetail(session.address, messageId);
  return json(detail);
});
