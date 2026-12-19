/**
 * multi-ip: the wording and small rules behind Server -> IP addresses. Pure
 * functions, unit tested in network.test.ts.
 */

import type { ApplyState, CheckStatus, IpCheck, IpPurpose, NetworkApply, SendsFrom, ServerIp } from "./api/network";

export const PURPOSE_LABEL: Record<IpPurpose, string> = {
  general: "Organisations and domains",
  campaigns: "Campaigns",
  both: "Both",
};

export const PURPOSE_HINT: Record<IpPurpose, string> = {
  general: "Everyday mail from the organisations and domains you assign to it.",
  campaigns: "Bulk mail only, through IP pools. Keeps campaign reputation away from everyday mail.",
  both: "Either kind.",
};

export function sendsFromLabel(from: SendsFrom): string {
  switch (from) {
    case "pool":
      return "the campaign's IP pool";
    case "domain":
      return "set on the domain";
    case "organization":
      return "set on the organisation";
    default:
      return "the server default";
  }
}

export type PillTone = "pass" | "warn" | "neutral";

export interface HealthPill {
  id: "ptr" | "helo" | "spf" | "blocklist";
  label: string;
  tone: PillTone;
  check: IpCheck;
}

const TONE: Record<CheckStatus, PillTone> = { ok: "pass", warn: "warn", unknown: "neutral" };

const LABELS: Record<HealthPill["id"], Record<CheckStatus, string>> = {
  ptr: { ok: "Reverse DNS", warn: "Needs reverse DNS", unknown: "Reverse DNS not checked" },
  helo: { ok: "HELO name", warn: "HELO name not pointing here", unknown: "HELO name not checked" },
  spf: { ok: "SPF", warn: "SPF missing", unknown: "SPF not checked" },
  blocklist: { ok: "Not listed", warn: "On a blocklist", unknown: "Blocklists not checked" },
};

/** One pill per health check, colour always paired with words. */
export function healthPills(ip: Pick<ServerIp, "health">): HealthPill[] {
  return (["ptr", "helo", "spf", "blocklist"] as const).map((id) => {
    const check = ip.health[id];
    return { id, label: LABELS[id][check.status], tone: TONE[check.status], check };
  });
}

/** healthy: every check passed. attention: at least one needs work. unknown: not (fully) checked yet. */
export function overallHealth(ip: Pick<ServerIp, "health">): "healthy" | "attention" | "unknown" {
  const pills = healthPills(ip);
  if (pills.some((p) => p.tone === "warn")) return "attention";
  if (pills.some((p) => p.tone === "neutral")) return "unknown";
  return "healthy";
}

export interface IpState {
  label: string;
  tone: "pass" | "warn" | "neutral" | "sky";
  detail: string;
}

/** Whether the mail server sends from this address now, in a word or two. */
export function ipState(ip: Pick<ServerIp, "family" | "enabled" | "presentOnHost" | "live" | "liveMessage" | "primary">, apply: Pick<NetworkApply, "changesWaiting">): IpState {
  if (ip.family === 6) return { label: "Listed only", tone: "neutral", detail: "Sending over IPv6 is not available yet: the mail server uses IPv4." };
  if (!ip.presentOnHost) return { label: "Not on this server", tone: "warn", detail: "The server did not find this address on its network interfaces. Add it there, then press Detect again." };
  if (!ip.enabled) return { label: "Off", tone: "neutral", detail: "No mail is sent from this address." };
  if (ip.live === true) return { label: "Sending", tone: "pass", detail: ip.primary ? "The server's main address." : "Postfix sends from this address." };
  if (ip.live === false) return { label: "Could not start", tone: "warn", detail: ip.liveMessage || "Postfix could not send from this address at the last apply." };
  return apply.changesWaiting
    ? { label: "Waiting to be applied", tone: "sky", detail: "Press Apply changes so the mail server starts using it." }
    : { label: "Not applied yet", tone: "sky", detail: "Press Apply changes so the mail server starts using it." };
}

export const APPLY_LABEL: Record<ApplyState, string> = {
  idle: "Not applied yet",
  requested: "Waiting for the server",
  running: "Applying",
  succeeded: "Applied",
  failed: "Did not apply",
};

export function applyInProgress(state: ApplyState): boolean {
  return state === "requested" || state === "running";
}

/** How long to wait before asking again: quickly while it runs, never when it is idle. */
export function applyPollDelay(state: ApplyState, failures = 0): number | null {
  if (!applyInProgress(state)) return null;
  return Math.min(2000 * 2 ** Math.min(failures, 4), 30000);
}

export function pickupHint(mode: NetworkApply["mode"]): string {
  return mode === "periodic" ? "This server looks for requests every 15 minutes." : "This usually starts within a few seconds.";
}

const LABEL_RE = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;

/** The same rule as the API and the host: a full host name, lowercase, two labels at least. */
export function validHeloName(name: string): boolean {
  if (!name || name.length > 253 || name !== name.toLowerCase()) return false;
  const labels = name.split(".");
  if (labels.length < 2 || !labels.every((l) => LABEL_RE.test(l))) return false;
  return !/^[0-9]+$/.test(labels[labels.length - 1] ?? "");
}

const IPV4_RE = /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;

export function looksLikeIp(text: string): boolean {
  const t = text.trim();
  return IPV4_RE.test(t) || (/^[0-9a-fA-F:]+$/.test(t) && t.includes(":"));
}

export interface IpFormValue {
  address: string;
  label: string;
  heloName: string;
  purpose: IpPurpose;
  enabled: boolean;
  acceptIncoming: boolean;
}

/** Problems to show before asking the API, by field. */
export function checkIpForm(value: IpFormValue, mode: "new" | "edit", primary = false): Partial<Record<keyof IpFormValue, string>> {
  const errors: Partial<Record<keyof IpFormValue, string>> = {};
  if (mode === "new" && !looksLikeIp(value.address)) errors.address = "Enter an address such as 198.51.100.7.";
  const helo = value.heloName.trim().toLowerCase().replace(/\.$/, "");
  const ipv6 = value.address.includes(":");
  if (!primary && !ipv6 && value.enabled && !helo) errors.heloName = "Give the host name this address greets other servers with, for example mail2.example.org.";
  else if (!primary && helo && !validHeloName(helo)) errors.heloName = "Use a full host name such as mail2.example.org.";
  if (value.label.length > 80) errors.label = "Keep the name under 80 characters.";
  return errors;
}

/** The SPF value with the address added, for copying; mirrors the API's advice when no record exists yet. */
export function spfSuggestion(address: string): string {
  return `v=spf1 mx ${address.includes(":") ? "ip6" : "ip4"}:${address} ~all`;
}
