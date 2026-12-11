import type { MessageStructureObject } from "imapflow";
import { describe, expect, it } from "vitest";
import { contentDisposition, downloadHeaders, safeDownloadType } from "@/lib/server/download";
import { buildSearch, hasSearch } from "@/lib/server/imap";
import { decodeBodyFragment, makePreview, readHeader, summariseStructure } from "@/lib/server/mime";
import { cleanContentType, cleanFilename } from "@/lib/server/uploads";

describe("summariseStructure", () => {
  it("treats a single-part message as part 1", () => {
    const s = summariseStructure({ type: "text/plain", encoding: "7bit", size: 12, parameters: { charset: "us-ascii" } });
    expect(s.text).toEqual({ part: "1", encoding: "7bit", charset: "us-ascii", size: 12 });
    expect(s.html).toBeNull();
    expect(s.attachments).toEqual([]);
  });

  it("finds both bodies, inline images and attachments in a typical rich message", () => {
    const structure: MessageStructureObject = {
      type: "multipart/mixed",
      childNodes: [
        {
          part: "1",
          type: "multipart/related",
          childNodes: [
            {
              part: "1.1",
              type: "multipart/alternative",
              childNodes: [
                { part: "1.1.1", type: "text/plain", encoding: "quoted-printable", size: 100, parameters: { charset: "UTF-8" } },
                { part: "1.1.2", type: "text/html", encoding: "base64", size: 900, parameters: { charset: "utf-8" } },
              ],
            },
            { part: "1.2", type: "image/png", encoding: "base64", size: 2048, id: "<logo@example.org>", disposition: "inline", dispositionParameters: { filename: "logo.png" } },
          ],
        },
        { part: "2", type: "application/pdf", encoding: "base64", size: 50_000, disposition: "attachment", dispositionParameters: { filename: "lease-signed.pdf" } },
        { part: "3", type: "text/plain", encoding: "base64", size: 30, disposition: "attachment", dispositionParameters: { filename: "notes.txt" } },
      ],
    };
    const s = summariseStructure(structure);
    expect(s.text?.part).toBe("1.1.1");
    expect(s.html?.part).toBe("1.1.2");
    expect(s.inline).toEqual([{ part: "1.2", filename: "logo.png", contentType: "image/png", size: 1536, contentId: "logo@example.org" }]);
    // Sizes are of the decoded file, not of its base64 form.
    expect(s.attachments.map((a) => [a.part, a.filename, a.contentType, a.size])).toEqual([
      ["2", "lease-signed.pdf", "application/pdf", 37_500],
      ["3", "notes.txt", "text/plain", 22],
    ]);
  });

  it("does not mistake a second text part with a file name for the body", () => {
    const s = summariseStructure({
      type: "multipart/mixed",
      childNodes: [
        { part: "1", type: "text/plain", size: 5 },
        { part: "2", type: "text/html", size: 5, parameters: { name: "page.html" } },
        { part: "3", type: "text/plain", size: 5 },
      ],
    });
    expect(s.text?.part).toBe("1");
    expect(s.html).toBeNull();
    expect(s.attachments.map((a) => a.filename)).toEqual(["page.html", "attachment-1.txt"]);
  });

  it("offers an attached message as one file and does not open it up", () => {
    const s = summariseStructure({
      type: "multipart/mixed",
      childNodes: [
        { part: "1", type: "text/plain", size: 5 },
        { part: "2", type: "message/rfc822", size: 900, childNodes: [{ part: "2", type: "text/html", size: 10 }] },
      ],
    });
    expect(s.html).toBeNull();
    expect(s.attachments).toEqual([{ part: "2", filename: "attachment-1.eml", contentType: "message/rfc822", size: 900 }]);
  });

  it("decodes encoded file names", () => {
    const s = summariseStructure({ type: "multipart/mixed", childNodes: [{ part: "1", type: "application/pdf", disposition: "attachment", dispositionParameters: { filename: "=?UTF-8?B?UmVjaG51bmcgw5xiZXJzaWNodC5wZGY=?=" } }] });
    expect(s.attachments[0]!.filename).toBe("Rechnung Übersicht.pdf");
  });

  it("copes with a missing structure", () => {
    expect(summariseStructure(undefined)).toEqual({ text: null, html: null, attachments: [], inline: [] });
  });
});

