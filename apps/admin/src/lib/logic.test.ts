import { describe, expect, it } from "vitest";
import type { RoleGrant } from "./api/types";
import {
  dayBoundary,
  formatBytes,
  formatMb,
  formatQuota,
  formatUsedMb,
  measuredLabel,
  plural,
  quotaLevel,
  quotaPercent,
  relativeTime,
} from "./format";
import { clampPage, pageCount, rangeLabel } from "./pagination";
import { campaignOnlyPath, isActivePath, NAV, visibleNav } from "./nav";
import { can, describeRoles, highestRole, isCampaignOnly, isOwner, safeNext } from "./permissions";
import { groupSecret, parseOtpAuthUrl, qrMatrix } from "./qr";
import {
  checkAddressList,
  checkDomainName,
  checkEmail,
  checkLocalPart,
  checkPassword,
  checkQuotaMb,
  checkSecondFactor,
  checkTotp,
  collect,
  generatePassword,
  isRecoveryCode,
  normaliseDomainName,
  parseAddressList,
} from "./validate";

describe("pagination", () => {
  it("counts pages", () => {
    expect(pageCount(0, 25)).toBe(1);
    expect(pageCount(25, 25)).toBe(1);
    expect(pageCount(26, 25)).toBe(2);
    expect(pageCount(132, 25)).toBe(6);
  });
  it("labels the visible range", () => {
    expect(rangeLabel(1, 25, 132)).toBe("1 to 25 of 132");
    expect(rangeLabel(6, 25, 132)).toBe("126 to 132 of 132");
    expect(rangeLabel(1, 25, 0)).toBe("0 results");
    expect(rangeLabel(9, 25, 132)).toBe("0 of 132");
  });
  it("keeps a page number inside what exists", () => {
    expect(clampPage(7, 132, 25)).toBe(6);
    expect(clampPage(0, 132, 25)).toBe(1);
    expect(clampPage(Number.NaN, 132, 25)).toBe(1);
    expect(clampPage(2, 0, 25)).toBe(1);
  });
});

describe("format", () => {
  it("writes sizes the way people say them", () => {
    expect(formatMb(0)).toBe("0 MB");
    expect(formatMb(0.4)).toBe("Under 1 MB");
    expect(formatMb(512)).toBe("512 MB");
    expect(formatMb(1536)).toBe("1.5 GB");
    expect(formatMb(2048)).toBe("2 GB");
    expect(formatMb(1024 * 1024 * 2)).toBe("2 TB");
    expect(formatBytes(900)).toBe("900 B");
    expect(formatBytes(48213)).toBe("47.1 KB");
    expect(formatBytes(null)).toBe("Unknown");
  });
  it("treats a quota of 0 as no limit", () => {
    expect(formatQuota(0)).toBe("No limit");
    expect(quotaPercent(500, 0)).toBeNull();
    // Not measured is not the same as empty.
    expect(quotaPercent(null, 1024)).toBeNull();
    expect(formatUsedMb(null)).toBe("Not measured yet");
    expect(formatUsedMb(0)).toBe("0 MB");
    expect(formatUsedMb(1536)).toBe("1.5 GB");
    const now = new Date("2026-12-11T12:00:00Z");
    expect(measuredLabel("2026-12-11T11:56:00Z", now)).toBe("measured 4 minutes ago");
    expect(measuredLabel(null, now)).toBe("");
    expect(quotaPercent(512, 1024)).toBe(50);
    expect(quotaPercent(5000, 1024)).toBe(100);
    expect(quotaLevel(null)).toBe("ok");
    expect(quotaLevel(79)).toBe("ok");
    expect(quotaLevel(80)).toBe("high");
    expect(quotaLevel(95)).toBe("full");
  });
  it("describes how long ago something happened", () => {
    const now = new Date("2026-12-11T12:00:00Z");
    expect(relativeTime("2026-12-11T11:59:40Z", now)).toBe("just now");
    expect(relativeTime("2026-12-11T11:55:00Z", now)).toBe("5 minutes ago");
    expect(relativeTime("2026-12-11T11:00:00Z", now)).toBe("1 hour ago");
    expect(relativeTime("2026-12-08T12:00:00Z", now)).toBe("3 days ago");
    expect(relativeTime(null, now)).toBe("Unknown");
    expect(relativeTime("not a date", now)).toBe("Unknown");
  });
  it("turns a chosen day into the start or end of that day", () => {
    const start = dayBoundary("2026-12-01", "start");
    const end = dayBoundary("2026-12-01", "end");
    expect(start && end && new Date(end).getTime() - new Date(start).getTime()).toBe(86_399_999);
    expect(dayBoundary("", "start")).toBeUndefined();
    expect(dayBoundary("01/12/2026", "start")).toBeUndefined();
  });
  it("pluralises", () => {
    expect(plural(1, "mailbox", "mailboxes")).toBe("1 mailbox");
    expect(plural(1200, "domain")).toBe("1,200 domains");
  });
});

