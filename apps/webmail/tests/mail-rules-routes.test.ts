import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FilterRule, MailRulesState, VacationSettings } from "@/lib/shared/mail-rules";
import { startManageSieveStub, type ManageSieveStub } from "./helpers/managesieve-stub";
import { startRedis, TEST_SECRET, type TestRedis } from "./helpers/redis";

/**
 * /mailapi/mail-rules end to end: the real route handlers, a real session in
 * a throwaway Redis, a ManageSieve stand-in speaking the protocol over TLS,
 * and a stand-in for the API's forwarding answer.
 */

const cookieJar = vi.hoisted(() => ({ value: "" }));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (name === "rexo_mail_session" && cookieJar.value ? { name, value: cookieJar.value } : undefined),
    set: (name: string, value: string) => {
      if (name === "rexo_mail_session") cookieJar.value = value;
    },
  }),
}));

const ADDRESS = "hana@example.org";
const PASSWORD = "hana-mailbox-password";
const ORIGIN = "https://mail.example.org";

let redis: TestRedis;
let stub: ManageSieveStub;
let api: Server;
let apiAnswer: { status: number; body: unknown } = { status: 200, body: { address: ADDRESS, allowForwarding: false, aliases: ["sales@example.org"] } };
let session: { id: string; csrf: string };

const RULE: FilterRule = {
  id: "news",
  name: "Newsletters",
  enabled: true,
  match: "all",
  conditions: [{ field: "header", name: "List-Id", match: "contains", value: "news.example.com" }],
  actions: [{ type: "move", folder: "Newsletters" }, { type: "stop" }],
};
const FORWARD: FilterRule = {
  id: "boss",
  name: "Copy to my phone",
  enabled: true,
  match: "all",
  conditions: [{ field: "from", match: "is", value: "boss@example.org" }],
  actions: [{ type: "forward", to: "hana.phone@example.net", keepCopy: true }],
};
const VACATION: VacationSettings = {
  enabled: true,
  startDate: null,
  endDate: null,
  startZone: "+0000",
  endZone: "+0000",
  subject: "Away",
  message: "I am away this week.",
  days: 3,
  onlyContacts: false,
};

async function routes() {
  return import("@/app/mailapi/mail-rules/route");
}

