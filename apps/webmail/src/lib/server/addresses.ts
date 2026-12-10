import { domainToASCII } from "node:url";
import addressparser from "nodemailer/lib/addressparser";
import type { Address } from "@/lib/shared/types";

export interface ParsedRecipients {
  valid: Address[];
  /** Pieces of the input that are not usable addresses, as the user typed them. */
  invalid: string[];
}

const LOCAL_PART = /^[A-Za-z0-9!#$%&'*+/=?^_`{|}~.-]+$/;
const DOMAIN = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;

/** Lowercases the domain, converts international domains to their ASCII form, or returns null. */
export function normaliseAddress(input: string): string | null {
  const value = input.trim();
  // A line break inside an address is the classic way to smuggle extra headers.
  if (/[\r\n\0]/.test(value) || value.length > 254) return null;
  const at = value.lastIndexOf("@");
  if (at <= 0 || at === value.length - 1) return null;
  const local = value.slice(0, at);
  const domain = domainToASCII(value.slice(at + 1)).toLowerCase();
  if (local.length > 64 || !LOCAL_PART.test(local)) return null;
  if (local.startsWith(".") || local.endsWith(".") || local.includes("..")) return null;
  if (!domain || !DOMAIN.test(domain)) return null;
  return `${local}@${domain}`;
}

/** A mailbox login is always a plain lowercase address. */
export function normaliseLogin(input: string): string | null {
  const address = normaliseAddress(input);
  return address ? address.toLowerCase() : null;
}

/**
 * Parses what a person types into To, Cc or Bcc: bare addresses,
 * `Name <address>`, quoted names with commas, separated by commas or semicolons.
 */
export function parseRecipients(input: string): ParsedRecipients {
  const valid: Address[] = [];
  const invalid: string[] = [];
  if (/[\r\n\0]/.test(input)) {
    return { valid, invalid: [input.replace(/[\r\n\0]+/g, " ").trim()] };
  }
  const seen = new Set<string>();
  // Group syntax ("Team: a@x, b@y;") is flattened to its members.
  for (const entry of addressparser(input, { flatten: true })) {
    const raw = (entry.address ?? "").trim();
    const name = (entry.name ?? "").replace(/\s+/g, " ").trim();
    if (!raw) {
      if (name) invalid.push(name);
      continue;
    }
    const address = normaliseAddress(raw);
    if (!address) {
      invalid.push(raw);
      continue;
    }
    const dedupe = address.toLowerCase();
    if (seen.has(dedupe)) continue;
    seen.add(dedupe);
    valid.push({ name: name === raw ? "" : name, address });
  }
  return { valid, invalid };
}

export { formatAddress, formatAddressList } from "@/lib/shared/format";
