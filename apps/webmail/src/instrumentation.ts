/**
 * Runs once when a webmail server process starts. Starts the checks that
 * send messages held for undo send (or scheduled for later) when they are
 * due, and bring snoozed messages back to the Inbox, so both happen even if
 * the browser has been closed.
 */
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME !== "nodejs" || process.env.NEXT_PHASE === "phase-production-build") return;
  const [{ startOutboxWorker }, { mailDelivery }, { startSnoozeWorker }] = await Promise.all([
    import("./lib/server/outbox/worker"),
    import("./lib/server/outbox/deliver"),
    import("./lib/server/snooze/worker"),
  ]);
  startOutboxWorker(mailDelivery);
  startSnoozeWorker();
}
