/**
 * Checks run in the browser before a form is sent, so obvious mistakes are
 * caught beside the field. The API validates everything again and has the
 * final say. Each check returns a message, or null when the value is fine.
 */

export type Check = string | null;

/** The API's own password rules (apps/api/src/auth/passwords.service.ts). */
export const MIN_PASSWORD_LENGTH = 10;
export const MAX_ADMIN_PASSWORD_LENGTH = 200;
/** bcrypt, which mail apps sign in against, ignores everything after 72 bytes. */
export const MAX_MAILBOX_PASSWORD_BYTES = 72;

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

/** The part of an address before the @ sign, for a mailbox or alias on this server. */
export function checkLocalPart(value: string): Check {
  const local = value.trim().toLowerCase();
  if (!local) return "Enter the first part of the address, for example hana.";
  if (local.includes("@")) return "Enter only the part before the @ sign.";
  if (local.length > 64) return "This is too long. Use 64 characters or fewer.";
  if (!/^[a-z0-9]([a-z0-9._-]*[a-z0-9])?$/.test(local) || local.includes("..")) {
    return "Use only letters, numbers, dots, hyphens and underscores, starting and ending with a letter or number.";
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

export function checkPassword(value: string, kind: "admin" | "mailbox" = "admin"): Check {
  if (!value) return "Enter a password.";
  if (value.length < MIN_PASSWORD_LENGTH) return `Use at least ${MIN_PASSWORD_LENGTH} characters.`;
  if (kind === "mailbox" && new TextEncoder().encode(value).length > MAX_MAILBOX_PASSWORD_BYTES) {
    return "Use a password of 72 characters or fewer.";
  }
  if (kind === "admin" && value.length > MAX_ADMIN_PASSWORD_LENGTH) {
    return `Use a password of ${MAX_ADMIN_PASSWORD_LENGTH} characters or fewer.`;
  }
  if (new Set(value).size < 4) return "This password is too easy to guess. Mix more characters.";
  return null;
}

/** Quota in megabytes; 0 means no limit. */
export function checkQuotaMb(value: string): Check {
  const text = value.trim();
  if (!text) return "Enter a size in MB, or 0 for no limit.";
  if (!/^\d+$/.test(text)) return "Enter a whole number of megabytes, or 0 for no limit.";
  // The API's ceiling: 1 TB, there only to catch typing mistakes.
  if (Number(text) > 1_048_576) return "Enter 1048576 MB (1 TB) or less, or 0 for no limit.";
  return null;
}

/** Six digits from an authenticator app. Spaces are forgiven. */
export function checkTotp(value: string): Check {
  return /^\d{6}$/.test(value.replace(/\s/g, "")) ? null : "Enter the 6-digit code from your authenticator app.";
}

/** A recovery code as the API prints it: two groups of five, with or without the hyphen. */
export function isRecoveryCode(value: string): boolean {
  return /^[A-Za-z0-9]{5}-?[A-Za-z0-9]{5}$/.test(value.trim());
}

/** What may be typed at the second sign-in step: an app code or a recovery code. */
export function checkSecondFactor(value: string): Check {
  if (checkTotp(value) === null || isRecoveryCode(value)) return null;
  return "Enter the 6-digit code from your authenticator app, or one of your recovery codes.";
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
