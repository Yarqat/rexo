import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { canInline, dataUrlToFile, fitWithin, outputType, renamedFor, shouldResize } from "@/lib/client/images";
import { buildMessage } from "@/lib/server/compose";
import type { RawMessage } from "@/lib/server/imap";
import { htmlWithContentIds, loadInlineImages, referencedUploadIds, restoreInlineImages } from "@/lib/server/inline-images";
import { toDetail } from "@/lib/server/message-view";
import { readHeader, summariseStructure, type InlinePart } from "@/lib/server/mime";
import { sanitizeComposeHtml } from "@/lib/server/sanitize";
import { readUpload, saveUploadBuffer } from "@/lib/server/uploads";
import { composeImageUrl, findByContentId, normaliseContentId, uploadIdFromSrc } from "@/lib/shared/inline-images";
import type { ComposePayload, Settings } from "@/lib/shared/types";
import { TEST_SECRET } from "./helpers/redis";

const session = { address: "hana@example.org", password: "correct-password" };
const settings: Settings = { displayName: "Hana Novak", signature: "", theme: "system", density: "comfortable" };
// A real 1x1 PNG, so the bytes in the message can be checked exactly.
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGD4DwABBAEAwS2OUAAAAABJRU5ErkJggg==", "base64");

function payload(overrides: Partial<ComposePayload> = {}): ComposePayload {
  return { to: "lukas@example.com", cc: "", bcc: "", subject: "Site photos", format: "html", html: "", text: "", uploads: [], ...overrides };
}

let uploadDir: string;

beforeAll(async () => {
  uploadDir = await fs.mkdtemp(path.join(os.tmpdir(), "rexo-webmail-inline-test-"));
  process.env.WEBMAIL_UPLOAD_DIR = uploadDir;
  process.env.REXO_SECRET_KEY = TEST_SECRET;
});

afterAll(async () => {
  await fs.rm(uploadDir, { recursive: true, force: true });
});

/** Splits a built message into its MIME parts' header blocks and bodies, enough to inspect them. */
function parts(raw: Buffer): Array<{ head: string; body: string }> {
  const text = raw.toString("latin1");
  const boundaries = [...text.matchAll(/boundary="?([^";\r\n]+)"?/g)].map((m) => m[1]!);
  let pieces = [text];
  for (const b of boundaries) pieces = pieces.flatMap((p) => p.split(`--${b}`));
  return pieces
    .map((p) => p.replace(/^\r\n/, ""))
    .filter((p) => p.includes("\r\n\r\n"))
    .map((p) => ({ head: p.slice(0, p.indexOf("\r\n\r\n")), body: p.slice(p.indexOf("\r\n\r\n") + 4) }));
}

describe("editor image addresses", () => {
  it("recognises only our own upload path, relative or absolute", () => {
    const id = "abcdefghijklmnopqrstuv";
    expect(uploadIdFromSrc(composeImageUrl(id))).toBe(id);
    expect(uploadIdFromSrc(`https://mail.example.org/mailapi/compose-images?id=${id}`)).toBe(id);
    expect(uploadIdFromSrc(`/mailapi/compose-images?id=${id}&x=1`)).toBeNull();
    expect(uploadIdFromSrc(`/mailapi/compose-images?id=../../etc/passwd`)).toBeNull();
    expect(uploadIdFromSrc("https://tracker.example/x.png")).toBeNull();
    expect(uploadIdFromSrc(`/mailapi/attachment?id=${id}`)).toBeNull();
  });

  it("keeps the person's own pictures in compose HTML and drops every other image", () => {
    const id = "abcdefghijklmnopqrstuv";
    const html = sanitizeComposeHtml(
      `<p>Look</p><img src="${composeImageUrl(id)}" alt="Roof" onerror="x()" style="max-width:100%;position:fixed"><img src="https://tracker.example/p.gif"><img src="data:image/png;base64,AAAA"><img src="cid:other@example.org">`,
    );
    expect(html).toBe(`<p>Look</p><img src="${composeImageUrl(id)}" alt="Roof" style="max-width:100%" />`);
    expect(referencedUploadIds(`${html}${html}`)).toEqual([id]);
  });
});

