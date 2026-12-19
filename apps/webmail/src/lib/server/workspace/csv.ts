import type { ContactInput, EmailType, PhoneType } from "@/lib/shared/workspace";
import { EMPTY_ADDRESS } from "./vcard";

/** Reads CSV (RFC 4180): quoted fields, doubled quotes, line breaks inside quotes. Comma or semicolon separated. */
export function parseCsv(textData: string): string[][] {
  const input = textData.replace(/^﻿/, "");
  const firstLine = input.slice(0, input.search(/\r?\n|$/));
  // Spreadsheets set to some languages save with semicolons.
  const sep = (firstLine.match(/;/g)?.length ?? 0) > (firstLine.match(/,/g)?.length ?? 0) ? ";" : ",";
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i]!;
    if (quoted) {
      if (ch === '"') {
        if (input[i + 1] === '"') {
          field += '"';
          i += 1;
        } else quoted = false;
      } else field += ch;
      continue;
    }
    if (ch === '"' && field === "") quoted = true;
    else if (ch === sep) {
      row.push(field);
      field = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && input[i + 1] === "\n") i += 1;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else field += ch;
  }
  if (field !== "" || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((r) => r.some((c) => c.trim() !== ""));
}

/** Quotes a field when needed, and defuses values a spreadsheet would run as a formula. */
export function csvField(value: string): string {
  let v = value;
  if (/^[=+\-@\t\r]/.test(v)) v = `'${v}`;
  return /[",;\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
}

type Column =
  | "fullName"
  | "firstName"
  | "lastName"
  | "email"
  | "email:work"
  | "email:home"
  | "phone"
  | "phone:cell"
  | "phone:work"
  | "phone:home"
  | "organization"
  | "title"
  | "street"
  | "city"
  | "region"
  | "postcode"
  | "country"
  | "birthday"
  | "notes"
  | "groups";

const HEADERS: Array<[RegExp, Column]> = [
  [/^(name|full ?name|display ?name|contact ?name)$/, "fullName"],
  [/^(first ?name|given ?name|forename)$/, "firstName"],
  [/^(last ?name|family ?name|surname)$/, "lastName"],
  [/^(e-?mail( ?address)?|e-?mail ?\d+( ?(address|value))?|primary e-?mail)$/, "email"],
  [/^(work e-?mail|business e-?mail)( ?address)?$/, "email:work"],
  [/^(home e-?mail|personal e-?mail)( ?address)?$/, "email:home"],
  [/^(phone|telephone|phone ?number|phone ?\d+( ?value)?|primary phone|other phone)$/, "phone"],
  [/^(mobile|mobile ?phone|cell|cell ?phone)$/, "phone:cell"],
  [/^(work ?phone|business ?phone|office ?phone)$/, "phone:work"],
  [/^(home ?phone)$/, "phone:home"],
  [/^(organi[sz]ation|company|organi[sz]ation ?name|company ?name)$/, "organization"],
  [/^(title|job ?title|position|role)$/, "title"],
  [/^(address|street|street ?address|home ?street|address ?street)$/, "street"],
  [/^(city|town|home ?city)$/, "city"],
  [/^(region|state|county|province|home ?state)$/, "region"],
  [/^(postcode|post ?code|postal ?code|zip|zip ?code|home ?postal ?code)$/, "postcode"],
  [/^(country|home ?country)$/, "country"],
  [/^(birthday|date of birth|birth ?date)$/, "birthday"],
  [/^(notes?|comments?)$/, "notes"],
  [/^(groups?|categories|labels?|group ?membership)$/, "groups"],
];

function columnFor(header: string): Column | null {
  const h = header.trim().toLowerCase().replace(/[_.]+/g, " ").replace(/\s+/g, " ");
  return HEADERS.find(([re]) => re.test(h))?.[1] ?? null;
}

function birthdayFrom(value: string): string {
  const v = value.trim();
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(v);
  if (m) return `${m[1]}-${m[2]!.padStart(2, "0")}-${m[3]!.padStart(2, "0")}`;
  // Day first, as most of the world writes it; ambiguous dates are not guessed.
  m = /^(\d{1,2})[./](\d{1,2})[./](\d{4})$/.exec(v);
  if (m && Number(m[1]) > 12) return `${m[3]}-${m[2]!.padStart(2, "0")}-${m[1]!.padStart(2, "0")}`;
  if (m && Number(m[2]) > 12) return `${m[3]}-${m[1]!.padStart(2, "0")}-${m[2]!.padStart(2, "0")}`;
  return "";
}

/** Turns a CSV file into contacts. The first row must name the columns. */
export function contactsFromCsv(textData: string): { contacts: ContactInput[]; unusable: number } {
  const rows = parseCsv(textData);
  const header = rows.shift() ?? [];
  const columns = header.map(columnFor);
  if (!columns.some((c) => c !== null)) return { contacts: [], unusable: rows.length };
  const contacts: ContactInput[] = [];
  let unusable = 0;
  for (const row of rows) {
    const c: ContactInput = {
      fullName: "",
      firstName: "",
      lastName: "",
      emails: [],
      phones: [],
      organization: "",
      title: "",
      address: { ...EMPTY_ADDRESS },
      birthday: "",
      notes: "",
      groups: [],
    };
    row.forEach((raw, i) => {
      const col = columns[i];
      const value = raw.trim();
      if (!col || !value) return;
      if (col.startsWith("email")) {
        for (const v of value.split(/\s*:::\s*|\s*;\s*/)) if (v) c.emails.push({ type: (col.split(":")[1] ?? "other") as EmailType, value: v });
      } else if (col.startsWith("phone")) {
        for (const v of value.split(/\s*:::\s*/)) if (v) c.phones.push({ type: (col.split(":")[1] ?? "other") as PhoneType, value: v });
      } else if (col === "groups") {
        c.groups.push(...value.split(/\s*(?:;|:::)\s*/).map((g) => g.replace(/^\*\s*/, "").trim()).filter((g) => g && g.toLowerCase() !== "mycontacts"));
      } else if (col === "birthday") {
        c.birthday = birthdayFrom(value);
      } else if (col === "street" || col === "city" || col === "region" || col === "postcode" || col === "country") {
        c.address[col] = value;
      } else if (col === "fullName" || col === "firstName" || col === "lastName" || col === "organization" || col === "title" || col === "notes") {
        c[col] = value;
      }
    });
    if (!c.fullName && !c.firstName && !c.lastName && !c.organization && c.emails.length === 0 && c.phones.length === 0) {
      unusable += 1;
      continue;
    }
    contacts.push(c);
  }
  return { contacts, unusable };
}

export const CSV_HEADERS = [
  "Name",
  "First name",
  "Last name",
  "Email",
  "Email 2",
  "Email 3",
  "Phone",
  "Mobile",
  "Work phone",
  "Organisation",
  "Title",
  "Street",
  "City",
  "Region",
  "Postcode",
  "Country",
  "Birthday",
  "Notes",
  "Groups",
];

/** Writes contacts as CSV with the same columns the importer reads. */
export function contactsToCsv(contacts: ContactInput[]): string {
  const lines = [CSV_HEADERS.map(csvField).join(",")];
  for (const c of contacts) {
    const phone = (type: PhoneType) => c.phones.filter((p) => p.type === type).map((p) => p.value).join(" ::: ");
    const otherPhones = c.phones.filter((p) => p.type === "home" || p.type === "other").map((p) => p.value).join(" ::: ");
    const row = [
      c.fullName,
      c.firstName,
      c.lastName,
      c.emails[0]?.value ?? "",
      c.emails[1]?.value ?? "",
      c.emails.slice(2).map((e) => e.value).join("; "),
      otherPhones,
      phone("cell"),
      phone("work"),
      c.organization,
      c.title,
      c.address.street,
      c.address.city,
      c.address.region,
      c.address.postcode,
      c.address.country,
      c.birthday,
      c.notes,
      c.groups.join("; "),
    ];
    lines.push(row.map(csvField).join(","));
  }
  return `${lines.join("\r\n")}\r\n`;
}
