import { describe, expect, it, vi } from "vitest";
import { ApiError, CSRF_HEADER, buildQuery, createHttp, errorFromResponse, fallbackMessage, readCookie, toApiError } from "./client";

interface Call {
  url: string;
  init: RequestInit;
}

function fakeFetch(respond: (call: Call) => Response | Promise<Response>) {
  const calls: Call[] = [];
  const fetchFn = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const call = { url: String(input), init: init ?? {} };
    calls.push(call);
    return respond(call);
  }) as typeof fetch;
  return { calls, fetchFn };
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

const headersOf = (call: Call) => call.init.headers as Record<string, string>;

describe("readCookie", () => {
  it("finds a cookie among several", () => {
    expect(readCookie("a=1; rexo_csrf=abc123; b=2", "rexo_csrf")).toBe("abc123");
  });
  it("decodes percent-encoding and tolerates values containing =", () => {
    expect(readCookie("rexo_csrf=a%2Fb%3D%3D", "rexo_csrf")).toBe("a/b==");
    expect(readCookie("rexo_csrf=ab==", "rexo_csrf")).toBe("ab==");
  });
  it("returns null when missing and does not match by prefix", () => {
    expect(readCookie("rexo_csrf_old=1", "rexo_csrf")).toBeNull();
    expect(readCookie("", "rexo_csrf")).toBeNull();
  });
});

describe("buildQuery", () => {
  it("leaves out empty values", () => {
    expect(buildQuery({ page: 2, pageSize: 25, q: "", domainId: undefined, x: null })).toBe("?page=2&pageSize=25");
  });
  it("encodes values and returns an empty string when there is nothing to send", () => {
    expect(buildQuery({ q: "a b&c" })).toBe("?q=a+b%26c");
    expect(buildQuery({})).toBe("");
    expect(buildQuery(undefined)).toBe("");
  });
});

describe("CSRF header", () => {
  const cookies = () => "rexo_csrf=tok-123; other=1";

  it("is sent on POST, PATCH and DELETE with the value of the rexo_csrf cookie", async () => {
    const { calls, fetchFn } = fakeFetch(() => json({}));
    const http = createHttp({ baseUrl: "/api/v1", fetch: fetchFn, getCookies: cookies });
    await http.post("/domains", { body: { name: "example.org" } });
    await http.patch("/domains/1", { body: {} });
    await http.delete("/domains/1");
    for (const call of calls) expect(headersOf(call)[CSRF_HEADER]).toBe("tok-123");
    expect(CSRF_HEADER).toBe("X-Rexo-CSRF");
  });

  it("is not sent on GET", async () => {
    const { calls, fetchFn } = fakeFetch(() => json({}));
    const http = createHttp({ baseUrl: "/api/v1", fetch: fetchFn, getCookies: cookies });
    await http.get("/domains");
    expect(headersOf(calls[0])[CSRF_HEADER]).toBeUndefined();
  });

  it("is left out, not sent empty, when the cookie does not exist yet", async () => {
    const { calls, fetchFn } = fakeFetch(() => json({}));
    const http = createHttp({ baseUrl: "/api/v1", fetch: fetchFn, getCookies: () => "" });
    await http.post("/auth/login", { body: {} });
    expect(CSRF_HEADER in headersOf(calls[0])).toBe(false);
  });

  it("reads the cookie fresh on every request", async () => {
    let cookie = "rexo_csrf=first";
    const { calls, fetchFn } = fakeFetch(() => json({}));
    const http = createHttp({ baseUrl: "/api/v1", fetch: fetchFn, getCookies: () => cookie });
    await http.post("/a");
    cookie = "rexo_csrf=second";
    await http.post("/b");
    expect(headersOf(calls[0])[CSRF_HEADER]).toBe("first");
    expect(headersOf(calls[1])[CSRF_HEADER]).toBe("second");
  });
});