describe("validation", () => {
  it("accepts real domain names and tidies them", () => {
    expect(checkDomainName("example.org")).toBeNull();
    expect(checkDomainName(" Mail.Example.ORG. ")).toBeNull();
    expect(normaliseDomainName(" Mail.Example.ORG. ")).toBe("mail.example.org");
    expect(checkDomainName("xn--bcher-kva.example")).toBeNull();
  });
  it("explains what is wrong with a bad domain name", () => {
    expect(checkDomainName("")).toMatch(/Enter the domain/);
    expect(checkDomainName("https://example.org")).toMatch(/without http/);
    expect(checkDomainName("hana@example.org")).toMatch(/after the @/);
    expect(checkDomainName("example")).toMatch(/ending/);
    expect(checkDomainName("-bad.example.org")).toMatch(/hyphen/);
    expect(checkDomainName("exa mple.org")).toMatch(/spaces/);
    expect(checkDomainName("example.123")).toMatch(/only numbers/);
  });
  it("checks the part before the @", () => {
    expect(checkLocalPart("hana")).toBeNull();
    expect(checkLocalPart("li.wei_2-b")).toBeNull();
    // The API does not allow plus signs in addresses on this server.
    expect(checkLocalPart("li.wei+news")).toMatch(/Use only/);
    expect(checkLocalPart("hana-")).toMatch(/starting and ending/);
    expect(checkLocalPart("hana@example.org")).toMatch(/before the @/);
    expect(checkLocalPart(".hana")).toMatch(/starting and ending/);
    expect(checkLocalPart("ha..na")).toMatch(/Use only/);
    expect(checkLocalPart("ha na")).toMatch(/Use only/);
    expect(checkLocalPart("")).toMatch(/Enter/);
  });
  it("checks email addresses, passwords, quotas and codes", () => {
    expect(checkEmail("hana@example.org")).toBeNull();
    expect(checkEmail("hana@")).not.toBeNull();
    expect(checkEmail("hana@localhost")).toMatch(/after the @/);
    expect(checkPassword("short")).toMatch(/at least 10/);
    expect(checkPassword("correct horse battery")).toBeNull();
    expect(checkPassword("aaaaaaaaaaaa")).toMatch(/too easy/);
    expect(checkPassword("ab".repeat(40), "mailbox")).toMatch(/72 characters/);
    expect(checkPassword("ab".repeat(40), "admin")).toMatch(/too easy/);
    expect(checkPassword("abcd".repeat(51), "admin")).toMatch(/200 characters/);
    // Multi-byte characters count as bytes for mailboxes, as bcrypt counts them.
    expect(checkPassword("é".repeat(30) + "abcdefghijklmn", "mailbox")).toMatch(/72 characters/);
    expect(checkQuotaMb("0")).toBeNull();
    expect(checkQuotaMb("2048")).toBeNull();
    expect(checkQuotaMb("1.5")).not.toBeNull();
    expect(checkQuotaMb("-1")).not.toBeNull();
    expect(checkQuotaMb("")).not.toBeNull();
    expect(checkTotp("123 456")).toBeNull();
    expect(checkTotp("12345")).not.toBeNull();
    expect(checkSecondFactor("123456")).toBeNull();
    expect(checkSecondFactor("ABCDE-23456")).toBeNull();
    expect(checkSecondFactor("abcde23456")).toBeNull();
    expect(checkSecondFactor("ABCDE-2345")).not.toBeNull();
    expect(isRecoveryCode("123456")).toBe(false);
    expect(checkQuotaMb("1048576")).toBeNull();
    expect(checkQuotaMb("1048577")).not.toBeNull();
  });
  it("splits and checks lists of addresses", () => {
    expect(parseAddressList("Hana@example.org, omar@example.org\nhana@example.org")).toEqual(["hana@example.org", "omar@example.org"]);
    expect(checkAddressList("hana@example.org; omar@example.org")).toBeNull();
    expect(checkAddressList("hana@example.org, omar")).toMatch(/"omar"/);
    expect(checkAddressList("  ")).toMatch(/at least one/);
  });
  it("collects only the failures", () => {
    expect(collect({ a: null, b: "Bad." })).toEqual({ errors: { b: "Bad." }, ok: false });
    expect(collect({ a: null })).toEqual({ errors: {}, ok: true });
  });
  it("suggests passwords that pass its own check", () => {
    let i = 0;
    const password = generatePassword((max) => i++ % max);
    expect(password).toMatch(/^[A-Za-z0-9]{5}(-[A-Za-z0-9]{5}){3}$/);
    expect(checkPassword(password)).toBeNull();
    expect(generatePassword()).not.toBe(generatePassword());
  });
});

