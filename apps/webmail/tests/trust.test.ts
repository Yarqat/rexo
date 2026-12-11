import type { ImapFlow } from "imapflow";
import Redis from "ioredis";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { MessageDetail, Settings } from "@/lib/shared/types";
import { countRemoteImages, isTrackerUrl } from "@/lib/server/remote-images";
import { authservId, isTrustedSender, looksLike, readAuthResults, senderWarning } from "@/lib/server/trust";
import { FakeImap, msg } from "./helpers/fake-imap";
import { startRedis, TEST_SECRET, type TestRedis } from "./helpers/redis";
import { makeRequest, send } from "./helpers/routes";

const state = vi.hoisted(() => ({ cookie: "", fake: null as unknown as { runner: <R>(fn: (c: ImapFlow) => Promise<R>) => Promise<R> } }));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: (name: string) => (name === "rexo_mail_session" && state.cookie ? { name, value: state.cookie } : undefined), set: () => {} }),
}));
vi.mock("@/lib/server/imap", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/server/imap")>();
  return { ...real, withImap: <R>(_s: unknown, fn: (c: ImapFlow) => Promise<R>) => state.fake.runner(fn) };
});

const HOST = "mail.example.org";

describe("Authentication-Results", () => {
  const ours = `${HOST}; dkim=pass header.d=bank.example header.s=s1; spf=pass smtp.mailfrom=alerts@bank.example; dmarc=pass header.from=bank.example`;

  it("reads this server's verdict", () => {
    expect(readAuthResults([ours], HOST)).toEqual({ dkim: "pass", spf: "pass", dmarc: "pass", domain: "bank.example" });
    expect(readAuthResults([`${HOST.toUpperCase()} 1; (comment; with semicolons) dkim=fail (bad sig) header.d=x.example; spf=softfail smtp.mailfrom=x.example; dmarc=fail header.from=x.example`], HOST)).toEqual({
      dkim: "fail",
      spf: "softfail",
      dmarc: "fail",
      domain: "x.example",
    });
    expect(readAuthResults([`${HOST}; none`], HOST)).toEqual({ dkim: "none", spf: "none", dmarc: "none" });
    expect(authservId(`(note) ${HOST} 1; spf=pass`)).toBe(HOST);
  });

  it("ignores headers anyone else added, including a forged one below ours", () => {
    const forgedPass = `evil.example; dkim=pass header.d=bank.example; spf=pass; dmarc=pass header.from=bank.example`;
    const realFail = `${HOST}; dkim=fail header.d=bank-secure.example; spf=fail smtp.mailfrom=bank-secure.example; dmarc=fail header.from=bank.example`;
    // The sender's own header claiming our name sits below the one we added on delivery.
    const spoofOurs = `${HOST}; dkim=pass header.d=bank.example; spf=pass; dmarc=pass header.from=bank.example`;
    expect(readAuthResults([forgedPass], HOST)).toBeNull();
    expect(readAuthResults([forgedPass, realFail, spoofOurs], HOST)).toMatchObject({ dkim: "fail", spf: "fail", dmarc: "fail" });
    expect(readAuthResults([`${HOST}.evil.example; dmarc=pass`], HOST)).toBeNull();
    expect(readAuthResults([`x${HOST}; dmarc=pass`], HOST)).toBeNull();
    // Without a configured name nothing is trusted.
    expect(readAuthResults([ours], "")).toBeNull();
  });
});