describe("building a message with pictures in the body", () => {
  it("sends each picture once as a related part with a Content-ID the HTML refers to", async () => {
    const photo = await saveUploadBuffer(session.address, "roof.png", "image/png", PNG);
    const html = `<p>The roof:</p><img src="${composeImageUrl(photo.id)}" alt="Roof"><p>And again</p><img src="${composeImageUrl(photo.id)}">`;
    const built = await buildMessage(session, settings, payload({ html }), { draft: false });
    const raw = built.wire.toString("latin1");

    expect(raw).toMatch(/Content-Type: multipart\/related/);
    expect(raw).toMatch(/Content-Type: multipart\/alternative/);
    const all = parts(built.wire);
    const image = all.filter((p) => /Content-Type: image\/png/i.test(p.head));
    expect(image).toHaveLength(1);
    const cid = readHeader(image[0]!.head, "content-id").replace(/^<|>$/g, "");
    expect(cid).toMatch(/^[A-Za-z0-9_-]+@example\.org$/);
    expect(readHeader(image[0]!.head, "content-disposition")).toMatch(/^inline/);
    expect(Buffer.from(image[0]!.body.replace(/\s+/g, ""), "base64").equals(PNG)).toBe(true);

    const htmlPart = all.find((p) => /Content-Type: text\/html/i.test(p.head))!;
    const decoded = htmlPart.body.replace(/=\r\n/g, "").replace(/=3D/g, "=");
    expect(decoded.match(new RegExp(`src="cid:${cid}"`, "g"))).toHaveLength(2);
    // Nothing in the sent message points back at the webmail.
    expect(raw).not.toContain("compose-images");
    // The upload is cleaned up after sending along with attachments.
    expect(built.uploads.map((u) => u.id)).toContain(photo.id);
  });

  it("keeps the Sent copy and the copy on the wire identical apart from Bcc", async () => {
    const photo = await saveUploadBuffer(session.address, "a.png", "image/png", PNG);
    const built = await buildMessage(session, settings, payload({ bcc: "boss@example.net", html: `<img src="${composeImageUrl(photo.id)}">` }), { draft: false });
    expect(built.stored.toString("latin1").replace(/^Bcc: .*\r\n/m, "")).toBe(built.wire.toString("latin1"));
  });

  it("counts pictures towards the attachment limit", async () => {
    process.env.WEBMAIL_MAX_ATTACHMENT_MB = "1";
    try {
      const file = await saveUploadBuffer(session.address, "big.bin", "application/octet-stream", Buffer.alloc(700 * 1024));
      const picture = await saveUploadBuffer(session.address, "big.png", "image/png", Buffer.concat([PNG, Buffer.alloc(400 * 1024)]));
      const html = `<img src="${composeImageUrl(picture.id)}">`;
      await expect(buildMessage(session, settings, payload({ html }), { draft: false })).resolves.toBeDefined();
      await expect(buildMessage(session, settings, payload({ html, uploads: [file.id] }), { draft: false })).rejects.toMatchObject({
        status: 413,
        message: expect.stringContaining("attachments and pictures"),
      });
    } finally {
      delete process.env.WEBMAIL_MAX_ATTACHMENT_MB;
    }
  });

  it("refuses another mailbox's upload, a missing one, or a file that is not a picture", async () => {
    const theirs = await saveUploadBuffer("lukas@example.com", "theirs.png", "image/png", PNG);
    const pdf = await saveUploadBuffer(session.address, "doc.pdf", "application/pdf", Buffer.from("%PDF-1.4"));
    const send = (id: string) => buildMessage(session, settings, payload({ html: `<img src="${composeImageUrl(id)}">` }), { draft: false });
    await expect(send(theirs.id)).rejects.toMatchObject({ code: "image_missing" });
    await expect(send("AAAAAAAAAAAAAAAAAAAAAA")).rejects.toMatchObject({ code: "image_missing" });
    await expect(send(pdf.id)).rejects.toMatchObject({ code: "image_type" });
  });

  it("saves a draft without a picture that has gone, rather than not saving it", async () => {
    const built = await buildMessage(session, settings, payload({ html: `<p>Hi</p><img src="${composeImageUrl("AAAAAAAAAAAAAAAAAAAAAA")}">` }), { draft: true });
    expect(built.stored.toString("latin1")).not.toMatch(/multipart\/related|cid:/);
  });

  it("sends plain text messages without any pictures", async () => {
    const photo = await saveUploadBuffer(session.address, "x.png", "image/png", PNG);
    const built = await buildMessage(session, settings, payload({ format: "text", text: "Hello", html: `<img src="${composeImageUrl(photo.id)}">` }), { draft: false });
    expect(built.wire.toString("latin1")).not.toMatch(/image\/png|multipart\/related/);
  });

  it("rewrites editor addresses to cid: and drops pictures it has no part for", async () => {
    const photo = await saveUploadBuffer(session.address, "y.png", "image/png", PNG);
    const images = await loadInlineImages(session.address, `<img src="${composeImageUrl(photo.id)}">`);
    const out = htmlWithContentIds(`<img src="${composeImageUrl(photo.id)}" alt="y"><img src="${composeImageUrl("BBBBBBBBBBBBBBBBBBBBBB")}">`, images);
    expect(out).toBe(`<img src="cid:${images[0]!.cid}" alt="y" />`);
  });
});

