/**
 * Reads a subscriber file (CSV from a spreadsheet or another service) in the
 * browser. The API checks every row again; this only turns the file into
 * rows and works out which column holds what.
 */

import type { ImportRow } from "@/lib/api/campaigns-types";

export const MAX_FILE_ROWS = 50_000;

/** Splits CSV text into records, honouring quotes, doubled quotes and line breaks inside quotes. */
export function parseCsv(text: string, delimiter: string): string[][] {
  const records: string[][] = [];
  let record: string[] = [];
  let field = "";
  let quoted = false;
  const input = text.replace(/^﻿/, "");
  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i];
    if (quoted) {
      if (ch === '"') {
        if (input[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          quoted = false;
        }
      } else {
        field += ch;
      }
      continue;
    }
    if (ch === '"' && field === "") {
      quoted = true;
    } else if (ch === delimiter) {
      record.push(field);
      field = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && input[i + 1] === "\n") i += 1;
      record.push(field);
      records.push(record);
      record = [];
      field = "";
    } else {
      field += ch;
    }
  }
  if (field !== "" || record.length > 0) {
    record.push(field);
    records.push(record);
  }
  return records.filter((r) => r.some((value) => value.trim() !== ""));
}

/** The delimiter that splits the first line into the most columns. */
export function detectDelimiter(text: string): string {
  const firstLine = text.replace(/^﻿/, "").split(/\r?\n/, 1)[0] ?? "";
  let best = ",";
  let bestCount = 0;
  for (const candidate of [",", ";", "\t"]) {
    const count = firstLine.split(candidate).length - 1;
    if (count > bestCount) {
      best = candidate;
      bestCount = count;
    }
  }
  return best;
}

/** A column header as a merge-field name: "Company Name" becomes "company_name". */
export function fieldName(header: string): string | null {
  const name = header
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "_")
    .replace(/^[^a-z]+/, "")
    .replace(/_+$/, "")
    .slice(0, 40);
  return name || null;
}

const RESERVED = new Set(["email", "name", "first_name", "unsubscribe_url", "postal_address", "list_name"]);

export interface ParsedFile {
  rows: ImportRow[];
  headers: string[];
  emailColumn: number;
  nameColumn: number;
  /** Header, and the merge-field name it becomes. */
  fieldColumns: { index: number; header: string; field: string }[];
  /** The "tags" column (comma-separated tag names), or -1. */
  tagsColumn: number;
  /** Why the file cannot be imported, in plain words. */
  problem: string | null;
  truncated: boolean;
  /** A "timezone" column (such as Europe/Berlin), for delivering in each person's time zone; -1 when there is none. */
  timeZoneColumn: number;
}

export function readSubscriberFile(text: string): ParsedFile {
  const empty: ParsedFile = { rows: [], headers: [], emailColumn: -1, nameColumn: -1, fieldColumns: [], tagsColumn: -1, problem: null, truncated: false, timeZoneColumn: -1 };
  const records = parseCsv(text, detectDelimiter(text));
  if (records.length === 0) return { ...empty, problem: "The file is empty." };
  const headers = (records[0] ?? []).map((h) => h.trim());
  const lower = headers.map((h) => h.toLowerCase());
  let emailColumn = lower.findIndex((h) => /^e-?mail( address)?$/.test(h));
  if (emailColumn === -1) emailColumn = lower.findIndex((h) => h.includes("mail"));
  if (emailColumn === -1) {
    return {
      ...empty,
      headers,
      problem: "No column called \"email\" was found. The first line of the file must name the columns, with one called email.",
    };
  }
  const nameColumn = lower.findIndex((h, i) => i !== emailColumn && /^(name|full ?name|contact name)$/.test(h));
  const firstColumn = lower.findIndex((h) => /^first ?name$/.test(h));
  const lastColumn = lower.findIndex((h) => /^(last ?name|surname)$/.test(h));
  const tagsColumn = lower.findIndex((h, i) => i !== emailColumn && i !== nameColumn && /^tags?$/.test(h));
  const timeZoneColumn = lower.findIndex((h, i) => i !== emailColumn && /^(time[ _-]?zone|tz)$/.test(h));
  const fieldColumns: ParsedFile["fieldColumns"] = [];
  const used = new Set<string>();
  headers.forEach((header, index) => {
    if (index === emailColumn || index === nameColumn || index === tagsColumn || index === timeZoneColumn) return;
    const field = fieldName(header);
    if (!field || RESERVED.has(field) || used.has(field) || fieldColumns.length >= 30) return;
    used.add(field);
    fieldColumns.push({ index, header, field });
  });
  const body = records.slice(1);
  const truncated = body.length > MAX_FILE_ROWS;
  const rows = body.slice(0, MAX_FILE_ROWS).map((record) => {
    let name = nameColumn >= 0 ? (record[nameColumn] ?? "").trim() : "";
    if (!name && (firstColumn >= 0 || lastColumn >= 0)) {
      name = [firstColumn >= 0 ? record[firstColumn] : "", lastColumn >= 0 ? record[lastColumn] : ""]
        .map((part) => (part ?? "").trim())
        .filter(Boolean)
        .join(" ");
    }
    const fields: Record<string, string> = {};
    for (const column of fieldColumns) {
      const value = (record[column.index] ?? "").trim();
      if (value) fields[column.field] = value.slice(0, 500);
    }
    const row: ImportRow = { email: (record[emailColumn] ?? "").trim().slice(0, 320) };
    if (name) row.name = name.slice(0, 200);
    if (Object.keys(fields).length > 0) row.fields = fields;
    const tags = tagsColumn >= 0 ? splitTags(record[tagsColumn] ?? "") : [];
    if (tags.length > 0) row.tags = tags;
    const zone = timeZoneColumn >= 0 ? (record[timeZoneColumn] ?? "").trim() : "";
    if (zone) row.timeZone = zone.slice(0, 64);
    return row;
  });
  if (rows.length === 0) return { ...empty, headers, emailColumn, problem: "The file has a header line but no people in it." };
  return { rows, headers, emailColumn, nameColumn, fieldColumns, tagsColumn, problem: null, truncated, timeZoneColumn };
}

/** "vip, customer,  VIP" becomes ["vip", "customer"]: trimmed, at most 50 characters, no repeats (ignoring case), at most 20. */
export function splitTags(value: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const part of value.split(/[,;|]/)) {
    const tag = part.trim().replace(/\s+/g, " ").slice(0, 50);
    if (!tag || seen.has(tag.toLowerCase())) continue;
    seen.add(tag.toLowerCase());
    out.push(tag);
    if (out.length >= 20) break;
  }
  return out;
}

/** Splits rows into batches the API accepts in one call. */
export function batches<T>(items: T[], size = 1000): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}
