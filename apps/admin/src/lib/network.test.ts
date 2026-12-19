import { describe, expect, it } from "vitest";
import type { IpHealth, ServerIp } from "./api/network";
import { applyPollDelay, checkIpForm, healthPills, ipState, looksLikeIp, overallHealth, sendsFromLabel, spfSuggestion, validHeloName } from "./network";

const check = (status: "ok" | "warn" | "unknown") => ({ status, summary: "", fix: "" });
const health = (ptr: "ok" | "warn" | "unknown", rest: "ok" | "warn" | "unknown" = "ok"): IpHealth => ({
  checkedAt: null,
  ptr: check(ptr),
  helo: check(rest),
  spf: check(rest),
  spfDomains: [],
  blocklist: check(rest),
  blocklists: [],
});

const ip = (over: Partial<ServerIp> = {}): ServerIp => ({
  id: "1",
  address: "198.51.100.7",
  family: 4,
  label: "",
  heloName: "mail2.example.org",
  enabled: true,
  acceptIncoming: true,
  purpose: "general",
  isDefault: false,
  primary: false,
  presentOnHost: true,
  live: true,
  liveMessage: "",
  usage: { domains: 0, organizations: 0, pools: 0 },
  sentLast24h: 0,
  isNew: false,
  health: health("ok"),
  createdAt: "2026-12-19T10:00:00Z",
  ...over,
});

describe("multi-ip: health pills", () => {
  it("names each check in words, with a tone", () => {
    expect(healthPills(ip({ health: health("warn") })).map((p) => `${p.id}:${p.tone}:${p.label}`)).toEqual([
      "ptr:warn:Needs reverse DNS",
      "helo:pass:HELO name",
      "spf:pass:SPF",
      "blocklist:pass:Not listed",
    ]);
    expect(healthPills(ip({ health: health("unknown", "unknown") })).every((p) => p.tone === "neutral")).toBe(true);
  });

  it("sums them up", () => {
    expect(overallHealth(ip())).toBe("healthy");
    expect(overallHealth(ip({ health: health("warn") }))).toBe("attention");
    expect(overallHealth(ip({ health: health("unknown") }))).toBe("unknown");
  });
});

describe("multi-ip: whether an address is in use", () => {
  const waiting = { changesWaiting: true };
  it.each([
    [{}, "Sending"],
    [{ live: false, liveMessage: "No route." }, "Could not start"],
    [{ live: null }, "Waiting to be applied"],
    [{ enabled: false }, "Off"],
    [{ presentOnHost: false }, "Not on this server"],
    [{ family: 6 as const }, "Listed only"],
  ])("%j is %s", (over, label) => {
    expect(ipState(ip(over), waiting).label).toBe(label);
  });

  it("explains a failure with the host's own words", () => {
    expect(ipState(ip({ live: false, liveMessage: "No route." }), waiting).detail).toBe("No route.");
    expect(ipState(ip({ live: null }), { changesWaiting: false }).label).toBe("Not applied yet");
  });
});

describe("multi-ip: forms", () => {
  it("checks the address and HELO name before asking the server", () => {
    const base = { address: "198.51.100.7", label: "", heloName: "mail2.example.org", purpose: "general" as const, enabled: true, acceptIncoming: true };
    expect(checkIpForm(base, "new")).toEqual({});
    expect(checkIpForm({ ...base, address: "nope" }, "new").address).toBeTruthy();
    expect(checkIpForm({ ...base, heloName: "" }, "new").heloName).toContain("host name");
    expect(checkIpForm({ ...base, heloName: "localhost" }, "new").heloName).toBeTruthy();
    expect(checkIpForm({ ...base, heloName: "Mail2.Example.org." }, "new")).toEqual({});
    expect(checkIpForm({ ...base, heloName: "", enabled: false }, "new")).toEqual({});
    expect(checkIpForm({ ...base, heloName: "" }, "edit", true)).toEqual({});
    expect(checkIpForm({ ...base, address: "2001:db8::7", heloName: "" }, "new")).toEqual({});
  });

  it.each([
    ["mail2.example.org", true],
    ["a.b", true],
    ["localhost", false],
    ["mail.example.123", false],
    ["-a.example.org", false],
  ])("HELO %j is valid: %s", (name, ok) => {
    expect(validHeloName(name)).toBe(ok);
  });

  it("recognises addresses", () => {
    expect(looksLikeIp("198.51.100.7")).toBe(true);
    expect(looksLikeIp("2001:db8::7")).toBe(true);
    expect(looksLikeIp("256.1.1.1")).toBe(false);
    expect(looksLikeIp("mail.example.org")).toBe(false);
  });
});

describe("multi-ip: small words", () => {
  it("polls only while something runs", () => {
    expect(applyPollDelay("idle")).toBeNull();
    expect(applyPollDelay("succeeded")).toBeNull();
    expect(applyPollDelay("requested")).toBe(2000);
    expect(applyPollDelay("running", 10)).toBe(30000);
  });

  it("says where an address choice comes from", () => {
    expect(sendsFromLabel("organization")).toBe("set on the organisation");
    expect(sendsFromLabel("default")).toBe("the server default");
    expect(spfSuggestion("198.51.100.7")).toBe("v=spf1 mx ip4:198.51.100.7 ~all");
  });
});
