import { describe, expect, it } from "vitest";
import { HttpError } from "@/lib/server/errors";
import { parseId, parseName, parsePasskeyResponse, parsePassword } from "@/lib/server/identity-input";

function fails(fn: () => unknown): HttpError {
  try {
    fn();
  } catch (err) {
    expect(err).toBeInstanceOf(HttpError);
    return err as HttpError;
  }
  throw new Error("expected a failure");
}

describe("names for app passwords and passkeys", () => {
  it("trims and accepts ordinary names", () => {
    expect(parseName("  Work laptop ")).toBe("Work laptop");
    expect(parseName("Téléphone d'Hana")).toBe("Téléphone d'Hana");
  });

  it("refuses empty, long, multi-line and non-text names with a field message", () => {
    for (const value of [undefined, null, 3, "", "   "]) expect(fails(() => parseName(value)).fields?.name).toMatch(/Enter a name/);
    expect(fails(() => parseName("x".repeat(61))).fields?.name).toMatch(/60/);
    expect(fails(() => parseName("Phone\r\nBcc: x")).status).toBe(400);
    expect(fails(() => parseName("tab\there")).status).toBe(400);
  });
});

describe("ids", () => {
  it("accepts the API's UUIDs only, so nothing else reaches a URL", () => {
    expect(parseId("0b6c1f4e-3a44-4b8e-9b55-2f9a3c1d7e10")).toBe("0b6c1f4e-3a44-4b8e-9b55-2f9a3c1d7e10");
    for (const value of [undefined, "", "../me", "abc/def", "0b6c1f4e?x=1", "%2e%2e", "a".repeat(65), 12]) {
      expect(fails(() => parseId(value)).status).toBe(400);
    }
  });
});

describe("confirmation password", () => {
  it("needs a non-empty string of sensible length", () => {
    expect(parsePassword("hunter2 hunter2")).toBe("hunter2 hunter2");
    expect(fails(() => parsePassword("")).fields?.password).toBeDefined();
    expect(fails(() => parsePassword(undefined)).fields?.password).toBeDefined();
    expect(fails(() => parsePassword("x".repeat(1025))).status).toBe(400);
  });
});

describe("passkey answers from the browser", () => {
  const good = { id: "AbC-_9", rawId: "AbC-_9", type: "public-key", response: { clientDataJSON: "e30" }, clientExtensionResults: {} };

  it("passes a well-formed answer through untouched", () => {
    expect(parsePasskeyResponse(good)).toBe(good);
  });

  it("refuses anything that is not shaped like one", () => {
    for (const value of [
      undefined,
      null,
      "string",
      [good],
      { ...good, id: "not base64url!" },
      { ...good, rawId: undefined },
      { ...good, type: "password" },
      { ...good, response: "x" },
      { ...good, response: [] },
      { ...good, id: "a".repeat(1401) },
    ]) {
      expect(fails(() => parsePasskeyResponse(value)).status).toBe(400);
    }
  });
});