describe("sender warnings", () => {
  const ok = { dkim: "pass", spf: "pass", dmarc: "pass" } as const;
  it("warns about failed checks first, then look-alike domains, then names, then first-timers", () => {
    expect(senderWarning({ name: "Bank", address: "a@bank.example" }, { auth: { ...ok, dmarc: "fail" }, knownDomains: [], firstTime: true })).toBe("auth-failed");
    expect(senderWarning({ name: "", address: "ceo@examp1e.org" }, { auth: ok, knownDomains: ["example.org"], firstTime: true })).toBe("lookalike-domain");
    expect(senderWarning({ name: "", address: "ceo@exanple.org" }, { auth: ok, knownDomains: ["example.org"], firstTime: false })).toBe("lookalike-domain");
    expect(senderWarning({ name: "boss@example.org", address: "x@freemail.example" }, { auth: ok, knownDomains: ["example.org"], firstTime: false })).toBe("name-looks-like-other-address");
    expect(senderWarning({ name: "x@freemail.example", address: "X@freemail.example" }, { auth: ok, knownDomains: [], firstTime: false })).toBeNull();
    expect(senderWarning({ name: "New", address: "new@other.example" }, { auth: null, knownDomains: ["example.org"], firstTime: true })).toBe("first-time-sender");
    expect(senderWarning({ name: "", address: "a@example.org" }, { auth: ok, knownDomains: ["example.org"], firstTime: false })).toBeNull();
  });

  it("does not take subdomains or unrelated short names for look-alikes", () => {
    expect(looksLike("mail.example.org", ["example.org"])).toBe(false);
    expect(looksLike("ab.io", ["ac.io"])).toBe(false);
    expect(looksLike("rnicrosoft.example", ["microsoft.example"])).toBe(true);
  });

  it("matches trusted senders by address or @domain", () => {
    expect(isTrustedSender("News@Shop.example", ["news@shop.example"])).toBe(true);
    expect(isTrustedSender("a@shop.example", ["@shop.example"])).toBe(true);
    expect(isTrustedSender("a@evilshop.example", ["@shop.example"])).toBe(false);
    expect(isTrustedSender("a@shop.example", undefined)).toBe(false);
  });
});

describe("remote images and trackers", () => {
  it("counts remote pictures and recognises trackers", () => {
    const html = `
      <img src="https://cdn.shop.example/hero.jpg" width="600">
      <img src="https://t.shop.example/open/abc123.gif" width="600">
      <img src="https://img.example/x.png" width="1" height="1">
      <img src="//img.example/y.png" style="display: none">
      <img src="https://img.example/z.png" style="width:1px;height:1px">
      <img src="cid:logo@x"><img src="data:image/png;base64,AAAA">`;
    expect(countRemoteImages(html)).toEqual({ count: 5, trackers: 4 });
    expect(countRemoteImages(null)).toEqual({ count: 0, trackers: 0 });
    expect(isTrackerUrl("https://x.example/wf/open?upn=1")).toBe(true);
    expect(isTrackerUrl("https://x.example/images/logo.png")).toBe(false);
  });
});

