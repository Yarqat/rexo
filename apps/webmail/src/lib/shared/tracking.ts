/** Email tracking shapes shared by the /mailapi/tracking routes and the interface. */

export type TrackingClient = "desktop" | "mobile" | "webmail" | "proxy" | "unknown";

/** `GET /mailapi/tracking?messageIds=` items: one per tracked message, for the Sent list. */
export interface TrackingSummary {
  messageId: string;
  opens: number;
  uniqueOpens: number;
  clicks: number;
  lastEventAt?: string;
}

export interface TrackingEvent {
  at: string;
  kind: "open" | "click";
  /** The link's index, for clicks. */
  link?: number;
  client: TrackingClient;
  /** Probably a machine: an image proxy, or right after delivery. */
  likelyAutomatic: boolean;
}

/** `GET /mailapi/tracking/:messageId`. */
export interface TrackingDetail {
  messageId: string;
  opens: number;
  uniqueOpens: number;
  clicks: number;
  firstOpenAt?: string;
  lastEventAt?: string;
  links: Array<{ index: number; url: string; clicks: number }>;
  /** At most the latest 200, oldest first. */
  events: TrackingEvent[];
}
