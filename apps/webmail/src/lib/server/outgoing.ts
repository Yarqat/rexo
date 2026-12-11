import type { ComposePayload, Settings } from "@/lib/shared/types";
import { buildMessage, newMessageId, type BuiltMessage } from "./compose";
import { createReadSignal } from "./delivery";
import { resolveIdentity } from "./sharing";

/**
 * Builds a message that is about to go out, the same way for sending at once
 * and for a held message leaving the undo-send wait: the From address is
 * checked against what the API allows this mailbox now (sharing), and the
 * Message-ID is chosen first so the opt-in "opened" signal can be registered
 * for it (delivery). Pass `register: false` to only validate, without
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
  const wantsSignal = payload.readSignal === true && payload.format === "html";
  const readSignalUrl = wantsSignal && options.register !== false ? await createReadSignal(address, messageId) : undefined;
  return buildMessage({ address }, settings, payload, {
    draft: false,
    identity,
    messageId,
    readReceipt: payload.readReceipt === true,
    readSignalUrl,
  });
}
