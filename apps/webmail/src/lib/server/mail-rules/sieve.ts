import { createHash, randomUUID } from "node:crypto";
import {
  type DesignOptions,
  type EmailDesign,
  isDesign,
  LIMITS as DESIGN_LIMITS,
  normalizeDesign,
  renderDesign,
  renderDesignText,
} from "@/components/mail-rules/designer/email-design";
import {
  DEFAULT_VACATION,
  LIMITS,
  type FilterAction,
  type FilterCondition,
  type FilterRule,
  type TextMatch,
  type VacationSettings,
} from "@/lib/shared/mail-rules";
import { HttpError } from "../errors";

/**
 * The one Sieve script webmail manages for a mailbox.
 *
 * Everything the settings screens show is stored in a single comment line
 * ("# rexo-mail-rules: {json}") at the top of the script, and the Sieve code
 * below it is generated from that data alone, always the same way. Reading
 * the script back means reading that line; generating again and comparing
 * tells whether someone changed the script in another app. Disabled filters
 * exist only in the data line, so they do nothing.
 */

export const MANAGED_SCRIPT = "rexo-webmail";
/** A designed automatic reply: the designer's "reply" kind (no footer, a signature block). */
const REPLY: DesignOptions = { kind: "reply" };
const DATA_PREFIX = "# rexo-mail-rules: ";

export interface ScriptData {
  v: 1;
  rules: FilterRule[];
  vacation: VacationSettings;
  /** Hand-written filter sets that were active before, run after Rexo's own filters. */
  includes: string[];
  /** Addresses for "only people I have written to". */
  contacts: string[];
  /** Other addresses that reach this mailbox (aliases), for the automatic reply. */
  addresses: string[];
  /** Reserved section: muted conversations, filed into Archive as read. Left out when empty. */
  mutes?: MuteEntry[];
  /** Reserved section: blocked senders (an address or "@domain"), filed into Junk. Left out when empty. */
  blocks?: BlockEntry[];
}

export interface MuteEntry {
  id: string;
  /** The conversation's root Message-ID, without angle brackets. */
  messageId: string;
  subject: string;
  createdAt: number;
}

export interface BlockEntry {
  id: string;
  /** A lowercase address, or "@domain". */
  value: string;
  createdAt: number;
}

