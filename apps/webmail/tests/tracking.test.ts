import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { ComposePayload, SessionInfo, Settings } from "@/lib/shared/types";
import { buildMessage, newMessageId } from "@/lib/server/compose";
import { sanitizeComposeHtml } from "@/lib/server/sanitize";
import { validateSettings } from "@/lib/server/settings";
import { apiTrackedLookup, createTracker, forgetTrackingOptions, planLinks, rewriteLinks, trackingAllowed, trackRequest } from "@/lib/server/tracking";
import { startRedis, TEST_SECRET, type TestRedis } from "./helpers/redis";

/**
 * Email tracking in webmail: which links are rewritten and how, that only
 * the copy that is sent changes, registering with the API, the owner's
 * switches, and the read routes for the signed-in mailbox.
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
const ORIGIN = "https://mail.example.org";
const session = { address: ADDRESS, password: "correct-password" };
const settings: Settings = { displayName: "Hana Novak", signature: "", theme: "system", density: "comfortable" };
const token = (n: number, kind: "o" | "c" = "c") => `https://mail.example.org/t/${kind}/${String(n).padStart(48, "T")}`;

interface Seen {
  method: string;
  url: string;
  mailbox: string;
  body: Record<string, unknown> | null;
}

let api: Server;
let seen: Seen[] = [];
let answer: (req: Seen) => { status: number; body: unknown } = () => ({ status: 404, body: {} });
let redis: TestRedis;

function payload(overrides: Partial<ComposePayload> = {}): ComposePayload {
  return { to: "lukas@example.com", cc: "", bcc: "", subject: "Plans", format: "html", html: "<p>Hi</p>", text: "", uploads: [], ...overrides };
}

/** The decoded HTML part of a built message. */
function htmlPart(raw: Buffer): string {
  const text = raw.toString("latin1");
  const start = text.indexOf("Content-Type: text/html");
  const body = text.slice(text.indexOf("\r\n\r\n", start) + 4);
  const end = body.search(/\r\n--/);
  const part = body.slice(0, end === -1 ? undefined : end);
  return part.replace(/=\r\n/g, "").replace(/=([0-9A-F]{2})/g, (_m, hex: string) => String.fromCharCode(parseInt(hex, 16)));
}

function textPart(raw: Buffer): string {
  const text = raw.toString("latin1");
  const start = text.indexOf("Content-Type: text/plain");
  const body = text.slice(text.indexOf("\r\n\r\n", start) + 4);
  return body.slice(0, body.search(/\r\n--/));
}

/** Registers like the API: one pixel, one tracking address per link. */
function registerAnswer(req: Seen, overrides: { openUrl?: string | null; links?: string[] } = {}) {
  const body = req.body ?? {};
  const links = Array.isArray(body.links) ? (body.links as string[]) : [];
  return {
    status: 201,
    body: {
      messageId: body.messageId,
      openUrl: overrides.openUrl !== undefined ? overrides.openUrl : body.opens ? token(999, "o") : null,
      links: overrides.links ?? (body.clicks ? links.map((_, i) => token(i)) : []),
    },
  };
}