describe("requests", () => {
  it("joins the base address, path and query, and always sends cookies", async () => {
    const { calls, fetchFn } = fakeFetch(() => json({ items: [] }));
    const http = createHttp({ baseUrl: "http://127.0.0.1:4000/api/v1/", fetch: fetchFn, getCookies: () => "" });
    await http.get("/mailboxes", { query: { page: 3, q: "hana" } });
    expect(calls[0].url).toBe("http://127.0.0.1:4000/api/v1/mailboxes?page=3&q=hana");
    expect(calls[0].init.credentials).toBe("include");
    expect(calls[0].init.method).toBe("GET");
  });

  it("sends JSON bodies with a content type, and none without a body", async () => {
    const { calls, fetchFn } = fakeFetch(() => json({}));
    const http = createHttp({ baseUrl: "/api/v1", fetch: fetchFn, getCookies: () => "" });
    await http.post("/x", { body: { a: 1 } });
    await http.post("/y");
    expect(calls[0].init.body).toBe('{"a":1}');
    expect(headersOf(calls[0])["Content-Type"]).toBe("application/json");
    expect(calls[1].init.body).toBeUndefined();
    expect(headersOf(calls[1])["Content-Type"]).toBeUndefined();
  });

  it("returns undefined for 204 No Content", async () => {
    const { fetchFn } = fakeFetch(() => new Response(null, { status: 204 }));
    const http = createHttp({ baseUrl: "/api/v1", fetch: fetchFn, getCookies: () => "" });
    await expect(http.delete("/aliases/1")).resolves.toBeUndefined();
  });
});

