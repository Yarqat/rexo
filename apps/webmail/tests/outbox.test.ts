import Redis from "ioredis";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { BuiltMessage } from "@/lib/server/compose";
import { HttpError } from "@/lib/server/errors";
import type { Delivery } from "@/lib/server/outbox/deliver";
import {
  cancelSend,
  claimDue,
  dismiss,
  forgetJob,
  keepAsFailed,
  listOutbox,
  loadJob,
  reopenFailed,
  scheduleSend,
  sendNow,
  sweepStale,
  UNCONFIRMED_MESSAGE,
  type OutboxJob,
} from "@/lib/server/outbox/store";
import { runDue, startOutboxWorker } from "@/lib/server/outbox/worker";
import { closeRedis } from "@/lib/server/redis";
import type { ComposePayload } from "@/lib/shared/types";
import { startRedis, TEST_SECRET, type TestRedis } from "./helpers/redis";

const hana = { address: "hana@example.org", password: "correct-password" };
const T0 = Date.UTC(2026, 11, 11, 9, 0, 0);

function payload(overrides: Partial<ComposePayload> = {}): ComposePayload {
  return { to: "Lukas <lukas@example.com>", cc: "", bcc: "", subject: "Thursday", format: "text", html: "", text: "Half ten works.", uploads: [], ...overrides };
}

/** Records every message handed to the "mail server", optionally failing or stalling. */
function fakeDelivery(options: { fail?: Error; delayMs?: number } = {}) {
  const sent: OutboxJob[] = [];
  const finished: string[] = [];
  const delivery: Delivery = {
    async send(job) {
      if (options.delayMs) await new Promise((r) => setTimeout(r, options.delayMs));
      if (options.fail) throw options.fail;
      sent.push(job);
      return { messageId: `<${job.id}@example.org>` } as BuiltMessage;
    },
    async finish(job) {
      finished.push(job.id);
      return true;
    },
  };
  return { delivery, sent, finished };
}

let server: TestRedis;
let raw: Redis;

beforeAll(async () => {
  server = await startRedis();
  process.env.REDIS_URL = server.url;
  process.env.REXO_SECRET_KEY = TEST_SECRET;
  raw = new Redis(server.url);
});

afterAll(async () => {
  await closeRedis();
  await raw.quit();
  await server.stop();
});

beforeEach(async () => {
  await raw.flushall();
});

describe("holding a message", () => {
  it("holds it for the delay and lists it for its mailbox only", async () => {
    const item = await scheduleSend(hana, payload(), 10, T0);
    expect(item).toMatchObject({ state: "scheduled", sendAt: T0 + 10_000, subject: "Thursday", to: "Lukas <lukas@example.com>" });
    expect(await listOutbox("HANA@example.org", T0)).toEqual([item]);
    expect(await listOutbox("lukas@example.com", T0)).toEqual([]);
    // Survives a reload: everything needed to send is on the server.
    const job = await loadJob(item.id);
    expect(job).toMatchObject({ address: "hana@example.org", password: "correct-password", sendAt: T0 + 10_000, payload: payload() });
  });

  it("keeps the password and message sealed in Redis", async () => {
    await scheduleSend(hana, payload({ text: "The safe code is 4471" }), 10, T0);
    const keys = await raw.keys("*");
    const values = await Promise.all(keys.map(async (k) => ((await raw.type(k)) === "string" ? ((await raw.getBuffer(k)) ?? Buffer.alloc(0)).toString("latin1") : "")));
    expect(values.join("\n")).not.toContain("correct-password");
    expect(values.join("\n")).not.toContain("4471");
  });

  it("is not claimed before it is due, and is claimed once when it is", async () => {
    const item = await scheduleSend(hana, payload(), 10, T0);
    expect(await claimDue(T0 + 9_999)).toEqual([]);
    expect(await claimDue(T0 + 10_000)).toEqual([item.id]);
    expect(await claimDue(T0 + 20_000)).toEqual([]);
    expect((await listOutbox("hana@example.org", T0 + 10_000))[0]!.state).toBe("sending");
  });

  it("lets only one of many workers claim each message", async () => {
    const ids = await Promise.all(Array.from({ length: 5 }, (_v, i) => scheduleSend(hana, payload({ subject: `m${i}` }), 5, T0).then((x) => x.id)));
    const claims = await Promise.all(Array.from({ length: 8 }, () => claimDue(T0 + 5_000)));
    expect(claims.flat().sort()).toEqual([...ids].sort());
  });
});