function request(method: "GET" | "PUT", body?: unknown, headers: Record<string, string> = {}): Request {
  return new Request(`${ORIGIN}/mailapi/mail-rules`, {
    method,
    headers: {
      "x-forwarded-host": "mail.example.org",
      ...(method === "PUT" ? { origin: ORIGIN, "x-rexo-csrf": session.csrf, "content-type": "application/json" } : {}),
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

async function get(): Promise<{ status: number; body: MailRulesState & { error?: { code: string; message: string } } }> {
  const res = await (await routes()).GET(request("GET"));
  return { status: res.status, body: await res.json() };
}

async function put(body: unknown, headers: Record<string, string> = {}) {
  const res = await (await routes()).PUT(request("PUT", body, headers));
  return { status: res.status, body: (await res.json()) as MailRulesState & { error?: { code: string; message: string; fields?: Record<string, string> } } };
}

const managed = () => stub.scripts.get("rexo-webmail");

beforeAll(async () => {
  redis = await startRedis();
  process.env.REDIS_URL = redis.url;
  process.env.REXO_SECRET_KEY = TEST_SECRET;
  api = createServer((req, res) => {
    req.resume();
    req.on("end", () => {
      res.writeHead(apiAnswer.status, { "content-type": "application/json" });
      res.end(JSON.stringify(apiAnswer.body));
    });
  });
  await new Promise<void>((resolve) => api.listen(0, "127.0.0.1", resolve));
  process.env.REXO_API_INTERNAL_URL = `http://127.0.0.1:${(api.address() as AddressInfo).port}`;
  process.env.REXO_INTERNAL_TOKEN = "i".repeat(64);
});

afterAll(async () => {
  api.closeAllConnections();
  await new Promise<void>((resolve) => api.close(() => resolve()));
  const { closeRedis } = await import("@/lib/server/redis");
  await closeRedis();
  await redis.stop();
});

beforeEach(async () => {
  stub = await startManageSieveStub({ address: ADDRESS, password: PASSWORD });
  process.env.MANAGESIEVE_HOST = "127.0.0.1";
  process.env.MANAGESIEVE_PORT = String(stub.port);
  process.env.MANAGESIEVE_TLS_ALLOW_SELF_SIGNED = "true";
  apiAnswer = { status: 200, body: { address: ADDRESS, allowForwarding: false, aliases: ["sales@example.org"] } };
  const { createSession } = await import("@/lib/server/session");
  const created = await createSession(ADDRESS, PASSWORD);
  session = { id: created.id, csrf: created.csrf };
  cookieJar.value = created.id;
});

afterEach(async () => {
  await stub.stop();
});

describe("reading filters", () => {
  it("shows empty settings for a mailbox without filters, and only signs in after TLS", async () => {
    const res = await get();
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ address: ADDRESS, rules: [], forwardingAllowed: false, aliases: ["sales@example.org"], active: true, modifiedElsewhere: false, otherScripts: [], contactsCount: 0 });
    expect(res.body.vacation.enabled).toBe(false);
    expect(stub.authOverTls).toEqual([true]);
    expect(stub.commands.slice(0, 3)).toEqual(["STARTTLS", "AUTHENTICATE ***", "LISTSCRIPTS"]);
    expect(stub.commands.at(-1)).toBe("LOGOUT");
  });

  it("needs a session", async () => {
    cookieJar.value = "";
    const res = await get();
    expect(res.status).toBe(401);
    expect(stub.connections).toBe(0);
  });

  it("refuses to sign in to a server that offers no encryption, and never sends the password", async () => {
    await stub.stop();
    stub = await startManageSieveStub({ address: ADDRESS, password: PASSWORD, noStartTls: true });
    process.env.MANAGESIEVE_PORT = String(stub.port);
    const res = await get();
    expect(res.status).toBe(503);
    expect(res.body.error?.code).toBe("filters_insecure");
    expect(stub.authOverTls).toEqual([]);
  });

  it("signs the person out when the mail server no longer accepts the password", async () => {
    const { createSession, loadSession } = await import("@/lib/server/session");
    const stale = await createSession(ADDRESS, "an-old-password");
    cookieJar.value = stale.id;
    const res = await get();
    expect(res.status).toBe(401);
    expect(res.body.error?.code).toBe("signed_out");
    expect(await loadSession(stale.id)).toBeNull();
  });
});

describe("saving filters", () => {
  it("stores one managed script, makes it active, and reads back what was saved", async () => {
    const saved = await put({ rules: [RULE] });
    expect(saved.status).toBe(200);
    expect(saved.body.rules).toEqual([RULE]);
    expect(managed()?.active).toBe(true);
    expect(managed()?.content).toContain('fileinto :create "Newsletters";');
    expect(managed()?.content).toContain("\r\n");
    const again = await get();
    expect(again.body.rules).toEqual([RULE]);
    expect(again.body.modifiedElsewhere).toBe(false);
  });

  it("keeps the automatic reply when only filters are saved, and the filters when only the reply is saved", async () => {
    await put({ rules: [RULE] });
    await put({ vacation: VACATION });
    const both = await get();
    expect(both.body.rules).toEqual([RULE]);
    expect(both.body.vacation).toEqual(VACATION);
    expect(managed()?.content).toContain('vacation :days 3 :subject "Away" :addresses "sales@example.org"');
  });

  it("keeps a filter set made in another app running by including it, without changing it", async () => {
    const own = 'require "fileinto";\r\nif header :contains "subject" "invoice" { fileinto "Invoices"; }\r\n';
    stub.scripts.set("roundcube", { content: own, active: true });
    const before = await get();
    expect(before.body.otherScripts).toEqual([{ name: "roundcube", active: true, included: true }]);

    expect((await put({ vacation: VACATION })).status).toBe(200);
    expect(managed()?.active).toBe(true);
    expect(stub.scripts.get("roundcube")).toEqual({ content: own, active: false });
    expect(managed()?.content).toContain('include :personal :optional "roundcube";');
    // It stays included on later saves, now that webmail's script is the active one.
    await put({ rules: [RULE] });
    expect(managed()?.content).toContain('include :personal :optional "roundcube";');
    expect((await get()).body.otherScripts).toEqual([{ name: "roundcube", active: false, included: true }]);
  });

  it("reports when another app made its own filter set active, and takes over again on save while keeping it", async () => {
    await put({ rules: [RULE] });
    stub.scripts.set("thunderbird", { content: "keep;\r\n", active: false });
    for (const [n, s] of stub.scripts) s.active = n === "thunderbird";
    const state = await get();
    expect(state.body.active).toBe(false);
    await put({ rules: [RULE] });
    expect(managed()?.active).toBe(true);
    expect(managed()?.content).toContain('include :personal :optional "thunderbird";');
  });

  it("keeps a hand-written script that happened to use webmail's name, under another name", async () => {
    stub.scripts.set("rexo-webmail", { content: 'require "fileinto";\r\nfileinto "Mine";\r\n', active: true });
    expect((await get()).body.modifiedElsewhere).toBe(true);
    expect((await put({ rules: [RULE] })).status).toBe(200);
    expect(stub.scripts.get("rexo-webmail-own")?.content).toContain('fileinto "Mine";');
    expect(managed()?.content).toContain('include :personal :optional "rexo-webmail-own";');
  });

  it("keeps a copy of webmail's script when it was edited in another app before replacing it", async () => {
    await put({ rules: [RULE] });
    const edited = managed()!.content.replace("stop;", "keep;");
    stub.scripts.set("rexo-webmail", { content: edited, active: true });
    expect((await get()).body.modifiedElsewhere).toBe(true);
    await put({ rules: [RULE] });
    expect(stub.scripts.get("rexo-webmail-previous")?.content).toBe(edited);
    expect((await get()).body.modifiedElsewhere).toBe(false);
  });

  it("passes on the mail server's reason when it refuses the script, and changes nothing", async () => {
    await stub.stop();
    stub = await startManageSieveStub({ address: ADDRESS, password: PASSWORD, validate: () => "line 7: unknown command 'frobnicate'" });
    process.env.MANAGESIEVE_PORT = String(stub.port);
    const res = await put({ rules: [RULE] });
    expect(res.status).toBe(400);
    expect(res.body.error?.code).toBe("filters_refused");
    expect(res.body.error?.message).toContain("line 7");
    expect(managed()).toBeUndefined();
  });

  it("refuses broken input before connecting to the mail server", async () => {
    const res = await put({ rules: [{ ...RULE, conditions: [] }] });
    expect(res.status).toBe(400);
    expect(res.body.error?.fields?.["rules.0.conditions"]).toBeTruthy();
    expect((await put({ colour: "blue" })).status).toBe(400);
    expect((await put({})).status).toBe(400);
    expect(stub.connections).toBe(0);
  });

  it("needs the page's own origin and the session's token", async () => {
    expect((await put({ rules: [RULE] }, { "x-rexo-csrf": "wrong" })).status).toBe(403);
    expect((await put({ rules: [RULE] }, { origin: "https://evil.example.net" })).status).toBe(403);
    expect(stub.connections).toBe(0);
  });
});

describe("forwarding follows the organisation's switch", () => {
  it("refuses a forward while the organisation does not allow forwarding", async () => {
    const res = await put({ rules: [FORWARD] });
    expect(res.status).toBe(400);
    expect(res.body.error?.fields?.["rules.0.actions"]).toMatch(/Forwarding is turned off/);
    expect(managed()).toBeUndefined();
  });

  it("stores a forward once forwarding is allowed", async () => {
    apiAnswer = { status: 200, body: { address: ADDRESS, allowForwarding: true, aliases: [] } };
    const res = await put({ rules: [FORWARD] });
    expect(res.status).toBe(200);
    expect(res.body.forwardingAllowed).toBe(true);
    expect(managed()?.content).toContain('redirect :copy "hana.phone@example.net";');
  });

  it("pauses forwarding filters when the switch has been turned off since, so the other filters keep working", async () => {
    apiAnswer = { status: 200, body: { address: ADDRESS, allowForwarding: true, aliases: [] } };
    await put({ rules: [RULE, FORWARD] });
    apiAnswer = { status: 200, body: { address: ADDRESS, allowForwarding: false, aliases: [] } };
    const res = await put({ vacation: VACATION });
    expect(res.status).toBe(200);
    expect(res.body.rules.map((r) => [r.id, r.enabled])).toEqual([["news", true], ["boss", false]]);
    expect(managed()?.content).not.toContain("redirect");
    expect(managed()?.content).toContain('fileinto :create "Newsletters";');
  });

  it("does not offer forwarding when the API cannot be asked, and still saves filters", async () => {
    apiAnswer = { status: 500, body: { error: { code: "internal", message: "Boom." } } };
    const state = await get();
    expect(state.status).toBe(200);
    expect(state.body.forwardingAllowed).toBe(false);
    expect((await put({ rules: [RULE] })).status).toBe(200);
    expect((await put({ rules: [FORWARD] })).status).toBe(400);
  });
});
