import { describe, expect, it } from "vitest";
import { hasValidCsrfToken, isSameOrigin } from "@/lib/server/csrf";

const h = (values: Record<string, string>) => new Headers(values);

describe("isSameOrigin", () => {
  it("accepts a request from our own pages", () => {
    expect(isSameOrigin(h({ origin: "https://mail.example.org", host: "mail.example.org", "sec-fetch-site": "same-origin" }))).toBe(true);
    expect(isSameOrigin(h({ origin: "https://mail.example.org", host: "mail.example.org" }))).toBe(true);
    expect(isSameOrigin(h({ origin: "http://localhost:3001", host: "localhost:3001" }))).toBe(true);
    expect(isSameOrigin(h({ origin: "https://MAIL.example.org", host: "mail.Example.org" }))).toBe(true);
  });

  it("uses the public name when a proxy passes it along", () => {
    expect(isSameOrigin(h({ origin: "https://mail.example.org", host: "webmail:3001", "x-forwarded-host": "mail.example.org" }))).toBe(true);
  });

  it("refuses a request from another site", () => {
    expect(isSameOrigin(h({ origin: "https://evil.example.com", host: "mail.example.org" }))).toBe(false);
    expect(isSameOrigin(h({ origin: "https://mail.example.org.evil.example.com", host: "mail.example.org" }))).toBe(false);
    expect(isSameOrigin(h({ origin: "https://evil.example.com/?mail.example.org", host: "mail.example.org" }))).toBe(false);
    expect(isSameOrigin(h({ origin: "https://mail.example.org:8443", host: "mail.example.org" }))).toBe(false);
  });

  it("refuses a sibling site on the same domain", () => {
    // Sec-Fetch-Site says "same-site" for another subdomain; that is not us.
    expect(isSameOrigin(h({ origin: "https://mail.example.org", host: "mail.example.org", "sec-fetch-site": "same-site" }))).toBe(false);
    expect(isSameOrigin(h({ origin: "https://mail.example.org", host: "mail.example.org", "sec-fetch-site": "cross-site" }))).toBe(false);
    expect(isSameOrigin(h({ origin: "https://blog.example.org", host: "mail.example.org" }))).toBe(false);
  });

  it("refuses a request that does not say where it came from", () => {
    expect(isSameOrigin(h({ host: "mail.example.org" }))).toBe(false);
    expect(isSameOrigin(h({ origin: "null", host: "mail.example.org" }))).toBe(false);
    expect(isSameOrigin(h({ origin: "not a url", host: "mail.example.org" }))).toBe(false);
    expect(isSameOrigin(h({ origin: "https://mail.example.org" }))).toBe(false);
  });

  it("accepts an origin that was explicitly allowed", () => {
    expect(isSameOrigin(h({ origin: "https://webmail.example.net", host: "mail.example.org" }), ["https://webmail.example.net"])).toBe(true);
    expect(isSameOrigin(h({ origin: "https://other.example.net", host: "mail.example.org" }), ["https://webmail.example.net"])).toBe(false);
  });
});

describe("hasValidCsrfToken", () => {
  const token = "s3ssion-b0und-token-value";

  it("accepts the session's own token", () => {
    expect(hasValidCsrfToken(h({ "x-rexo-csrf": token }), token)).toBe(true);
  });

  it("refuses a missing, empty, wrong or partial token", () => {
    expect(hasValidCsrfToken(h({}), token)).toBe(false);
    expect(hasValidCsrfToken(h({ "x-rexo-csrf": "" }), token)).toBe(false);
    expect(hasValidCsrfToken(h({ "x-rexo-csrf": "another-sessions-token-value" }), token)).toBe(false);
    expect(hasValidCsrfToken(h({ "x-rexo-csrf": token.slice(0, -1) }), token)).toBe(false);
    expect(hasValidCsrfToken(h({ "x-rexo-csrf": `${token}x` }), token)).toBe(false);
  });
});
