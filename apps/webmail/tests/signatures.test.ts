import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import Redis from "ioredis";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { pickSignature, type SignatureBook } from "@/lib/shared/signatures";
import { startRedis, TEST_SECRET, type TestRedis } from "./helpers/redis";
import { makeRequest, ORIGIN, send, startApiStub, type ApiStub } from "./helpers/routes";

/**
 * Signatures through the real route handlers, a real session in a throwaway
 * Redis, and the compose sanitiser's handling of the signature marker,
 * signature pictures and phone links.
 */

const state = vi.hoisted(() => ({ cookie: "" }));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (name === "rexo_mail_session" && state.cookie ? { name, value: state.cookie } : undefined),
    set: () => {},
  }),
}));

const ADDRESS = "hana@example.org";
// The smallest valid PNG: 1x1, transparent.
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");

let redis: TestRedis;
let raw: Redis;
let api: ApiStub;
let csrf = "";
let uploads = "";

const routes = {
  book: () => import("@/app/mailapi/signatures/route"),
  images: () => import("@/app/mailapi/signatures/images/route"),
  compose: () => import("@/app/mailapi/signatures/compose/route"),
  clean: () => import("@/app/mailapi/signatures/clean/route"),
  composeClean: () => import("@/app/mailapi/compose-html/clean/route"),
  settings: () => import("@/app/mailapi/settings/route"),
};

async function call<T = Record<string, unknown>>(handler: (r: Request) => Promise<Response>, method: string, p: string, body?: unknown) {
  return send<T>(handler, makeRequest(method, p, body, csrf));
}

async function uploadPicture(body: Buffer = PNG, type = "image/png") {
  const req = new Request(`${ORIGIN}/mailapi/signatures/images?filename=logo.png`, {
    method: "PUT",
    headers: { "x-forwarded-host": "mail.example.org", origin: ORIGIN, "x-rexo-csrf": csrf, "content-type": type },
    body: new Uint8Array(body),
  });
  return send<{ id: string; url: string }>((await routes.images()).PUT, req);
}

beforeAll(async () => {
  redis = await startRedis();
  process.env.REDIS_URL = redis.url;
  process.env.REXO_SECRET_KEY = TEST_SECRET;
  uploads = await fs.mkdtemp(path.join(os.tmpdir(), "rexo-sig-uploads-"));
  process.env.WEBMAIL_UPLOAD_DIR = uploads;
  raw = new Redis(redis.url);
  api = await startApiStub();
  process.env.REXO_API_INTERNAL_URL = api.url;
  process.env.REXO_INTERNAL_TOKEN = "i".repeat(64);
});

afterAll(async () => {
  const { closeRedis } = await import("@/lib/server/redis");
  await closeRedis();
  await raw.quit();
  await api.stop();
  await redis.stop();
  await fs.rm(uploads, { recursive: true, force: true });
});

beforeEach(async () => {
  await raw.flushall();
  const { createSession } = await import("@/lib/server/session");
  const session = await createSession(ADDRESS, "hana-password");
  state.cookie = session.id;
  csrf = session.csrf;
});

