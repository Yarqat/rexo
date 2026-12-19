import { describe, expect, it } from "vitest";
import { RESET_COMMAND, RESET_HELP_URL, resetLinkFor, tokenFromHash } from "./password-reset";

describe("password reset helpers", () => {
  it("names the server command and the guide's section", () => {
    expect(RESET_COMMAND).toBe("sudo rexo reset-admin-password");
    expect(RESET_HELP_URL).toBe("https://rexo.email/docs/troubleshooting#admin-password");
  });

  it("builds the link from the panel's own address, with the token after #", () => {
    const token = "a".repeat(43);
    expect(resetLinkFor("https://mail.example.org", token)).toBe(`https://mail.example.org/admin/reset-password#${token}`);
    expect(resetLinkFor("http://localhost:3100/", token)).toBe(`http://localhost:3100/admin/reset-password#${token}`);
  });

  it("reads only something shaped like a token from the address bar", () => {
    const token = "Abc-_123".repeat(6);
    expect(tokenFromHash(`#${token}`)).toBe(token);
    expect(tokenFromHash(token)).toBe(token);
    expect(tokenFromHash("")).toBeNull();
    expect(tokenFromHash("#short")).toBeNull();
    expect(tokenFromHash(`#${"x".repeat(201)}`)).toBeNull();
    expect(tokenFromHash("#<script>alert(1)</script>aaaaaaaaaaaaa")).toBeNull();
  });
});
