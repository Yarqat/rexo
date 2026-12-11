/**
 * Runs once when a webmail server process starts. Starts the check that sends
 * messages held for undo send when they are due, so they go out even if the
 * browser that sent them has been closed.
 */
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME !== "nodejs" || process.env.NEXT_PHASE === "phase-production-build") return;
  const [{ startOutboxWorker }, { mailDelivery }] = await Promise.all([import("./lib/server/outbox/worker"), import("./lib/server/outbox/deliver")]);
  startOutboxWorker(mailDelivery);
}