describe("error mapping", () => {
  it("reads the contract's error envelope, including field messages", async () => {
    const { fetchFn } = fakeFetch(() =>
      json(
        {
          error: {
            code: "validation_failed",
            message: "Some details need fixing.",
            fields: { name: "This domain is already added." },
            requestId: "req-123",
          },
        },
        400,
      ),
    );
    const http = createHttp({ baseUrl: "/api/v1", fetch: fetchFn, getCookies: () => "" });
    const error = await http.post("/domains", { body: {} }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    const apiError = error as ApiError;
    expect(apiError.status).toBe(400);
    expect(apiError.code).toBe("validation_failed");
    expect(apiError.requestId).toBe("req-123");
    expect(apiError.fromApi).toBe(true);
    expect(apiError.message).toBe("Some details need fixing.");
    expect(apiError.fields).toEqual({ name: "This domain is already added." });
  });

  it("joins array field messages and ignores malformed ones", () => {
    const error = errorFromResponse(400, { error: { code: "x", message: "m", fields: { a: ["one", "two"], b: 5, c: "ok" } } });
    expect(error.fields).toEqual({ a: "one two", c: "ok" });
  });

  it("falls back to a plain sentence when the body is not the envelope", async () => {
    const { fetchFn } = fakeFetch(() => new Response("<html>502 Bad Gateway</html>", { status: 502 }));
    const http = createHttp({ baseUrl: "/api/v1", fetch: fetchFn, getCookies: () => "" });
    const error = (await http.get("/domains").catch((e: unknown) => e)) as ApiError;
    expect(error.status).toBe(502);
    expect(error.code).toBe("http_502");
    expect(error.message).toBe(fallbackMessage(502));
  });

  it("has a specific sentence for each common status", () => {
    const statuses = [0, 400, 401, 403, 404, 409, 429, 500];
    const messages = statuses.map(fallbackMessage);
    expect(new Set(messages).size).toBe(statuses.length);
    expect(errorFromResponse(403, {}).isForbidden).toBe(true);
    expect(errorFromResponse(404, null).isNotFound).toBe(true);
    // A proxy answering for a stopped API is "unavailable", like no connection at all.
    expect([0, 502, 503, 504].every((status) => errorFromResponse(status, null).isUnavailable)).toBe(true);
    expect(errorFromResponse(500, null).isUnavailable).toBe(false);
    // A 502 the API sends on purpose is the API working and explaining something else.
    const queueDown = errorFromResponse(502, { error: { code: "queue_unavailable", message: "The mail queue could not be reached.", requestId: "r" } });
    expect(queueDown.isUnavailable).toBe(false);
    expect(queueDown.message).toBe("The mail queue could not be reached.");
  });

  it("turns a network failure into status 0", async () => {
    const { fetchFn } = fakeFetch(() => {
      throw new TypeError("fetch failed");
    });
    const http = createHttp({ baseUrl: "/api/v1", fetch: fetchFn, getCookies: () => "" });
    const error = (await http.get("/health").catch((e: unknown) => e)) as ApiError;
    expect(error).toBeInstanceOf(ApiError);
    expect(error.isNetwork).toBe(true);
    expect(error.code).toBe("network_error");
    expect(toApiError(new Error("boom")).status).toBe(0);
    expect(toApiError(error)).toBe(error);
  });

  it("rejects a successful answer that is not JSON", async () => {
    const { fetchFn } = fakeFetch(() => new Response("<html>login page</html>", { status: 200 }));
    const http = createHttp({ baseUrl: "/api/v1", fetch: fetchFn, getCookies: () => "" });
    const error = (await http.get("/auth/me").catch((e: unknown) => e)) as ApiError;
    expect(error.code).toBe("bad_response");
  });

  it("reads the two-step prompt the way the API sends it: mfaRequired beside the error", () => {
    const needed = errorFromResponse(401, { mfaRequired: true, error: { code: "mfa_required", message: "Enter the code from your authenticator app.", requestId: "r" } });
    expect(needed.mfaRequired).toBe(true);
    expect(needed.code).toBe("mfa_required");
    const wrong = errorFromResponse(401, { mfaRequired: true, error: { code: "invalid_mfa_code", message: "That code is not correct.", fields: { totp: "This code is not correct." }, requestId: "r" } });
    expect(wrong.mfaRequired).toBe(true);
    expect(wrong.fields.totp).toBe("This code is not correct.");
    expect(errorFromResponse(401, { error: { code: "invalid_credentials", message: "Wrong password." } }).mfaRequired).toBe(false);
    // Only a 401 can mean this.
    expect(errorFromResponse(200, { mfaRequired: true }).mfaRequired).toBe(false);
  });

  it("reads which second factors are offered, and the passkey options", () => {
    const options = { challenge: "abc", rpId: "mail.example.org", allowCredentials: [] };
    const prompt = errorFromResponse(401, {
      mfaRequired: true,
      mfaMethods: ["totp", "passkey", "sms"],
      passkeyOptions: options,
      error: { code: "mfa_required", message: "Confirm it is you.", requestId: "r" },
    });
    // Unknown methods are dropped rather than offered.
    expect(prompt.mfaMethods).toEqual(["totp", "passkey"]);
    expect(prompt.passkeyOptions).toEqual(options);
    const none = errorFromResponse(401, { error: { code: "invalid_credentials", message: "Wrong." }, passkeyOptions: options });
    expect(none.mfaMethods).toEqual([]);
    expect(none.passkeyOptions).toBeNull();
    expect(errorFromResponse(401, { mfaRequired: true, mfaMethods: "totp", passkeyOptions: "x", error: { code: "mfa_required", message: "m" } }).passkeyOptions).toBeNull();
  });
});

describe("session expiry", () => {
  it("tells the app when an ordinary call comes back 401", async () => {
    const onUnauthorized = vi.fn();
    const { fetchFn } = fakeFetch(() => json({ error: { code: "unauthenticated", message: "Signed out." } }, 401));
    const http = createHttp({ baseUrl: "/api/v1", fetch: fetchFn, getCookies: () => "", onUnauthorized });
    await http.get("/domains").catch(() => undefined);
    expect(onUnauthorized).toHaveBeenCalledTimes(1);
  });

  it("stays quiet for sign-in itself and for a two-step prompt", async () => {
    const onUnauthorized = vi.fn();
    const { fetchFn } = fakeFetch(({ url }) =>
      url.endsWith("/mfa") ? json({ mfaRequired: true }, 401) : json({ error: { code: "invalid_credentials", message: "No." } }, 401),
    );
    const http = createHttp({ baseUrl: "/api/v1", fetch: fetchFn, getCookies: () => "", onUnauthorized });
    await http.post("/auth/login", { body: {}, quietUnauthorized: true }).catch(() => undefined);
    await http.post("/mfa", { body: {} }).catch(() => undefined);
    expect(onUnauthorized).not.toHaveBeenCalled();
  });

  it("lets the handler be replaced later", async () => {
    const handler = vi.fn();
    const { fetchFn } = fakeFetch(() => json({}, 401));
    const http = createHttp({ baseUrl: "/api/v1", fetch: fetchFn, getCookies: () => "" });
    http.setUnauthorizedHandler(handler);
    await http.get("/x").catch(() => undefined);
    expect(handler).toHaveBeenCalledTimes(1);
  });
});
