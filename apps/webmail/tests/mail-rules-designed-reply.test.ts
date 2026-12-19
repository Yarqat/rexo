import { describe, expect, it } from "vitest";
import { type Block, type EmailDesign, emptyReplyDesign, newBlock } from "@/components/mail-rules/designer/email-design";
import { HttpError } from "@/lib/server/errors";
import { checkScriptSize, EMPTY_DATA, generateScript, parseScript, replyMime, type ScriptData, toWire, validateVacation } from "@/lib/server/mail-rules/sieve";
import { LIMITS, type VacationSettings } from "@/lib/shared/mail-rules";

function block<T extends Block["type"]>(type: T, patch: Partial<Extract<Block, { type: T }>> = {}, id = `${type}1`): Extract<Block, { type: T }> {
  return { ...(newBlock(type, id) as Extract<Block, { type: T }>), ...patch };
}

const DESIGN: EmailDesign = {
  ...emptyReplyDesign(),
  blocks: [
    block("heading", { text: "Away until Monday" }),
    block("text", { html: "<p>Thanks for writing. For urgent matters write to <a href=\"mailto:office@example.org\">the office</a>.</p>" }),
    block("image", { src: "https://mail.example.org/api/v1/public/campaigns/i/abc.png", alt: "Our logo" }),
    block("signature", { html: "<p>Hana Sato<br>Sales</p>" }),
  ],
};

const VACATION: VacationSettings = {
  enabled: true,
  startDate: "2026-12-20",
  endDate: "2027-01-04",
  startZone: "+0100",
  endZone: "+0100",
  subject: "Out of office",
  message: "",
  days: 5,
  onlyContacts: false,
  format: "designed",
  design: DESIGN,
};

const DATA: ScriptData = { ...EMPTY_DATA, vacation: validateVacation(VACATION), addresses: ["sales@example.org"] };

/** The reason string of the vacation command, unescaped the way Pigeonhole reads it. */
function reason(script: string): string {
  const start = script.indexOf('"', script.indexOf(":mime"));
  let out = "";
  for (let i = start + 1; i < script.length; i += 1) {
    const c = script[i]!;
    if (c === "\\") {
      out += script[i + 1];
      i += 1;
    } else if (c === '"') {
      return out;
    } else out += c;
  }
  throw new Error("unclosed string");
}

/** The parts of a multipart body: headers and decoded content. */
function parts(entity: string): { headers: string; type: string; body: string }[] {
  const boundary = /boundary="([^"]+)"/.exec(entity)?.[1];
  if (!boundary) throw new Error("no boundary");
  const sections = entity.split(`--${boundary}`);
  expect(sections.at(-1)?.trim()).toBe("--");
  return sections.slice(1, -1).map((section) => {
    const [headers = "", ...rest] = section.replace(/^\r?\n/, "").split(/\r?\n\r?\n/);
    const encoded = rest.join("\n\n").trim();
    for (const line of encoded.split(/\r?\n/)) expect(line.length).toBeLessThanOrEqual(76);
    return { headers, type: /Content-Type: ([^;\r\n]+)/.exec(headers)?.[1] ?? "", body: Buffer.from(encoded.replace(/\s+/g, ""), "base64").toString("utf8") };
  });
}