describe("signature book", () => {
  it("starts empty, and offers the old plain-text signature as the first one until saved", async () => {
    const empty = await call<SignatureBook>((await routes.book()).GET, "GET", "/mailapi/signatures");
    expect(empty.body).toEqual({ items: [], defaults: { newMessages: null, replies: null }, byAddress: {} });

    await call((await routes.settings()).PUT, "PUT", "/mailapi/settings", { displayName: "Hana", signature: "Hana <Example>\nSales", theme: "system", density: "comfortable" });
    const legacy = await call<SignatureBook>((await routes.book()).GET, "GET", "/mailapi/signatures");
    expect(legacy.body.items).toHaveLength(1);
    expect(legacy.body.items[0]!.html).toBe("Hana &lt;Example&gt;<br>Sales");
    expect(legacy.body.defaults).toEqual({ newMessages: legacy.body.items[0]!.id, replies: legacy.body.items[0]!.id });
  });

  it("saves several signatures, cleans their HTML and keeps the choices", async () => {
    const res = await call<SignatureBook>((await routes.book()).PUT, "PUT", "/mailapi/signatures", {
      items: [
        { id: "aaaaaaaaaaaa", name: "  Work  ", html: '<table><tr><td style="color:#1f5bff;position:fixed">Hana</td></tr></table><script>alert(1)</script><a href="javascript:x">bad</a><a href="tel:+46 70 123">call</a>' },
        { id: "bbbbbbbbbbbb", name: "Short", html: "<b>H.</b>" },
      ],
      defaults: { newMessages: "aaaaaaaaaaaa", replies: "bbbbbbbbbbbb" },
      byAddress: { "Team@Example.org": { newMessages: "bbbbbbbbbbbb", replies: null } },
    });
    expect(res.status).toBe(200);
    const work = res.body.items[0]!;
    expect(work.name).toBe("Work");
    expect(work.html).not.toContain("script");
    expect(work.html).not.toContain("javascript");
    expect(work.html).not.toContain("position");
    expect(work.html).toContain("color:#1f5bff");
    expect(work.html).toContain('href="tel:+4670123"');
    expect(res.body.byAddress).toEqual({ "team@example.org": { newMessages: "bbbbbbbbbbbb", replies: null } });

    const book = res.body;
    expect(pickSignature(book, "new", "", ADDRESS)?.name).toBe("Work");
    expect(pickSignature(book, "reply", "", ADDRESS)?.name).toBe("Short");
    expect(pickSignature(book, "new", "team@example.org", ADDRESS)?.name).toBe("Short");
    expect(pickSignature(book, "reply", "team@example.org", ADDRESS)).toBeNull();
    expect(pickSignature(book, "reply", "other@example.org", ADDRESS)?.name).toBe("Short");

    const again = await call<SignatureBook>((await routes.book()).GET, "GET", "/mailapi/signatures");
    expect(again.body).toEqual(book);
  });

  it("refuses choices naming a signature that is not in the list, and empty names", async () => {
    const badChoice = await call((await routes.book()).PUT, "PUT", "/mailapi/signatures", { items: [{ id: "aaaaaaaaaaaa", name: "A", html: "a" }], defaults: { newMessages: "zzzzzzzzzzzz", replies: null }, byAddress: {} });
    expect(badChoice.status).toBe(400);
    const badName = await call((await routes.book()).PUT, "PUT", "/mailapi/signatures", { items: [{ id: "aaaaaaaaaaaa", name: " ", html: "a" }], defaults: {}, byAddress: {} });
    expect(badName.status).toBe(400);
    expect(badName.body.error?.fields).toHaveProperty("items.0.name");
  });
});

