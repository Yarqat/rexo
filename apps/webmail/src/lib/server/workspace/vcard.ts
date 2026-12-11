import ICAL from "ical.js";
import type { ContactInput, EmailType, PhoneType, PostalAddress } from "@/lib/shared/workspace";
import { HttpError } from "../errors";

/*
 * Contacts are stored as vCards. New cards are written as vCard 3.0, which
 * every phone and desktop app reads. When a card written by another app is
 * changed, the lines this app does not edit are kept as they were.
 */

type Component = InstanceType<typeof ICAL.Component>;
type Property = InstanceType<typeof ICAL.Property>;

export const EMPTY_ADDRESS: PostalAddress = { street: "", city: "", region: "", postcode: "", country: "" };

/** Splits a file that may hold many vCards into one block per card. */
export function splitVCards(textData: string): string[] {
  const lines = textData.replace(/^\uFEFF/, "").split(/\r\n|\n|\r/);
  const out: string[] = [];
  let current: string[] | null = null;
  let depth = 0;
  for (const line of lines) {
    const upper = line.trim().toUpperCase();
    if (upper === "BEGIN:VCARD") {
      if (depth === 0) current = [];
      depth += 1;
    }
    if (current) current.push(line);
    if (upper === "END:VCARD" && depth > 0) {
      depth -= 1;
      if (depth === 0 && current) {
        out.push(`${current.join("\r\n")}\r\n`);
        current = null;
      }
    }
  }
  return out;
}

function flat(value: unknown): string[] {
  if (Array.isArray(value)) return value.flatMap(flat);
  if (value == null) return [""];
  return [String(value)];
}

/** The parts of a structured value (N, ADR, ORG) as plain strings. */
function parts(prop: Property | null, count: number): string[] {
  if (!prop) return Array(count).fill("");
  const value = prop.getFirstValue() as unknown;
  const list = Array.isArray(value) ? value.map((v) => flat(v).join(", ")) : String(value ?? "").split(";");
  return Array.from({ length: count }, (_, i) => (list[i] ?? "").trim());
}

function typesOf(prop: Property): string[] {
  const raw = prop.getParameter("type");
  return flat(raw)
    .flatMap((t) => t.split(","))
    .map((t) => t.trim().toLowerCase())
    .filter(Boolean);
}

function emailType(types: string[]): EmailType {
  if (types.includes("work")) return "work";
  if (types.includes("home")) return "home";
  return "other";
}

function phoneType(types: string[]): PhoneType {
  if (types.includes("cell") || types.includes("mobile") || types.includes("iphone")) return "cell";
  if (types.includes("work")) return "work";
  if (types.includes("home")) return "home";
  return "other";
}

function normaliseBirthday(raw: string): string {
  const value = raw.trim();
  let m = /^(\d{4})-?(\d{2})-?(\d{2})/.exec(value);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = /^--(\d{2})-?(\d{2})$/.exec(value);
  return m ? `--${m[1]}-${m[2]}` : "";
}

function parseComponent(block: string): Component {
  let root: Component;
  try {
    root = new ICAL.Component(ICAL.parse(block) as unknown[]);
  } catch {
    throw new HttpError(400, "invalid_vcard", "This contact card could not be read.");
  }
  if (root.name !== "vcard") throw new HttpError(400, "invalid_vcard", "This is not a contact card.");
  return root;
}

export interface ParsedCard extends ContactInput {
  uid: string;
}

/** Reads one vCard. Throws HttpError for something that is not a readable card. */
export function parseVCard(block: string): ParsedCard {
  const card = parseComponent(block);
  const str = (name: string) => {
    const v = card.getFirstPropertyValue(name);
    return v == null ? "" : flat(v).join(", ").trim();
  };
  const [lastName, firstName] = parts(card.getFirstProperty("n"), 2) as [string, string];
  const adr = parts(card.getFirstProperty("adr"), 7);
  const fullName = str("fn") || [firstName, lastName].filter(Boolean).join(" ");
  const categories = card.getAllProperties("categories").flatMap((p) => p.getValues().flatMap(flat));
  return {
    uid: str("uid").replace(/^urn:uuid:/i, ""),
    fullName,
    firstName,
    lastName,
    emails: card
      .getAllProperties("email")
      .map((p) => ({ type: emailType(typesOf(p)), value: flat(p.getFirstValue()).join("").trim() }))
      .filter((e) => e.value),
    phones: card
      .getAllProperties("tel")
      .map((p) => ({ type: phoneType(typesOf(p)), value: flat(p.getFirstValue()).join("").replace(/^tel:/i, "").trim() }))
      .filter((t) => t.value),
    organization: parts(card.getFirstProperty("org"), 3).filter(Boolean).join("; "),
    title: str("title"),
    address: { street: adr[2] ?? "", city: adr[3] ?? "", region: adr[4] ?? "", postcode: adr[5] ?? "", country: adr[6] ?? "" },
    birthday: normaliseBirthday(str("bday")),
    notes: str("note"),
    groups: [...new Set(categories.map((c) => c.trim()).filter(Boolean))],
  };
}

