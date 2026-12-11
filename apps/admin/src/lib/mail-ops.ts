/**
 * Pure helpers for the mail-ops screens (relay, MTA-STS, reports, held
 * mail): checks and wording that do not need a browser, so they are tested.
 */

import { toApiError } from "./api/client";
import type { MtaStsMode, QuarantineStatus, Relay, RelayInput, RelayTestStage, RelayTlsMode } from "./api/mail-ops";
import type { Check } from "./validate";

/* Outbound relay */

export interface RelayForm {
  host: string;
  port: string;
  tlsMode: RelayTlsMode;
  username: string;
  password: string;
  clearCredentials: boolean;
  enabled: boolean;
}

export function relayFormFrom(relay: Relay | null): RelayForm {
  return {
    host: relay?.host ?? "",
    port: relay ? String(relay.port) : "587",
    tlsMode: relay?.tlsMode ?? "starttls",
    username: relay?.username ?? "",
    password: "",
    clearCredentials: false,
    enabled: relay?.enabled ?? true,
  };
}

const HOST_RE = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]([a-z0-9-]{0,61}[a-z0-9])?$/;
const IPV4_RE = /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/;

export function checkRelayHost(value: string): Check {
  const host = value.trim().toLowerCase().replace(/\.$/, "");
  if (!host) return "Enter the relay's host name, such as smtp.example.net.";
  if (!HOST_RE.test(host) && !IPV4_RE.test(host)) return "Enter a host name such as smtp.example.net, without http:// or a port.";
  return null;
}

export function checkPort(value: string): Check {
  const text = value.trim();
  if (!/^\d{1,5}$/.test(text)) return "Enter a port number, usually 587 or 465.";
  const port = Number(text);
  return port >= 1 && port <= 65535 ? null : "Enter a port number from 1 to 65535.";
}

export function checkRelayUsername(value: string): Check {
  if (!value) return null;
  return /^[\x21-\x39\x3b-\x7e]{1,256}$/.test(value) ? null : "Use letters, digits and symbols only, without spaces or colons.";
}

export function checkRelayPassword(value: string): Check {
  if (!value) return null;
  if (value.length > 512) return "This is too long.";
  return /^[\x21-\x7e]([\x20-\x7e]*[\x21-\x7e])?$/.test(value) ? null : "Use printable characters only, without spaces at the start or end.";
}

/**
 * The request body for a relay form. Credentials are only sent when they
 * change: an empty password field keeps the stored one.
 */
export function relayInputFrom(form: RelayForm, existing: Relay | null): RelayInput {
  const input: RelayInput = {
    host: form.host.trim().toLowerCase().replace(/\.$/, ""),
    port: Number(form.port.trim()),
    tlsMode: form.tlsMode,
    enabled: form.enabled,
  };
  if (form.clearCredentials) return { ...input, clearCredentials: true };
  const username = form.username.trim();
  if (username && username !== (existing?.username ?? "")) input.username = username;
  if (form.password) {
    input.password = form.password;
    if (username) input.username = username;
  }
  return input;
}

/** What the form still needs before it can be sent, keyed by field. */
export function relayFormProblems(form: RelayForm, existing: Relay | null): Partial<Record<"host" | "port" | "username" | "password", string>> {
  const problems: Partial<Record<"host" | "port" | "username" | "password", string>> = {};
  const host = checkRelayHost(form.host);
  if (host) problems.host = host;
  const port = checkPort(form.port);
  if (port) problems.port = port;
  if (form.clearCredentials) return problems;
  const username = checkRelayUsername(form.username.trim());
  if (username) problems.username = username;
  const password = checkRelayPassword(form.password);
  if (password) problems.password = password;
  const hasUser = form.username.trim() !== "";
  const hasPassword = form.password !== "" || (existing?.passwordSet === true && form.username.trim() === (existing?.username ?? ""));
  if (hasUser && !hasPassword && !problems.password) problems.password = "Enter the password or API key for this user name.";
  if (!hasUser && form.password && !problems.username) problems.username = "Enter the user name that goes with this password.";
  return problems;
}

export const TLS_MODE_LABEL: Record<RelayTlsMode, string> = {
  starttls: "STARTTLS (required)",
  tls: "TLS from the first byte (usually port 465)",
};

