import type { TrackingSummary } from "@/lib/shared/tracking";
import { HttpError } from "@/lib/server/errors";
import { authed, json } from "@/lib/server/http";
import { InternalApiError } from "@/lib/server/internal-api";
import { MAX_SUMMARY_IDS, trackingSummaries } from "@/lib/server/tracking";

/**
 * Open and click counts for the signed-in mailbox's own tracked messages,
 * for the Sent list: `?messageIds=<id>,<id>` (at most 100). Messages that
 * were not tracked, or not sent by this mailbox, are simply absent.
 *
 * When the tracking side cannot be reached the list is empty rather than an
 * error: reading Sent must never fail because of it.
 */
export const GET = authed(async ({ url, session }) => {
  const raw = url.searchParams.get("messageIds") ?? "";
  const ids = raw.split(",").map((v) => v.trim()).filter(Boolean);
  if (ids.length > MAX_SUMMARY_IDS) {
    throw new HttpError(400, "invalid_request", `Ask for at most ${MAX_SUMMARY_IDS} messages at once.`);
  }
  try {
    const items: TrackingSummary[] = await trackingSummaries(session.address, ids);
    return json({ items });
  } catch (err) {
    if (err instanceof InternalApiError && (err.upstreamStatus === 0 || err.upstreamStatus >= 500 || err.upstreamStatus === 401)) {
      return json({ items: [] as TrackingSummary[] });
    }
    throw err;
  }
});
