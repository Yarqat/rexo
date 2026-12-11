import type { MessageStructureObject } from "imapflow";
import { beforeAll, describe, expect, it } from "vitest";
import { badgeFor, type MessageDelivery } from "@/lib/shared/delivery";
import type { ComposePayload, Settings } from "@/lib/shared/types";
import { buildMessage, newMessageId, readSignalImage } from "@/lib/server/compose";
import { buildMdn, cleanId, findReportPart, parseDispositionReport } from "@/lib/server/delivery";
import { readHeader } from "@/lib/server/mime";
import { sanitizeEmailHtml } from "@/lib/server/sanitize";
import { TEST_SECRET } from "./helpers/redis";

const session = { address: "hana@example.org", password: "correct-password" };
const settings: Settings = { displayName: "Hana Novak", signature: "", theme: "system", density: "comfortable" };
const SIGNAL = "https://mail.example.org/api/v1/delivery/open/AbCdEfGhIjKlMnOpQrStUvWxYz012345.gif";

function payload(overrides: Partial<ComposePayload> = {}): ComposePayload {
  return { to: "lukas@example.com", cc: "", bcc: "", subject: "Plans", format: "html", html: "<p>Half ten works.</p>", text: "", uploads: [], ...overrides };
}

function headersOf(raw: Buffer): string {
  const text = raw.toString("latin1");
  return text.slice(0, text.indexOf("\r\n\r\n"));
}

beforeAll(() => {
  process.env.REXO_SECRET_KEY = TEST_SECRET;
});

