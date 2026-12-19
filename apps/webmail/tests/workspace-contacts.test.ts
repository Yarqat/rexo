import { describe, expect, it } from "vitest";
import type { ContactInput } from "@/lib/shared/workspace";
import { HttpError } from "@/lib/server/errors";
import { contactMatches, itemsFromVCardFile, suggestionsFrom } from "@/lib/server/workspace/contacts";
import { contactsFromCsv, contactsToCsv, csvField, parseCsv } from "@/lib/server/workspace/csv";
import { buildVCard, cleanContact, EMPTY_ADDRESS, foldLine, parseVCard, splitVCards } from "@/lib/server/workspace/vcard";

const HANA: ContactInput = {
  fullName: "Hana Novák",
  firstName: "Hana",
  lastName: "Novák",
  emails: [
    { type: "work", value: "hana@example.org" },
    { type: "home", value: "hana.home@example.com" },
  ],
  phones: [{ type: "cell", value: "+44 7700 900123" }],
  organization: "Example Bakery; Ltd",
  title: "Owner",
  address: { street: "1 High Street", city: "Leeds", region: "", postcode: "LS1 1AA", country: "United Kingdom" },
  birthday: "1988-04-02",
  notes: "Prefers mornings,\nnot Fridays",
  groups: ["Suppliers", "VIP"],
};

describe("vCard", () => {
  it("writes vCard 3.0 that reads back the same", () => {
    const card = buildVCard(HANA, { uid: "u-1", now: new Date("2026-12-01T10:00:00Z") });
    expect(card).toContain("VERSION:3.0");
    expect(card).toContain("ORG:Example Bakery\\; Ltd");
    expect(card).toContain("NOTE:Prefers mornings\\,\\nnot Fridays");
    expect(card).toContain("EMAIL;TYPE=INTERNET,WORK:hana@example.org");
    expect(card).toContain("CATEGORIES:Suppliers,VIP");
    expect(card).toContain("REV:20261201T100000Z");
    const { uid, ...back } = parseVCard(card);
    expect(uid).toBe("u-1");
    expect(back).toEqual(HANA);
  });

  it("reads vCard 4.0 and Apple's grouped lines", () => {
    const v4 = parseVCard(
      [
        "BEGIN:VCARD",
        "VERSION:4.0",
        "UID:urn:uuid:abc",
        "FN:Bo Example",
        "N:Example;Bo;;;",
        "EMAIL;TYPE=work:bo@example.com",
        "TEL;VALUE=uri;TYPE=cell:tel:+1-555-0100",
        "BDAY:--0412",
        "END:VCARD",
      ].join("\r\n"),
    );
    expect(v4).toMatchObject({ uid: "abc", fullName: "Bo Example", firstName: "Bo", lastName: "Example", birthday: "--04-12" });
    expect(v4.emails).toEqual([{ type: "work", value: "bo@example.com" }]);
    expect(v4.phones).toEqual([{ type: "cell", value: "+1-555-0100" }]);

    const apple = parseVCard(["BEGIN:VCARD", "VERSION:3.0", "FN:Cy", "item1.EMAIL;type=INTERNET;type=pref:cy@example.net", "item1.X-ABLabel:_$!<Other>!$_", "END:VCARD"].join("\r\n"));
    expect(apple.emails).toEqual([{ type: "other", value: "cy@example.net" }]);
  });

  it("keeps lines it does not edit when a card from another app is changed", () => {
    const original = [
      "BEGIN:VCARD",
      "VERSION:3.0",
      "UID:keep-me",
      "FN:Cy",
      "item1.EMAIL;type=INTERNET:cy@example.net",
      "item1.X-ABLabel:_$!<Other>!$_",
      "item2.URL:https://example.net",
      "item2.X-ABLabel:_$!<HomePage>!$_",
      "PHOTO;ENCODING=b;TYPE=JPEG:AAAA",
      "END:VCARD",
      "",
    ].join("\r\n");
    const changed = buildVCard({ ...cleanContact({ fullName: "Cy Example", emails: [{ type: "work", value: "cy@example.net" }] }, true) }, { uid: "keep-me", existing: original });
    expect(changed).toContain("FN:Cy Example");
    expect(changed).toContain("PHOTO;ENCODING=b;TYPE=JPEG:AAAA");
    expect(changed).toContain("item2.URL:https://example.net");
    expect(changed).toContain("item2.X-ABLabel");
    expect(changed).not.toContain("item1.X-ABLabel");
    expect(changed.match(/^UID:/gm)).toHaveLength(1);
    expect(changed.trim().endsWith("END:VCARD")).toBe(true);
  });

  it("splits files with many cards and folds long lines at 75 bytes", () => {
    const file = `${buildVCard(HANA, { uid: "a" })}\n${buildVCard({ ...HANA, fullName: "Second" }, { uid: "b" })}`;
    expect(splitVCards(file)).toHaveLength(2);
    const folded = foldLine(`NOTE:${"é".repeat(60)}`);
    for (const line of folded.split("\r\n")) expect(Buffer.byteLength(line, "utf8")).toBeLessThanOrEqual(75);
    expect(folded.replace(/\r\n /g, "")).toBe(`NOTE:${"é".repeat(60)}`);
  });

  it("imports the readable cards of a file and counts the rest", () => {
    const file = `${buildVCard(HANA, { uid: "a" })}BEGIN:VCARD\r\nthis is not a card\r\nEND:VCARD\r\n`;
    const { items, unusable } = itemsFromVCardFile(file);
    expect(items).toHaveLength(1);
    expect(unusable).toBe(1);
    expect(items[0]!.input.fullName).toBe("Hana Novák");
  });
});

