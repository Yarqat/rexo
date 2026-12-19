import { describe, expect, it } from "vitest";
import { HELP_IDS, changelogUrl, dnsRecordHelpUrl, helpUrl, serviceHelp } from "./help";

describe("changelogUrl", () => {
  it("jumps to a release's entry on the website's changelog", () => {
    expect(changelogUrl("1.0.0")).toBe("https://rexo.email/changelog#v1-0-0");
    expect(changelogUrl("1.2.3+4be21d0")).toBe("https://rexo.email/changelog#v1-2-3");
  });

  it("goes to the top of the changelog when the version is unknown", () => {
    expect(changelogUrl(null)).toBe("https://rexo.email/changelog");
    expect(changelogUrl("4be21d0")).toBe("https://rexo.email/changelog");
  });
});

describe("helpUrl", () => {
  it("points at a section of the troubleshooting guide", () => {
    expect(helpUrl("port-25")).toBe("https://rexo.email/docs/troubleshooting#port-25");
    expect(helpUrl("virus-scanning")).toBe("https://rexo.email/docs/troubleshooting#virus-scanning");
  });

  it("only knows section ids that are lowercase words joined by dashes", () => {
    for (const id of HELP_IDS) expect(id).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
    expect(new Set(HELP_IDS).size).toBe(HELP_IDS.length);
  });
});

describe("serviceHelp", () => {
  it("has nothing for a running service", () => {
    expect(serviceHelp({ name: "postfix", state: "up" })).toBeNull();
  });

  it("explains how to find out why a service is down", () => {
    expect(serviceHelp({ name: "dovecot", state: "down" })).toEqual({
      url: "https://rexo.email/docs/troubleshooting#service-unhealthy",
      label: "How to fix",
    });
  });

  it("explains how to turn the virus scanner on when it is off", () => {
    expect(serviceHelp({ name: "clamav", state: "disabled" })).toEqual({
      url: "https://rexo.email/docs/troubleshooting#virus-scanning",
      label: "How to turn it on",
    });
    expect(serviceHelp({ name: "clamav", state: "down" })?.url).toBe("https://rexo.email/docs/troubleshooting#service-unhealthy");
  });
});

describe("dnsRecordHelpUrl", () => {
  it("sends reverse DNS problems to the reverse DNS section", () => {
    expect(dnsRecordHelpUrl({ type: "PTR", name: "25.113.0.203.in-addr.arpa", expected: "mail.example.org" })).toBe(
      "https://rexo.email/docs/troubleshooting#reverse-dns",
    );
  });

  it("sends a hostname with no address record to the hostname section", () => {
    expect(dnsRecordHelpUrl({ type: "PTR", name: "mail.example.org", expected: "mail.example.org" })).toBe(
      "https://rexo.email/docs/troubleshooting#dns-not-pointing",
    );
  });

  it("sends every other record to the DNS records page", () => {
    expect(dnsRecordHelpUrl({ type: "MX", name: "example.org", expected: "mail.example.org" })).toBe("https://rexo.email/docs/dns#example");
    expect(dnsRecordHelpUrl({ type: "DKIM", name: "rexo202612._domainkey.example.org", expected: "v=DKIM1" })).toBe("https://rexo.email/docs/dns#example");
    expect(dnsRecordHelpUrl({ type: "MTA-STS host", name: "mta-sts.example.org", expected: "mail.example.org" })).toBe("https://rexo.email/docs/dns#mta-sts");
  });
});