describe("read receipt reports (RFC 8098)", () => {
  it("reads the fields of a disposition notification, folded or not", () => {
    const report = parseDispositionReport(
      [
        "Reporting-UA: mx.example.com; Some Mail App",
        "Original-Recipient: rfc822;lukas@example.com",
        "Final-Recipient: rfc822; Lukas@Example.com",
        "Original-Message-ID:",
        " <k2Jd8s0@example.org>",
        "Disposition: manual-action/MDN-sent-manually;",
        "  displayed",
        "",
      ].join("\r\n"),
    );
    expect(report).toEqual({ originalMessageId: "k2Jd8s0@example.org", finalRecipient: "lukas@example.com", disposition: "displayed" });
  });

  it("knows deleted and other dispositions, and copes with missing fields", () => {
    expect(parseDispositionReport("Final-Recipient: rfc822;a@example.com\nDisposition: automatic-action/MDN-sent-automatically; deleted").disposition).toBe("deleted");
    expect(parseDispositionReport("Disposition: manual-action/MDN-sent-manually; dispatched").disposition).toBe("other");
    expect(parseDispositionReport("garbage")).toEqual({ originalMessageId: null, finalRecipient: null, disposition: "other" });
    expect(parseDispositionReport("Final-Recipient: rfc822;not an address").finalRecipient).toBeNull();
  });

  it("finds the report part in a multipart/report", () => {
    const tree = {
      type: "multipart/report",
      childNodes: [
        { type: "text/plain", part: "1" },
        { type: "message/disposition-notification", part: "2" },
        { type: "text/rfc822-headers", part: "3" },
      ],
    } as unknown as MessageStructureObject;
    expect(findReportPart(tree)).toBe("2");
    expect(findReportPart({ type: "text/plain" } as MessageStructureObject)).toBeNull();
    expect(findReportPart(undefined)).toBeNull();
  });

  it("builds a receipt that other mail apps (and this one) can read back", () => {
    const { raw, messageId } = buildMdn({
      from: { name: "Hana Novak", address: "hana@example.org" },
      to: "lukas@example.com",
      originalMessageId: "orig-1@example.com",
      originalSubject: "Café on Thursday",
      originalDate: "Thu, 10 Dec 2026 09:00:00 +0000",
      hostname: "mail.example.org",
      now: new Date(Date.UTC(2026, 11, 11, 10, 0, 0)),
    });
    const text = raw.toString("utf8");
    const head = headersOf(raw);
    expect(readHeader(head, "to")).toBe("<lukas@example.com>");
    expect(readHeader(head, "from")).toBe("Hana Novak <hana@example.org>");
    expect(readHeader(head, "in-reply-to")).toBe("<orig-1@example.com>");
    expect(readHeader(head, "date")).toBe("Fri, 11 Dec 2026 10:00:00 +0000");
    expect(readHeader(head, "message-id")).toBe(messageId);
    expect(readHeader(head, "content-type")).toMatch(/^multipart\/report; report-type=disposition-notification; boundary="rexo-mdn-/);
    // Non-ASCII subjects are encoded, never sent raw in a header.
    expect(readHeader(head, "subject")).toMatch(/^=\?UTF-8\?Q\?/i);
    expect(/[^\x00-\x7f]/.test(text)).toBe(false);
    const report = text.slice(text.indexOf("Content-Type: message/disposition-notification"));
    expect(parseDispositionReport(report.slice(report.indexOf("\r\n\r\n") + 4))).toEqual({
      originalMessageId: "orig-1@example.com",
      finalRecipient: "hana@example.org",
      disposition: "displayed",
    });
    expect(text).toContain("Disposition: manual-action/MDN-sent-manually; displayed");
  });

  it("keeps header injection out of a receipt", () => {
    const { raw } = buildMdn({
      from: { name: "Hana\r\nBcc: victim@example.net", address: "hana@example.org" },
      to: "lukas@example.com",
      originalMessageId: null,
      originalSubject: "Hi\r\nBcc: victim@example.net",
      originalDate: "",
      hostname: "mail.example.org",
    });
    expect(headersOf(raw)).not.toMatch(/^Bcc:/m);
  });

  it("cleans Message-IDs", () => {
    expect(cleanId("<a@example.org>")).toBe("a@example.org");
    expect(cleanId("")).toBeNull();
    expect(cleanId("a b@example.org")).toBeNull();
  });
});

describe("sending with read receipt and opened signal", () => {
  it("asks for a read receipt to the signed-in mailbox only", async () => {
    const built = await buildMessage(session, settings, payload({ format: "text", text: "Hi" }), { draft: false, readReceipt: true });
    expect(readHeader(headersOf(built.wire), "disposition-notification-to")).toBe("<hana@example.org>");
    expect(readHeader(headersOf(built.stored), "disposition-notification-to")).toBe("<hana@example.org>");
    const plain = await buildMessage(session, settings, payload(), { draft: false });
    expect(readHeader(headersOf(plain.wire), "disposition-notification-to")).toBe("");
    const draft = await buildMessage(session, settings, payload(), { draft: true, readReceipt: true });
    expect(readHeader(headersOf(draft.stored), "disposition-notification-to")).toBe("");
  });

  it("puts the opened signal in the copy that is sent, never in the copy kept in Sent", async () => {
    const messageId = newMessageId(session.address);
    const built = await buildMessage(session, settings, payload(), { draft: false, messageId, readSignalUrl: SIGNAL });
    expect(built.messageId).toBe(messageId);
    const wire = built.wire.toString("latin1").replace(/=\r\n/g, "");
    expect(wire).toContain("delivery/open/AbCdEfGhIjKlMnOpQrStUvWxYz012345.gif");
    expect(built.stored.toString("latin1").replace(/=\r\n/g, "")).not.toContain("delivery/open/");
    // Plain-text messages cannot carry it.
    const text = await buildMessage(session, settings, payload({ format: "text", text: "Hi" }), { draft: false, readSignalUrl: SIGNAL });
    expect(text.wire.toString("latin1")).not.toContain("delivery/open/");
  });

  it("refuses an image address that is not a plain https address", () => {
    expect(() => readSignalImage('https://mail.example.org/x" onload="alert(1)')).toThrow();
    expect(() => readSignalImage("http://mail.example.org/a.gif")).toThrow();
    expect(readSignalImage(SIGNAL)).toContain(`src="${SIGNAL}"`);
  });

  it("keeps blocking such images in incoming mail until the person loads images", () => {
    const html = `<p>Hello</p><img src="${SIGNAL}" width="1" height="1">`;
    const blocked = sanitizeEmailHtml(html, { remoteImages: "block", proxyUrl: (u) => `/mailapi/image?u=${encodeURIComponent(u)}`, cidUrl: () => null });
    expect(blocked.hasRemoteImages).toBe(true);
    expect(blocked.html).not.toContain("delivery/open/");
  });
});

describe("Sent list badge", () => {
  const base: MessageDelivery = { messageId: "a@example.org", recipients: [], receipts: [], readSignal: null };
  const r = (state: "delivered" | "deferred" | "bounced") => ({ address: `${state}@example.net`, origAddress: null, state, at: "", reason: "", detail: "", local: false, events: [] });
  it("shows the worst news first", () => {
    expect(badgeFor(undefined)).toBeNull();
    expect(badgeFor(base)).toBeNull();
    expect(badgeFor({ ...base, recipients: [r("delivered")] })).toBe("delivered");
    expect(badgeFor({ ...base, recipients: [r("delivered"), r("deferred")] })).toBe("deferred");
    expect(badgeFor({ ...base, recipients: [r("deferred"), r("bounced")] })).toBe("bounced");
    expect(badgeFor({ ...base, recipients: [r("delivered")], receipts: [{ recipient: "x", disposition: "displayed", at: "" }] })).toBe("read");
  });
});
