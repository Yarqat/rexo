import { describe, expect, it } from "vitest";
import { KeyedPool, PoolTimeoutError } from "@/lib/server/pool";

interface Conn {
  id: number;
  key: string;
  alive: boolean;
  closed: boolean;
}

function makePool(overrides: { maxPerKey?: number; idleMs?: number; acquireTimeoutMs?: number; failCreate?: () => boolean } = {}) {
  const created: Conn[] = [];
  const pool = new KeyedPool<Conn>({
    create: async (key) => {
      await new Promise((r) => setTimeout(r, 5));
      if (overrides.failCreate?.()) throw new Error("connect failed");
      const conn = { id: created.length + 1, key, alive: true, closed: false };
      created.push(conn);
      return conn;
    },
    destroy: async (conn) => {
      conn.closed = true;
      conn.alive = false;
    },
    isAlive: (conn) => conn.alive,
    maxPerKey: overrides.maxPerKey ?? 2,
    idleMs: overrides.idleMs ?? 10_000,
    acquireTimeoutMs: overrides.acquireTimeoutMs,
  });
  return { pool, created };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("KeyedPool", () => {
  it("reuses an idle connection instead of opening another", async () => {
    const { pool, created } = makePool();
    const first = await pool.use("s1", async (c) => c.id);
    const second = await pool.use("s1", async (c) => c.id);
    expect(first).toBe(second);
    expect(created).toHaveLength(1);
    await pool.drainAll();
  });

  it("never runs two requests on one connection at the same time", async () => {
    const { pool } = makePool({ maxPerKey: 3 });
    const inUse = new Set<number>();
    let overlaps = 0;
    await Promise.all(
      Array.from({ length: 20 }, () =>
        pool.use("s1", async (c) => {
          if (inUse.has(c.id)) overlaps += 1;
          inUse.add(c.id);
          await sleep(3);
          inUse.delete(c.id);
        }),
      ),
    );
    expect(overlaps).toBe(0);
    await pool.drainAll();
  });

  it("opens at most the configured number of connections per session and queues the rest", async () => {
    const { pool, created } = makePool({ maxPerKey: 2 });
    let running = 0;
    let peak = 0;
    const results = await Promise.all(
      Array.from({ length: 10 }, (_v, i) =>
        pool.use("s1", async () => {
          running += 1;
          peak = Math.max(peak, running);
          await sleep(5);
          running -= 1;
          return i;
        }),
      ),
    );
    expect(results).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(peak).toBe(2);
    expect(created).toHaveLength(2);
    await pool.drainAll();
  });

  it("keeps sessions apart", async () => {
    const { pool } = makePool();
    const a = await pool.use("s1", async (c) => c);
    const b = await pool.use("s2", async (c) => c);
    expect(a.key).toBe("s1");
    expect(b.key).toBe("s2");
    expect(a.id).not.toBe(b.id);
    await pool.drainAll();
  });

  it("closes a connection that has been idle for long enough", async () => {
    const { pool, created } = makePool({ idleMs: 20 });
    await pool.use("s1", async () => {});
    expect(pool.size("s1")).toBe(1);
    await sleep(60);
    expect(created[0]!.closed).toBe(true);
    expect(pool.size("s1")).toBe(0);
  });

  it("does not close a connection that is used again before the idle time is up", async () => {
    const { pool, created } = makePool({ idleMs: 40 });
    await pool.use("s1", async () => {});
    await sleep(25);
    await pool.use("s1", async () => {});
    await sleep(25);
    expect(created[0]!.closed).toBe(false);
    await pool.drainAll();
  });

  it("replaces a connection that died while idle", async () => {
    const { pool, created } = makePool();
    await pool.use("s1", async () => {});
    created[0]!.alive = false;
    const id = await pool.use("s1", async (c) => c.id);
    expect(id).toBe(2);
    expect(created[0]!.closed).toBe(true);
    await pool.drainAll();
  });

  it("discards a connection that broke during a request and passes the error on", async () => {
    const { pool, created } = makePool();
    await expect(
      pool.use("s1", async (c) => {
        c.alive = false;
        throw new Error("socket closed");
      }),
    ).rejects.toThrow("socket closed");
    expect(created[0]!.closed).toBe(true);
    expect(pool.size("s1")).toBe(0);
  });

  it("keeps a healthy connection when a request merely fails", async () => {
    const { pool, created } = makePool();
    await expect(
      pool.use("s1", async () => {
        throw new Error("no such folder");
      }),
    ).rejects.toThrow("no such folder");
    expect(created[0]!.closed).toBe(false);
    expect(pool.size("s1")).toBe(1);
    await pool.drainAll();
  });

  it("closes everything for a session at sign-out, including connections in use", async () => {
    const { pool, created } = makePool({ maxPerKey: 2 });
    await pool.use("s1", async () => {});
    let release!: () => void;
    const busy = pool.use("s1", () => new Promise<void>((r) => (release = r)));
    const other = pool.use("s1", () => new Promise<void>((r) => setTimeout(r, 1)));
    await other;
    await sleep(10);
    await pool.drain("s1");
    expect(pool.size("s1")).toBe(0);
    release();
    await busy;
    await sleep(5);
    expect(created.every((c) => c.closed)).toBe(true);
  });

  it("gives up waiting after the acquire timeout", async () => {
    const { pool } = makePool({ maxPerKey: 1, acquireTimeoutMs: 20 });
    let release!: () => void;
    const busy = pool.use("s1", () => new Promise<void>((r) => (release = r)));
    await sleep(10);
    await expect(pool.use("s1", async () => {})).rejects.toBeInstanceOf(PoolTimeoutError);
    release();
    await busy;
    await pool.drainAll();
  });

  it("reports a failed connection attempt and recovers afterwards", async () => {
    let fail = true;
    const { pool } = makePool({ failCreate: () => fail });
    await expect(pool.use("s1", async () => {})).rejects.toThrow("connect failed");
    expect(pool.size("s1")).toBe(0);
    fail = false;
    await expect(pool.use("s1", async () => "ok")).resolves.toBe("ok");
    await pool.drainAll();
  });
  it("never hands one key's connection to another key, even under load and while one key is drained", async () => {
    const { pool, created } = makePool({ maxPerKey: 2 });
    const keys = ["a", "b", "c"];
    const wrong: string[] = [];
    const results = await Promise.allSettled(
      Array.from({ length: 60 }, (_, i) => {
        const key = keys[i % keys.length]!;
        return pool.use(key, async (c) => {
          if (c.key !== key) wrong.push(`${key} got ${c.key}`);
          await sleep(1 + (i % 3));
        });
      }).concat([sleep(5).then(() => pool.drain("b"))]),
    );
    // Requests still queued for the drained key are refused, never served by another key.
    for (const r of results) if (r.status === "rejected") expect(String(r.reason)).toContain("session was closed");
    expect(wrong).toEqual([]);
    expect(new Set(created.map((c) => c.key))).toEqual(new Set(keys));
    for (const key of keys) expect(created.filter((c) => c.key === key && !c.closed).length).toBeLessThanOrEqual(2);
    await pool.drainAll();
  });
});