describe("decodeBodyFragment", () => {
  it("decodes quoted-printable, including a fragment cut in the middle of an escape", () => {
    expect(decodeBodyFragment(Buffer.from("Gr=C3=BC=C3=9Fe aus K=C3=B6ln,=\r\n bis bald"), "quoted-printable", "utf-8")).toBe("Grüße aus Köln, bis bald");
    expect(decodeBodyFragment(Buffer.from("caf=C3=A9 =C3"), "quoted-printable", "utf-8")).toContain("café");
    expect(decodeBodyFragment(Buffer.from("half ="), "quoted-printable", "utf-8")).toBe("half ");
  });

  it("decodes base64, including a fragment cut at an awkward length", () => {
    const encoded = Buffer.from("Hello from the other side of the world").toString("base64");
    expect(decodeBodyFragment(Buffer.from(`${encoded.slice(0, 20)}\r\n${encoded.slice(20)}`), "base64", "utf-8")).toBe("Hello from the other side of the world");
    expect(decodeBodyFragment(Buffer.from(encoded.slice(0, 13)), "base64", "utf-8")).toBe("Hello fro");
  });

  it("converts other character sets", () => {
    expect(decodeBodyFragment(Buffer.from([0x47, 0x72, 0xfc, 0xdf, 0x65]), "8bit", "iso-8859-1")).toBe("Grüße");
    expect(decodeBodyFragment(Buffer.from("=93quoted=94", "latin1"), "quoted-printable", "windows-1252")).toBe("“quoted”");
  });

  it("never throws on an unknown character set or rubbish", () => {
    expect(decodeBodyFragment(Buffer.from("plain"), "7bit", "x-unknown-charset")).toBe("plain");
    expect(() => decodeBodyFragment(Buffer.from([0xff, 0xfe, 0x00]), "base64", "utf-8")).not.toThrow();
  });
});

describe("makePreview", () => {
  it("makes one tidy line and leaves out quoted text", () => {
    expect(makePreview("Half ten works.\r\nI'll bring the numbers.\r\n\r\n> On Monday you wrote:\r\n> When?", false)).toBe("Half ten works. I'll bring the numbers.");
  });

  it("strips markup from an HTML body, even when it was cut mid-tag", () => {
    expect(makePreview('<html><head><style>p{color:red}</style></head><body><p>Both pages are in the PDF.</p><p>Keys on the 3rd.</p><a href="https://exa', true)).toBe("Both pages are in the PDF. Keys on the 3rd.");
  });

  it("shortens long text", () => {
    const preview = makePreview("word ".repeat(200), false, 50);
    expect(preview.length).toBeLessThanOrEqual(50);
    expect(preview.endsWith("…")).toBe(true);
  });

  it("never returns markup", () => {
    expect(makePreview("<img src=x onerror=alert(1)><script>alert(1)</script>Hi", true)).toBe("Hi");
  });
});

describe("readHeader", () => {
  const block = Buffer.from("Subject: Hello\r\nReferences: <a@example.org>\r\n <b@example.org>\r\n\t<c@example.org>\r\nX-Other: 1\r\n\r\n");

  it("reads a folded header in full", () => {
    expect(readHeader(block, "references")).toBe("<a@example.org> <b@example.org> <c@example.org>");
    expect(readHeader(block, "Subject")).toBe("Hello");
  });

  it("returns nothing for a header that is not there", () => {
    expect(readHeader(block, "in-reply-to")).toBe("");
    expect(readHeader(undefined, "references")).toBe("");
  });
});