describe("reopening a draft with pictures", () => {
  it("copies each picture back into the upload area and points the editor at the copy", async () => {
    const parts: InlinePart[] = [
      { part: "1.2", filename: "roof.png", contentType: "image/png", size: PNG.length, contentId: "Roof.1@example.org" },
      { part: "1.3", filename: "unused.png", contentType: "image/png", size: PNG.length, contentId: "unused@example.org" },
    ];
    const downloaded: string[] = [];
    const result = await restoreInlineImages(session.address, '<p>See</p><img src="cid:roof.1%40example.org" alt="Roof"><img src="https://tracker.example/x.png">', parts, async (p) => {
      downloaded.push(p.part);
      return PNG;
    });
    expect(downloaded).toEqual(["1.2"]);
    expect(result.images).toHaveLength(1);
    expect(result.html).toBe(`<p>See</p><img src="${composeImageUrl(result.images[0]!.id)}" alt="Roof" />`);
    expect(result.used).toEqual(new Set(["1.2"]));
    expect((await readUpload(session.address, result.images[0]!.id))?.body.equals(PNG)).toBe(true);
  });
});

describe("showing pictures from a message's own parts", () => {
  function raw(html: string, structure: Parameters<typeof summariseStructure>[0]): RawMessage {
    return {
      summary: { folder: "INBOX", uid: 7, messageId: "m@example.org", threadId: "", subject: "", from: [], to: [], cc: [], date: "", size: 0, flags: { seen: true, flagged: false, answered: false, forwarded: false, draft: false }, preview: "", hasAttachments: false },
      structure: summariseStructure(structure),
      inReplyTo: "",
      references: [],
      bcc: [],
      replyTo: [],
      listUnsubscribe: "",
      listUnsubscribePost: "",
      rawHtml: html,
      text: "",
    };
  }

  const structure = {
    type: "multipart/related",
    childNodes: [
      { part: "1", type: "text/html", size: 100 },
      // Some mail apps mark pictures in the body as attachments; the Content-ID still ties them to the HTML.
      { part: "2", type: "image/jpeg", encoding: "base64", size: 400, id: "<Photo@Example.org>", disposition: "attachment", dispositionParameters: { filename: "photo.jpg" } },
      { part: "3", type: "image/png", encoding: "base64", size: 400, id: "<spare@example.org>", disposition: "inline" },
    ],
  };

  it("serves them through the attachment route without needing Load images", () => {
    const detail = toDetail(session.address, raw('<p>Hi</p><img src="cid:photo%40example.org">', structure), "block");
    expect(detail.html).toContain('src="/mailapi/attachment?folder=INBOX&amp;uid=7&amp;cid=Photo%40Example.org"');
    expect(detail.hasRemoteImages).toBe(false);
    // The picture the body does not use is offered as an attachment instead of vanishing.
    expect(detail.attachments.map((a) => a.part)).toEqual(["3"]);
  });

  it("matches Content-IDs exactly first, then ignoring case and URL encoding", () => {
    const list = [
      { contentId: "a@x", part: "1" },
      { contentId: "A@x", part: "2" },
    ];
    expect(findByContentId(list, "cid:A%40x")?.part).toBe("2");
    expect(findByContentId(list, "a@X")?.part).toBe("1");
    expect(findByContentId(list, "")).toBeUndefined();
    expect(normaliseContentId("<part1.abc@example.org>")).toBe("part1.abc@example.org");
    expect(normaliseContentId(" cid:part1%2Eabc@example.org ")).toBe("part1.abc@example.org");
    // A broken escape is compared as written rather than failing.
    expect(normaliseContentId("cid:100%@example.org")).toBe("100%@example.org");
  });
});