describe("permissions", () => {
  const owner: RoleGrant[] = [{ role: "owner", organizationId: null, domainId: null }];
  const orgAdmin: RoleGrant[] = [{ role: "org_admin", organizationId: "o1", domainId: null }];
  // The API stores one grant per domain.
  const domainAdmin: RoleGrant[] = [
    { role: "domain_admin", organizationId: "o1", domainId: "d1" },
    { role: "domain_admin", organizationId: "o1", domainId: "d2" },
  ];
  const ids = (roles: RoleGrant[]) => visibleNav(roles).flatMap((section) => section.items.map((item) => item.id));

  // campaigns adds a sixth section.
  const campaignWork = [
    "campaigns",
    "campaign-analytics",
    "campaign-workflows",
    "campaign-lists",
    "campaign-templates",
    "sending-domains",
    "campaign-suppressions",
    "campaign-verification",
    "campaign-settings",
  ];
  const campaigns = [...campaignWork, "campaign-people"];
  it("shows the owner everything, in four to six sections", () => {
    expect(ids(owner)).toEqual([
      "overview",
      "domains",
      "mailboxes",
      "aliases",
      "shared-mailboxes",
      "groups",
      "delivery",
      "ai",
      "held-mail",
      "migrations",
      "organizations",
      "queue",
      "services",
      "relay",
      "backups",
      "updates",
      // multi-ip
      "ip-addresses",
      "server-settings",
      "admins",
      "tokens",
      "audit",
      "webhooks",
      "sso",
      "account",
      ...campaigns,
    ]);
    expect(visibleNav(owner).length).toBeGreaterThanOrEqual(4);
    expect(visibleNav(owner).length).toBeLessThanOrEqual(6);
  });
  it("hides server-wide pages from an organisation administrator", () => {
    expect(ids(orgAdmin)).toEqual(["overview", "domains", "mailboxes", "aliases", "shared-mailboxes", "groups", "delivery", "ai", "held-mail", "migrations", "admins", "tokens", "audit", "webhooks", "account", ...campaigns]);
    expect(can(orgAdmin, "webhooks")).toBe(true);
    expect(can(orgAdmin, "sso")).toBe(false);
    expect(can(owner, "sso")).toBe(true);
    expect(can(orgAdmin, "relay")).toBe(false);
    expect(visibleNav(orgAdmin).some((section) => section.id === "server")).toBe(false);
  });
  it("gives a domain administrator only mail and their own account", () => {
    expect(ids(domainAdmin)).toEqual(["overview", "domains", "mailboxes", "aliases", "shared-mailboxes", "groups", "delivery", "ai", "held-mail", "migrations", "tokens", "account"]);
    expect(can(domainAdmin, "relay")).toBe(false);
    expect(can(domainAdmin, "domains.manage")).toBe(false);
    expect(can(orgAdmin, "domains.manage")).toBe(true);
    expect(can(orgAdmin, "queue")).toBe(false);
    expect(can(domainAdmin, "webhooks")).toBe(false);
    expect(can(domainAdmin, "sso")).toBe(false);
    expect(can(orgAdmin, "campaigns")).toBe(true);
    expect(can(domainAdmin, "campaigns")).toBe(false);
  });
  it("has unique ids, panel paths and an icon for every item", () => {
    const items = NAV.flatMap((section) => section.items);
    expect(new Set(items.map((item) => item.id)).size).toBe(items.length);
    expect(new Set(NAV.map((section) => section.id)).size).toBe(NAV.length);
    for (const item of items) {
      expect(item.href, item.id).toMatch(/^\/[a-z0-9/-]*$/);
      expect(item.icon, item.id).toBeTruthy();
    }
  });
  it("gives an account with campaign access only the campaign pages and its own account", () => {
    const campaignOnly: RoleGrant[] = [{ role: "campaign_manager", organizationId: "o1", domainId: null }];
    expect(ids(campaignOnly)).toEqual(["account", ...campaignWork]);
    expect(isCampaignOnly(campaignOnly)).toBe(true);
    expect(can(campaignOnly, "campaigns")).toBe(true);
    expect(can(campaignOnly, "campaigns.manage")).toBe(false);
    expect(can(campaignOnly, "tokens")).toBe(false);
    expect(highestRole(campaignOnly)).toBe("campaign_manager");
    // Campaign access next to another role changes nothing else.
    expect(isCampaignOnly([...campaignOnly, ...orgAdmin])).toBe(false);
    expect(ids([...domainAdmin, ...campaignOnly])).toEqual([
      "overview", "domains", "mailboxes", "aliases", "shared-mailboxes", "groups", "delivery", "ai", "held-mail", "migrations", "tokens", "account", ...campaignWork,
    ]);
    expect(describeRoles([...domainAdmin, ...campaignOnly], (id) => (id === "o1" ? "Example Trading Ltd" : undefined))).toBe(
      "Domain administrator (2 domains), Campaigns in Example Trading Ltd",
    );
    // Every other page sends such an account to Campaigns.
    expect(campaignOnlyPath("/campaigns/mailings")).toBe(true);
    expect(campaignOnlyPath("/campaigns/lists/abc")).toBe(true);
    expect(campaignOnlyPath("/account")).toBe(true);
    expect(campaignOnlyPath("/")).toBe(false);
    expect(campaignOnlyPath("/campaigns/people")).toBe(false);
    expect(campaignOnlyPath("/domains")).toBe(false);
    expect(campaignOnlyPath("/campaignsx")).toBe(false);
  });
  it("gives nothing beyond the basics to an account with no roles", () => {
    expect(ids([])).toEqual(["overview", "account"]);
    expect(highestRole([])).toBeNull();
  });
  it("ranks and describes roles", () => {
    expect(highestRole([...domainAdmin, ...orgAdmin])).toBe("org_admin");
    expect(isOwner(owner)).toBe(true);
    expect(isOwner(orgAdmin)).toBe(false);
    const name = (id: string) => (id === "o1" ? "Example Trading Ltd" : undefined);
    expect(describeRoles(owner, name)).toBe("Server owner");
    expect(describeRoles(orgAdmin, name)).toBe("Administrator of Example Trading Ltd");
    expect(describeRoles(domainAdmin, name)).toBe("Domain administrator (2 domains)");
    expect(describeRoles([domainAdmin[0]], name)).toBe("Domain administrator (1 domain)");
    expect(describeRoles([...orgAdmin, ...domainAdmin], name)).toBe("Administrator of Example Trading Ltd, Domain administrator (2 domains)");
    expect(describeRoles([], name)).toBe("No access yet");
  });
  it("marks the right menu item as current", () => {
    expect(isActivePath("/", "/")).toBe(true);
    expect(isActivePath("/domains", "/")).toBe(false);
    expect(isActivePath("/domains/abc", "/domains")).toBe(true);
    expect(isActivePath("/domains-old", "/domains")).toBe(false);
    // Campaign pages sit side by side, so only one menu item lights up.
    expect(isActivePath("/campaigns/lists/abc", "/campaigns/mailings")).toBe(false);
    expect(isActivePath("/campaigns/mailings/abc", "/campaigns/mailings")).toBe(true);
  });
  it("only redirects back into the panel after sign-in", () => {
    expect(safeNext("/domains/abc")).toBe("/domains/abc");
    expect(safeNext("/setup")).toBe("/setup");
    expect(safeNext("https://evil.example")).toBe("/");
    expect(safeNext("//evil.example")).toBe("/");
    expect(safeNext("/\\evil.example")).toBe("/");
    expect(safeNext("/login?next=/login")).toBe("/");
    expect(safeNext(null)).toBe("/");
  });
});

describe("two-step sign-in helpers", () => {
  const url = "otpauth://totp/Rexo.email:owner%40example.org?secret=JBSWY3DPEHPK3PXP&issuer=Rexo.email";

  it("draws a square QR code as one path", () => {
    const matrix = qrMatrix(url);
    expect(matrix.size).toBeGreaterThanOrEqual(21);
    expect((matrix.size - 21) % 4).toBe(0);
    expect(matrix.path.startsWith("M0 0h7")).toBe(true); // the top-left finder pattern
    expect(matrix.path).toMatch(/^(M\d+ \d+h\d+v1h-\d+z)+$/);
  });
  it("reads the parts of an otpauth address", () => {
    expect(parseOtpAuthUrl(url)).toEqual({ issuer: "Rexo.email", account: "owner@example.org", secret: "JBSWY3DPEHPK3PXP" });
    expect(parseOtpAuthUrl("https://example.org")).toBeNull();
  });
  it("groups the key for typing", () => {
    expect(groupSecret("JBSWY3DPEHPK3PXP")).toBe("JBSW Y3DP EHPK 3PXP");
  });
});
