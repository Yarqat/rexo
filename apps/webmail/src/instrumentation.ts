/**
 * Runs once when a webmail server process starts. Starts the checks that
 * send messages held for undo send (or scheduled for later) when they are
 * due, bring snoozed messages back to the Inbox, and watch sent messages for
 * replies (follow-up reminders), so all of it happens even if the browser
 * has been closed. Each job acts for its own mailbox only. Also connects the
 * "Tracked" list filter to the API's tracked messages.
 */
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME !== "nodejs" || process.env.NEXT_PHASE === "phase-production-build") return;
  const [{ startOutboxWorker }, { mailDelivery }, { startSnoozeWorker }, { startFollowUpWorker }, { setTrackedLookup }, { apiTrackedLookup }] = await Promise.all([
    import("./lib/server/outbox/worker"),
    import("./lib/server/outbox/deliver"),
    import("./lib/server/snooze/worker"),
    import("./lib/server/followups"),
    import("./lib/server/tracked-lookup"),
    import("./lib/server/tracking"),
  ]);
  setTrackedLookup(apiTrackedLookup);
  startOutboxWorker(mailDelivery);
  startSnoozeWorker();
  startFollowUpWorker();
}
