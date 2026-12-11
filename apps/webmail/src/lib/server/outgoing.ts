import type { ComposePayload, Settings } from "@/lib/shared/types";
import { buildMessage, newMessageId, type BuiltMessage } from "./compose";
import { resolveIdentity } from "./sharing";
import { createTracker, trackRequest } from "./tracking";

/**
 * Builds a message that is about to go out, the same way for sending at once
 * and for a held message leaving the undo-send wait: the From address is
 * checked against what the API allows this mailbox now (sharing), and the
 * Message-ID is chosen first so opt-in tracking (opens and link clicks) can
 * be registered for it. Pass `register: false` to only validate, without
 * registering anything.
 */
export async function buildOutgoing(
  address: string,
  settings: Settings,
  payload: ComposePayload,
  options: { register?: boolean } = {},
): Promise<BuiltMessage> {
  const identity = await resolveIdentity(address, payload.from);
  const messageId = newMessageId(identity.address);
  // --- tracking: "Track" (and the older "opened" choice) register here, link rewriting happens while building.
  const track = trackRequest(payload);
  const tracker = track && options.register !== false ? createTracker(address, messageId, track) : undefined;
  return buildMessage({ address }, settings, payload, {
    draft: false,
    identity,
    messageId,
    readReceipt: payload.readReceipt === true,
    tracker,
  });
}
