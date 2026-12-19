import type { ImapFlow } from "imapflow";
import Redis from "ioredis";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FilterRule, MailRulesState } from "@/lib/shared/mail-rules";
import { generateScript, parseScript } from "@/lib/server/mail-rules/sieve";
import { FakeImap, msg } from "./helpers/fake-imap";
import { startManageSieveStub, type ManageSieveStub } from "./helpers/managesieve-stub";
import { startRedis, TEST_SECRET, type TestRedis } from "./helpers/redis";
import { makeRequest, send, startApiStub, type ApiStub } from "./helpers/routes";

/**
 * Mute and block through the real routes, the real ManageSieve client and a
 * ManageSieve stand-in: they live in the reserved section of the one filter
 * script webmail manages, next to the person's filters.
 */

const state = vi.hoisted(() => ({ cookie: "", fake: null as unknown as { runner: <R>(fn: (c: ImapFlow) => Promise<R>) => Promise<R> } }));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: (name: string) => (name === "rexo_mail_session" && state.cookie ? { name, value: state.cookie } : undefined), set: () => {} }),
}));
vi.mock("@/lib/server/imap", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/server/imap")>();
  return { ...real, withImap: <R>(_s: unknown, fn: (c: ImapFlow) => Promise<R>) => state.fake.runner(fn) };
});

const ADDRESS = "hana@example.org";
const PASSWORD = "hana-mailbox-password";
let redis: TestRedis;
let raw: Redis;
let api: ApiStub;
let stub: ManageSieveStub;
let csrf = "";

const RULE: FilterRule = {
  id: "news",
  name: "Newsletters",
  enabled: true,
  match: "all",
  conditions: [{ field: "header", name: "List-Id", match: "contains", value: "news.example.com" }],
  actions: [{ type: "move", folder: "Newsletters" }],
};

const routes = {
  mute: () => import("@/app/mailapi/mute/route"),
  muteItem: () => import("@/app/mailapi/mute/[id]/route"),
  block: () => import("@/app/mailapi/block/route"),
  blockItem: () => import("@/app/mailapi/block/[id]/route"),
  rules: () => import("@/app/mailapi/mail-rules/route"),
};
const script = () => (stub.scripts.get("rexo-webmail")?.content ?? "").replace(/\r\n/g, "\n");

beforeAll(async () => {
  redis = await startRedis();
  process.env.REDIS_URL = redis.url;
  process.env.REXO_SECRET_KEY = TEST_SECRET;
  raw = new Redis(redis.url);
  api = await startApiStub();
  api.answer = () => ({ status: 200, body: { address: ADDRESS, allowForwarding: false, aliases: [] } });
  process.env.REXO_API_INTERNAL_URL = api.url;
  process.env.REXO_INTERNAL_TOKEN = "i".repeat(64);
});

afterAll(async () => {
  const { closeRedis } = await import("@/lib/server/redis");
  await closeRedis();
  await raw.quit();
  await api.stop();
  await redis.stop();
});

beforeEach(async () => {
  await raw.flushall();
  stub = await startManageSieveStub({ address: ADDRESS, password: PASSWORD });
  process.env.MANAGESIEVE_HOST = "127.0.0.1";
  process.env.MANAGESIEVE_PORT = String(stub.port);
  process.env.MANAGESIEVE_TLS_ALLOW_SELF_SIGNED = "true";
  state.fake = new FakeImap([
    {
      path: "INBOX",
      messages: [
        msg(1, "2026-12-01T10:00:00Z", { subject: "Re: Lunch", headers: { References: "<root@x.example> <mid@x.example>" } }),
        msg(2, "2026-12-01T10:00:00Z", { subject: "Hello" }),
      ],
    },
  ]);
  const { createSession } = await import("@/lib/server/session");
  const session = await createSession(ADDRESS, PASSWORD);
  state.cookie = session.id;
  csrf = session.csrf;
});

afterEach(async () => {
  await stub.stop();
});

async function call<T = Record<string, unknown>>(handler: (r: Request) => Promise<Response>, method: string, path: string, body?: unknown, csrfOverride?: string | null) {
  return send<T>(handler, makeRequest(method, path, body, csrf, { csrf: csrfOverride }));
}

