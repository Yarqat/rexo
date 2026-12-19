import { clientIp, type RouteContext } from "../http";
import { HttpError } from "../errors";
import type { WorkspaceContext } from "./calendar";
import { davFor } from "./dav";
import { isKnownTimeZone } from "./ical";

export function workspace(ctx: RouteContext): WorkspaceContext {
  return { session: ctx.session, dav: davFor(ctx.session, clientIp(ctx.request)), imap: ctx.imap };
}

/** The browser's time zone, used for times written without one. Unknown names fall back to UTC. */
export function zoneParam(url: URL): string {
  const tz = url.searchParams.get("tz") ?? "";
  return isKnownTimeZone(tz) ? tz : "UTC";
}

export function dateParam(url: URL, name: string): Date {
  const raw = url.searchParams.get(name) ?? "";
  const d = new Date(raw);
  if (!raw || Number.isNaN(d.getTime())) throw new HttpError(400, "invalid_request", "That period is not valid.");
  return d;
}

/** Reads a text upload (an import file) with a size limit. */
export async function readText(request: Request, maxBytes: number): Promise<string> {
  if (Number(request.headers.get("content-length") ?? 0) > maxBytes) {
    throw new HttpError(413, "too_large", `The file is too large. It can be up to ${Math.round(maxBytes / 1024 / 1024)} MB.`);
  }
  const buf = Buffer.from(await request.arrayBuffer());
  if (buf.length > maxBytes) throw new HttpError(413, "too_large", `The file is too large. It can be up to ${Math.round(maxBytes / 1024 / 1024)} MB.`);
  return buf.toString("utf8");
}