describe("the message view and the trusted-sender list", () => {
  let redis: TestRedis;
  let raw: Redis;
  let csrf = "";
  const html = '<p>Hi</p><img src="https://cdn.shop.example/a.png"><img src="https://t.shop.example/pixel/1.gif">';

  beforeAll(async () => {
    redis = await startRedis();
    process.env.REDIS_URL = redis.url;
    process.env.REXO_SECRET_KEY = TEST_SECRET;
    process.env.REXO_HOSTNAME = HOST;
    raw = new Redis(redis.url);
  });

  afterAll(async () => {
    delete process.env.REXO_HOSTNAME;
    const { closeRedis } = await import("@/lib/server/redis");
    await closeRedis();
    await raw.quit();
    await redis.stop();
  });

  beforeEach(async () => {
    await raw.flushall();
    state.fake = new FakeImap([
      {
        path: "INBOX",
        messages: [
          msg(1, "2026-12-01T10:00:00Z", {
            from: [{ name: "Shop", address: "news@shop.example" }],
            text: html,
            structure: { type: "text/html", encoding: "7bit", size: html.length, parameters: { charset: "utf-8" } },
            headers: {
              "Authentication-Results": [
                `${HOST}; dkim=pass header.d=shop.example; spf=pass smtp.mailfrom=shop.example; dmarc=pass header.from=shop.example`,
                "evil.example; dkim=fail; spf=fail; dmarc=fail",
              ],
            },
          }),
          msg(2, "2026-12-01T10:00:00Z", {
            from: [{ name: "IT support", address: "it@examp1e.org" }],
            headers: { "Authentication-Results": [`attacker.example; dmarc=pass header.from=example.org`, `${HOST}; dmarc=fail header.from=examp1e.org; spf=fail`] },
          }),
        ],
      },
    ]);
    const { createSession } = await import("@/lib/server/session");
    const session = await createSession("hana@example.org", "pw");
    state.cookie = session.id;
    csrf = session.csrf;
  });

  const view = async (uid: number, extra = "") =>
    (await send<MessageDetail>((await import("@/app/mailapi/message/route")).GET, makeRequest("GET", `/mailapi/message?folder=INBOX&uid=${uid}${extra}`, undefined, csrf))).body;

  it("shows this server's checks, counts trackers, and keeps images blocked by default", async () => {
    const one = await view(1);
    expect(one.auth).toEqual({ dkim: "pass", spf: "pass", dmarc: "pass", domain: "shop.example" });
    expect(one.remoteImages).toEqual({ count: 2, trackers: 1, loaded: false });
    expect(one.html).not.toContain("cdn.shop.example");
    const two = await view(2);
    expect(two.auth?.dmarc).toBe("fail");
    expect(two.senderWarning).toBe("auth-failed");
  });

  it("loads images through the proxy for a trusted sender, and the list can be changed", async () => {
    const post = (await import("@/app/mailapi/settings/trusted-image-senders/route")).POST;
    const add = await send<{ trustedImageSenders: string[] }>(post, makeRequest("POST", "/mailapi/settings/trusted-image-senders", { add: "@Shop.example" }, csrf));
    expect(add.body.trustedImageSenders).toEqual(["@shop.example"]);
    const one = await view(1);
    expect(one.remoteImages?.loaded).toBe(true);
    expect(one.html).toContain("/mailapi/image?u=");

    // Saving the settings form without the list keeps it.
    const put = (await import("@/app/mailapi/settings/route")).PUT;
    const saved = await send<Settings>(put, makeRequest("PUT", "/mailapi/settings", { displayName: "Hana", signature: "", theme: "light", density: "compact" }, csrf));
    expect(saved.body.trustedImageSenders).toEqual(["@shop.example"]);

    const removed = await send<{ trustedImageSenders: string[] }>(post, makeRequest("POST", "/mailapi/settings/trusted-image-senders", { remove: "@shop.example" }, csrf));
    expect(removed.body.trustedImageSenders).toEqual([]);
    expect((await view(1)).remoteImages?.loaded).toBe(false);
  });

  it("refuses bad entries, a missing CSRF token, and more than 500 entries", async () => {
    const post = (await import("@/app/mailapi/settings/trusted-image-senders/route")).POST;
    for (const bad of ["", "not an address", "@", "@localhost", "a@b@c.example", "x\r\n@y.example"]) {
      expect((await send(post, makeRequest("POST", "/mailapi/settings/trusted-image-senders", { add: bad }, csrf))).status, bad).toBe(400);
    }
    expect((await send(post, makeRequest("POST", "/mailapi/settings/trusted-image-senders", { add: "a@b.example" }, csrf, { csrf: null }))).status).toBe(403);
    const { saveSettings, loadSettings } = await import("@/lib/server/settings");
    await saveSettings("hana@example.org", { ...(await loadSettings("hana@example.org")), trustedImageSenders: Array.from({ length: 500 }, (_v, i) => `s${i}@x.example`) });
    const over = await send(post, makeRequest("POST", "/mailapi/settings/trusted-image-senders", { add: "one-more@x.example" }, csrf));
    expect(over.status).toBe(409);
  });
});
