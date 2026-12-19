import { describe, expect, it } from "vitest";
import { trackingLine } from "./tracking";

describe("tracking line in the message trace", () => {
  it("says plainly how often a message was opened and its links clicked", () => {
    expect(trackingLine({ opens: 0, uniqueOpens: 0, clicks: 0 })).toBe("Not opened yet · 0 link clicks");
    expect(trackingLine({ opens: 1, uniqueOpens: 1, clicks: 1 })).toBe("Opened 1 time from 1 place · 1 link click");
    expect(trackingLine({ opens: 1200, uniqueOpens: 3, clicks: 2 })).toBe("Opened 1,200 times from 3 places · 2 link clicks");
  });
});
