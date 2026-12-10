import { describe, expect, it } from "vitest";
import { formatAddress, formatAddressList, normaliseAddress, normaliseLogin, parseRecipients } from "@/lib/server/addresses";

describe("normaliseAddress", () => {
  it("accepts ordinary addresses and lowercases the domain", () => {
    expect(normaliseAddress("Hana.Novak+lists@Example.ORG")).toBe("Hana.Novak+lists@example.org");
    expect(normaliseAddress("  a@b.co  ")).toBe("a@b.co");
    expect(normaliseAddress("o'brien@example.org")).toBe("o'brien@example.org");
  });

  it("converts international domains to their ASCII form", () => {
    expect(normaliseAddress("info@bücher.example")).toBe("info@xn--bcher-kva.example");
  });

  it("refuses things that are not one address", () => {
    for (const bad of [
      "", "hana", "hana@", "@example.org", "hana@example", "hana@@example.org", "hana @example.org", "hana@exa mple.org",
      "hana@example..org", "hana@-example.org", "hana@example.org.", ".hana@example.org", "hana.@example.org", "ha..na@example.org",
      "hana@example.org\r\nBcc: evil@example.com", "hana@example.org\nx", "ha\0na@example.org", "hana<x>@example.org",
      '"quoted local"@example.org', "hana@[127.0.0.1]", `${"a".repeat(65)}@example.org`, `a@${"b".repeat(250)}.org`,
    ]) {
      expect(normaliseAddress(bad), JSON.stringify(bad)).toBeNull();
    }
  });

  it("lowercases the whole address for sign-in", () => {
    expect(normaliseLogin(" Hana@Example.org ")).toBe("hana@example.org");
    expect(normaliseLogin("not an address")).toBeNull();
  });
});

describe("parseRecipients", () => {
  it("parses bare addresses separated by commas or semicolons", () => {
    const result = parseRecipients("hana@example.org, lukas@example.org; mei@example.com");
    expect(result.invalid).toEqual([]);
    expect(result.valid.map((a) => a.address)).toEqual(["hana@example.org", "lukas@example.org", "mei@example.com"]);
    expect(result.valid.every((a) => a.name === "")).toBe(true);
  });

  it("parses display names, including quoted names with commas", () => {
    const result = parseRecipients('Hana Novak <hana@example.org>, "Brandt, Lukas" <lukas@example.org>, <mei@example.com>');
    expect(result.valid).toEqual([
      { name: "Hana Novak", address: "hana@example.org" },
      { name: "Brandt, Lukas", address: "lukas@example.org" },
      { name: "", address: "mei@example.com" },
    ]);
  });

  it("reports what could not be understood instead of dropping it silently", () => {
    const result = parseRecipients("hana@example.org, lukas, mei@nowhere, Dawit <dawit@>");
    expect(result.valid.map((a) => a.address)).toEqual(["hana@example.org"]);
    expect(result.invalid).toHaveLength(3);
    expect(result.invalid).toContain("lukas");
  });

  it("removes repeated addresses, ignoring case", () => {
    expect(parseRecipients("hana@example.org, Hana <HANA@EXAMPLE.ORG>").valid).toHaveLength(1);
  });

  it("flattens group syntax to its members", () => {
    expect(parseRecipients("Team: hana@example.org, lukas@example.org;").valid.map((a) => a.address)).toEqual(["hana@example.org", "lukas@example.org"]);
  });

  it("handles empty input", () => {
    expect(parseRecipients("")).toEqual({ valid: [], invalid: [] });
    expect(parseRecipients(" , ; ")).toEqual({ valid: [], invalid: [] });
  });

  it("refuses input with line breaks outright, so no header can be smuggled in", () => {
    const result = parseRecipients("hana@example.org\r\nBcc: evil@example.com");
    expect(result.valid).toEqual([]);
    expect(result.invalid).toHaveLength(1);
    expect(parseRecipients("a@example.org\nb@example.org").valid).toEqual([]);
  });

  it("never yields an address containing a line break or angle bracket", () => {
    for (const input of ['"x\r\ny" <hana@example.org>', "hana@example.org <lukas@example.org>", "<<hana@example.org>>", "hana@example.org>,<evil@example.com"]) {
      for (const a of parseRecipients(input).valid) {
        expect(a.address).not.toMatch(/[\r\n<>\s]/);
        expect(a.name).not.toMatch(/[\r\n]/);
      }
    }
  });
});

describe("formatAddress", () => {
  it("writes a name and address the way people expect", () => {
    expect(formatAddress({ name: "Hana Novak", address: "hana@example.org" })).toBe("Hana Novak <hana@example.org>");
    expect(formatAddress({ name: "", address: "hana@example.org" })).toBe("hana@example.org");
    expect(formatAddress({ name: "hana@example.org", address: "hana@example.org" })).toBe("hana@example.org");
  });

  it("quotes names that need it, and the result parses back to the same thing", () => {
    const original = [
      { name: "Brandt, Lukas", address: "lukas@example.org" },
      { name: 'Mei "The Fixer" Chen', address: "mei@example.com" },
      { name: "Dr. Dawit", address: "dawit@example.org" },
    ];
    expect(parseRecipients(formatAddressList(original)).valid).toEqual(original);
  });
});