beforeAll(async () => {
  redis = await startRedis();
  process.env.REDIS_URL = redis.url;
  process.env.REXO_SECRET_KEY = TEST_SECRET;
  api = createServer((req: IncomingMessage, res: ServerResponse) => {
    let raw = "";
    req.on("data", (chunk: Buffer) => (raw += chunk.toString()));
    req.on("end", () => {
      const entry: Seen = { method: req.method ?? "", url: req.url ?? "", mailbox: String(req.headers["x-rexo-mailbox"] ?? ""), body: raw ? (JSON.parse(raw) as Record<string, unknown>) : null };
      seen.push(entry);
      const { status, body } = answer(entry);
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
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

beforeEach(() => {
  seen = [];
  forgetTrackingOptions();
  answer = (req) => (req.url.startsWith("/api/v1/internal/tracking/messages") ? registerAnswer(req) : { status: 404, body: {} });
});

describe("which links are tracked", () => {
  it("tracks web links once each, and never mailto, tel, in-message or unsubscribe links", () => {
    const html = sanitizeComposeHtml(
      [
        '<p><a href="https://example.net/offer">Offer</a> and <a href="http://example.com/page?a=1&amp;b=2">page</a></p>',
        '<p><a href="mailto:lukas@example.com">mail me</a> <a href="tel:+15551234">call</a> <a href="#top">top</a> <a href="/relative">rel</a></p>',
        '<p><a href="https://example.net/prefs">Unsubscribe here</a> <a href="https://example.net/unsubscribe?u=1">stop</a> <a href="https://example.net/x"><b>UNSUBSCRIBE</b></a></p>',
        '<p><a href="https://example.net/offer">Offer again</a></p>',
      ].join(""),
    );
    const plan = planLinks(html);
    expect(plan.urls).toEqual(["https://example.net/offer", "http://example.com/page?a=1&b=2"]);
    // mailto: survives the sanitiser as a link but is not tracked; tel:, # and relative links are not links at all after it.
    expect(plan.positions.map((p) => p.index)).toEqual([0, 1, null, null, null, null, 0]);
  });

  it("tracks at most 200 distinct links and leaves the rest as they are", () => {
    const html = sanitizeComposeHtml(Array.from({ length: 205 }, (_, i) => `<a href="https://example.net/${i}">${i}</a>`).join(" "));
    const plan = planLinks(html);
    expect(plan.urls).toHaveLength(200);
    expect(plan.positions.filter((p) => p.index === null)).toHaveLength(5);
    const rewritten = rewriteLinks(html, plan, plan.urls.map((_, i) => token(i)));
    expect(rewritten.match(/\/t\/c\//g)).toHaveLength(200);
    expect(rewritten).toContain('href="https://example.net/204"');
  });

  it("changes nothing but the tracked addresses, so the HTML stays exactly as well formed", () => {
    const html = sanitizeComposeHtml('<table><tr><td><a href="https://example.net/a" style="color:#0055ff">A &amp; B</a></td></tr></table><ul><li><a href="mailto:x@example.com">x</a></li></ul><p><a href="https://example.net/b"><img src="/mailapi/compose-images/abcdefabcdefabcdefabcdef" alt="logo"></a></p>');
    const plan = planLinks(html);
    const tracked = plan.urls.map((_, i) => token(i));
    const rewritten = rewriteLinks(html, plan, tracked);
    expect(rewritten).not.toBe(html);
    let restored = rewritten;
    tracked.forEach((url, i) => (restored = restored.split(url).join(plan.urls[i]!)));
    expect(restored).toBe(html);
    // A second pass through the sanitiser leaves it alone.
    expect(sanitizeComposeHtml(rewritten)).toBe(rewritten);
  });

  it("only ever puts a tracking address in, never anything the API might send back", () => {
    const html = sanitizeComposeHtml('<a href="https://example.net/a">a</a>');
    const plan = planLinks(html);
    for (const bad of ['javascript:alert(1)', 'https://evil.example.net/x', 'https://mail.example.org/t/c/short', `${token(0)}" onclick="x`]) {
      expect(rewriteLinks(html, plan, [bad])).toBe(html);
    }
  });

  it("knows what the person asked for, and that plain text can carry neither", () => {
    expect(trackRequest(payload())).toBeNull();
    expect(trackRequest(payload({ trackOpens: true }))).toEqual({ opens: true, clicks: false });
    expect(trackRequest(payload({ trackClicks: true }))).toEqual({ opens: false, clicks: true });
    expect(trackRequest(payload({ readSignal: true }))).toEqual({ opens: true, clicks: false });
    expect(trackRequest(payload({ format: "text", trackOpens: true, trackClicks: true }))).toBeNull();
  });
});

describe("sending a tracked message", () => {
  const html = '<p>See <a href="https://example.net/offer">the offer</a> or <a href="mailto:hana@example.org">write</a>.</p><p><a href="https://example.net/unsubscribe">Unsubscribe</a></p>';

  it("rewrites links and adds the pixel in the copy that is sent, never in the copy kept in Sent", async () => {
    const messageId = newMessageId(ADDRESS);
    const tracker = createTracker(ADDRESS, messageId, { opens: true, clicks: true });
    const built = await buildMessage(session, settings, payload({ html }), { draft: false, messageId, tracker });

    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ method: "POST", url: "/api/v1/internal/tracking/messages", mailbox: ADDRESS });
    expect(seen[0]!.body).toEqual({ messageId, opens: true, clicks: true, links: ["https://example.net/offer"] });

    const wire = htmlPart(built.wire);
    const stored = htmlPart(built.stored);
    expect(wire).toContain(`href="${token(0)}"`);
    expect(wire).toContain(`src="${token(999, "o")}"`);
    expect(wire).toContain('href="mailto:hana@example.org"');
    expect(wire).toContain('href="https://example.net/unsubscribe"');
    expect(wire).not.toContain('href="https://example.net/offer"');
    expect(stored).toContain('href="https://example.net/offer"');
    expect(stored).not.toContain("/t/");
    // The plain-text part is the same in both, and carries no tracking.
    expect(textPart(built.wire)).toBe(textPart(built.stored));
    expect(textPart(built.wire)).not.toContain("/t/");
  });

  it("adds no pixel when only clicks are tracked", async () => {
    const tracker = createTracker(ADDRESS, newMessageId(ADDRESS), { opens: false, clicks: true });
    const built = await buildMessage(session, settings, payload({ html: '<p><a href="https://example.net/a">a</a></p>' }), { draft: false, tracker });
    expect(htmlPart(built.wire)).toContain(token(0));
    expect(htmlPart(built.wire)).not.toContain("/t/o/");
  });

  it("sends the message untouched when the owner has switched tracking off", async () => {
    answer = (req) => registerAnswer(req, { openUrl: null, links: [] });
    const tracker = createTracker(ADDRESS, newMessageId(ADDRESS), { opens: true, clicks: true });
    const built = await buildMessage(session, settings, payload({ html }), { draft: false, tracker });
    expect(htmlPart(built.wire)).toBe(htmlPart(built.stored));
  });

  it("does not send without telling the person when tracking cannot be set up", async () => {
    answer = () => ({ status: 500, body: {} });
    const tracker = createTracker(ADDRESS, newMessageId(ADDRESS), { opens: true, clicks: true });
    await expect(buildMessage(session, settings, payload({ html }), { draft: false, tracker })).rejects.toMatchObject({ status: 503, code: "tracking_unavailable" });
    // An answer that does not match what was asked for is refused too.
    answer = (req) => registerAnswer(req, { links: [token(0), token(1)] });
    await expect(buildMessage(session, settings, payload({ html }), { draft: false, tracker })).rejects.toMatchObject({ code: "tracking_unavailable" });
    answer = (req) => registerAnswer(req, { openUrl: "https://evil.example.net/pixel.gif" });
    await expect(buildMessage(session, settings, payload({ html }), { draft: false, tracker })).rejects.toMatchObject({ code: "tracking_unavailable" });
  });

  it("registers nothing for drafts and plain-text messages", async () => {
    const tracker = createTracker(ADDRESS, newMessageId(ADDRESS), { opens: true, clicks: true });
    await buildMessage(session, settings, payload({ html }), { draft: true, tracker });
    await buildMessage(session, settings, payload({ format: "text", text: "https://example.net/offer" }), { draft: false, tracker });
    expect(seen).toHaveLength(0);
  });
});

describe("owner switches and settings", () => {
  it("reads what the owner allows, and offers nothing when the API cannot be asked", async () => {
    answer = (req) => (req.url === "/api/v1/internal/tracking/options" ? { status: 200, body: { opens: true, clicks: false } } : { status: 404, body: {} });
    expect(await trackingAllowed(ADDRESS)).toEqual({ opens: true, clicks: false });
    forgetTrackingOptions();
    answer = () => ({ status: 503, body: {} });
    expect(await trackingAllowed(ADDRESS)).toEqual({ opens: false, clicks: false });
  });

  it("keeps the mailbox's own default, off unless set", () => {
    const base = { displayName: "", signature: "", theme: "system", density: "comfortable" };
    expect(validateSettings(base).trackingDefault).toBeUndefined();
    expect(validateSettings({ ...base, trackingDefault: { opens: true, clicks: false } }).trackingDefault).toEqual({ opens: true, clicks: false });
    for (const bad of [{ opens: "yes", clicks: false }, { opens: true }, { opens: true, clicks: true, extra: 1 }, "on", 1]) {
      expect(() => validateSettings({ ...base, trackingDefault: bad })).toThrow();
    }
  });
});

describe("the Tracked list filter's lookup", () => {
  it("asks the API for the mailbox's own tracked Message-IDs, and knows of none while the API is away", async () => {
    answer = (req) => (req.url.startsWith("/api/v1/internal/tracking/ids") ? { status: 200, body: { messageIds: ["a@example.org", "b@example.org"] } } : { status: 404, body: {} });
    expect(await apiTrackedLookup({ address: ADDRESS })).toEqual(new Set(["a@example.org", "b@example.org"]));
    expect(seen[0]!.mailbox).toBe(ADDRESS);
    expect(new URL(seen[0]!.url, "http://x").searchParams.get("limit")).toBe("500");
    answer = () => ({ status: 503, body: {} });
    expect(await apiTrackedLookup({ address: ADDRESS })).toEqual(new Set());
    answer = () => ({ status: 400, body: { error: { code: "invalid_request", message: "No." } } });
    await expect(apiTrackedLookup({ address: ADDRESS })).rejects.toBeTruthy();
  });
});

describe("tracking routes", () => {
  let csrf = "";

  beforeEach(async () => {
    const { createSession } = await import("@/lib/server/session");
    const created = await createSession(ADDRESS, "hana-mailbox-password");
    cookieJar.value = created.id;
    csrf = created.csrf;
  });

  const get = async (path: string) => {
    const mod = path.startsWith("/mailapi/tracking/") ? await import("@/app/mailapi/tracking/[messageId]/route") : await import("@/app/mailapi/tracking/route");
    const res = await mod.GET(new Request(`${ORIGIN}${path}`, { headers: { "x-forwarded-host": "mail.example.org" } }));
    return { status: res.status, body: (await res.json()) as Record<string, unknown> & { error?: { code: string } } };
  };

  it("lists counts for the Sent list, asking the API only for the signed-in mailbox", async () => {
    answer = () => ({ status: 200, body: { items: [{ messageId: "a@example.org", opens: 3, uniqueOpens: 2, clicks: 1, lastEventAt: "2026-12-11T10:00:00.000Z" }] } });
    const res = await get(`/mailapi/tracking?messageIds=${encodeURIComponent("<a@example.org>,b@example.org")}`);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ items: [{ messageId: "a@example.org", opens: 3, uniqueOpens: 2, clicks: 1, lastEventAt: "2026-12-11T10:00:00.000Z" }] });
    expect(seen).toHaveLength(1);
    expect(seen[0]!.mailbox).toBe(ADDRESS);
    expect(new URL(seen[0]!.url, "http://x").searchParams.get("messageIds")).toBe("a@example.org,b@example.org");
    expect(csrf).not.toBe("");
  });

  it("refuses more than 100 ids, needs a session, and shows an empty list when the API is away", async () => {
    const many = Array.from({ length: 101 }, (_, i) => `m${i}@example.org`).join(",");
    expect((await get(`/mailapi/tracking?messageIds=${many}`)).status).toBe(400);
    answer = () => ({ status: 502, body: {} });
    expect((await get("/mailapi/tracking?messageIds=a@example.org")).body).toEqual({ items: [] });
    cookieJar.value = "";
    expect((await get("/mailapi/tracking?messageIds=a@example.org")).status).toBe(401);
  });

  it("gives one message's detail by Message-ID, and not found for anyone else's", async () => {
    const detail = { messageId: "a/b@example.org", opens: 1, uniqueOpens: 1, clicks: 0, firstOpenAt: "2026-12-11T10:00:00.000Z", lastEventAt: "2026-12-11T10:00:00.000Z", links: [], events: [{ at: "2026-12-11T10:00:00.000Z", kind: "open", client: "mobile", likelyAutomatic: false }] };
    answer = (req) => (new URL(req.url, "http://x").searchParams.get("messageId") === "a/b@example.org" ? { status: 200, body: detail } : { status: 404, body: { error: { code: "not_found", message: "Not found." } } });
    const res = await get(`/mailapi/tracking/${encodeURIComponent("<a/b@example.org>")}`);
    expect(res.status).toBe(200);
    expect(res.body).toEqual(detail);
    expect(seen[0]!.url.startsWith("/api/v1/internal/tracking/message?")).toBe(true);
    const missing = await get(`/mailapi/tracking/${encodeURIComponent("other@example.org")}`);
    expect(missing.status).toBe(404);
    expect(missing.body.error?.code).toBe("not_found");
    expect((await get("/mailapi/tracking/%E0%A4%A")).status).toBe(404);
  });

  it("tells the interface what the owner allows in the session", async () => {
    answer = (req) => (req.url === "/api/v1/internal/tracking/options" ? { status: 200, body: { opens: false, clicks: true } } : { status: 404, body: {} });
    const { GET } = await import("@/app/mailapi/session/route");
    const res = await GET(new Request(`${ORIGIN}/mailapi/session`, { headers: { "x-forwarded-host": "mail.example.org" } }));
    const info = (await res.json()) as SessionInfo;
    expect(info.trackingAllowed).toEqual({ opens: false, clicks: true });
  });
});
