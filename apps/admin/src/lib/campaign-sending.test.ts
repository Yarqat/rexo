import { describe, expect, it } from "vitest";
import type { CheckItem } from "./api/campaign-sending-types";
import { countLevels, groupChecks, localInputFrom, localWindow, sendingProblems, speedModeOf, splitDomains, timeZones, zonedToUtc } from "./campaign-sending";

describe("campaign sending helpers", () => {
  it("places wall-clock times in a zone like the API, across clock changes", () => {
    expect(zonedToUtc("2027-03-27T09:00", "Europe/Berlin")?.toISOString()).toBe("2027-03-27T08:00:00.000Z");
    expect(zonedToUtc("2027-03-28T09:00", "Europe/Berlin")?.toISOString()).toBe("2027-03-28T07:00:00.000Z");
    expect(zonedToUtc("2027-03-14T09:00", "America/New_York")?.toISOString()).toBe("2027-03-14T13:00:00.000Z");
    expect(zonedToUtc("not a time", "UTC")).toBeNull();
    expect(zonedToUtc("2027-03-14T09:00", "Nowhere/Land")).toBeNull();
    expect(localInputFrom(new Date("2027-03-28T07:00:00Z"), "Europe/Berlin")).toBe("2027-03-28T09:00");
  });

  it("spans 26 hours when delivering in each person's zone", () => {
    const w = localWindow("2027-03-14T09:00");
    expect(w?.first.toISOString()).toBe("2027-03-13T19:00:00.000Z");
    expect(w?.last.toISOString()).toBe("2027-03-14T21:00:00.000Z");
  });

  it("lists time zones with UTC first", () => {
    const zones = timeZones();
    expect(zones[0]).toBe("UTC");
    expect(zones).toContain("Europe/Berlin");
    expect(zones.filter((z) => z === "UTC")).toHaveLength(1);
  });

  it("reads speed settings and domain lists", () => {
    expect(speedModeOf({})).toBe("fastest");
    expect(speedModeOf({ maxPerHour: 100 })).toBe("per_hour");
    expect(speedModeOf({ spreadHours: 6 })).toBe("spread");
    expect(splitDomains("shop.example.com, example.org\nblog.example.net ")).toEqual(["shop.example.com", "example.org", "blog.example.net"]);
  });

  it("finds settings that cannot work before saving", () => {
    expect(sendingProblems({ maxPerHour: 0 })).toHaveProperty("maxPerHour");
    expect(sendingProblems({ spreadHours: 200 })).toHaveProperty("spreadHours");
    expect(sendingProblems({ localDelivery: true, sendAtLocal: "" })).toHaveProperty("sendAtLocal");
    expect(sendingProblems({ localDelivery: true, sendAtLocal: "2027-03-14T09:00", abTest: {} })).toHaveProperty("localDelivery");
    expect(sendingProblems({ resend: { enabled: true }, trackOpens: false })).toHaveProperty("resend");
    expect(sendingProblems({ resend: { enabled: true }, trackOpens: true, maxPerHour: 10, frequencyCapHours: 24 })).toEqual({});
  });

  it("groups pre-send checks by section, most serious first", () => {
    const items: CheckItem[] = [
      { id: "a", level: "pass", section: "message", title: "", detail: "" },
      { id: "b", level: "block", section: "sender", title: "", detail: "" },
      { id: "c", level: "warn", section: "message", title: "", detail: "" },
      { id: "d", level: "unknown", section: "message", title: "", detail: "" },
    ];
    expect(groupChecks(items).map((g) => [g.section, g.items.map((i) => i.id)])).toEqual([
      ["message", ["c", "d", "a"]],
      ["sender", ["b"]],
    ]);
    expect(countLevels(items)).toEqual({ block: 1, warn: 1, unknown: 1, info: 0, pass: 1 });
  });
});
