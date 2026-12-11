import { createHash } from "node:crypto";
import Redis from "ioredis";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { deriveKey, open, seal } from "@/lib/server/crypto";
import { closeRedis } from "@/lib/server/redis";
import { createSession, destroySession, loadSession, SESSION_TTL_SECONDS } from "@/lib/server/session";
import { DEFAULT_SETTINGS, loadSettings, saveSettings, validateSettings } from "@/lib/server/settings";
import {
  MAX_ATTEMPTS_PER_ADDRESS,
  MAX_ATTEMPTS_PER_IP,
  MAX_ATTEMPTS_PER_IP_AND_ADDRESS,
  recordSuccess,
  releaseAttempt,
  reserveAttempt,
  THROTTLE_WINDOW_SECONDS,
} from "@/lib/server/throttle";
import { startRedis, TEST_SECRET, type TestRedis } from "./helpers/redis";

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

const keyOf = (id: string) => `rexo:webmail:session:${createHash("sha256").update(id).digest("hex")}`;

describe("sealing", () => {
  const key = () => deriveKey("test");

  it("round-trips", () => {
    const sealed = seal(key(), Buffer.from("correct horse battery staple"), "where");
    expect(open(key(), sealed, "where")?.toString()).toBe("correct horse battery staple");
  });

  it("uses a fresh nonce every time", () => {
    const a = seal(key(), Buffer.from("same"), "where");
    const b = seal(key(), Buffer.from("same"), "where");
    expect(a.equals(b)).toBe(false);
  });

  it("detects any changed byte", () => {
    const sealed = seal(key(), Buffer.from("correct horse battery staple"), "where");
    for (let i = 0; i < sealed.length; i += 1) {
      const copy = Buffer.from(sealed);
      copy[i] = copy[i]! ^ 0x01;
      expect(open(key(), copy, "where"), `byte ${i}`).toBeNull();
    }
  });

  it("refuses truncated data, another key, and data moved to another place", () => {
    const sealed = seal(key(), Buffer.from("secret"), "where");
    expect(open(key(), sealed.subarray(0, sealed.length - 1), "where")).toBeNull();
    expect(open(key(), Buffer.alloc(0), "where")).toBeNull();
    expect(open(deriveKey("other"), sealed, "where")).toBeNull();
    expect(open(key(), sealed, "elsewhere")).toBeNull();
  });

  it("derives different keys for different purposes and salts", () => {
    expect(deriveKey("a").equals(deriveKey("b"))).toBe(false);
    expect(deriveKey("a", Buffer.from("1")).equals(deriveKey("a", Buffer.from("2")))).toBe(false);
    expect(deriveKey("a")).toHaveLength(32);
  });

  it("refuses to work without a proper secret", () => {
    const saved = process.env.REXO_SECRET_KEY;
    process.env.REXO_SECRET_KEY = "too-short";
    expect(() => deriveKey("a")).toThrow(/REXO_SECRET_KEY/);
    process.env.REXO_SECRET_KEY = saved;
  });
});

