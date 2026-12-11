import { failureMessage, type Delivery } from "./deliver";
import { claimDue, loadJob, markFailed, markSavedToSent, markSent, sweepStale } from "./store";

/**
 * Sends held messages when they are due. Runs inside every webmail process;
 * Redis decides which process sends which message, so running more than one
 * is safe and a message is never sent twice.
 */

async function processOne(id: string, delivery: Delivery): Promise<void> {
  const job = await loadJob(id);
  if (!job) {
    await markFailed(id, "This message could no longer be found, so it was not sent. Write it again.");
    return;
  }
  let built;
  try {
    built = await delivery.send(job);
  } catch (err) {
    await markFailed(id, failureMessage(err));
    return;
  }
  // From here on the message is out. Record that first, then do the tidying up.
  await markSent(id);
  const saved = await delivery.finish(job, built).catch(() => false);
  await markSavedToSent(id, saved);
}

/** Claims and sends everything that is due now. Returns how many messages were handled. */
export async function runDue(delivery: Delivery, now = Date.now()): Promise<number> {
  const ids = await claimDue(now);
  await Promise.all(ids.map((id) => processOne(id, delivery).catch(() => markFailed(id, failureMessage(null)).catch(() => {}))));
  return ids.length;
}

interface WorkerHolder {
  __rexoWebmailOutbox?: { stop: () => void };
}
const holder = globalThis as typeof globalThis & WorkerHolder;

/** Starts the once-a-second check. Calling it again while it runs does nothing. */
export function startOutboxWorker(delivery: Delivery, intervalMs = 1000): () => void {
  if (holder.__rexoWebmailOutbox) return holder.__rexoWebmailOutbox.stop;
  let running = false;
  let lastSweep = 0;
  let lastError = 0;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      await runDue(delivery);
      if (Date.now() - lastSweep > 60_000) {
        lastSweep = Date.now();
        await sweepStale();
      }
    } catch (err) {
      // Redis may be away for a moment; say so at most once a minute instead of every second.
      if (Date.now() - lastError > 60_000) {
        lastError = Date.now();
        console.error("[webmail] undo send check failed:", (err as Error)?.name ?? "Error", (err as Error)?.message?.slice(0, 200) ?? "");
      }
    } finally {
      running = false;
    }
  };
  const timer = setInterval(() => void tick(), intervalMs);
  // A pending check must not keep the process alive at shutdown.
  timer.unref?.();
  const stop = () => {
    clearInterval(timer);
    holder.__rexoWebmailOutbox = undefined;
  };
  holder.__rexoWebmailOutbox = { stop };
  return stop;
}
