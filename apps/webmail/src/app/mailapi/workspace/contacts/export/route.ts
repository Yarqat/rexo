import { downloadHeaders } from "@/lib/server/download";
import { HttpError } from "@/lib/server/errors";
import { authed } from "@/lib/server/http";
import { listCards } from "@/lib/server/workspace/dav";
import { loadContacts } from "@/lib/server/workspace/contacts";
import { contactsToCsv } from "@/lib/server/workspace/csv";
import { workspace } from "@/lib/server/workspace/route-helpers";

/** The whole address book as one file: `?format=vcf` (cards exactly as stored) or `?format=csv`. */
export const GET = authed(async (ctx) => {
  const format = ctx.url.searchParams.get("format");
  const dav = workspace(ctx).dav;
  let body: Buffer;
  let type: string;
  if (format === "vcf") {
    const cards = await listCards(dav);
    body = Buffer.from(cards.map((c) => (c.data.endsWith("\n") ? c.data : `${c.data}\r\n`)).join(""), "utf8");
    type = "text/vcard";
  } else if (format === "csv") {
    // A byte-order mark so spreadsheet apps read names with accents correctly.
    body = Buffer.from(`﻿${contactsToCsv(await loadContacts(ctx.session, dav))}`, "utf8");
    type = "text/csv";
  } else {
    throw new HttpError(400, "invalid_format", "Choose vCard or CSV.");
  }
  return new Response(new Uint8Array(body), { headers: downloadHeaders(`contacts.${format}`, type, false, body.length) });
});
