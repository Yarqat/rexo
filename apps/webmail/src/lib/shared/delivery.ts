/** Delivery status shapes shared by the delivery routes and the interface. */

export type RecipientState = "delivered" | "deferred" | "bounced";

export interface DeliveryEvent {
  id: string;
  /** Postfix's word: sent, deferred, bounced or expired. */
  status: string;
  at: string;
  dsn: string | null;
  detail: string;
  relay: string | null;
  reason: string;
}

export interface RecipientDelivery {
  address: string;
  origAddress: string | null;
  state: RecipientState;
  at: string;
  /** One plain sentence. */
  reason: string;
  /** What the receiving server said, word for word. */
  detail: string;
  /** Delivered to a mailbox on this server. */
  local: boolean;
  events: DeliveryEvent[];
}

export interface ReadReceipt {
  recipient: string;
  disposition: "displayed" | "deleted" | "other";
  at: string;
}

export interface MessageDelivery {
  messageId: string;
  recipients: RecipientDelivery[];
  receipts: ReadReceipt[];
  readSignal: { firstOpenedAt: string | null; opens: number } | null;
}

export interface DeliveryStatusResponse {
  /** False when delivery status cannot be looked up right now (the rest of webmail still works). */
  available: boolean;
  items: MessageDelivery[];
}

export interface DeliveryOptions {
  /** Delivery status is set up on this server. */
  available: boolean;
  /** The administrator allows the "opened" signal. */
  readSignalAllowed: boolean;
}

/** A sender's request for a read receipt on a message the person received. */
export interface ReceiptRequest {
  /** Where the receipt would go. */
  to: string | null;
  /** Already answered (sent or declined), from this or another mail app. */
  answered: boolean;
}

/** One summary for a sent message in the list, worst news first. */
export type SentBadge = "bounced" | "deferred" | "delivered" | "read" | null;

export function badgeFor(item: MessageDelivery | undefined): SentBadge {
  if (!item) return null;
  const states = item.recipients.map((r) => r.state);
  if (states.includes("bounced")) return "bounced";
  if (states.includes("deferred")) return "deferred";
  if (item.receipts.some((r) => r.disposition === "displayed")) return "read";
  if (states.length > 0 && states.every((s) => s === "delivered")) return "delivered";
  return null;
}
