import { describe, expect, it } from "vitest";
import type { CampaignRow } from "@/lib/api/analytics-types";
import {
  ACTIVITY_FILTERS,
  SEGMENT_FROM_FILTER,
  STATE_INFO,
  defaultGranularity,
  labelEvery,
  niceScale,
  percent,
  pointLabel,
  segmentNameFor,
  sortCampaigns,
  withShares,
} from "./campaign-analytics";
import { conditionProblem, defaultCondition, describeCondition, describeRule, isEngagement, valueKind, withOp } from "./campaign-segments";

describe("report figures", () => {
  it("writes rates people can read", () => {
    expect(percent(1, 3)).toBe("33%");
    expect(percent(1, 400)).toBe("0.3%");
    expect(percent(0, 10)).toBe("0%");
    expect(percent(3, 0)).toBe("–");
  });

  it("picks round chart scales", () => {
    expect(niceScale(0)).toEqual({ top: 4, ticks: [0, 1, 2, 3, 4] });
    expect(niceScale(7)).toEqual({ top: 8, ticks: [0, 2, 4, 6, 8] });
    expect(niceScale(100).top).toBe(100);
    expect(niceScale(9).top).toBeGreaterThanOrEqual(9);
    for (const max of [1, 3, 13, 57, 260, 1234, 98765]) {
      const { top, ticks } = niceScale(max);
      expect(top, String(max)).toBeGreaterThanOrEqual(max);
      expect(ticks[0]).toBe(0);
      expect(ticks[ticks.length - 1]).toBe(top);
      expect(ticks.every((t) => Number.isInteger(t))).toBe(true);
    }
    expect(labelEvery(48)).toBe(6);
    expect(labelEvery(5)).toBe(1);
  });

  it("starts hour by hour for a new campaign and day by day later", () => {
    const now = new Date("2026-12-18T12:00:00Z");
    expect(defaultGranularity("2026-12-18T02:00:00Z", now)).toBe("hourly");
    expect(defaultGranularity("2026-12-15T02:00:00Z", now)).toBe("daily");
    expect(defaultGranularity(null, now)).toBe("hourly");
    expect(pointLabel("2026-12-18", "daily")).toMatch(/18/);
    expect(pointLabel("nonsense", "daily")).toBe("");
  });

  it("shares mail apps out of the people seen", () => {
    expect(
      withShares(
        [
          { key: "gmail", people: 1, opens: 1, clicks: 0 },
          { key: "apple_mail", people: 3, opens: 4, clicks: 1 },
        ],
        { apple_mail: "Apple Mail" },
      ),
    ).toEqual([
      { key: "apple_mail", label: "Apple Mail", people: 3, share: 75 },
      { key: "gmail", label: "gmail", people: 1, share: 25 },
    ]);
  });

  it("names every recipient state without red", () => {
    for (const info of Object.values(STATE_INFO)) expect(info.tone).not.toBe("danger");
    expect(STATE_INFO.complained.label).toBe("Spam report");
  });

  it("offers a segment for the filters that make sense", () => {
    const filters = ACTIVITY_FILTERS.map((f) => f.value);
    expect(filters).toContain("not_opened");
    expect(SEGMENT_FROM_FILTER.not_opened).toBe("not_opened");
    expect(SEGMENT_FROM_FILTER.unsubscribed).toBeUndefined();
    expect(segmentNameFor("December news", "not_opened")).toBe("December news: didn't open");
    expect(segmentNameFor("x".repeat(120), "opened")).toHaveLength(100);
  });
});

describe("comparing campaigns", () => {
  const row = (name: string, extra: Partial<CampaignRow>): CampaignRow => ({
    id: name,
    name,
    status: "sent",
    startedAt: "2026-12-01T00:00:00Z",
    trackOpens: true,
    trackClicks: true,
    sent: 100,
    delivered: 90,
    opened: 0,
    clicked: 0,
    unsubscribed: 0,
    bounced: 0,
    complained: 0,
    ...extra,
  });
  const rows = [
    row("A", { opened: 40, startedAt: "2026-12-03T00:00:00Z" }),
    row("B", { opened: 10, startedAt: "2026-12-05T00:00:00Z" }),
    row("C", { trackOpens: false, startedAt: "2026-12-04T00:00:00Z" }),
  ];
  it("sorts by rate with untracked campaigns last either way", () => {
    expect(sortCampaigns(rows, "openRate", "desc").map((r) => r.name)).toEqual(["A", "B", "C"]);
    expect(sortCampaigns(rows, "openRate", "asc").map((r) => r.name)).toEqual(["B", "A", "C"]);
    expect(sortCampaigns(rows, "startedAt", "desc").map((r) => r.name)).toEqual(["B", "C", "A"]);
    expect(sortCampaigns(rows, "name", "asc").map((r) => r.name)).toEqual(["A", "B", "C"]);
  });
});

describe("segments: activity in a campaign", () => {
  const id = "6f1c2b0e-8a3d-4b7e-9c1f-2d3e4f5a6b7c";
  it("asks for a campaign and describes it by name", () => {
    const c = defaultCondition("campaign");
    expect(c).toEqual({ field: "campaign", op: "not_opened", value: "" });
    expect(valueKind(c)).toBe("campaign");
    expect(isEngagement("campaign")).toBe(true);
    expect(conditionProblem(c)).toBe("Choose the campaign.");
    expect(conditionProblem({ ...c, value: id })).toBeNull();
    expect(withOp({ ...c, value: id }, "clicked")).toEqual({ field: "campaign", op: "clicked", value: id });
    expect(describeCondition({ ...c, value: id }, { [id]: "December news" })).toBe('People who didn\'t open "December news"');
    expect(describeCondition({ ...c, value: id })).toBe("People who didn't open a campaign");
    expect(describeRule("all", [{ field: "domain", op: "is", value: "gmail.com" }, { ...c, value: id }], { [id]: "Dec" })).toBe(
      'Email domain is gmail.com, and people who didn\'t open "Dec"',
    );
  });
});
