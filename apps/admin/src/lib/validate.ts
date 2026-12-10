/**
 * Checks run in the browser before a form is sent, so obvious mistakes are
 * caught beside the field. The API validates everything again and has the
 * final say. Each check returns a message, or null when the value is fine.
 */

export type Check = string | null;

export const MIN_PASSWORD_LENGTH = 12;

export function required(value: string, what: string): Check {
  return value.trim() ? null : `Enter ${what}.`;
}

export function normaliseDomainName(value: string): string {
  return value.trim().toLowerCase().replace(/\.$/, "");
}

const DOMAIN_LABEL = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;

export function checkDomainName(value: string): Check {
  const name = normaliseDomainName(value);
  if (!name) return "Enter the domain name, for example example.org.";
  if (/^https?:\/\//.test(name) || name.includes("/")) return "Enter only the domain, without http:// or a path.";
  if (name.includes("@")) return "Enter only the domain, the part after the @ sign.";
  if (/\s/.test(name)) return "A domain name cannot contain spaces.";
  if (name.length > 253) return "This domain name is too long.";
  const labels = name.split(".");
  if (labels.length < 2) return "Include the ending, for example .org or .com.";
  if (!labels.every((label) => DOMAIN_LABEL.test(label))) {
    return "Use only letters, numbers, hyphens and dots. A part cannot start or end with a hyphen.";
  }
  if (/^\d+$/.test(labels[labels.length - 1])) return "The ending of a domain name cannot be only numbers.";
  return null;
}

/** The part of an address before the @ sign. */
export function checkLocalPart(value: string): Check {
  const local = value.trim().toLowerCase();
  if (!local) return "Enter the first part of the address, for example hana.";
  if (local.includes("@")) return "Enter only the part before the @ sign.";
  if (local.length > 64) return "This is too long. Use 64 characters or fewer.";
  if (!/^[a-z0-9._+-]+$/.test(local)) return "Use only letters, numbers, dots, hyphens, underscores and plus signs.";
  if (local.startsWith(".") || local.endsWith(".") || local.includes("..")) {
    return "Dots cannot be at the start, at the end, or next to each other.";
  }
  return null;
}

export function checkEmail(value: string, what = "an email address"): Check {
  const email = value.trim();
  if (!email) return `Enter ${what}.`;
  const at = email.lastIndexOf("@");
  if (at < 1 || at === email.length - 1 || /\s/.test(email)) return "Enter a full email address, like name@example.org.";
  if (checkDomainName(email.slice(at + 1))) return "The part after the @ sign is not a valid domain.";
  return null;
}

export function checkPassword(value: string): Check {
  if (!value) return "Enter a password.";
  if (value.length < MIN_PASSWORD_LENGTH) return `Use at least ${MIN_PASSWORD_LENGTH} characters.`;
  if (value.length > 256) return "This password is too long.";
  return null;
}

/** Quota in megabytes; 0 means no limit. */
export function checkQuotaMb(value: string): Check {
  const text = value.trim();
  if (!text) return "Enter a size in MB, or 0 for no limit.";
  if (!/^\d+$/.test(text)) return "Enter a whole number of megabytes, or 0 for no limit.";
  if (Number(text) > 10_000_000) return "This is larger than any server can hold. Enter a smaller size.";
  return null;
}

/** Six digits from an authenticator app. Spaces are forgiven. */
export function checkTotp(value: string): Check {
  return /^\d{6}$/.test(value.replace(/\s/g, "")) ? null : "Enter the 6-digit code from your authenticator app.";
}

/** Splits a box of addresses on commas, spaces or new lines, without duplicates. */
export function parseAddressList(value: string): string[] {
  return [...new Set(value.split(/[\s,;]+/).map((part) => part.trim().toLowerCase()).filter(Boolean))];
}

export function checkAddressList(value: string): Check {
  const list = parseAddressList(value);
  if (list.length === 0) return "Enter at least one address to deliver to.";
  const bad = list.find((address) => checkEmail(address) !== null);
  return bad ? `"${bad}" is not a full email address.` : null;
}

/** Drops the nulls and reports whether anything is wrong. */
export function collect<K extends string>(checks: Record<K, Check>): { errors: Partial<Record<K, string>>; ok: boolean } {
  const errors: Partial<Record<K, string>> = {};
  for (const key of Object.keys(checks) as K[]) {
    const message = checks[key];
    if (message) errors[key] = message;
  }
  return { errors, ok: Object.keys(errors).length === 0 };
}

const PASSWORD_ALPHABET = "abcdefghijkmnopqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789";

/** A random password without look-alike characters, in groups that are easy to read out. */
export function generatePassword(random: (max: number) => number = secureRandom): string {
  const groups: string[] = [];
  for (let g = 0; g < 4; g += 1) {
    let group = "";
    for (let i = 0; i < 5; i += 1) group += PASSWORD_ALPHABET[random(PASSWORD_ALPHABET.length)];
    groups.push(group);
  }
  return groups.join("-");
}

function secureRandom(max: number): number {
  // Rejection sampling keeps every character equally likely.
  const limit = Math.floor(0x100000000 / max) * max;
  const buffer = new Uint32Array(1);
  for (;;) {
    crypto.getRandomValues(buffer);
    if (buffer[0] < limit) return buffer[0] % max;
  }
}
