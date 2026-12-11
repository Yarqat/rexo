import type { DeliveryStatusResponse, MessageDelivery } from "@/lib/shared/delivery";
import { cleanId, scanReceipts } from "@/lib/server/delivery";
import { HttpError } from "@/lib/server/errors";
import { authed, json, readJson } from "@/lib/server/http";
import { internalApi, InternalApiError } from "@/lib/server/internal-api";

const MAX_IDS = 100;
const RECEIPTS_PER_CALL = 50;

/**
 * Delivery status of the signed-in mailbox's own sent messages, by Message-ID.
 * Looks for new read receipts in the inbox first, so a receipt shows up the
 * first time the sent message is looked at after it arrived.
 *
 * Answers `available: false` instead of an error when the delivery side is
 * not reachable: reading Sent must never fail because of it.
 */
export const POST = authed(async ({ request, session, imap }) => {
  const body = await readJson<{ messageIds?: unknown }>(request, 64 * 1024);
  if (!Array.isArray(body.messageIds) || body.messageIds.length > MAX_IDS) {
    throw new HttpError(400, "invalid_request", `Ask for between 0 and ${MAX_IDS} messages.`);
  }
  const ids = [...new Set(body.messageIds.map((v) => (typeof v === "string" ? cleanId(v) : null)).filter((v): v is string => v !== null))];
  if (ids.length === 0) return json({ available: true, items: [] } satisfies DeliveryStatusResponse);

  try {
    const receipts = await imap((client) => scanReceipts(client, session.address)).catch(() => []);
    for (let i = 0; i < receipts.length; i += RECEIPTS_PER_CALL) {
      await internalApi(session.address, "/delivery/receipts", { body: { receipts: receipts.slice(i, i + RECEIPTS_PER_CALL) } });
    }
    const result = await internalApi<{ items: MessageDelivery[] }>(session.address, "/delivery/status", { body: { messageIds: ids } });
    return json({ available: true, items: result.items } satisfies DeliveryStatusResponse);
  } catch (err) {
    if (err instanceof InternalApiError && err.status !== 429) {
      return json({ available: false, items: [] } satisfies DeliveryStatusResponse);
    }
    throw err;
  }
});
