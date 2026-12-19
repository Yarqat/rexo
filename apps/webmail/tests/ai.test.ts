import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { ApiError } from "@/lib/client/api";
import { streamDraft } from "@/lib/client/ai";
import { parseDraftBody } from "@/lib/server/ai-request";
import { HttpError } from "@/lib/server/errors";
import { InternalApiError, internalApiStream } from "@/lib/server/internal-api";
import { clip, createEventReader, draftToHtml, type DraftEvent, fitPayload, joinPlainText, ownBlockCount, splitPlainText } from "@/lib/shared/ai-text";
import { startDraft } from "@/lib/client/format";

describe("finding the person's own text in compose", () => {
  it("splits plain text before the signature or the quoted message", () => {
    expect(splitPlainText("Hi Omar,\n\nTuesday works.\n\n-- \nHana")).toEqual({ own: "Hi Omar,\n\nTuesday works.", rest: "-- \nHana" });
    expect(splitPlainText("Thanks!\n\nOn Mon, 1 Dec 2026, Omar wrote:\n> Can we meet?")).toEqual({ own: "Thanks!", rest: "On Mon, 1 Dec 2026, Omar wrote:\n> Can we meet?" });
    expect(splitPlainText("See below.\n---------- Forwarded message ----------\nFrom: x")).toEqual({ own: "See below.", rest: "---------- Forwarded message ----------\nFrom: x" });
    expect(splitPlainText("Just my words.")).toEqual({ own: "Just my words.", rest: "" });
    expect(joinPlainText("New draft.", "-- \nHana")).toBe("New draft.\n\n-- \nHana");
    expect(joinPlainText("Only text.", "")).toBe("Only text.");
  });

  it("splits a reply that compose itself started, with signature and quote", () => {
    const original = {
      folder: "INBOX", uid: 1, messageId: "<m1@example.com>", threadId: "", subject: "Meeting", from: [{ name: "Omar", address: "omar@example.com" }],
      to: [{ name: "", address: "hana@example.org" }], cc: [], bcc: [], replyTo: [], date: "2026-12-01T10:00:00.000Z", size: 1, preview: "",
      flags: { seen: true, flagged: false, answered: false, draft: false }, hasAttachments: false, inReplyTo: "", references: [], html: null,
      text: "Can we meet?", attachments: [], hasRemoteImages: false,
    } as unknown as Parameters<typeof startDraft>[3];
    const state = startDraft("reply", "hana@example.org", { html: "Hana Example", text: "Hana Example" }, original);
    const typed = `I would love to.${state.text}`;
    const parts = splitPlainText(typed);
    expect(parts.own).toBe("I would love to.");
    expect(parts.rest.startsWith("-- \nHana Example")).toBe(true);
    expect(parts.rest).toContain("> Can we meet?");
  });

  it("counts the editor blocks the person wrote, stopping at the signature, quote header, forward or blockquote", () => {
    expect(ownBlockCount([{ tag: "DIV", text: "Hi" }, { tag: "DIV", text: "" }, { tag: "DIV", text: "-- Hana" }, { tag: "DIV", text: "On Mon, Omar wrote:" }])).toBe(2);
    expect(ownBlockCount([{ tag: "DIV", text: "Hi" }, { tag: "BLOCKQUOTE", text: "old" }])).toBe(1);
    expect(ownBlockCount([{ tag: "DIV", text: "Hi there" }, { tag: "DIV", text: "On 1 Dec 2026, Omar <omar@example.com> wrote:" }])).toBe(1);
    expect(ownBlockCount([{ tag: "DIV", text: "---------- Forwarded message ----------" }])).toBe(0);
    expect(ownBlockCount([{ tag: "DIV", text: "All mine" }, { tag: "#text", text: "still mine" }])).toBe(2);
    // A line that merely starts with dashes in the middle of a sentence is still the person's.
    expect(ownBlockCount([{ tag: "DIV", text: "--not a signature" }])).toBe(1);
  });

  it("turns model text into escaped editor HTML, one block per line", () => {
    expect(draftToHtml("Hi Omar,\n\nTuesday <b>works</b> & more.")).toBe("<div>Hi Omar,</div><div><br></div><div>Tuesday &lt;b&gt;works&lt;/b&gt; &amp; more.</div>");
    expect(draftToHtml('<img src=x onerror="alert(1)">')).not.toContain("<img");
  });
});