describe("pictures prepared in the browser", () => {
  it("scales very large pictures to fit, keeping their shape", () => {
    expect(fitWithin(4000, 3000)).toEqual({ width: 2000, height: 1500, scaled: true });
    expect(fitWithin(1000, 6000)).toEqual({ width: 333, height: 2000, scaled: true });
    expect(fitWithin(1200, 800)).toEqual({ width: 1200, height: 800, scaled: false });
    expect(fitWithin(0, 100).scaled).toBe(false);
  });

  it("only redraws pictures worth redrawing, and never an animated GIF", () => {
    expect(shouldResize({ type: "image/jpeg", size: 3_000_000 }, 1000, 800)).toBe(true);
    expect(shouldResize({ type: "image/png", size: 200_000 }, 3000, 2000)).toBe(true);
    expect(shouldResize({ type: "image/jpeg", size: 200_000 }, 1000, 800)).toBe(false);
    expect(shouldResize({ type: "image/gif", size: 9_000_000 }, 4000, 4000)).toBe(false);
    expect(shouldResize({ type: "image/heic", size: 9_000_000 }, 4000, 4000)).toBe(false);
  });

  it("keeps PNG as PNG (it may have transparent parts) and turns photos into JPEG", () => {
    expect(outputType("image/png")).toBe("image/png");
    expect(outputType("image/webp")).toBe("image/jpeg");
    expect(outputType("image/jpeg")).toBe("image/jpeg");
    expect(renamedFor("IMG_0001.HEIC.webp", "image/jpeg")).toBe("IMG_0001.HEIC.jpg");
    expect(renamedFor(".png", "image/png")).toBe("picture.png");
  });

  it("knows which pictures can go in the body and turns pasted data into a file", async () => {
    expect(canInline({ type: "image/webp" })).toBe(true);
    expect(canInline({ type: "image/svg+xml" })).toBe(false);
    const file = dataUrlToFile(`data:image/png;base64,${PNG.toString("base64")}`);
    expect(file?.type).toBe("image/png");
    expect(file?.name).toBe("pasted-picture.png");
    expect(Buffer.from(await file!.arrayBuffer()).equals(PNG)).toBe(true);
    expect(dataUrlToFile("data:image/svg+xml;base64,PHN2Zz4=")).toBeNull();
    expect(dataUrlToFile("https://example.org/a.png")).toBeNull();
  });
});