export const TEST_STAGE_LABEL: Record<RelayTestStage, string> = {
  connect: "Connecting",
  tls: "Starting a secure connection",
  auth: "Signing in",
  send: "Sending the message",
  done: "Done",
};

/* MTA-STS */

export const MTA_STS_MODE_INFO: Record<MtaStsMode, { label: string; help: string }> = {
  off: { label: "Off", help: "No policy is published. Other servers deliver over a secure connection when they can, but are not required to." },
  testing: {
    label: "Testing",
    help: "The policy is published, but other servers only report problems (in TLS reports) and still deliver. Start here.",
  },
  enforce: {
    label: "Enforce",
    help: "Other servers that support MTA-STS refuse to deliver unless the connection is secure and the certificate is valid.",
  },
  none: {
    label: "Withdrawing",
    help: "Tells other servers to forget the policy. Use this for a week before switching off, so nobody keeps an old policy.",
  },
};

/** One host per line or separated by commas or spaces; empty entries dropped, duplicates removed, lowercase. */
export function parseHostList(value: string): string[] {
  const hosts = value
    .split(/[\s,]+/)
    .map((host) => host.trim().toLowerCase().replace(/\.$/, ""))
    .filter(Boolean);
  return [...new Set(hosts)];
}

const MX_PATTERN_RE = /^(?=.{1,253}$)(\*\.)?([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]([a-z0-9-]{0,61}[a-z0-9])?$/;

export function checkMxList(value: string): Check {
  const hosts = parseHostList(value);
  if (hosts.length > 10) return "List at most 10 other servers.";
  const bad = hosts.find((host) => !MX_PATTERN_RE.test(host));
  return bad ? `"${bad}" is not a host name. Use a name such as mx2.example.net, or *.example.net.` : null;
}

/* Reports */

/** Share as a whole percent, 0 when there is nothing to divide. */
export function percent(part: number, whole: number): number {
  if (!(whole > 0)) return 0;
  return Math.round((part / whole) * 100);
}

/** Plain words for the failure kinds RFC 8460 defines. */
export const TLS_RESULT_LABEL: Record<string, string> = {
  "starttls-not-supported": "The server did not offer a secure connection",
  "certificate-host-mismatch": "The certificate is for a different name",
  "certificate-expired": "The certificate has expired",
  "certificate-not-trusted": "The certificate is not trusted",
  "validation-failure": "The certificate could not be checked",
  "tlsa-invalid": "The DANE record is not valid",
  "dnssec-invalid": "DNSSEC checks failed",
  "dane-required": "DANE was required but not available",
  "sts-policy-fetch-error": "The MTA-STS policy could not be fetched",
  "sts-policy-invalid": "The MTA-STS policy is not valid",
  "sts-webpki-invalid": "The MTA-STS policy's certificate is not valid",
};

export function tlsResultLabel(resultType: string): string {
  return TLS_RESULT_LABEL[resultType] ?? resultType;
}

/* Held mail */

export const QUARANTINE_STATUS_LABEL: Record<QuarantineStatus, string> = {
  held: "Held",
  released: "Delivered",
  deleted: "Deleted",
  expired: "Expired",
  gone: "No longer held",
};

export function checkRetentionDays(value: string): Check {
  const text = value.trim();
  if (!/^\d{1,2}$/.test(text) || Number(text) < 1 || Number(text) > 30) return "Enter a number of days from 1 to 30.";
  return null;
}

/** Score to one decimal place, or "Unknown". */
export function formatScore(score: number | null): string {
  return score === null || !Number.isFinite(score) ? "Unknown" : score.toFixed(1);
}

/** The review link's token from a page address (?token=...), or null. */
export function tokenFromSearch(search: string): string | null {
  const token = new URLSearchParams(search).get("token");
  return token && token.length <= 600 ? token : null;
}

/** What to tell the person when an action on held mail fails. */
export function heldMailError(caught: unknown): string {
  const error = toApiError(caught);
  if (error.code === "no_longer_held") return "This message is no longer held. Someone may have delivered or deleted it already.";
  if (error.code === "mailops_unavailable") return "The mail server could not be reached. Check on the Services page that it is running, then try again.";
  return error.message;
}
