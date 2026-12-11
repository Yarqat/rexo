import { domainToUnicode } from "node:url";
import type { Address, MessageDetail } from "@/lib/shared/types";

/**
 * Sender trust for the message view: what this server's own checks said
 * about a message (Authentication-Results, RFC 8601) and a warning when
 * something about the sender looks wrong.
 *
 * Anybody can put an Authentication-Results header in a message. Only the
 * topmost one carrying this server's own name (its authserv-id, which must
 * be REXO_HOSTNAME) is read: it is added on delivery, above anything the
 * sender wrote. Headers with any other name are ignored.
 */

export type AuthResults = NonNullable<MessageDetail["auth"]>;
export type SenderWarning = NonNullable<MessageDetail["senderWarning"]>;

/** Removes RFC 5322 comments, (like this), including nested ones. */
function stripComments(value: string): string {
  let out = value;
  for (let i = 0; i < 10 && /\([^()]*\)/.test(out); i += 1) out = out.replace(/\([^()]*\)/g, " ");
  return out;
}

/** The authserv-id of one Authentication-Results value (the part before the first ";", without a version). */
export function authservId(value: string): string {
  const head = stripComments(value).split(";")[0] ?? "";
  return (head.trim().split(/\s+/)[0] ?? "").toLowerCase();
}

interface MethodResult {
  method: string;
  result: string;
  props: Record<string, string>;
}

function methodResults(value: string): MethodResult[] {
  const parts = stripComments(value).split(";").slice(1);
  const out: MethodResult[] = [];
  for (const part of parts) {
    const tokens = part.trim().split(/\s+/).filter(Boolean);
    const first = /^([a-z0-9_-]+)(?:\/[0-9]+)?=([a-z0-9_-]+)$/i.exec(tokens[0] ?? "");
    if (!first) continue;
    const props: Record<string, string> = {};
    for (const t of tokens.slice(1)) {
      const p = /^([a-z0-9_-]+\.[a-z0-9_.-]+)=(.+)$/i.exec(t);
      if (p) props[p[1]!.toLowerCase()] = p[2]!.replace(/^"|"$/g, "");
    }
    out.push({ method: first[1]!.toLowerCase(), result: first[2]!.toLowerCase(), props });
  }
  return out;
}

function domainOf(value: string | undefined): string | undefined {
  if (!value) return undefined;
  const at = value.lastIndexOf("@");
  const d = (at === -1 ? value : value.slice(at + 1)).trim().toLowerCase().replace(/[>"]+$/, "");
  return /^[a-z0-9.-]{1,253}$/.test(d) && d.includes(".") ? d : undefined;
}

/**
 * Reads this server's verdict from the message's Authentication-Results
 * headers (top first). Null when there is none with our name, or when the
 * server's name is not known.
 */
export function readAuthResults(values: string[], hostname: string): AuthResults | null {
  const ours = hostname.trim().toLowerCase();
  if (!ours) return null;
  const header = values.find((v) => authservId(v) === ours);
  if (header === undefined) return null;
  const results = methodResults(header);
  const of = (method: string) => results.filter((r) => r.method === method);

  const dkimAll = of("dkim");
  const dkimPass = dkimAll.find((r) => r.result === "pass");
  const dkim: AuthResults["dkim"] = dkimPass ? "pass" : dkimAll.some((r) => r.result !== "none") ? "fail" : "none";

  const spfRaw = of("spf")[0]?.result;
  const spf: AuthResults["spf"] =
    spfRaw === "pass" ? "pass" : spfRaw === "softfail" ? "softfail" : spfRaw === "fail" || spfRaw === "permerror" || spfRaw === "temperror" ? "fail" : "none";

  const dmarcRaw = of("dmarc")[0];
  const dmarc: AuthResults["dmarc"] = !dmarcRaw || dmarcRaw.result === "none" ? "none" : dmarcRaw.result === "pass" ? "pass" : "fail";

  const domain = domainOf(dmarcRaw?.props["header.from"]) ?? domainOf(dkimPass?.props["header.d"]) ?? domainOf(of("spf")[0]?.props["smtp.mailfrom"]);
  return { dkim, spf, dmarc, ...(domain ? { domain } : {}) };
}

/* -------------------------------- Warnings -------------------------------- */

/** Edit distance with transpositions, stopping early above `max`. */
function distance(a: string, b: string, max: number): number {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  const d: number[][] = Array.from({ length: a.length + 1 }, (_v, i) => [i, ...Array<number>(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j += 1) d[0]![j] = j;
  for (let i = 1; i <= a.length; i += 1) {
    for (let j = 1; j <= b.length; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let v = Math.min(d[i - 1]![j]! + 1, d[i]![j - 1]! + 1, d[i - 1]![j - 1]! + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) v = Math.min(v, d[i - 2]![j - 2]! + 1);
      d[i]![j] = v;
    }
  }
  return d[a.length]![b.length]!;
}

/** Folds the usual look-alike tricks (0 for o, rn for m, Cyrillic а for a, ...) so they compare equal. */
function skeleton(domain: string): string {
  const confusables: Record<string, string> = { "0": "o", "1": "l", "3": "e", "5": "s", "а": "a", "е": "e", "о": "o", "р": "p", "с": "c", "х": "x", "у": "y", "і": "i", "ӏ": "l", "ԁ": "d" };
  return [...domainToUnicode(domain).toLowerCase()].map((c) => confusables[c] ?? c).join("").replace(/rn/g, "m").replace(/vv/g, "w").replace(/[il|]/g, "l");
}

/** True when `domain` is not one of `known` but looks very much like one of them. */
export function looksLike(domain: string, known: string[]): boolean {
  const d = domain.toLowerCase();
  for (const k of known.map((x) => x.toLowerCase())) {
    if (!k || d === k || d.endsWith(`.${k}`)) continue;
    if (skeleton(d) === skeleton(k)) return true;
    const label = (x: string) => x.split(".").slice(0, -1).join(".");
    if (label(k).length >= 5 && distance(d, k, 1) <= 1) return true;
  }
  return false;
}

export interface WarningContext {
  auth: AuthResults | null;
  /** Domains the mailbox trusts by heart: its own, at least. */
  knownDomains: string[];
  /** The mailbox has never written to this address and has no contact for it. */
  firstTime: boolean;
}

/** The one warning worth showing about a sender, most serious first. */
export function senderWarning(from: Address | undefined, ctx: WarningContext): SenderWarning | null {
  if (!from?.address) return null;
  const a = ctx.auth;
  if (a && (a.dmarc === "fail" || (a.dkim === "fail" && (a.spf === "fail" || a.spf === "softfail")))) return "auth-failed";
  const domain = from.address.slice(from.address.lastIndexOf("@") + 1).toLowerCase();
  if (looksLike(domain, ctx.knownDomains)) return "lookalike-domain";
  const inName = /[^\s<>"'(),;:@]+@[^\s<>"'(),;:@]+\.[^\s<>"'(),;:@]+/.exec(from.name ?? "");
  if (inName && inName[0].toLowerCase() !== from.address.toLowerCase()) return "name-looks-like-other-address";
  if (ctx.firstTime) return "first-time-sender";
  return null;
}

/** Whether a sender is on the "always load images" list (an address or "@domain"). */
export function isTrustedSender(address: string | undefined, trusted: string[] | undefined): boolean {
  if (!address || !trusted?.length) return false;
  const a = address.toLowerCase();
  const domain = a.slice(a.lastIndexOf("@"));
  return trusted.some((t) => t === a || t === domain);
}