describe("undo send", () => {
  it("cancels a held message and hands back exactly what it contained", async () => {
    const item = await scheduleSend(hana, payload({ draft: { folder: "Drafts", uid: 12 } }), 10, T0);
    const result = await cancelSend("hana@example.org", item.id, T0 + 3_000);
    expect(result.cancelled).toBe(true);
    if (!result.cancelled) return;
    expect(result.job.payload).toEqual(payload({ draft: { folder: "Drafts", uid: 12 } }));
    // It can never be sent now.
    expect(await claimDue(T0 + 60_000)).toEqual([]);
    await forgetJob("hana@example.org", item.id);
    expect(await loadJob(item.id)).toBeNull();
    expect(await listOutbox("hana@example.org", T0 + 3_000)).toEqual([]);
  });

  it("is too late once a worker has claimed the message", async () => {
    const item = await scheduleSend(hana, payload(), 5, T0);
    await claimDue(T0 + 5_000);
    expect(await cancelSend("hana@example.org", item.id, T0 + 5_001)).toEqual({ cancelled: false, state: "sending" });
  });

  it("decides a race between undo and sending one way only", async () => {
    for (let round = 0; round < 20; round += 1) {
      await raw.flushall();
      const item = await scheduleSend(hana, payload(), 5, T0);
      const [cancel, claimed] = await Promise.all([cancelSend("hana@example.org", item.id, T0 + 5_000), claimDue(T0 + 5_000)]);
      // Exactly one wins: either it was cancelled, or it was claimed for sending.
      expect(Number(cancel.cancelled) + claimed.length).toBe(1);
    }
  });

  it("cannot be used on another mailbox's message", async () => {
    const item = await scheduleSend(hana, payload(), 10, T0);
    expect(await cancelSend("lukas@example.com", item.id, T0)).toEqual({ cancelled: false, state: "missing" });
    expect(await sendNow("lukas@example.com", item.id, T0)).toBe(false);
    expect(await cancelSend("hana@example.org", "not-an-id", T0)).toEqual({ cancelled: false, state: "missing" });
    expect(await claimDue(T0 + 10_000)).toEqual([item.id]);
  });

  it("can skip the rest of the wait, but not bring back a message that already left", async () => {
    const item = await scheduleSend(hana, payload(), 30, T0);
    expect(await sendNow("hana@example.org", item.id, T0 + 2_000)).toBe(true);
    expect(await claimDue(T0 + 2_000)).toEqual([item.id]);
    expect(await sendNow("hana@example.org", item.id, T0 + 3_000)).toBe(false);
  });
});