describe("reading the streamed draft", () => {
  it("handles events split across chunks and several events in one chunk", () => {
    const events: DraftEvent[] = [];
    const reader = createEventReader((e) => events.push(e));
    reader.push('{"type":"text","te');
    reader.push('xt":"Hi "}\n{"type":"text","text":"there"}\n{"type":"do');
    reader.push('ne","stopReason":"end","message":null}');
    reader.end();
    expect(events).toEqual([
      { type: "text", text: "Hi " },
      { type: "text", text: "there" },
      { type: "done", stopReason: "end", message: null },
    ]);
  });

  it("skips lines that are not events", () => {
    const events: DraftEvent[] = [];
    const reader = createEventReader((e) => events.push(e));
    reader.push("not json\n\n42\n");
    reader.end();
    expect(events).toEqual([]);
  });

  function fakeFetch(status: number, lines: string[] | object, delayMs = 0): typeof fetch {
    return (async (_input: RequestInfo | URL, init?: RequestInit) => {
      if (!Array.isArray(lines)) return new Response(JSON.stringify(lines), { status, headers: { "content-type": "application/json" } });
      const encoder = new TextEncoder();
      const body = new ReadableStream<Uint8Array>({
        async start(controller) {
          for (const line of lines) {
            if (init?.signal?.aborted) {
              controller.error(new DOMException("aborted", "AbortError"));
              return;
            }
            controller.enqueue(encoder.encode(line));
            if (delayMs) await new Promise((r) => setTimeout(r, delayMs));
          }
          controller.close();
        },
      });
      return new Response(body, { status, headers: { "content-type": "application/x-ndjson" } });
    }) as typeof fetch;
  }

  it("streams pieces to the editor and resolves with the final event", async () => {
    const pieces: string[] = [];
    let sent: RequestInit | undefined;
    const base = fakeFetch(200, ['{"type":"text","text":"Hi "}\n', '{"type":"text","text":"Omar"}\n{"type":"done","stopReason":"end","message":null}\n']);
    const done = await streamDraft({ action: "draft", instruction: "say hi" }, "csrf-1", {
      signal: new AbortController().signal,
      onText: (t) => pieces.push(t),
      fetchImpl: (async (input: RequestInfo | URL, init?: RequestInit) => {
        sent = init;
        return base(input, init);
      }) as typeof fetch,
    });
    expect(pieces).toEqual(["Hi ", "Omar"]);
    expect(done).toEqual({ type: "done", stopReason: "end", message: null });
    expect((sent?.headers as Record<string, string>)["x-rexo-csrf"]).toBe("csrf-1");
    expect(sent?.method).toBe("POST");
    expect(JSON.parse(String(sent?.body))).toEqual({ action: "draft", instruction: "say hi" });
  });

  it("turns an error event into a plain error, and a refusal before streaming into the API's own message", async () => {
    const midway = streamDraft({ action: "improve", draft: "x" }, "c", {
      signal: new AbortController().signal,
      onText: () => {},
      fetchImpl: fakeFetch(200, ['{"type":"text","text":"Hal"}\n{"type":"error","code":"bad_key","message":"The AI provider did not accept the API key."}\n']),
    });
    await expect(midway).rejects.toMatchObject({ code: "bad_key", message: "The AI provider did not accept the API key." });

    const refused = streamDraft({ action: "draft", instruction: "x" }, "c", {
      signal: new AbortController().signal,
      onText: () => {},
      fetchImpl: fakeFetch(429, { error: { code: "ai_limit_reached", message: "Your organisation has used its AI drafting allowance for this month." } }),
    });
    await expect(refused).rejects.toMatchObject({ status: 429, code: "ai_limit_reached" });
  });

  it("says when the stream ends without finishing, and reports a cancel as aborted", async () => {
    const cut = streamDraft({ action: "draft", instruction: "x" }, "c", { signal: new AbortController().signal, onText: () => {}, fetchImpl: fakeFetch(200, ['{"type":"text","text":"Hi"}\n']) });
    await expect(cut).rejects.toMatchObject({ code: "interrupted" });

    const controller = new AbortController();
    const cancelled = streamDraft({ action: "draft", instruction: "x" }, "c", {
      signal: controller.signal,
      onText: () => controller.abort(),
      fetchImpl: fakeFetch(200, ['{"type":"text","text":"a"}\n', '{"type":"text","text":"b"}\n', '{"type":"done","stopReason":"end","message":null}\n'], 20),
    });
    const error = await cancelled.then(() => null, (e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).code).toBe("aborted");
  });
});