describe("mute and block in the filter script", () => {
  it("round-trips through the existing filter script without touching the filters", async () => {
    // The person's own filter first.
    expect((await call((await routes.rules()).PUT, "PUT", "/mailapi/mail-rules", { rules: [RULE] })).status).toBe(200);

    const muted = await call<{ id: string; messageId: string; subject: string }>((await routes.mute()).POST, "POST", "/mailapi/mute", { folder: "INBOX", uid: 1 });
    expect(muted.status).toBe(201);
    // The conversation's root, the first of References.
    expect(muted.body).toMatchObject({ messageId: "root@x.example", subject: "Re: Lunch" });
    const blocked = await call<{ id: string; value: string }>((await routes.block()).POST, "POST", "/mailapi/block", { address: "Spam@Junk.example" });
    expect(blocked.body.value).toBe("spam@junk.example");
    const domain = await call<{ id: string; value: string }>((await routes.block()).POST, "POST", "/mailapi/block", { address: "@ads.example" });

    // One script, still the active one, with the reserved section first and the filter after it.
    expect([...stub.scripts.keys()]).toEqual(["rexo-webmail"]);
    expect(stub.scripts.get("rexo-webmail")!.active).toBe(true);
    const text = script();
    expect(text).toContain('if anyof (address :is "from" "spam@junk.example",\n    address :domain :is "from" "ads.example") {\n  fileinto :create "Junk";\n  stop;\n}');
    expect(text).toContain('if header :contains ["references", "in-reply-to"] "<root@x.example>" {\n  addflag "\\\\Seen";\n  fileinto :create "Archive";\n  stop;\n}');
    expect(text.indexOf("Blocked senders")).toBeLessThan(text.indexOf("# Filter: Newsletters"));
    expect(text).toMatch(/^require \["fileinto", "imap4flags", "mailbox"\];$/m);

    // Read back as webmail's own, unmodified script: filters intact and nothing reported as edited elsewhere.
    const parsed = parseScript(text.replace(/\r\n/g, "\n"));
    expect(parsed.modified).toBe(false);
    expect(parsed.data?.rules).toEqual([RULE]);
    const rules = await call<MailRulesState>((await routes.rules()).GET, "GET", "/mailapi/mail-rules");
    expect(rules.body.rules).toEqual([RULE]);
    expect(rules.body.modifiedElsewhere).toBe(false);

    // Saving filters keeps mutes and blocks.
    await call((await routes.rules()).PUT, "PUT", "/mailapi/mail-rules", { rules: [] });
    const lists = {
      mutes: (await call<{ items: unknown[] }>((await routes.mute()).GET, "GET", "/mailapi/mute")).body.items,
      blocks: (await call<{ items: Array<{ value: string }> }>((await routes.block()).GET, "GET", "/mailapi/block")).body.items,
    };
    expect(lists.mutes).toHaveLength(1);
    expect(lists.blocks.map((b) => b.value)).toEqual(["spam@junk.example", "@ads.example"]);

    // Undo: deleting the entries takes the rules out again.
    expect((await call((await routes.muteItem()).DELETE, "DELETE", `/mailapi/mute/${muted.body.id}`)).status).toBe(200);
    expect((await call((await routes.blockItem()).DELETE, "DELETE", `/mailapi/block/${blocked.body.id}`)).status).toBe(200);
    expect((await call((await routes.blockItem()).DELETE, "DELETE", `/mailapi/block/${domain.body.id}`)).status).toBe(200);
    expect((await call((await routes.blockItem()).DELETE, "DELETE", `/mailapi/block/${domain.body.id}`)).status).toBe(404);
    expect(script()).not.toContain("Blocked senders");
    expect(script()).not.toContain("Muted conversations");
    expect(script()).not.toContain('"mutes"');
  });

  it("does not add the same mute or block twice, and checks input and CSRF", async () => {
    const a = await call<{ id: string }>((await routes.mute()).POST, "POST", "/mailapi/mute", { folder: "INBOX", uid: 1 });
    const b = await call<{ id: string }>((await routes.mute()).POST, "POST", "/mailapi/mute", { folder: "INBOX", uid: 1 });
    expect(b.body.id).toBe(a.body.id);
    // A message that is not a reply is its own root.
    expect((await call<{ messageId: string }>((await routes.mute()).POST, "POST", "/mailapi/mute", { folder: "INBOX", uid: 2 })).body.messageId).toBe("m2@fake.example");
    for (const bad of ["", "not an address", "@", "a@b", 'x"@y.example', "evil@example.com\r\nstop;", "@-bad-.example"]) {
      expect((await call((await routes.block()).POST, "POST", "/mailapi/block", { address: bad })).status, bad).toBe(400);
    }
    expect((await call((await routes.block()).POST, "POST", "/mailapi/block", { address: ADDRESS })).status).toBe(400);
    expect((await call((await routes.block()).POST, "POST", "/mailapi/block", { address: "@example.org" })).status).toBe(400);
    expect((await call((await routes.block()).POST, "POST", "/mailapi/block", { address: "x@y.example" }, null)).status).toBe(403);
    expect((await call((await routes.mute()).POST, "POST", "/mailapi/mute", { folder: "INBOX", uid: 99 })).status).toBe(404);
  });

  it("never lets an entry break out of its Sieve string, and keeps to 500 of each", () => {
    const data = {
      v: 1 as const,
      rules: [],
      vacation: { enabled: false, startDate: null, endDate: null, startZone: "+0000", endZone: "+0000", subject: "", message: "", days: 7, onlyContacts: false },
      includes: [],
      contacts: [],
      addresses: [],
      mutes: Array.from({ length: 600 }, (_v, i) => ({ id: `m${i}`, messageId: `id${i}@x.example`, subject: "s", createdAt: 1 })),
      blocks: [{ id: "b1", value: 'evil"@x.example', createdAt: 1 }, { id: "b2", value: "ok@x.example", createdAt: 1 }],
    };
    // A stored entry that does not pass the checks is dropped when the script is read back.
    const parsed = parseScript(generateScript(data));
    expect(parsed.data?.mutes).toHaveLength(500);
    expect(parsed.data?.blocks?.map((b) => b.value)).toEqual(["ok@x.example"]);
  });
});
