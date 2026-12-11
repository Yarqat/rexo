import { authed, json, readJson } from "@/lib/server/http";
import { contactMatches, deleteContact, loadContacts, saveContact } from "@/lib/server/workspace/contacts";
import { checkName } from "@/lib/server/workspace/dav";
import { workspace } from "@/lib/server/workspace/route-helpers";
import { cleanContact } from "@/lib/server/workspace/vcard";

/** The whole address book, optionally filtered by `q`. */
export const GET = authed(async (ctx) => {
  const q = (ctx.url.searchParams.get("q") ?? "").slice(0, 200);
  const contacts = await loadContacts(ctx.session, workspace(ctx).dav);
  return json({ items: q ? contacts.filter((c) => contactMatches(c, q)) : contacts });
});

export const POST = authed(async (ctx) => {
  const input = cleanContact(await readJson<unknown>(ctx.request, 100_000), true);
  return json(await saveContact(ctx.session, input, undefined, workspace(ctx).dav), 201);
});

/** Changes a contact. The body also names it: `target: { name, etag }`. */
export const PUT = authed(async (ctx) => {
  const body = await readJson<Record<string, unknown>>(ctx.request, 100_000);
  const t = (typeof body.target === "object" && body.target !== null ? body.target : {}) as Record<string, unknown>;
  const target = { name: checkName(t.name, "contact"), etag: typeof t.etag === "string" ? t.etag : "" };
  return json(await saveContact(ctx.session, cleanContact(body, true), target, workspace(ctx).dav));
});

export const DELETE = authed(async (ctx) => {
  const p = ctx.url.searchParams;
  await deleteContact(ctx.session, checkName(p.get("name"), "contact"), p.get("etag") ?? "", workspace(ctx).dav);
  return json({ ok: true });
});