describe("what webmail sends", () => {
  it("checks the browser's request", () => {
    expect(parseDraftBody({ action: "draft", instruction: "Say yes", original: { folder: "INBOX", uid: 7 }, extra: "ignored" })).toEqual({
      action: "draft",
      instruction: "Say yes",
      subject: undefined,
      draft: undefined,
      original: { folder: "INBOX", uid: 7 },
    });
    const bad = (input: unknown) => {
      try {
        parseDraftBody(input);
      } catch (err) {
        expect(err).toBeInstanceOf(HttpError);
        return (err as HttpError).code;
      }
      return "accepted";
    };
    expect(bad({ action: "translate" })).toBe("invalid_request");
    expect(bad({ action: "shorter", draft: "  " })).toBe("draft_required");
    expect(bad({ action: "draft" })).toBe("instruction_required");
    expect(bad({ action: "improve", draft: "x".repeat(12_001) })).toBe("too_long");
    expect(bad({ action: "draft", instruction: "x", original: { folder: "INBOX", uid: "7" } })).toBe("invalid_request");
    expect(bad({ action: "draft", instruction: "x", original: { folder: "a\nb", uid: 7 } })).toBe("invalid_request");
  });

  it("keeps the request under the API's size limit, dropping sent examples first and never the person's own draft", () => {
    const big = "é".repeat(20_000);
    const payload = fitPayload(
      { action: "improve", draft: "My draft stays.", instruction: "Keep it short", original: { from: "x@example.com", subject: "s", text: big + big }, sentExamples: [big, big, big] },
      60_000,
    );
    expect(new TextEncoder().encode(JSON.stringify(payload)).length).toBeLessThanOrEqual(60_000);
    expect(payload.draft).toBe("My draft stays.");
    expect(payload.instruction).toBe("Keep it short");
    expect(payload.sentExamples).toBeUndefined();
    expect(payload.original?.text.endsWith("[The rest of this message was left out.]")).toBe(true);
    const small = { action: "draft" as const, instruction: "hi", sentExamples: ["a"] };
    expect(fitPayload(small)).toEqual(small);
  });

  it("clips long text at a word break and says so", () => {
    expect(clip("short", 100)).toBe("short");
    const clipped = clip(`${"word ".repeat(100)}`, 120);
    expect(clipped.length).toBeLessThanOrEqual(120);
    expect(clipped).toMatch(/word\n\[The rest of this message was left out\.\]$/);
  });
});

describe("internalApiStream", () => {
  const TOKEN = "t".repeat(64);
  let server: Server;
  let base = "";
  let reply: (req: IncomingMessage, res: ServerResponse) => void = (_req, res) => res.end();
  let seen: { headers: IncomingMessage["headers"]; body: string; url: string }[] = [];
  const saved = { url: process.env.REXO_API_INTERNAL_URL, token: process.env.REXO_INTERNAL_TOKEN };

  beforeAll(async () => {
    server = createServer((req, res) => {
      let body = "";
      req.on("data", (c: Buffer) => (body += c.toString()));
      req.on("end", () => {
        seen.push({ headers: req.headers, body, url: req.url ?? "" });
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
  beforeEach(() => {
    seen = [];
    process.env.REXO_API_INTERNAL_URL = base;
    process.env.REXO_INTERNAL_TOKEN = TOKEN;
  });
  afterEach(() => {
    for (const [key, value] of [["REXO_API_INTERNAL_URL", saved.url], ["REXO_INTERNAL_TOKEN", saved.token]] as const) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  it("passes the stream through with the token and mailbox headers", async () => {
    reply = (_req, res) => {
      res.writeHead(200, { "content-type": "application/x-ndjson" });
      res.write('{"type":"text","text":"Hi"}\n');
      res.end('{"type":"done","stopReason":"end","message":null}\n');
    };
    const response = await internalApiStream("Hana@Example.org", "/ai/draft", { action: "draft", instruction: "hi" }, new AbortController().signal);
    expect(await response.text()).toContain('"done"');
    expect(seen[0]?.url).toBe("/api/v1/internal/ai/draft");
    expect(seen[0]?.headers["x-rexo-internal-token"]).toBe(TOKEN);
    expect(seen[0]?.headers["x-rexo-mailbox"]).toBe("hana@example.org");
    expect(JSON.parse(seen[0]?.body ?? "")).toEqual({ action: "draft", instruction: "hi" });
  });

  it("throws the API's refusal as an InternalApiError before any streaming", async () => {
    reply = (_req, res) => {
      res.writeHead(429, { "content-type": "application/json", "retry-after": "3600" });
      res.end(JSON.stringify({ error: { code: "ai_limit_reached", message: "Your organisation has used its AI drafting allowance for this month." } }));
    };
    const error = await internalApiStream("hana@example.org", "/ai/draft", {}, new AbortController().signal).then(() => null, (e: unknown) => e);
    expect(error).toBeInstanceOf(InternalApiError);
    expect(error).toMatchObject({ status: 429, code: "ai_limit_reached", headers: { "retry-after": "3600" } });

    reply = (_req, res) => {
      res.writeHead(403, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: { code: "ai_disabled", message: "AI drafting is not switched on for your domain." } }));
    };
    await expect(internalApiStream("hana@example.org", "/ai/draft", {}, new AbortController().signal)).rejects.toMatchObject({ status: 403, code: "ai_disabled" });
  });

  it("is unavailable without a token, and never sends one it does not have", async () => {
    delete process.env.REXO_INTERNAL_TOKEN;
    await expect(internalApiStream("hana@example.org", "/ai/draft", {}, new AbortController().signal)).rejects.toMatchObject({ status: 503, code: "internal_api_unavailable" });
    expect(seen).toHaveLength(0);
  });
});
