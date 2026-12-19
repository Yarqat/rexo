import type { ModerationQueue } from "@/lib/shared/sharing";
import { authed, json } from "@/lib/server/http";
import { internalApi } from "@/lib/server/internal-api";

/** Groups this person moderates and the messages waiting for them. Empty when they moderate none. */
export const GET = authed(async ({ session }) => {
  const result = await internalApi<Partial<ModerationQueue>>(session.address, "/sharing/moderation");
  const queue: ModerationQueue = {
    groups: Array.isArray(result?.groups) ? result.groups : [],
    items: Array.isArray(result?.items) ? result.items : [],
  };
  return json(queue);
});