describe("sessions", () => {
  it("stores credentials that can be read back with the session id", async () => {
    const created = await createSession("hana@example.org", "p@ss word/ünïcode");
    expect(Buffer.from(created.id, "base64url")).toHaveLength(32);
    const loaded = await loadSession(created.id);
    expect(loaded).toMatchObject({ address: "hana@example.org", password: "p@ss word/ünïcode", csrf: created.csrf });
  });

  it("never writes the password, the address or the session id to Redis in the clear", async () => {
    const created = await createSession("hana@example.org", "hunter2-very-secret");
    const keys = await raw.keys("*");
    expect(keys).toEqual([keyOf(created.id)]);
    const stored = await raw.getBuffer(keys[0]!);
    const haystack = `${keys.join(" ")} ${stored!.toString("latin1")} ${stored!.toString("base64")}`;
    for (const secret of ["hunter2-very-secret", "hana@example.org", created.id, created.csrf]) {
      expect(haystack).not.toContain(secret);
    }
  });

  it("expires after 12 hours and slides on use", async () => {
    const created = await createSession("hana@example.org", "pw");
    const key = keyOf(created.id);
    expect(await raw.ttl(key)).toBeGreaterThan(SESSION_TTL_SECONDS - 5);
    await raw.expire(key, 100);
    await loadSession(created.id);
    expect(await raw.ttl(key)).toBeGreaterThan(SESSION_TTL_SECONDS - 5);
  });

  it("rejects a session whose stored data was tampered with, and removes it", async () => {
    const created = await createSession("hana@example.org", "pw");
    const key = keyOf(created.id);
    const stored = (await raw.getBuffer(key))!;
    stored[stored.length - 1] = stored[stored.length - 1]! ^ 0xff;
    await raw.set(key, stored);
    expect(await loadSession(created.id)).toBeNull();
    expect(await raw.exists(key)).toBe(0);
  });

  it("cannot be opened with another session's data", async () => {
    const a = await createSession("hana@example.org", "pw-a");
    const b = await createSession("lukas@example.org", "pw-b");
    // An attacker with write access to Redis copies one session over another.
    await raw.set(keyOf(a.id), (await raw.getBuffer(keyOf(b.id)))!);
    expect(await loadSession(a.id)).toBeNull();
  });

  it("is unreadable under a different server secret", async () => {
    const created = await createSession("hana@example.org", "pw");
    process.env.REXO_SECRET_KEY = "f".repeat(64);
    expect(await loadSession(created.id)).toBeNull();
    process.env.REXO_SECRET_KEY = TEST_SECRET;
  });

  it("is gone after sign-out", async () => {
    const created = await createSession("hana@example.org", "pw");
    await destroySession(created.id);
    expect(await loadSession(created.id)).toBeNull();
    expect(await raw.dbsize()).toBe(0);
  });

  it("ignores ids that are missing, malformed or unknown", async () => {
    for (const id of [undefined, "", "short", "../../etc/passwd", "a".repeat(44), "*", `${"a".repeat(42)}!`]) {
      expect(await loadSession(id)).toBeNull();
    }
    expect(await loadSession("A".repeat(43))).toBeNull();
  });
});

