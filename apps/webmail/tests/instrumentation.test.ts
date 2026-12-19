import { afterEach, describe, expect, it, vi } from "vitest";

/*
 * Start-up: the background workers start, and the "Tracked" list filter is
 * connected to the API's tracked messages. The workers themselves are
 * stand-ins here; their own tests cover what they do.
 */

const started = vi.hoisted(() => [] as string[]);
vi.mock("@/lib/server/outbox/worker", () => ({ startOutboxWorker: () => void started.push("outbox") }));
vi.mock("@/lib/server/outbox/deliver", () => ({ mailDelivery: {} }));
vi.mock("@/lib/server/snooze/worker", () => ({ startSnoozeWorker: () => void started.push("snooze") }));
vi.mock("@/lib/server/followups", () => ({ startFollowUpWorker: () => void started.push("followups") }));

const { register } = await import("@/instrumentation");
const { setTrackedLookup, trackedLookup } = await import("@/lib/server/tracked-lookup");
const { apiTrackedLookup } = await import("@/lib/server/tracking");

const runtime = process.env.NEXT_RUNTIME;

afterEach(() => {
  setTrackedLookup(null);
  started.length = 0;
  if (runtime === undefined) delete process.env.NEXT_RUNTIME;
  else process.env.NEXT_RUNTIME = runtime;
});

describe("instrumentation", () => {
  it("connects the Tracked filter to the API and starts the workers in the Node.js runtime", async () => {
    expect(trackedLookup()).not.toBe(apiTrackedLookup);
    process.env.NEXT_RUNTIME = "nodejs";
    await register();
    expect(trackedLookup()).toBe(apiTrackedLookup);
    expect(started.sort()).toEqual(["followups", "outbox", "snooze"]);
  });

  it("does nothing in the edge runtime", async () => {
    process.env.NEXT_RUNTIME = "edge";
    await register();
    expect(trackedLookup()).not.toBe(apiTrackedLookup);
    expect(started).toEqual([]);
  });
});
