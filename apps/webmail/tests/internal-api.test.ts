import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { HttpError } from "@/lib/server/errors";
import { internalApi, InternalApiError } from "@/lib/server/internal-api";

const TOKEN = "t".repeat(64);

interface Seen {
  method: string;
  url: string;
  headers: IncomingMessage["headers"];
  body: string;
}

/** A stand-in for the API: records each request and answers with whatever the test sets. */
let server: Server;
let base = "";
let seen: Seen[] = [];
let reply: (req: IncomingMessage, res: ServerResponse) => void = (_req, res) => res.end();

beforeAll(async () => {
  server = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk: Buffer) => (body += chunk.toString()));
    req.on("end", () => {
      seen.push({ method: req.method ?? "", url: req.url ?? "", headers: req.headers, body });
      reply(req, res);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => {
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

const saved = { url: process.env.REXO_API_INTERNAL_URL, token: process.env.REXO_INTERNAL_TOKEN };
beforeEach(() => {
  seen = [];
  process.env.REXO_API_INTERNAL_URL = `${base}/`;
  process.env.REXO_INTERNAL_TOKEN = TOKEN;
});
afterEach(() => {
  for (const [key, value] of [["REXO_API_INTERNAL_URL", saved.url], ["REXO_INTERNAL_TOKEN", saved.token]] as const) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

function sendJson(status: number, body: unknown, headers: Record<string, string> = {}) {
  return (_req: IncomingMessage, res: ServerResponse) => {
    res.writeHead(status, { "content-type": "application/json", ...headers });
    res.end(JSON.stringify(body));
  };
}

async function failure(promise: Promise<unknown>): Promise<InternalApiError> {
  try {
    await promise;
  } catch (err) {
    expect(err).toBeInstanceOf(InternalApiError);
    expect(err).toBeInstanceOf(HttpError);
    return err as InternalApiError;
  }
  throw new Error("expected the call to fail");
}

describe("internalApi", () => {
  it("sends the token and the mailbox, and returns the JSON body", async () => {
    reply = sendJson(200, { address: "hana@example.org", quotaMb: 1024 });
    const me = await internalApi<{ address: string; quotaMb: number }>("Hana@Example.org", "/me");
    expect(me).toEqual({ address: "hana@example.org", quotaMb: 1024 });
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ method: "GET", url: "/api/v1/internal/me", body: "" });
    expect(seen[0]?.headers["x-rexo-internal-token"]).toBe(TOKEN);
    expect(seen[0]?.headers["x-rexo-mailbox"]).toBe("hana@example.org");
    expect(seen[0]?.headers.accept).toBe("application/json");
  });

  it("sends a body as JSON with POST by default, and adds query values", async () => {
    reply = sendJson(201, { ok: true });
    await internalApi("hana@example.org", "/ai/draft", { body: { tone: "friendly" }, query: { page: 2, q: "a b", skip: undefined } });
    expect(seen[0]).toMatchObject({ method: "POST", url: "/api/v1/internal/ai/draft?page=2&q=a+b", body: '{"tone":"friendly"}' });
    expect(seen[0]?.headers["content-type"]).toBe("application/json");

    await internalApi("hana@example.org", "/ai/draft/1", { method: "DELETE" });
    expect(seen[1]).toMatchObject({ method: "DELETE", url: "/api/v1/internal/ai/draft/1" });
  });

  it("returns undefined for an empty answer", async () => {
    reply = (_req, res) => {
      res.writeHead(204);
      res.end();
    };
    expect(await internalApi("hana@example.org", "/thing", { method: "DELETE" })).toBeUndefined();
  });

  it("passes the API's error code, message and fields through", async () => {
    reply = sendJson(400, { error: { code: "validation_failed", message: "Check the fields.", fields: { name: "Enter a name." } } });
    const err = await failure(internalApi("hana@example.org", "/thing", { body: {} }));
    expect(err).toMatchObject({ status: 400, code: "validation_failed", message: "Check the fields.", fields: { name: "Enter a name." }, upstreamStatus: 400 });
  });

  it("passes a refused mailbox through as 403", async () => {
    reply = sendJson(403, { error: { code: "mailbox_unavailable", message: "This mailbox cannot sign in at the moment." } });
    const err = await failure(internalApi("hana@example.org", "/me"));
    expect(err).toMatchObject({ status: 403, code: "mailbox_unavailable" });
  });

  it("never answers 401 for a token problem, which the page would take as a signed-out session", async () => {
    reply = sendJson(401, { error: { code: "invalid_internal_token", message: "This request did not come from webmail." } });
    const err = await failure(internalApi("hana@example.org", "/me"));
    expect(err).toMatchObject({ status: 503, code: "internal_api_unavailable", upstreamStatus: 401 });
  });

  it("keeps Retry-After on a rate limit", async () => {
    reply = sendJson(429, { error: { code: "rate_limited", message: "Too many requests." } }, { "retry-after": "17" });
    const err = await failure(internalApi("hana@example.org", "/me"));
    expect(err).toMatchObject({ status: 429, code: "rate_limited", headers: { "retry-after": "17" } });
  });

  it("hides the details of a server error", async () => {
    reply = sendJson(500, { error: { code: "internal", message: "stack trace here" } });
    const err = await failure(internalApi("hana@example.org", "/me"));
    expect(err.status).toBe(502);
    expect(err.message).not.toContain("stack trace");
  });

  it("reports an answer that is not JSON", async () => {
    reply = (_req, res) => {
      res.writeHead(200, { "content-type": "text/html" });
      res.end("<html>");
    };
    const err = await failure(internalApi("hana@example.org", "/me"));
    expect(err).toMatchObject({ status: 502, code: "internal_api_bad_response" });
  });

  it("gives up after the timeout", async () => {
    reply = () => {
      /* never answers */
    };
    const started = Date.now();
    const err = await failure(internalApi("hana@example.org", "/me", { timeoutMs: 150 }));
    expect(err).toMatchObject({ status: 504, code: "internal_api_timeout" });
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it("reports an API that cannot be reached", async () => {
    process.env.REXO_API_INTERNAL_URL = "http://127.0.0.1:1";
    const err = await failure(internalApi("hana@example.org", "/me"));
    expect(err).toMatchObject({ status: 503, code: "internal_api_unavailable", upstreamStatus: 0 });
  });

  it("refuses to call without a configured token", async () => {
    delete process.env.REXO_INTERNAL_TOKEN;
    const err = await failure(internalApi("hana@example.org", "/me"));
    expect(err.code).toBe("internal_api_unavailable");
    expect(seen).toHaveLength(0);
  });

  it("defaults to the API container's address", async () => {
    delete process.env.REXO_API_INTERNAL_URL;
    const { internalApiUrl } = await import("@/lib/server/env");
    expect(internalApiUrl()).toBe("http://api:4000");
  });

  it("only calls plain paths below /api/v1/internal", async () => {
    for (const path of ["me", "//evil.example.com/x", "/../admins", "/a/../../b", "/%2e%2e/admins", "/x?y=1", "http://evil.example.com/"]) {
      await expect(internalApi("hana@example.org", path), path).rejects.toThrow(/plain path/);
    }
    for (const address of ["", "not-an-address", "a\r\nb@example.org"]) {
      await expect(internalApi(address, "/me"), address).rejects.toThrow(/mailbox address/);
    }
    expect(seen).toHaveLength(0);
  });
});