describe("signature pictures", () => {
  it("stores a picture, shows it only to its mailbox, and keeps it in saved signatures", async () => {
    const up = await uploadPicture();
    expect(up.status).toBe(201);
    expect(up.body.url).toBe(`/mailapi/signatures/images?id=${up.body.id}`);

    const shown = await (await routes.images()).GET(makeRequest("GET", up.body.url, undefined, csrf));
    expect(shown.status).toBe(200);
    expect(shown.headers.get("content-type")).toBe("image/png");

    const saved = await call<SignatureBook>((await routes.book()).PUT, "PUT", "/mailapi/signatures", {
      items: [{ id: "aaaaaaaaaaaa", name: "Logo", html: `<img src="${up.body.url}" width="80"><img src="https://tracker.example.com/p.gif"><img src="/mailapi/signatures/images?id=AAAAAAAAAAAAAAAA">` }],
      defaults: { newMessages: "aaaaaaaaaaaa", replies: null },
      byAddress: {},
    });
    // Our own picture stays; an outside one and one this mailbox does not have are dropped.
    expect(saved.body.items[0]!.html).toBe(`<img src="${up.body.url}" width="80" />`);

    // Another mailbox cannot see it.
    const { createSession } = await import("@/lib/server/session");
    const other = await createSession("omar@example.org", "omar-password");
    state.cookie = other.id;
    const hidden = await (await routes.images()).GET(makeRequest("GET", up.body.url, undefined, other.csrf));
    expect(hidden.status).toBe(404);
  });

  it("refuses files that are not pictures, whatever type the browser claims", async () => {
    const fake = await uploadPicture(Buffer.from("<svg onload=alert(1)>"), "image/png");
    expect(fake.status).toBe(415);
    const big = await uploadPicture(Buffer.concat([PNG, Buffer.alloc(300 * 1024)]));
    expect(big.status).toBe(413);
  });

  it("copies the pictures into uploads when a signature goes into a message, with the marker left to compose", async () => {
    const up = await uploadPicture();
    await call((await routes.book()).PUT, "PUT", "/mailapi/signatures", {
      items: [{ id: "aaaaaaaaaaaa", name: "Logo", html: `<div>Hana</div><img src="${up.body.url}" alt="Logo">` }],
      defaults: { newMessages: "aaaaaaaaaaaa", replies: null },
      byAddress: {},
    });
    const res = await call<{ id: string; html: string; text: string; images: Array<{ id: string }> }>((await routes.compose()).POST, "POST", "/mailapi/signatures/compose", { id: "aaaaaaaaaaaa" });
    expect(res.status).toBe(200);
    expect(res.body.images).toHaveLength(1);
    expect(res.body.html).toContain(`/mailapi/compose-images?id=${res.body.images[0]!.id}`);
    expect(res.body.html).not.toContain("signatures/images");
    expect(res.body.text).toBe("Hana");

    const missing = await call((await routes.compose()).POST, "POST", "/mailapi/signatures/compose", { id: "zzzzzzzzzzzz" });
    expect(missing.status).toBe(404);
  });
});

describe("HTML views", () => {
  it("cleans signature HTML and message HTML typed into the HTML view", async () => {
    const sig = await call<{ html: string }>((await routes.clean()).POST, "POST", "/mailapi/signatures/clean", { html: '<p onclick="x()">Hi</p><iframe src="https://example.com"></iframe>' });
    expect(sig.body.html).toBe("<p>Hi</p>");
    const msg = await call<{ html: string }>((await routes.composeClean()).POST, "POST", "/mailapi/compose-html/clean", { html: '<h2 style="color:#123456">Plan</h2><img src="https://example.com/x.png"><style>body{}</style>' });
    expect(msg.body.html).toBe('<h2 style="color:#123456">Plan</h2>');
  });
});

describe("compose sanitiser and the signature marker", () => {
  it("keeps the marker empty in drafts and drops it from quoted mail", async () => {
    const { sanitizeComposeHtml } = await import("@/lib/server/sanitize");
    expect(sanitizeComposeHtml('<div data-rexo-signature="evil">Hana</div>')).toBe("<div data-rexo-signature>Hana</div>");
    expect(sanitizeComposeHtml('<div data-rexo-signature="">Omar</div>', { signatureMarker: false })).toBe("<div>Omar</div>");
    // Only on a div.
    expect(sanitizeComposeHtml('<span data-rexo-signature="">x</span>')).toBe("<span>x</span>");
  });

  it("does not count phone links among the links that click tracking rewrites", async () => {
    const { sanitizeComposeHtml, collectComposeLinks } = await import("@/lib/server/sanitize");
    const html = '<a href="tel:+4670123">call</a><a href="https://example.org">site</a>';
    const seen: Array<[string, number]> = [];
    sanitizeComposeHtml(html, { linkHref: (href, i) => (seen.push([href, i]), null) });
    expect(seen).toEqual([["https://example.org", 0]]);
    expect(collectComposeLinks(sanitizeComposeHtml(html)).map((l) => l.href)).toEqual(["https://example.org"]);
    expect(sanitizeComposeHtml('<a href="tel:javascript:alert(1)">x</a>')).toBe("<a>x</a>");
  });
});
