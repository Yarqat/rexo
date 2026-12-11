import type { TraceTracking } from "@/lib/api/types";

function count(n: number, one: string, many: string): string {
  return `${n.toLocaleString("en-GB")} ${n === 1 ? one : many}`;
}

/**
 * tracking: one plain line for the message trace, e.g. "Opened 3 times
 * from 2 places · 1 link click". "Places" are distinct networks, which is
 * as close to "people" as the data honestly gets.
 */
export function trackingLine(tracking: TraceTracking): string {
  const opens =
    tracking.opens === 0
      ? "Not opened yet"
      : `Opened ${count(tracking.opens, "time", "times")} from ${count(Math.max(1, tracking.uniqueOpens), "place", "places")}`;
  return `${opens} · ${count(tracking.clicks, "link click", "link clicks")}`;
}
