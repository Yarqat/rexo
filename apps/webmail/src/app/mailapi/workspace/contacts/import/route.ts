import { HttpError } from "@/lib/server/errors";
import { authed, json } from "@/lib/server/http";
import { importContacts, itemsFromVCardFile } from "@/lib/server/workspace/contacts";
import { contactsFromCsv } from "@/lib/server/workspace/csv";
import { readText, workspace } from "@/lib/server/workspace/route-helpers";
import { cleanContact } from "@/lib/server/workspace/vcard";

const MAX_BYTES = 10 * 1024 * 1024;

/** Imports a vCard (.vcf) or CSV file sent as the request body. `?format=vcf|csv`. */
export const POST = authed(async (ctx) => {
  const format = ctx.url.searchParams.get("format");
  if (format !== "vcf" && format !== "csv") throw new HttpError(400, "invalid_format", "Choose a .vcf or .csv file.");
  const data = await readText(ctx.request, MAX_BYTES);
  let items: Array<{ input: ReturnType<typeof cleanContact>; original?: string }>;
  let unusable: number;
  if (format === "vcf") {
    ({ items, unusable } = itemsFromVCardFile(data));
  } else {
    const parsed = contactsFromCsv(data);
    unusable = parsed.unusable;
    items = [];
    for (const c of parsed.contacts) {
      try {
        items.push({ input: cleanContact(c, false) });
      } catch {
        unusable += 1;
      }
    }
  }
  if (items.length === 0) {
    throw new HttpError(
      400,
      "nothing_to_import",
      format === "vcf"
        ? "No contacts were found in this file. Check that it is a vCard (.vcf) file."
        : "No contacts were found in this file. The first row must name the columns, for example Name and Email.",
    );
  }
  const result = await importContacts(ctx.session, items, workspace(ctx).dav);
  return json({ imported: result.imported, skipped: result.skipped + unusable });
});