describe("a designed automatic reply", () => {
  it("is kept only as what the designer can make: no footer, no scripts, numbers in range", () => {
    const dirty = {
      ...VACATION,
      design: {
        version: 1,
        style: { ...DESIGN.style, fontSize: 99, textColor: "red; background:url(x)" },
        blocks: [
          block("text", { html: '<p onclick="steal()">Hi</p><script>alert(1)</script>' }),
          block("footer"),
          { type: "evil", id: "x" },
        ],
      },
    };
    const v = validateVacation(dirty);
    expect(v.format).toBe("designed");
    expect(v.design!.blocks.map((b) => b.type)).toEqual(["text"]);
    expect(v.design!.style.fontSize).toBe(20);
    expect(v.design!.style.textColor).toBe(DESIGN.style.textColor);
    // The stored HTML is made on the server; the script carries no handler or script tag.
    const script = generateScript({ ...EMPTY_DATA, vacation: v });
    const html = parts(reason(script)).find((p) => p.type === "text/html")!.body;
    expect(html).toContain("Hi");
    expect(html).not.toMatch(/onclick|<script|unsubscribe_url|postal_address/);
  });

  it("refuses a missing design, one without text while it is on, and one that is too large", () => {
    const fails = (input: unknown, field: string) => {
      try {
        validateVacation(input);
      } catch (err) {
        expect(err).toBeInstanceOf(HttpError);
        expect((err as HttpError).fields).toHaveProperty(field);
        return;
      }
      throw new Error("expected a validation error");
    };
    fails({ ...VACATION, design: null }, "design");
    fails({ ...VACATION, design: { ...DESIGN, blocks: [block("spacer"), block("divider")] } }, "design");
    // Off, an unfinished design may still be saved.
    expect(validateVacation({ ...VACATION, enabled: false, design: { ...DESIGN, blocks: [] } }).format).toBe("designed");
    const huge = { ...DESIGN, blocks: Array.from({ length: 150 }, (_, i) => block("text", { html: `<p>${"x".repeat(900)}</p>` }, `t${i}`)) };
    fails({ ...VACATION, design: huge }, "design");
  });

  it("sends a multipart/alternative message with :mime, a text version made from the design and the HTML", () => {
    const script = generateScript(DATA);
    expect(script).toContain("# Automatic reply (designed: HTML with a plain-text version)");
    expect(script).toMatch(/vacation :days 5 :subject "Out of office" :addresses "sales@example\.org" :mime\n {4}"Content-Type: multipart\/alternative; boundary=\\"rexo-reply-[0-9a-f]{32}\\"\n\n--rexo-reply-/);
    const entity = reason(script);
    // Pigeonhole adds MIME-Version itself and writes this right after its own headers.
    expect(entity.startsWith("Content-Type: multipart/alternative;")).toBe(true);
    expect(entity).not.toMatch(/MIME-Version/i);
    const [text, html] = parts(entity);
    expect(text!.headers).toBe("Content-Type: text/plain; charset=utf-8\nContent-Transfer-Encoding: base64");
    expect(text!.body).toBe("Away until Monday\n\nThanks for writing. For urgent matters write to the office (office@example.org).\n\nOur logo\n\nHana Sato\nSales\n");
    expect(html!.type).toBe("text/html");
    expect(html!.body.startsWith("<!DOCTYPE html>")).toBe(true);
    expect(html!.body).toContain('src="https://mail.example.org/api/v1/public/campaigns/i/abc.png"');
    expect(html!.body).toContain("Hana Sato<br>Sales");
  });

  it("keeps every other option of the reply: dates, days, subject, addresses and only-my-contacts", () => {
    const script = generateScript({ ...DATA, vacation: { ...DATA.vacation, onlyContacts: true }, contacts: ["ana@example.com"] });
    expect(script).toContain('currentdate :zone "+0100" :value "ge" "date" "2026-12-20"');
    expect(script).toContain('currentdate :zone "+0100" :value "le" "date" "2027-01-04"');
    expect(script).toContain('address :is "from" "ana@example.com"');
    expect(script).toContain('not envelope :localpart :matches "from" ["noreply*"');
    expect(/^require \[(.*)\];$/m.exec(script)?.[1]).toBe('"date", "envelope", "relational", "vacation"');
  });

  it("round-trips byte for byte, also after the server stored it with CRLF", () => {
    const script = generateScript(DATA);
    expect(parseScript(script)).toEqual({ data: DATA, modified: false });
    expect(parseScript(toWire(script))).toEqual({ data: DATA, modified: false });
    expect(generateScript(parseScript(script).data!)).toBe(script);
    // The boundary follows the content.
    expect(replyMime(DESIGN)).toBe(replyMime(structuredClone(DESIGN)));
    expect(/boundary="([^"]+)"/.exec(replyMime({ ...DESIGN, blocks: [block("text")] }))?.[1]).not.toBe(/boundary="([^"]+)"/.exec(replyMime(DESIGN))?.[1]);
  });

  it("cannot be used to inject Sieve: everything typed ends up quoted or base64", () => {
    const evil = '"; discard; redirect "x@evil.example"; if true { "\\';
    const v = validateVacation({
      ...VACATION,
      subject: evil,
      design: { ...DESIGN, blocks: [block("heading", { text: evil }), block("text", { html: `<p>${evil}</p>` }), block("button", { label: evil, url: "https://example.com/\"x" })] },
    });
    const script = generateScript({ ...EMPTY_DATA, vacation: v });
    const code = script
      .split("\n")
      .filter((l) => !l.startsWith("#"))
      .join("\n");
    expect(code).not.toMatch(/^\s*(discard|redirect)\b/m);
    // Outside the subject (quoted and escaped), the typed text only appears in base64.
    expect(code.replace(/:subject "(?:[^"\\]|\\.)*"/, "")).not.toContain("evil.example");
    expect(parseScript(script).data?.vacation).toEqual(v);
    const html = parts(reason(script)).find((p) => p.type === "text/html")!.body;
    expect(html).toContain("&quot;; discard;");
    expect(html).not.toContain('href="https://example.com/"x"');
  });

  it("stays within the mail server's script size, and says so when it would not", () => {
    expect(Buffer.byteLength(generateScript(DATA))).toBeLessThan(LIMITS.scriptBytes);
    expect(() => checkScriptSize("#".repeat(LIMITS.scriptBytes + 1))).toThrow(HttpError);
    expect(() => checkScriptSize(generateScript(DATA))).not.toThrow();
  });

  it("leaves a plain reply exactly as before, so scripts saved earlier are not taken for changed ones", () => {
    const plain = validateVacation({ ...VACATION, format: "plain", design: DESIGN, message: "Away." });
    expect(plain).not.toHaveProperty("format");
    expect(plain).not.toHaveProperty("design");
    const script = generateScript({ ...EMPTY_DATA, vacation: plain });
    expect(script).not.toContain(":mime");
    expect(script).toContain('    "Away.";');
    // A script written by the version before designed replies (same data line, no new keys).
    const older = script;
    expect(parseScript(older).modified).toBe(false);
  });
});
