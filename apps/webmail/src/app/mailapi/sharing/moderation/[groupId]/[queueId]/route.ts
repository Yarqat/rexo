import { authed, json } from "@/lib/server/http";
import { internalApi } from "@/lib/server/internal-api";
import { requireId, requireQueueId, segmentAfter } from "@/lib/server/sharing-routes";

function target(url: URL): string {
  const groupId = requireId(segmentAfter(url, "moderation"), "group");
  const queueId = requireQueueId(segmentAfter(url, "moderation", 2));
  return `/sharing/moderation/${groupId}/${queueId}`;
}

/** Release a held message: it is delivered to the group as sent. */
export const POST = authed(async ({ url, session }) => {
  await internalApi(session.address, `${target(url)}/release`, { method: "POST" });
  return json({ ok: true });
});

/** Decline a held message: it is deleted and the sender is not told. */
export const DELETE = authed(async ({ url, session }) => {
  await internalApi(session.address, target(url), { method: "DELETE" });
  return json({ ok: true });
});