/** Escapes a text value (RFC 6350, 3.4). */
export function escapeText(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/\r\n|\n|\r/g, "\\n").replace(/,/g, "\\,").replace(/;/g, "\\;");
}

/** Folds a content line at 75 octets without splitting a character. */
export function foldLine(line: string): string {
  const bytes = Buffer.from(line, "utf8");
  if (bytes.length <= 75) return line;
  const out: string[] = [];
  let current = "";
  let size = 0;
  let limit = 75;
  for (const ch of line) {
    const n = Buffer.byteLength(ch, "utf8");
    if (size + n > limit) {
      out.push(current);
      current = "";
      size = 0;
      limit = 74;
    }
    current += ch;
    size += n;
  }
  out.push(current);
  return out.join("\r\n ");
}

const MANAGED = new Set(["FN", "N", "EMAIL", "TEL", "ORG", "TITLE", "ADR", "BDAY", "NOTE", "CATEGORIES", "REV", "PRODID", "UID", "VERSION", "BEGIN", "END"]);

function unfold(block: string): string[] {
  return block
    .replace(/\r\n|\r/g, "\n")
    .replace(/\n[ \t]/g, "")
    .split("\n")
    .filter((l) => l.length > 0);
}

function propertyName(line: string): string {
  const head = /^([^:;]+)/.exec(line)?.[1] ?? "";
  // Apple writes grouped properties such as "item1.EMAIL".
  return (head.includes(".") ? head.slice(head.lastIndexOf(".") + 1) : head).toUpperCase();
}

export interface BuildCardOptions {
  uid: string;
  existing?: string;
  now?: Date;
}

/** Writes a contact as a vCard, keeping unknown lines of an existing card. */
export function buildVCard(input: ContactInput, opts: BuildCardOptions): string {
  let version = "3.0";
  let kept: string[] = [];
  if (opts.existing) {
    const lines = unfold(opts.existing);
    const v = lines.find((l) => propertyName(l) === "VERSION");
    if (v && /:\s*4\.0\s*$/.test(v)) version = "4.0";
    // Grouped lines (item1.X-ABLabel) describe the line they are grouped
    // with; when that line is rewritten, its label goes with it.
    const groupOf = (l: string) => /^([^:;.]+)\./.exec(l)?.[1]?.toLowerCase() ?? "";
    const dropped = new Set(lines.filter((l) => MANAGED.has(propertyName(l)) && groupOf(l)).map(groupOf));
    kept = lines.filter((l) => !MANAGED.has(propertyName(l)) && !(groupOf(l) && dropped.has(groupOf(l))));
  }
  const v4 = version === "4.0";
  const fullName = input.fullName || [input.firstName, input.lastName].filter(Boolean).join(" ") || input.emails[0]?.value || input.organization || "Unnamed";
  const lines = ["BEGIN:VCARD", `VERSION:${version}`, "PRODID:-//Rexo.email//Webmail//EN", `UID:${escapeText(opts.uid)}`, `FN:${escapeText(fullName)}`];
  lines.push(`N:${escapeText(input.lastName)};${escapeText(input.firstName)};;;`);
  for (const e of input.emails) {
    const type = e.type === "other" ? "" : e.type;
    lines.push(v4 ? `EMAIL${type ? `;TYPE=${type}` : ""}:${escapeText(e.value)}` : `EMAIL;TYPE=INTERNET${type ? `,${type.toUpperCase()}` : ""}:${escapeText(e.value)}`);
  }
  for (const p of input.phones) {
    const type = p.type === "other" ? "voice" : p.type;
    lines.push(`TEL;TYPE=${v4 ? type : type.toUpperCase()}:${escapeText(p.value)}`);
  }
  if (input.organization) lines.push(`ORG:${escapeText(input.organization)}`);
  if (input.title) lines.push(`TITLE:${escapeText(input.title)}`);
  const a = input.address;
  if (a.street || a.city || a.region || a.postcode || a.country) {
    lines.push(`ADR;TYPE=${v4 ? "home" : "HOME"}:;;${[a.street, a.city, a.region, a.postcode, a.country].map(escapeText).join(";")}`);
  }
  if (input.birthday) {
    const full = /^\d{4}-\d{2}-\d{2}$/.test(input.birthday);
    if (full) lines.push(`BDAY${v4 ? "" : ";VALUE=date"}:${v4 ? input.birthday.replace(/-/g, "") : input.birthday}`);
    else if (v4) lines.push(`BDAY:${input.birthday.replace(/^--(\d{2})-(\d{2})$/, "--$1$2")}`);
    // vCard 3.0 has no way to write a birthday without a year; it is left out.
  }
  if (input.notes) lines.push(`NOTE:${escapeText(input.notes)}`);
  if (input.groups.length > 0) lines.push(`CATEGORIES:${input.groups.map(escapeText).join(",")}`);
  const rev = (opts.now ?? new Date()).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
  lines.push(`REV:${rev}`);
  lines.push(...kept);
  lines.push("END:VCARD");
  return `${lines.map(foldLine).join("\r\n")}\r\n`;
}