describe("downloads", () => {
  it("writes a Content-Disposition that keeps the real name and cannot be broken out of", () => {
    expect(contentDisposition("lease-signed.pdf", false)).toBe("attachment; filename=\"lease-signed.pdf\"; filename*=UTF-8''lease-signed.pdf");
    expect(contentDisposition("Rechnung Übersicht.pdf", false)).toBe("attachment; filename=\"Rechnung _bersicht.pdf\"; filename*=UTF-8''Rechnung%20%C3%9Cbersicht.pdf");
    const hostile = contentDisposition('a".html\r\nSet-Cookie: x=1; "b\\.pdf', false);
    expect(hostile).not.toMatch(/[\r\n]/);
    expect(hostile.match(/"/g)).toHaveLength(2);
    expect(hostile.startsWith("attachment; ")).toBe(true);
  });

  it("removes path parts and invisible characters from file names", () => {
    expect(cleanFilename("../../etc/passwd")).toBe("_.._etc_passwd");
    expect(cleanFilename("C:\\Users\\x\\report.pdf")).toBe("C:_Users_x_report.pdf");
    expect(cleanFilename("invoice\u0000.pdf")).toBe("invoice.pdf");
    expect(cleanFilename("   ")).toBe("attachment");
    expect(cleanFilename(".htaccess")).toBe("htaccess");
  });

  it("never announces a type the browser would run", () => {
    for (const type of ["text/html", "TEXT/HTML; charset=utf-8", "image/svg+xml", "application/xhtml+xml", "text/xml", "application/javascript", "message/rfc822"]) {
      expect(safeDownloadType(type), type).toBe("application/octet-stream");
    }
    expect(safeDownloadType("application/pdf")).toBe("application/pdf");
    expect(cleanContentType("not a type")).toBe("application/octet-stream");
    expect(cleanContentType("text/html\r\nX-Injected: 1")).toBe("application/octet-stream");
  });

  it("shows only plain pictures inline, and sandboxes every download", () => {
    const picture = downloadHeaders("photo.png", "image/png", true, 10);
    expect(picture["content-disposition"]).toMatch(/^inline; /);
    expect(picture["content-type"]).toBe("image/png");

    for (const type of ["text/html", "image/svg+xml", "application/pdf"]) {
      const headers = downloadHeaders("file", type, true, 10);
      expect(headers["content-disposition"], type).toMatch(/^attachment; /);
      expect(headers["x-content-type-options"]).toBe("nosniff");
      expect(headers["content-security-policy"]).toContain("sandbox");
    }
    expect(downloadHeaders("page.html", "text/html", false, 10)["content-type"]).toBe("application/octet-stream");
  });
});

describe("buildSearch", () => {
  it("maps the search form to IMAP search keys", () => {
    const s = buildSearch({ text: "lease", from: "amara@example.org", to: "hana@example.org", subject: "signed", body: "keys", since: "2026-11-01", before: "2026-11-05", unread: true, flagged: true });
    // A plain word in the search box matches the subject, the sender or the body.
    expect(s).toMatchObject({
      or: [{ subject: "lease" }, { from: "lease" }, { body: "lease" }],
      from: "amara@example.org",
      to: "hana@example.org",
      subject: "signed",
      body: "keys",
      seen: false,
      flagged: true,
    });
    expect((s.since as Date).toISOString()).toBe("2026-11-01T00:00:00.000Z");
    // "Until the 5th" includes the 5th.
    expect((s.before as Date).toISOString()).toBe("2026-11-06T00:00:00.000Z");
  });

  it("leaves out empty fields and strips line breaks", () => {
    expect(buildSearch({ text: "  ", from: "a\r\nb" })).toEqual({ from: "a b" });
    expect(hasSearch({ text: "", unread: false })).toBe(false);
    expect(hasSearch({ flagged: true })).toBe(true);
    expect(hasSearch(undefined)).toBe(false);
  });

  it("refuses a date that is not a date", () => {
    expect(() => buildSearch({ since: "yesterday" })).toThrow();
    expect(() => buildSearch({ before: "2026-13-45" })).toThrow();
  });
});
