import { describe, expect, it } from "vitest";
import { webmailSignInUrl } from "./webmail";

describe("webmail sign-in link", () => {
  it("points at webmail's own sign-in page, outside the panel", () => {
    expect(webmailSignInUrl("hana@example.org")).toBe("/login#address=hana%40example.org");
    expect(webmailSignInUrl("hana@example.org").startsWith("/admin")).toBe(false);
  });

  it("puts the address in the fragment, never the query string", () => {
    const url = new URL(webmailSignInUrl("o'neil+news@example.org"), "https://mail.example.org");
    expect(url.search).toBe("");
    expect(url.pathname).toBe("/login");
    expect(new URLSearchParams(url.hash.slice(1)).get("address")).toBe("o'neil+news@example.org");
  });

  it("escapes characters that would end or split the fragment", () => {
    expect(webmailSignInUrl("a&b=c#d@example.org")).toBe("/login#address=a%26b%3Dc%23d%40example.org");
  });
});
