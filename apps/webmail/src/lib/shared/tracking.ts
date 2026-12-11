/** Opens and link clicks of sent messages (opt-in per message), as the tracking routes return them. */

export type TrackingClient = "desktop" | "mobile" | "webmail" | "proxy" | "unknown";

/** One message's counts, for the Sent list: `GET /mailapi/tracking?messageIds=`. */
export interface TrackingSummary {
  messageId: string;
  opens: number;
  uniqueOpens: number;
  clicks: number;
  lastEventAt?: string;
}

export interface TrackingLink {
  index: number;
  url: string;
  clicks: number;
}

export interface TrackingEvent {
  at: string;
  kind: "open" | "click";
  link?: number;
  client: TrackingClient;
  likelyAutomatic: boolean;
}

/** `GET /mailapi/tracking/:messageId`; events oldest first, at most the last 200. */
export interface TrackingDetail extends TrackingSummary {
  firstOpenAt?: string;
  links: TrackingLink[];
  events: TrackingEvent[];
}
