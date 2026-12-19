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
/** What reached the API stand-in, newest last. */
const apiRequests: { method: string; url: string; headers: Record<string, string | string[] | undefined>; body: Buffer }[] = [];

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
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      apiRequests.push({ method: req.method ?? "", url: req.url ?? "", headers: req.headers, body: Buffer.concat(chunks) });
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

describe("a designed automatic reply", () => {
  const design = {
    version: 1,
    style: {},
    blocks: [
      { id: "h", type: "heading", text: "Away this week", level: 2 },
      { id: "t", type: "text", html: "<p>Back on <strong>Monday</strong>.</p>" },
      { id: "s", type: "signature", html: "<p>Hana</p>" },
    ],
  };

  it("is stored as vacation :mime with HTML and a text version, and read back as the design", async () => {
    const saved = await put({ vacation: { ...VACATION, format: "designed", design } });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    expect(saved.body.vacation.format).toBe("designed");
    expect(saved.body.vacation.design?.blocks.map((b) => b.type)).toEqual(["heading", "text", "signature"]);
    const script = managed()!.content;
    expect(script).toContain('vacation :days 3 :subject "Away" :addresses "sales@example.org" :mime\r\n    "Content-Type: multipart/alternative; boundary=\\"rexo-reply-');
    expect(script).toContain("Content-Type: text/plain; charset=utf-8\r\nContent-Transfer-Encoding: base64\r\n");
    expect(script).toContain("Content-Type: text/html; charset=utf-8\r\nContent-Transfer-Encoding: base64\r\n");
    const again = await get();
    expect(again.body.vacation).toEqual(saved.body.vacation);
    expect(again.body.modifiedElsewhere).toBe(false);
    // Back to plain text: the plain message is used again and :mime goes.
    const plain = await put({ vacation: { ...VACATION, format: "plain" } });
    expect(plain.body.vacation).toEqual(VACATION);
    expect(managed()!.content).not.toContain(":mime");
  });

  it("says which field is wrong when the design is missing", async () => {
    const res = await put({ vacation: { ...VACATION, format: "designed" } });
    expect(res.status).toBe(400);
    expect(res.body.error?.fields?.design).toMatch(/Design the reply first/);
    expect(stub.scripts.size).toBe(0);
  });
});

describe("pictures for a designed automatic reply", () => {
  const PNG = Buffer.concat([Buffer.from("89504e470d0a1a0a0000000d4948445200000280000001e00806000000", "hex"), Buffer.alloc(32, 7)]);
  async function imageRoutes() {
    return import("@/app/mailapi/mail-rules/images/route");
  }
  function upload(body: Buffer, type: string): Request {
    return new Request(`${ORIGIN}/mailapi/mail-rules/images?filename=logo.png`, {
      method: "POST",
      headers: { "x-forwarded-host": "mail.example.org", origin: ORIGIN, "x-rexo-csrf": session.csrf, "content-type": type },
      body: new Uint8Array(body),
    });
  }

  it("passes a picture on to the API for the signed-in mailbox and answers with its public address", async () => {
    apiRequests.length = 0;
    apiAnswer = { status: 201, body: { url: "https://mail.example.org/api/v1/public/campaigns/i/abc.png", fileName: "logo.png", width: 640, height: 480, id: "x" } };
    const res = await (await imageRoutes()).POST(upload(PNG, "image/png"));
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ url: "https://mail.example.org/api/v1/public/campaigns/i/abc.png", fileName: "logo.png", width: 640, height: 480 });
    const sent = apiRequests.at(-1)!;
    expect(sent.method).toBe("POST");
    expect(sent.url).toBe("/api/v1/internal/reply-images?fileName=logo.png");
    expect(sent.headers["content-type"]).toBe("image/png");
    expect(sent.headers["x-rexo-mailbox"]).toBe(ADDRESS);
    expect(sent.body.equals(PNG)).toBe(true);
  });

  it("checks the picture itself, not what the browser says it is, and needs the session's token", async () => {
    apiRequests.length = 0;
    const svg = await (await imageRoutes()).POST(upload(Buffer.from("<svg onload=alert(1)>"), "image/png"));
    expect(svg.status).toBe(415);
    const big = await (await imageRoutes()).POST(upload(Buffer.concat([PNG, Buffer.alloc(2 * 1024 * 1024)]), "image/png"));
    expect(big.status).toBe(413);
    const noToken = new Request(`${ORIGIN}/mailapi/mail-rules/images`, { method: "POST", headers: { "x-forwarded-host": "mail.example.org", origin: ORIGIN, "content-type": "image/png" }, body: new Uint8Array(PNG) });
    expect((await (await imageRoutes()).POST(noToken)).status).toBe(403);
    expect(apiRequests).toEqual([]);
  });

  it("lists the mailbox's pictures", async () => {
    apiAnswer = { status: 200, body: { items: [{ url: "https://mail.example.org/i/a.png", fileName: "a.png", width: 10, height: 10, id: "1", sha256: "x" }] } };
    const res = await (await imageRoutes()).GET(new Request(`${ORIGIN}/mailapi/mail-rules/images`, { headers: { "x-forwarded-host": "mail.example.org" } }));
    expect(await res.json()).toEqual({ items: [{ url: "https://mail.example.org/i/a.png", fileName: "a.png", width: 10, height: 10 }] });
  });
});