export const MAX_MUTES = 500;
export const MAX_BLOCKS = 500;
const MUTE_ID_RE = /^[^\s<>"\\\u0000-\u001f\u007f]{1,250}$/;
const DOMAIN_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;

/** An address or "@domain" to block, lowercased, or null. */
export function cleanBlockValue(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const v = value.trim().toLowerCase();
  if (v.startsWith("@")) return v.length <= 254 && DOMAIN_RE.test(v.slice(1)) ? v : null;
  return isEmail(v) ? v : null;
}

export function isMuteMessageId(value: string): boolean {
  return MUTE_ID_RE.test(value);
}

export const EMPTY_DATA: ScriptData = { v: 1, rules: [], vacation: { ...DEFAULT_VACATION }, includes: [], contacts: [], addresses: [] };

/* ------------------------------- Validation ------------------------------- */

const EMAIL_RE = /^[^\s@"(),:;<>[\\\]]{1,64}@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$/;
const HEADER_NAME_RE = /^[!-9;-~]{1,76}$/;
const ID_RE = /^[A-Za-z0-9_-]{1,40}$/;
const ZONE_RE = /^[+-](?:0\d|1[0-4])[0-5]\d$/;
const CONTROL_RE = /[\u0000-\u001f\u007f]/;
const MESSAGE_CONTROL_RE = /[\u0000-\u0008\u000b-\u001f\u007f]/;
const SCRIPT_NAME_RE = /^[^\u0000-\u001f\u007f/"\\]{1,100}$/;
const TEXT_MATCHES: TextMatch[] = ["contains", "is", "notContains"];

export function isEmail(value: string): boolean {
  return value.length <= 254 && EMAIL_RE.test(value);
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function fail(field: string, message: string): never {
  throw new HttpError(400, "invalid_filters", "Some settings could not be saved. Check the marked fields.", { [field]: message });
}

function text(value: unknown, field: string, label: string, max: number): string {
  if (typeof value !== "string") fail(field, `Enter ${label}.`);
  const clean = value.trim();
  if (!clean) fail(field, `Enter ${label}.`);
  if (clean.length > max) fail(field, `Keep ${label} under ${max} characters.`);
  if (CONTROL_RE.test(clean)) fail(field, `Write ${label} on one line.`);
  return clean;
}

function validDate(value: unknown, field: string): string | null {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) fail(field, "Choose a date.");
  const d = new Date(`${value}T00:00:00Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== value) fail(field, "Choose a date that exists.");
  return value;
}

function validCondition(input: unknown, at: string): FilterCondition {
  if (!isRecord(input)) fail(at, "Choose what to check.");
  const field = input.field;
  if (field === "attachment") return { field };
  if (field === "size") {
    const comparison = input.comparison === "under" ? "under" : input.comparison === "over" ? "over" : null;
    if (!comparison) fail(at, "Choose larger or smaller than.");
    const kb = input.kb;
    if (typeof kb !== "number" || !Number.isInteger(kb) || kb < 1 || kb > LIMITS.maxKb) fail(at, "Enter a size between 1 KB and 1 GB.");
    return { field, comparison, kb };
  }
  const match = TEXT_MATCHES.includes(input.match as TextMatch) ? (input.match as TextMatch) : null;
  if (!match) fail(at, "Choose how to compare.");
  const value = text(input.value, at, "the text to look for", LIMITS.text);
  if (field === "header") {
    const name = typeof input.name === "string" ? input.name.trim() : "";
    if (!HEADER_NAME_RE.test(name)) fail(at, "Enter a header name such as List-Id, without spaces or a colon.");
    return { field, name, match, value };
  }
  if (field === "from" || field === "to" || field === "subject") return { field, match, value };
  fail(at, "Choose what to check.");
}

function validAction(input: unknown, at: string): FilterAction {
  if (!isRecord(input)) fail(at, "Choose an action.");
  switch (input.type) {
    case "move": {
      const folder = typeof input.folder === "string" ? input.folder.trim() : "";
      if (!folder || folder.length > 200 || CONTROL_RE.test(folder)) fail(at, "Choose a folder.");
      return { type: "move", folder };
    }
    case "forward": {
      const to = typeof input.to === "string" ? input.to.trim().toLowerCase() : "";
      if (!isEmail(to)) fail(at, "Enter the address to forward to, such as someone@example.com.");
      return { type: "forward", to, keepCopy: input.keepCopy !== false };
    }
    case "markRead":
    case "flag":
    case "discard":
    case "stop":
      return { type: input.type };
    default:
      fail(at, "Choose an action.");
  }
}

/** Checks filters sent by the browser. Throws an error the form can show next to the right filter. */
export function validateRules(input: unknown, options: { forwardingAllowed: boolean }): FilterRule[] {
  if (!Array.isArray(input)) fail("rules", "The filters could not be read.");
  if (input.length > LIMITS.rules) fail("rules", `You can have up to ${LIMITS.rules} filters.`);
  const ids = new Set<string>();
  let forwards = 0;
  const rules = input.map((raw, index): FilterRule => {
    const at = `rules.${index}`;
    if (!isRecord(raw)) fail(at, "This filter could not be read.");
    let id = typeof raw.id === "string" && ID_RE.test(raw.id) ? raw.id : randomUUID();
    if (ids.has(id)) id = randomUUID();
    ids.add(id);
    const name = text(raw.name, `${at}.name`, "a name for the filter", 80);
    const match = raw.match === "any" ? "any" : "all";
    const enabled = raw.enabled !== false;
    if (!Array.isArray(raw.conditions) || raw.conditions.length === 0) fail(`${at}.conditions`, "Add at least one condition.");
    if (raw.conditions.length > LIMITS.conditions) fail(`${at}.conditions`, `A filter can have up to ${LIMITS.conditions} conditions.`);
    if (!Array.isArray(raw.actions) || raw.actions.length === 0) fail(`${at}.actions`, "Add at least one action.");
    if (raw.actions.length > LIMITS.actions) fail(`${at}.actions`, `A filter can have up to ${LIMITS.actions} actions.`);
    const conditions = raw.conditions.map((c, i) => validCondition(c, `${at}.conditions.${i}`));
    const actions = raw.actions.map((a, i) => validAction(a, `${at}.actions.${i}`));
    const types = actions.map((a) => a.type);
    if (new Set(types.filter((t) => t !== "move" && t !== "forward")).size !== types.filter((t) => t !== "move" && t !== "forward").length) {
      fail(`${at}.actions`, "Each action can only be used once in a filter.");
    }
    if (types.filter((t) => t === "move").length > 1) fail(`${at}.actions`, "A filter can move a message into one folder only.");
    const ruleForwards = actions.filter((a) => a.type === "forward").length;
    if (ruleForwards > 0 && !options.forwardingAllowed && enabled) {
      fail(`${at}.actions`, "Forwarding is turned off for your organisation. Remove the forward action or ask your administrator to allow forwarding.");
    }
    if (enabled) forwards += ruleForwards;
    return { id, name, enabled, match, conditions, actions };
  });
  if (forwards > LIMITS.forwards) fail("rules", `Filters can forward to at most ${LIMITS.forwards} addresses in total.`);
  return rules;
}

/** Checks automatic-reply settings sent by the browser. */
export function validateVacation(input: unknown): VacationSettings {
  if (!isRecord(input)) fail("vacation", "The automatic reply could not be read.");
  const enabled = input.enabled === true;
  const startDate = validDate(input.startDate, "startDate");
  const endDate = validDate(input.endDate, "endDate");
  if (startDate && endDate && endDate < startDate) fail("endDate", "The last day must be on or after the first day.");
  const zone = (v: unknown) => (typeof v === "string" && ZONE_RE.test(v) ? v : "+0000");
  const subject = typeof input.subject === "string" ? input.subject.trim() : "";
  if (subject.length > LIMITS.subject || CONTROL_RE.test(subject)) fail("subject", `Write a subject of up to ${LIMITS.subject} characters on one line.`);
  const message = typeof input.message === "string" ? input.message.replace(/\r\n?/g, "\n").trim() : "";
  if (message.length > LIMITS.message) fail("message", `Keep the message under ${LIMITS.message.toLocaleString("en")} characters.`);
  if (MESSAGE_CONTROL_RE.test(message)) fail("message", "The message contains characters that cannot be sent.");
  const designed = input.format === "designed";
  let design: EmailDesign | null = null;
  if (designed) {
    if (!isDesign(input.design)) fail("design", "Design the reply first: choose Open the designer.");
    // Only what the designer can make is kept: unknown blocks and fields go,
    // numbers and colours are checked, text is cut to its limits. The HTML
    // that is sent is made from this on the server, never taken from the browser.
    design = normalizeDesign(input.design, REPLY);
    if (JSON.stringify(design).length > DESIGN_LIMITS.json) fail("design", "The design is too large. Remove some blocks or shorten the text.");
    if (enabled && !/[\p{L}\p{N}]/u.test(renderDesignText(design, REPLY))) fail("design", "Add some text to the design: people need to read something.");
  } else if (enabled && !message) {
    fail("message", "Write the reply people will get.");
  }
  const days = input.days;
  if (typeof days !== "number" || !Number.isInteger(days) || days < LIMITS.minDays || days > LIMITS.maxDays) {
    fail("days", `Choose between ${LIMITS.minDays} and ${LIMITS.maxDays} days.`);
  }
  return {
    enabled,
    startDate,
    endDate,
    startZone: zone(input.startZone),
    endZone: zone(input.endZone),
    subject,
    message,
    days,
    onlyContacts: input.onlyContacts === true,
    // Left out for a plain reply, so scripts saved before designed replies
    // existed read back exactly as they were written.
    ...(design ? { format: "designed" as const, design } : {}),
  };
}

/** Checks the data line of a stored script. Returns null for anything that does not fit. */
export function validateData(input: unknown): ScriptData | null {
  try {
    if (!isRecord(input) || input.v !== 1) return null;
    const rules = validateRules(input.rules, { forwardingAllowed: true });
    const vacation = validateVacation(input.vacation);
    const list = (v: unknown, check: (s: string) => boolean, max: number): string[] =>
      Array.isArray(v) ? [...new Set(v.filter((s): s is string => typeof s === "string" && check(s)))].slice(0, max) : [];
    return {
      v: 1,
      rules,
      vacation,
      includes: list(input.includes, (s) => SCRIPT_NAME_RE.test(s) && s !== MANAGED_SCRIPT, 5),
      contacts: list(input.contacts, isEmail, 1000),
      addresses: list(input.addresses, isEmail, 100),
      ...reservedFrom(input),
    };
  } catch (err) {
    if (err instanceof HttpError) return null;
    throw err;
  }
}

function reservedFrom(input: Record<string, unknown>): Pick<ScriptData, "mutes" | "blocks"> {
  const out: Pick<ScriptData, "mutes" | "blocks"> = {};
  const ids = new Set<string>();
  const mutes: MuteEntry[] = [];
  for (const m of Array.isArray(input.mutes) ? input.mutes : []) {
    if (!isRecord(m) || typeof m.id !== "string" || !ID_RE.test(m.id) || typeof m.messageId !== "string" || !isMuteMessageId(m.messageId) || typeof m.createdAt !== "number") continue;
    if (ids.has(m.messageId) || mutes.length >= MAX_MUTES) continue;
    ids.add(m.messageId);
    mutes.push({ id: m.id, messageId: m.messageId, subject: typeof m.subject === "string" ? commentText(m.subject).slice(0, 200) : "", createdAt: m.createdAt });
  }
  const values = new Set<string>();
  const blocks: BlockEntry[] = [];
  for (const b of Array.isArray(input.blocks) ? input.blocks : []) {
    if (!isRecord(b) || typeof b.id !== "string" || !ID_RE.test(b.id) || typeof b.value !== "string" || cleanBlockValue(b.value) !== b.value || typeof b.createdAt !== "number") continue;
    if (values.has(b.value) || blocks.length >= MAX_BLOCKS) continue;
    values.add(b.value);
    blocks.push({ id: b.id, value: b.value, createdAt: b.createdAt });
  }
  if (mutes.length > 0) out.mutes = mutes;
  if (blocks.length > 0) out.blocks = blocks;
  return out;
}

export function isIncludableName(name: string): boolean {
  return SCRIPT_NAME_RE.test(name) && name !== MANAGED_SCRIPT;
}

/* ------------------------------- Generating ------------------------------- */

/** A Sieve quoted string. Line breaks are allowed inside; only \ and " need escaping. */
export function sieveString(value: string): string {
  return `"${value.replace(/[\\"]/g, (m) => `\\${m}`)}"`;
}

function sieveList(values: string[]): string {
  return values.length === 1 ? sieveString(values[0]!) : `[${values.map(sieveString).join(", ")}]`;
}

const MATCH_TAG: Record<TextMatch, string> = { contains: ":contains", is: ":is", notContains: ":contains" };

/** Senders an automatic reply is never sent to, matched on the part before the @. */
export const NO_REPLY_PATTERNS = ["noreply*", "no-reply*", "no_reply*", "donotreply*", "do-not-reply*", "do_not_reply*", "mailer-daemon", "postmaster", "bounce*", "bounces*"];

function conditionCode(c: FilterCondition, need: Set<string>): string {
  switch (c.field) {
    case "attachment":
      need.add("mime");
      return `header :mime :anychild :contains "Content-Disposition" "attachment"`;
    case "size":
      return `size :${c.comparison} ${c.kb}K`;
    default: {
      const tag = MATCH_TAG[c.match];
      let test: string;
      if (c.field === "header") test = `header ${tag} ${sieveString(c.name)} ${sieveString(c.value)}`;
      else if (c.field === "from") test = `address ${tag} "from" ${sieveString(c.value)}`;
      else if (c.field === "to") test = `address ${tag} ["to", "cc"] ${sieveString(c.value)}`;
      else test = `header ${tag} "subject" ${sieveString(c.value)}`;
      return c.match === "notContains" ? `not ${test}` : test;
    }
  }
}

/** Flags first: a message filed into a folder gets the flags set before it is filed. */
const ACTION_ORDER: FilterAction["type"][] = ["markRead", "flag", "move", "forward", "discard", "stop"];

function actionCode(a: FilterAction, need: Set<string>): string {
  switch (a.type) {
    case "markRead":
      need.add("imap4flags");
      return `addflag "\\\\Seen";`;
    case "flag":
      need.add("imap4flags");
      return `addflag "\\\\Flagged";`;
    case "move":
      need.add("fileinto");
      need.add("mailbox");
      return `fileinto :create ${sieveString(a.folder)};`;
    case "forward":
      if (a.keepCopy) {
        need.add("copy");
        return `redirect :copy ${sieveString(a.to)};`;
      }
      return `redirect ${sieveString(a.to)};`;
    case "discard":
      return "discard;";
    case "stop":
      return "stop;";
  }
}

function commentText(value: string): string {
  return value.replace(/[\r\n]+/g, " ");
}

function vacationCode(data: ScriptData, need: Set<string>): string[] {
  const v = data.vacation;
  if (!v.enabled) return [];
  need.add("vacation");
  need.add("envelope");
  const tests: string[] = [];
  if (v.startDate) {
    need.add("date");
    need.add("relational");
    tests.push(`currentdate :zone ${sieveString(v.startZone)} :value "ge" "date" ${sieveString(v.startDate)}`);
  }
  if (v.endDate) {
    need.add("date");
    need.add("relational");
    tests.push(`currentdate :zone ${sieveString(v.endZone)} :value "le" "date" ${sieveString(v.endDate)}`);
  }
  tests.push(`not envelope :localpart :matches "from" ${sieveList(NO_REPLY_PATTERNS)}`);
  tests.push(`not address :localpart :matches "from" ${sieveList(NO_REPLY_PATTERNS)}`);
  if (v.onlyContacts) tests.push(data.contacts.length > 0 ? `address :is "from" ${sieveList(data.contacts)}` : "false");
  const args = [`:days ${v.days}`];
  if (v.subject) args.push(`:subject ${sieveString(v.subject)}`);
  if (data.addresses.length > 0) args.push(`:addresses ${sieveList(data.addresses)}`);
  const designed = v.format === "designed" && v.design ? v.design : null;
  // RFC 5230 :mime: the reason is a whole MIME part, headers included.
  if (designed) args.push(":mime");
  return [
    designed ? "# Automatic reply (designed: HTML with a plain-text version)" : "# Automatic reply",
    `if allof (${tests.join(",\n          ")}) {`,
    `  vacation ${args.join(" ")}`,
    `    ${sieveString(designed ? replyMime(designed) : v.message)};`,
    "}",
    "",
  ];
}

/** Base64 in lines of 76 characters, as MIME wants (RFC 2045). */
function base64Lines(text: string): string {
  return (Buffer.from(text, "utf8").toString("base64").match(/.{1,76}/g) ?? []).join("\n");
}

/**
 * The body of a designed automatic reply, for `vacation :mime`: a
 * multipart/alternative entity with a text/plain part made from the design
 * and a text/html part rendered from it (email-client HTML, inline styles,
 * pictures linked from their public addresses).
 *
 * Pigeonhole writes its own headers (From, To, Subject, Auto-Submitted,
 * In-Reply-To, MIME-Version, ...) and then this string, so it starts with
 * the Content-Type header. Both parts are base64: lines stay short whatever
 * the HTML looks like (SMTP limits lines to 998 octets), non-ASCII text is
 * safe, and the encoded text holds no quote or backslash, so nothing in it
 * can end the Sieve string early. The boundary is made from the content, so
 * the same design always gives the same script, byte for byte.
 */
export function replyMime(design: EmailDesign): string {
  const html = renderDesign(design, REPLY);
  const text = renderDesignText(design, REPLY);
  const boundary = `rexo-reply-${createHash("sha256").update(text).update("\0").update(html).digest("hex").slice(0, 32)}`;
  return [
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
    "",
    `--${boundary}`,
    "Content-Type: text/plain; charset=utf-8",
    "Content-Transfer-Encoding: base64",
    "",
    base64Lines(text),
    `--${boundary}`,
    "Content-Type: text/html; charset=utf-8",
    "Content-Transfer-Encoding: base64",
    "",
    base64Lines(html),
    `--${boundary}--`,
  ].join("\n");
}

/** Throws the error the settings screen shows when a script would be too large for the mail server. */
export function checkScriptSize(script: string): void {
  if (Buffer.byteLength(script, "utf8") > LIMITS.scriptBytes) {
    throw new HttpError(
      400,
      "filters_too_large",
      "The filters and automatic reply are too large for the mail server. Remove some blocks or pictures from the designed reply, or some filters.",
      { design: "This design makes the automatic reply too large. Remove some blocks or shorten the text." },
    );
  }
}

/**
 * The reserved section, first in the script: blocked senders go to Junk and
 * muted conversations to Archive (as read), and nothing else runs for them.
 */
function reservedCode(data: ScriptData, need: Set<string>): string[] {
  const out: string[] = [];
  const blocks = data.blocks ?? [];
  if (blocks.length > 0) {
    need.add("fileinto");
    need.add("mailbox");
    const addresses = blocks.filter((b) => !b.value.startsWith("@")).map((b) => b.value);
    const domains = blocks.filter((b) => b.value.startsWith("@")).map((b) => b.value.slice(1));
    const tests: string[] = [];
    if (addresses.length > 0) tests.push(`address :is "from" ${sieveList(addresses)}`);
    if (domains.length > 0) tests.push(`address :domain :is "from" ${sieveList(domains)}`);
    out.push("# Blocked senders (managed by Rexo webmail)", `if anyof (${tests.join(",\n    ")}) {`, `  fileinto :create "Junk";`, "  stop;", "}", "");
  }
  const mutes = data.mutes ?? [];
  if (mutes.length > 0) {
    need.add("fileinto");
    need.add("mailbox");
    need.add("imap4flags");
    const ids = sieveList(mutes.map((m) => `<${m.messageId}>`));
    out.push("# Muted conversations (managed by Rexo webmail)", `if header :contains ["references", "in-reply-to"] ${ids} {`, `  ${actionCode({ type: "markRead" }, need)}`, `  fileinto :create "Archive";`, "  stop;", "}", "");
  }
  return out;
}

/** The whole script, always byte for byte the same for the same data. */
export function generateScript(data: ScriptData): string {
  const need = new Set<string>();
  const body: string[] = [];
  body.push(...reservedCode(data, need));
  body.push(...vacationCode(data, need));
  for (const rule of data.rules) {
    if (!rule.enabled) continue;
    const tests = rule.conditions.map((c) => conditionCode(c, need));
    const actions = [...rule.actions].sort((a, b) => ACTION_ORDER.indexOf(a.type) - ACTION_ORDER.indexOf(b.type)).map((a) => actionCode(a, need));
    body.push(`# Filter: ${commentText(rule.name)}`);
    body.push(`if ${rule.match === "any" ? "anyof" : "allof"} (${tests.join(",\n    ")}) {`);
    for (const a of actions) body.push(`  ${a}`);
    body.push("}", "");
  }
  if (data.includes.length > 0) {
    need.add("include");
    body.push("# Filters made in another app, kept running after these");
    for (const name of data.includes) body.push(`include :personal :optional ${sieveString(name)};`);
    body.push("");
  }
  const head = [
    "# Rexo.email: filters and automatic reply for this mailbox.",
    "# Made by Rexo webmail (Settings). Changes made to this script in another",
    "# app are replaced the next time filters or the automatic reply are saved",
    "# in webmail. Write your own filters in a separate script instead.",
    `${DATA_PREFIX}${JSON.stringify(data)}`,
  ];
  if (need.size > 0) head.push(`require ${sieveList([...need].sort())};`);
  head.push("");
  return `${[...head, ...body].join("\n").replace(/\n+$/, "")}\n`;
}

/* -------------------------------- Reading --------------------------------- */

export interface ParsedScript {
  /** The settings, or null when the script is not one webmail made. */
  data: ScriptData | null;
  /** The code differs from what webmail would write for that data. */
  modified: boolean;
}

function normalise(script: string): string {
  return script
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((l) => l.trimEnd())
    .join("\n")
    .replace(/\n+$/, "");
}

export function parseScript(script: string): ParsedScript {
  const line = script.replace(/\r\n?/g, "\n").split("\n").find((l) => l.startsWith(DATA_PREFIX));
  if (!line) return { data: null, modified: script.trim() !== "" };
  let raw: unknown;
  try {
    raw = JSON.parse(line.slice(DATA_PREFIX.length));
  } catch {
    return { data: null, modified: true };
  }
  const data = validateData(raw);
  if (!data) return { data: null, modified: true };
  return { data, modified: normalise(generateScript(data)) !== normalise(script) };
}

/** Sieve over ManageSieve uses CRLF line ends. */
export function toWire(script: string): string {
  return script.replace(/\r?\n/g, "\r\n");
}
