import type { ComposePayload } from "@/lib/shared/types";
import type { TrackingDetail, TrackingSummary } from "@/lib/shared/tracking";
import { cleanId } from "./delivery";
import { HttpError } from "./errors";
import { internalApi, InternalApiError } from "./internal-api";
import { collectComposeLinks, sanitizeComposeHtml } from "./sanitize";
import type { TrackedLookup } from "./tracked-lookup";

/**
 * Email tracking in webmail: what the owner allows, registering a message's
 * pixel and links with the API as it goes out, rewriting the links of the
 * copy that is sent, and reading the counts back for the sender only.
 */

export const MAX_TRACKED_LINKS = 200;
export const MAX_SUMMARY_IDS = 100;
/** Tracked Message-IDs asked for by the "Tracked" filter: the same cap the IMAP search applies (MAX_TRACKED_IDS). */
const MAX_TRACKED_LOOKUP = 500;
const MAX_URL_LENGTH = 2048;
const OPTIONS_TTL_MS = 60_000;
const OPTIONS_FAILURE_TTL_MS = 10_000;
/** Exactly what the API hands out: https://<host>/t/o|c/<48-character token>. */
const TRACKING_URL_RE = /^https:\/\/[A-Za-z0-9.-]+(:\d+)?\/t\/[oc]\/[A-Za-z0-9_-]{48}$/;

export interface TrackingAllowed {
  opens: boolean;
  clicks: boolean;
}

const NOTHING_ALLOWED: TrackingAllowed = { opens: false, clicks: false };
let cachedOptions: { value: TrackingAllowed; until: number } | null = null;

/**
 * What the owner allows server-wide. Cached for a minute (it is the same for
 * every mailbox); when the API cannot be asked, nothing is offered.
 */
export async function trackingAllowed(address: string): Promise<TrackingAllowed> {
  const now = Date.now();
  if (cachedOptions && cachedOptions.until > now) return { ...cachedOptions.value };
  try {
    const result = await internalApi<Partial<TrackingAllowed>>(address, "/tracking/options", { timeoutMs: 3000 });
    const value = { opens: result?.opens === true, clicks: result?.clicks === true };
    cachedOptions = { value, until: now + OPTIONS_TTL_MS };
    return value;
  } catch {
    // Asked again shortly, so a slow API does not hold up every page load meanwhile.
    cachedOptions = { value: NOTHING_ALLOWED, until: now + OPTIONS_FAILURE_TTL_MS };
    return { ...NOTHING_ALLOWED };
  }
}

/** For tests: forget the cached owner switches. */
export function forgetTrackingOptions(): void {
  cachedOptions = null;
}

export interface TrackRequest {
  opens: boolean;
  clicks: boolean;
}

/** What the person ticked. Plain-text messages can carry neither an image nor rewritten links. */
export function trackRequest(payload: ComposePayload): TrackRequest | null {
  if (payload.format !== "html") return null;
  const opens = payload.trackOpens === true || payload.readSignal === true;
  const clicks = payload.trackClicks === true;
  return opens || clicks ? { opens, clicks } : null;
}

export interface LinkPlan {
  /** The distinct addresses to track, in order; position n is link n. */
  urls: string[];
  /** For each link in the HTML (by sanitiser position): its address and tracked index, or null to leave it alone. */
  positions: Array<{ href: string; index: number | null }>;
}

function isUnsubscribe(value: string): boolean {
  return /unsub|opt[-_ ]?out/i.test(value);
}