describe("sign-in throttling", () => {
  it("allows a few attempts from one IP at one mailbox, then blocks with a retry time", async () => {
    for (let i = 0; i < MAX_ATTEMPTS_PER_IP_AND_ADDRESS; i += 1) {
      expect((await reserveAttempt("203.0.113.5", "hana@example.org")).blocked).toBe(false);
    }
    const state = await reserveAttempt("203.0.113.5", "hana@example.org");
    expect(state.blocked).toBe(true);
    expect(state.retryAfter).toBeGreaterThan(0);
    expect(state.retryAfter).toBeLessThanOrEqual(THROTTLE_WINDOW_SECONDS);
    // The same person on another IP, and other mailboxes, are unaffected.
    expect((await reserveAttempt("203.0.113.6", "hana@example.org")).blocked).toBe(false);
    expect((await reserveAttempt("203.0.113.5", "lukas@example.org")).blocked).toBe(false);
  });

  it("counts parallel attempts atomically, so a burst cannot slip through", async () => {
    const results = await Promise.all(
      Array.from({ length: 40 }, () => reserveAttempt("203.0.113.9", "hana@example.org")),
    );
    expect(results.filter((r) => !r.blocked)).toHaveLength(MAX_ATTEMPTS_PER_IP_AND_ADDRESS);
  });

  it("caps attempts at one mailbox from many IPs at a higher limit", async () => {
    for (let i = 0; i < MAX_ATTEMPTS_PER_ADDRESS; i += 1) {
      expect((await reserveAttempt(`198.51.100.${i}`, "hana@example.org")).blocked).toBe(false);
    }
    expect((await reserveAttempt("192.0.2.1", "hana@example.org")).blocked).toBe(true);
  });

  it("treats upper and lower case as the same address", async () => {
    for (let i = 0; i < MAX_ATTEMPTS_PER_IP_AND_ADDRESS; i += 1) await reserveAttempt("203.0.113.1", "Hana@Example.org");
    expect((await reserveAttempt("203.0.113.1", "hana@example.org")).blocked).toBe(true);
  });

  it("blocks an IP that tries many different addresses", async () => {
    for (let i = 0; i < MAX_ATTEMPTS_PER_IP; i += 1) await reserveAttempt("203.0.113.7", `user${i}@example.org`);
    expect((await reserveAttempt("203.0.113.7", "fresh@example.org")).blocked).toBe(true);
    expect((await reserveAttempt("203.0.113.8", "fresh@example.org")).blocked).toBe(false);
  });

  it("clears the mailbox counts after a correct password, but not the IP count", async () => {
    for (let i = 0; i < MAX_ATTEMPTS_PER_IP_AND_ADDRESS - 1; i += 1) await reserveAttempt("203.0.113.7", "hana@example.org");
    await recordSuccess("203.0.113.7", "hana@example.org");
    expect((await reserveAttempt("203.0.113.7", "hana@example.org")).blocked).toBe(false);
    for (let i = 0; i < MAX_ATTEMPTS_PER_IP; i += 1) await reserveAttempt("203.0.113.7", `user${i}@example.org`);
    await recordSuccess("203.0.113.7", "hana@example.org");
    expect((await reserveAttempt("203.0.113.7", "hana@example.org")).blocked).toBe(true);
  });

  it("gives an attempt back when the password could not be checked at all", async () => {
    for (let i = 0; i < MAX_ATTEMPTS_PER_IP_AND_ADDRESS; i += 1) {
      await reserveAttempt("203.0.113.3", "hana@example.org");
      await releaseAttempt("203.0.113.3", "hana@example.org");
    }
    expect((await reserveAttempt("203.0.113.3", "hana@example.org")).blocked).toBe(false);
  });

  it("always sets an expiry on its counters", async () => {
    await reserveAttempt("203.0.113.7", "hana@example.org");
    await reserveAttempt("203.0.113.7", "hana@example.org");
    const keys = await raw.keys("rexo:webmail:throttle:*");
    expect(keys.length).toBe(3);
    for (const key of keys) {
      const ttl = await raw.ttl(key);
      expect(ttl).toBeGreaterThan(0);
      expect(ttl).toBeLessThanOrEqual(THROTTLE_WINDOW_SECONDS);
    }
  });
});

describe("settings", () => {
  it("returns defaults for a new mailbox and keeps settings per mailbox", async () => {
    expect(await loadSettings("hana@example.org")).toEqual(DEFAULT_SETTINGS);
    await saveSettings("hana@example.org", { displayName: "Hana Novak", signature: "Hana\nNorthside", theme: "dark", density: "compact" });
    // Settings saved before undo send existed read back with its default.
    expect(await loadSettings("HANA@example.org")).toEqual({ displayName: "Hana Novak", signature: "Hana\nNorthside", theme: "dark", density: "compact", undoSendSeconds: 10 });
    expect(await loadSettings("lukas@example.org")).toEqual(DEFAULT_SETTINGS);
  });

  it("refuses values that could break a header or are not on the list", () => {
    expect(() => validateSettings({ ...DEFAULT_SETTINGS, displayName: "Hana\r\nBcc: evil@example.com" })).toThrow();
    expect(() => validateSettings({ ...DEFAULT_SETTINGS, theme: "neon" })).toThrow();
    expect(() => validateSettings({ ...DEFAULT_SETTINGS, density: "tiny" })).toThrow();
    expect(() => validateSettings({ ...DEFAULT_SETTINGS, signature: "x".repeat(2001) })).toThrow();
    expect(validateSettings({ ...DEFAULT_SETTINGS, displayName: "  Hana  ", extra: "ignored" })).toEqual({ ...DEFAULT_SETTINGS, displayName: "Hana" });
  });
});
