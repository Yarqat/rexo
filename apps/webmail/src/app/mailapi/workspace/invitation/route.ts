import type { InvitationResponse } from "@/lib/shared/workspace";
import { parseRecipients } from "@/lib/server/addresses";
import { HttpError } from "@/lib/server/errors";
import { authed, json, readJson, requireFolder, requireUid, type RouteContext } from "@/lib/server/http";
import { getAttachment, getHeader } from "@/lib/server/imap";
import { applyCancellation, applyGuestReply, invitationView, respondToInvitation } from "@/lib/server/workspace/calendar";
import { workspace, zoneParam } from "@/lib/server/workspace/route-helpers";

const CALENDAR_TYPES = new Set(["text/calendar", "application/ics", "text/x-vcalendar"]);
const MAX_ICS_BYTES = 1024 * 1024;

/**
 * Reads the calendar part of a message straight from the mail server. The
 * browser only names the part; the content it acts on never comes from it.
 */
async function readInvitation(ctx: RouteContext, folder: string, uid: number, part: string): Promise<string> {
  if (!/^\d{1,3}(\.\d{1,3}){0,20}$/.test(part)) throw new HttpError(400, "invalid_request", "That invitation reference is not valid.");
  const { info, body } = await ctx.imap((client) => getAttachment(client, folder, uid, { part }));
  if (!CALENDAR_TYPES.has(info.contentType.toLowerCase())) throw new HttpError(400, "not_an_invitation", "That part of the message is not an invitation.");
  if (body.length > MAX_ICS_BYTES) throw new HttpError(413, "too_large", "This invitation is too large to show.");
  return body.toString("utf8");
}

async function senderOf(ctx: RouteContext, folder: string, uid: number): Promise<string> {
  const from = await ctx.imap((client) => getHeader(client, folder, uid, "from"));
  return parseRecipients(from).valid[0]?.address.toLowerCase() ?? "";
}

function target(params: URLSearchParams | Record<string, unknown>) {
  const get = (k: string) => (params instanceof URLSearchParams ? params.get(k) : params[k]);
  return { folder: requireFolder(get("folder")), uid: requireUid(get("uid")), part: String(get("part") ?? "") };
}

export const GET = authed(async (ctx) => {
  const { folder, uid, part } = target(ctx.url.searchParams);
  const ics = await readInvitation(ctx, folder, uid, part);
  return json(await invitationView(workspace(ctx).dav, ics, zoneParam(ctx.url)));
});

const RESPONSES: InvitationResponse[] = ["ACCEPTED", "TENTATIVE", "DECLINED"];

/**
 * `action` is ACCEPTED, TENTATIVE or DECLINED to answer an invitation,
 * "remove" to take a cancelled event out of the calendar, or "record" to
 * note a guest's answer on your own event.
 */
export const POST = authed(async (ctx) => {
  const body = await readJson<Record<string, unknown>>(ctx.request, 10_000);
  const { folder, uid, part } = target(body);
  const action = String(body.action ?? "");
  const ics = await readInvitation(ctx, folder, uid, part);
  const ws = workspace(ctx);
  if (RESPONSES.includes(action as InvitationResponse)) {
    await respondToInvitation(ws, ics, action as InvitationResponse);
  } else if (action === "remove") {
    await applyCancellation(ws.dav, ics, await senderOf(ctx, folder, uid));
  } else if (action === "record") {
    await applyGuestReply(ws.dav, ics, await senderOf(ctx, folder, uid));
  } else {
    throw new HttpError(400, "invalid_request", "Choose how to answer.");
  }
  return json(await invitationView(ws.dav, ics, zoneParam(ctx.url)));
});