/** A complete http(s) address the API will accept, or null. */
function trackableUrl(href: string): string | null {
  if (!/^https?:\/\//i.test(href) || href.length > MAX_URL_LENGTH) return null;
  try {
    const url = new URL(href);
    if ((url.protocol !== "http:" && url.protocol !== "https:") || !url.hostname) return null;
    return url.href.length <= MAX_URL_LENGTH && /^[\x21-\x7e]+$/.test(url.href) ? href : null;
  } catch {
    return null;
  }
}

/**
 * Decides which links of sanitised compose HTML are tracked: web links only
 * (never mailto:, tel: or links within the message), never unsubscribe
 * links (by address or by text), the same address once, at most 200.
 */
export function planLinks(html: string): LinkPlan {
  const urls: string[] = [];
  const indexOf = new Map<string, number>();
  const positions = collectComposeLinks(html).map(({ href, text }) => {
    const url = trackableUrl(href);
    if (!url || isUnsubscribe(href) || isUnsubscribe(text)) return { href, index: null };
    let index = indexOf.get(url);
    if (index === undefined) {
      if (urls.length >= MAX_TRACKED_LINKS) return { href, index: null };
      index = urls.length;
      urls.push(url);
      indexOf.set(url, index);
    }
    return { href, index };
  });
  return { urls, positions };
}

/**
 * The same HTML with each tracked link pointing at its tracking address,
 * through the compose sanitiser again so the result is as safe and as well
 * formed as the original. A link is only replaced when it is exactly the
 * one planned at that position.
 */
export function rewriteLinks(html: string, plan: LinkPlan, tracked: string[]): string {
  return sanitizeComposeHtml(html, {
    linkHref: (href, position) => {
      const planned = plan.positions[position];
      if (!planned || planned.href !== href || planned.index === null) return null;
      const url = tracked[planned.index];
      return url && TRACKING_URL_RE.test(url) ? url : null;
    },
  });
}

interface RegisterResult {
  messageId: string;
  openUrl: string | null;
  links: string[];
}

export type Tracker = (html: string) => Promise<{ html: string; pixelUrl: string | null }>;

function unavailable(): HttpError {
  return new HttpError(503, "tracking_unavailable", "Tracking cannot be set up right now. Untick “Track” to send without it, or try again shortly.");
}

/**
 * Returns the step that registers a message about to be sent and prepares
 * the HTML of the copy that goes out (never the copy kept in Sent). The
 * person asked for tracking, so if it cannot be set up the message is not
 * sent without telling them. What the owner has switched off is left out
 * without an error.
 */
export function createTracker(address: string, messageId: string, request: TrackRequest): Tracker {
  return async (html) => {
    const plan = request.clicks ? planLinks(html) : { urls: [], positions: [] };
    let result: RegisterResult;
    try {
      result = await internalApi<RegisterResult>(address, "/tracking/messages", {
        body: { messageId, opens: request.opens, clicks: request.clicks, links: plan.urls },
      });
    } catch (err) {
      if (err instanceof InternalApiError && err.status === 429) throw err;
      throw unavailable();
    }
    const openUrl = typeof result?.openUrl === "string" ? result.openUrl : null;
    const links = Array.isArray(result?.links) ? result.links : [];
    if ((openUrl !== null && !TRACKING_URL_RE.test(openUrl)) || (links.length > 0 && links.length !== plan.urls.length)) throw unavailable();
    return {
      html: links.length > 0 ? rewriteLinks(html, plan, links) : html,
      pixelUrl: openUrl,
    };
  };
}

/* ------------------------------ Reading back ------------------------------ */

/** Counts for the mailbox's own tracked messages among these Message-IDs. */
export async function trackingSummaries(address: string, rawIds: unknown[]): Promise<TrackingSummary[]> {
  const ids = [...new Set(rawIds.map((v) => (typeof v === "string" ? cleanId(v) : null)).filter((v): v is string => v !== null && !v.includes(",")))];
  if (ids.length === 0) return [];
  const result = await internalApi<{ items: TrackingSummary[] }>(address, "/tracking", { query: { messageIds: ids.join(",") } });
  return Array.isArray(result?.items) ? result.items : [];
}

export async function trackingDetail(address: string, messageId: string): Promise<TrackingDetail> {
  const id = cleanId(messageId);
  if (!id) throw new HttpError(404, "not_found", "There is no tracking for this message.");
  try {
    return await internalApi<TrackingDetail>(address, "/tracking/message", { query: { messageId: id } });
  } catch (err) {
    if (err instanceof InternalApiError && err.status === 404) {
      throw new HttpError(404, "not_found", "There is no tracking for this message.");
    }
    throw err;
  }
}

/** The mailbox's tracked Message-IDs, newest first: for a "Tracked" filter over Sent. */
export async function trackedMessageIds(address: string, limit = 500): Promise<string[]> {
  const result = await internalApi<{ messageIds: string[] }>(address, "/tracking/ids", { query: { limit } });
  return Array.isArray(result?.messageIds) ? result.messageIds : [];
}

/** True when the API could not be reached or could not answer, as opposed to refusing the request. */
function apiAway(err: unknown): boolean {
  return err instanceof InternalApiError && (err.upstreamStatus === 0 || err.upstreamStatus >= 500 || err.upstreamStatus === 401);
}

/**
 * The `filter=tracked` lookup (see tracked-lookup.ts), connected at start-up:
 * the signed-in mailbox's own tracked Message-IDs from the API. When the API
 * is away the filter shows nothing rather than failing the list, as the
 * Sent list badges do.
 */
export const apiTrackedLookup: TrackedLookup = async (session) => {
  try {
    return new Set(await trackedMessageIds(session.address, MAX_TRACKED_LOOKUP));
  } catch (err) {
    if (apiAway(err)) return new Set();
    throw err;
  }
};