/* ------------------------------- Validation ------------------------------- */

const EMAIL = /^[^\s@<>(),;:"]+@[^\s@<>(),;:"]+\.[^\s@<>(),;:"]+$/;
const EMAIL_TYPES: EmailType[] = ["home", "work", "other"];
const PHONE_TYPES: PhoneType[] = ["cell", "home", "work", "other"];

function line(value: unknown, max: number): string {
  return typeof value === "string" ? value.replace(/[\u0000-\u001f\u007f]+/g, " ").trim().slice(0, max) : "";
}

/**
 * Cleans a contact from the editor or from an import. With `strict` (the
 * editor) problems are reported per field; an import drops what it cannot use.
 */
export function cleanContact(raw: unknown, strict: boolean): ContactInput {
  const v = (typeof raw === "object" && raw !== null ? raw : {}) as Record<string, unknown>;
  const fields: Record<string, string> = {};
  const emails: ContactInput["emails"] = [];
  for (const item of Array.isArray(v.emails) ? v.emails.slice(0, 20) : []) {
    const e = (typeof item === "object" && item !== null ? item : {}) as Record<string, unknown>;
    const value = line(e.value, 254);
    if (!value) continue;
    if (!EMAIL.test(value)) {
      if (strict) fields.emails = `This is not a valid address: ${value}`;
      continue;
    }
    emails.push({ type: EMAIL_TYPES.includes(e.type as EmailType) ? (e.type as EmailType) : "other", value });
  }
  const phones: ContactInput["phones"] = [];
  for (const item of Array.isArray(v.phones) ? v.phones.slice(0, 20) : []) {
    const p = (typeof item === "object" && item !== null ? item : {}) as Record<string, unknown>;
    const value = line(p.value, 50);
    if (!value) continue;
    if (!/^[+()\d\s./-]+(\s*(x|ext\.?)\s*\d+)?$/i.test(value)) {
      if (strict) fields.phones = `This is not a phone number: ${value}`;
      continue;
    }
    phones.push({ type: PHONE_TYPES.includes(p.type as PhoneType) ? (p.type as PhoneType) : "other", value });
  }
  const addr = (typeof v.address === "object" && v.address !== null ? v.address : {}) as Record<string, unknown>;
  let birthday = line(v.birthday, 10);
  if (birthday && !/^(\d{4}|-)-\d{2}-\d{2}$/.test(birthday)) {
    if (strict) fields.birthday = "Enter the birthday as a date.";
    birthday = "";
  }
  const groups = [...new Set((Array.isArray(v.groups) ? v.groups : []).map((g) => line(g, 100)).filter(Boolean))].slice(0, 50);
  const contact: ContactInput = {
    fullName: line(v.fullName, 300),
    firstName: line(v.firstName, 200),
    lastName: line(v.lastName, 200),
    emails,
    phones,
    organization: line(v.organization, 300),
    title: line(v.title, 300),
    address: {
      street: line(addr.street, 500),
      city: line(addr.city, 200),
      region: line(addr.region, 200),
      postcode: line(addr.postcode, 50),
      country: line(addr.country, 200),
    },
    birthday,
    notes: typeof v.notes === "string" ? v.notes.replace(/\r\n/g, "\n").slice(0, 10_000) : "",
    groups,
  };
  if (!contact.fullName && !contact.firstName && !contact.lastName && !contact.organization && emails.length === 0 && phones.length === 0) {
    fields.fullName = "Give the contact a name, an email address or a phone number.";
  }
  if (Object.keys(fields).length > 0 && (strict || fields.fullName)) {
    throw new HttpError(400, "invalid_contact", "The contact could not be saved. Check the marked fields.", fields);
  }
  return contact;
}