describe("cleanContact", () => {
  it("reports bad fields from the editor", () => {
    try {
      cleanContact({ fullName: "X", emails: [{ value: "nope" }], phones: [{ value: "call me" }], birthday: "soon" }, true);
      expect.unreachable();
    } catch (err) {
      expect(Object.keys((err as HttpError).fields ?? {}).sort()).toEqual(["birthday", "emails", "phones"]);
    }
  });

  it("needs at least a name, address, phone or company", () => {
    expect(() => cleanContact({}, false)).toThrow(HttpError);
    expect(cleanContact({ emails: [{ type: "work", value: "a@example.org" }, { value: "bad" }] }, false).emails).toEqual([{ type: "work", value: "a@example.org" }]);
  });
});

describe("CSV", () => {
  it("parses quoted fields, doubled quotes and line breaks inside quotes", () => {
    expect(parseCsv('Name,Notes\r\n"Novák, Hana","She said ""hi""\nthen left"\r\n\r\n')).toEqual([
      ["Name", "Notes"],
      ["Novák, Hana", 'She said "hi"\nthen left'],
    ]);
    expect(parseCsv("Name;Email\nBo;bo@example.com")).toEqual([
      ["Name", "Email"],
      ["Bo", "bo@example.com"],
    ]);
  });

  it("maps common column names", () => {
    const csv = "﻿First Name,Last Name,E-mail Address,Mobile Phone,Company,Group Membership,Birthday,Unknown\nHana,Novák,hana@example.org,+44 7700 900123,Bakery,* myContacts ::: Suppliers,1988-04-02,x\n,,,,,,,\n";
    const { contacts, unusable } = contactsFromCsv(csv);
    expect(unusable).toBe(0);
    expect(contacts).toHaveLength(1);
    expect(contacts[0]).toMatchObject({
      firstName: "Hana",
      lastName: "Novák",
      emails: [{ type: "other", value: "hana@example.org" }],
      phones: [{ type: "cell", value: "+44 7700 900123" }],
      organization: "Bakery",
      groups: ["Suppliers"],
      birthday: "1988-04-02",
    });
  });

  it("finds nothing when no column is recognised", () => {
    expect(contactsFromCsv("foo,bar\n1,2\n").contacts).toEqual([]);
  });

  it("exports with the importer's own columns, so a file round-trips", () => {
    const csv = contactsToCsv([HANA]);
    expect(csv.split("\r\n")[0]).toBe("Name,First name,Last name,Email,Email 2,Email 3,Phone,Mobile,Work phone,Organisation,Title,Street,City,Region,Postcode,Country,Birthday,Notes,Groups");
    const [back] = contactsFromCsv(csv).contacts;
    expect(back).toMatchObject({
      fullName: HANA.fullName,
      organization: HANA.organization,
      notes: HANA.notes,
      groups: HANA.groups,
      birthday: HANA.birthday,
      address: HANA.address,
    });
    expect(back!.emails.map((e) => e.value)).toEqual(["hana@example.org", "hana.home@example.com"]);
  });

  it("defuses values a spreadsheet would run as a formula", () => {
    expect(csvField("=HYPERLINK(\"x\")")).toBe("\"'=HYPERLINK(\"\"x\"\")\"");
    expect(csvField("+1 555")).toBe("'+1 555");
    expect(csvField("plain")).toBe("plain");
  });
});

describe("search and suggestions", () => {
  const book: ContactInput[] = [
    HANA,
    { ...HANA, fullName: "Bo Example", firstName: "Bo", lastName: "Example", emails: [{ type: "work", value: "bo@example.com" }], groups: [] },
    { ...HANA, fullName: "Ann Hanley", firstName: "Ann", lastName: "Hanley", emails: [{ type: "work", value: "ann@example.net" }], groups: [] },
    { ...HANA, fullName: "No Email", emails: [], groups: [] },
  ];

  it("matches every word of a search, ignoring accents", () => {
    expect(contactMatches(HANA, "novak bakery")).toBe(true);
    expect(contactMatches(HANA, "novak plumber")).toBe(false);
    expect(contactMatches({ ...HANA, address: EMPTY_ADDRESS }, "")).toBe(true);
  });

  it("suggests one entry per address, best matches first", () => {
    const s = suggestionsFrom(book, "han");
    expect(s[0]).toEqual({ name: "Hana Novák", email: "hana@example.org" });
    expect(s.map((x) => x.email)).toEqual(["hana@example.org", "hana.home@example.com", "ann@example.net"]);
    expect(suggestionsFrom(book, "bo@")).toEqual([{ name: "Bo Example", email: "bo@example.com" }]);
    expect(suggestionsFrom(book, "  ")).toEqual([]);
    expect(suggestionsFrom(book, "suppl")).toHaveLength(2);
  });
});