describe("sending held messages", () => {
  it("sends each due message exactly once, even with several workers at the same moment", async () => {
    const { delivery, sent, finished } = fakeDelivery({ delayMs: 20 });
    const a = await scheduleSend(hana, payload({ subject: "a" }), 5, T0);
    const b = await scheduleSend(hana, payload({ subject: "b" }), 10, T0);

    const counts = await Promise.all([runDue(delivery, T0 + 5_000), runDue(delivery, T0 + 5_000), runDue(delivery, T0 + 5_000)]);
    expect(counts.reduce((x, y) => x + y, 0)).toBe(1);
    expect(sent.map((j) => j.id)).toEqual([a.id]);
    await Promise.all([runDue(delivery, T0 + 10_000), runDue(delivery, T0 + 10_000)]);
    await runDue(delivery, T0 + 60_000);
    expect(sent.map((j) => j.id)).toEqual([a.id, b.id]);
    expect(finished).toEqual([a.id, b.id]);

    const list = await listOutbox("hana@example.org", Date.now());
    expect(list.map((i) => [i.subject, i.state, i.savedToSent])).toEqual([
      ["a", "sent", true],
      ["b", "sent", true],
    ]);
    // Once sent, the sealed copy with the password is gone.
    expect(await loadJob(a.id)).toBeNull();
  });

  it("does not send a cancelled message", async () => {
    const { delivery, sent } = fakeDelivery();
    const item = await scheduleSend(hana, payload(), 5, T0);
    await cancelSend("hana@example.org", item.id, T0 + 1_000);
    await runDue(delivery, T0 + 5_000);
    expect(sent).toEqual([]);
  });

  it("reports a refused message, never retries it, and lets it be reopened", async () => {
    const { delivery, sent } = fakeDelivery({ fail: new HttpError(400, "send_refused", "The mail server refused the message (nobody@example.com).") });
    const item = await scheduleSend(hana, payload(), 5, T0);
    await runDue(delivery, T0 + 5_000);
    await runDue(delivery, T0 + 6_000);
    expect(sent).toEqual([]);
    const [failed] = await listOutbox("hana@example.org", T0 + 6_000);
    expect(failed).toMatchObject({ state: "failed", message: "The mail server refused the message (nobody@example.com)." });

    expect(await cancelSend("hana@example.org", item.id)).toEqual({ cancelled: false, state: "failed" });
    const job = await reopenFailed("hana@example.org", item.id);
    expect(job?.payload).toEqual(payload());
    // Reopening twice does not hand it out twice.
    expect(await reopenFailed("hana@example.org", item.id)).toBeNull();
  });

  it("does not show an unexpected error's details to the person", async () => {
    const { delivery } = fakeDelivery({ fail: new Error("ECONNRESET at socket 10.0.0.3") });
    await scheduleSend(hana, payload(), 5, T0);
    await runDue(delivery, T0 + 5_000);
    const [failed] = await listOutbox("hana@example.org", T0 + 5_000);
    expect(failed!.message).not.toContain("10.0.0.3");
  });

  it("marks a message whose worker stopped mid-send as unconfirmed instead of sending it again", async () => {
    const item = await scheduleSend(hana, payload(), 5, T0);
    await claimDue(T0 + 5_000);
    // The process died here. Later, another process sweeps:
    expect(await sweepStale(T0 + 6_000, 5 * 60_000)).toEqual([]);
    expect(await sweepStale(T0 + 5_000 + 5 * 60_000, 5 * 60_000)).toEqual([item.id]);
    const { delivery, sent } = fakeDelivery();
    await runDue(delivery, T0 + 10 * 60_000);
    expect(sent).toEqual([]);
    expect((await listOutbox("hana@example.org", T0))[0]).toMatchObject({ state: "failed", message: UNCONFIRMED_MESSAGE });
  });

  it("keeps a cancelled message listed as failed when it could not be put back", async () => {
    const item = await scheduleSend(hana, payload(), 10, T0);
    await cancelSend("hana@example.org", item.id, T0);
    await keepAsFailed("hana@example.org", item.id, "Could not be saved to Drafts.");
    expect((await listOutbox("hana@example.org", T0))[0]).toMatchObject({ id: item.id, state: "failed" });
    expect((await reopenFailed("hana@example.org", item.id))?.payload).toEqual(payload());
  });

  it("forgets a finished message once its result was seen, and a sent one after a while", async () => {
    const { delivery } = fakeDelivery();
    const item = await scheduleSend(hana, payload(), 5, T0);
    await runDue(delivery, T0 + 5_000);
    expect(await listOutbox("hana@example.org", Date.now())).toHaveLength(1);
    expect(await listOutbox("hana@example.org", Date.now() + 3 * 60_000)).toHaveLength(0);

    const other = await scheduleSend(hana, payload(), 5, T0);
    await runDue(delivery, T0 + 5_000);
    await dismiss("lukas@example.com", other.id);
    expect((await listOutbox("hana@example.org", Date.now())).map((i) => i.id)).toEqual([other.id]);
    await dismiss("hana@example.org", other.id);
    expect(await listOutbox("hana@example.org", Date.now())).toEqual([]);
    expect(item.id).not.toBe(other.id);
  });
});

describe("the background check", () => {
  let stop: (() => void) | null = null;
  afterEach(() => {
    stop?.();
    stop = null;
  });

  it("sends a held message on its own once it is due, after the browser has gone", async () => {
    const { delivery, sent } = fakeDelivery();
    const item = await scheduleSend(hana, payload(), 0, Date.now() - 1);
    stop = startOutboxWorker(delivery, 25);
    // Starting it twice (a second import during development) does not start a second loop.
    expect(startOutboxWorker(delivery, 25)).toBe(stop);
    for (let i = 0; i < 80 && sent.length === 0; i += 1) await new Promise((r) => setTimeout(r, 25));
    await new Promise((r) => setTimeout(r, 100));
    expect(sent.map((j) => j.id)).toEqual([item.id]);
  });
});
