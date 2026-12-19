/**
 * Links from the admin panel to the "fix it with commands" guide on
 * rexo.email. Every id here is a section of
 * https://rexo.email/docs/troubleshooting that the website keeps stable, so
 * only add an id once the page has a section with it.
 */

import type { DnsRecord, ServiceStatus } from "./api/types";

export const DOCS_URL = "https://rexo.email/docs";
export const TROUBLESHOOTING_URL = `${DOCS_URL}/troubleshooting`;
export const CHANGELOG_URL = "https://rexo.email/changelog";

/**
 * What changed, in plain words, on the website's changelog. With a version
 * (1.2.3) it jumps to that release's entry (#v1-2-3); otherwise to the top,
 * which lists the newest changes first.
 */
export function changelogUrl(version?: string | null): string {
  const v = version?.match(/^\d+\.\d+\.\d+/)?.[0];
  return v ? `${CHANGELOG_URL}#v${v.replaceAll(".", "-")}` : CHANGELOG_URL;
}

export const HELP_IDS = [
  "virus-scanning",
  "service-unhealthy",
  "update-failed",
  "certificate",
  "dns-not-pointing",
  "reverse-dns",
  "firewall",
  "port-25",
  "relay",
  "setup-link",
  "admin-password",
  "backups",
  "remote-backup",
  "logs",
  "reinstall-safely",
  "uninstall",
  "get-help",
] as const;

export type HelpId = (typeof HELP_IDS)[number];

/** The guide's section for one problem, for example helpUrl("port-25"). */
export function helpUrl(id: HelpId): string {
  return `${TROUBLESHOOTING_URL}#${id}`;
}

/**
 * Where to read about a service that is not running: how to turn the virus
 * scanner on when it is off, how to find out why for anything that is down.
 * Null for a running service, which needs no link.
 */
export function serviceHelp(service: Pick<ServiceStatus, "name" | "state">): { url: string; label: string } | null {
  if (service.state === "up") return null;
  if (service.state === "disabled") {
    return service.name === "clamav" ? { url: helpUrl("virus-scanning"), label: "How to turn it on" } : null;
  }
  return { url: helpUrl("service-unhealthy"), label: "How to fix" };
}

/**
 * Where to read about a DNS record that is missing or wrong. Reverse DNS is
 * set at the server provider, so it has its own section; when the server's
 * own name has no address record yet (the PTR check is then made against the
 * hostname itself), the problem is the hostname not pointing here. Every
 * other record is explained on the DNS records page.
 */
export function dnsRecordHelpUrl(record: Pick<DnsRecord, "type" | "name" | "expected">): string {
  switch (record.type) {
    case "PTR":
      return record.name === record.expected ? helpUrl("dns-not-pointing") : helpUrl("reverse-dns");
    case "MTA-STS":
    case "MTA-STS host":
    case "TLS-RPT":
      return `${DOCS_URL}/dns#mta-sts`;
    default:
      return `${DOCS_URL}/dns#example`;
  }
}
