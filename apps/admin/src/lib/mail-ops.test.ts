import { describe, expect, it } from "vitest";
import type { Relay } from "./api/mail-ops";
import { ApiError } from "./api/client";
import {
  checkMxList,
  checkPort,
  checkRelayHost,
  checkRelayPassword,
  checkRelayUsername,
  checkRetentionDays,
  formatScore,
  heldMailError,
  parseHostList,
  percent,
  relayFormFrom,
  relayFormProblems,
  relayInputFrom,
  tlsResultLabel,
  tokenFromSearch,
} from "./mail-ops";

const saved: Relay = {
  id: "r1",
  scope: "server",
  domainId: null,
  domainName: null,
  host: "smtp.example.net",
  port: 587,
  tlsMode: "starttls",
  username: "apikey",
  passwordSet: true,
  passwordHint: "9xyz",
  enabled: true,
  lastTest: null,
  updatedAt: "2026-12-11T10:00:00.000Z",
};

describe("relay form", () => {
  it("starts empty for a new relay and from the saved values otherwise, never with the password", () => {
    expect(relayFormFrom(null)).toEqual({ host: "", port: "587", tlsMode: "starttls", username: "", password: "", clearCredentials: false, enabled: true });
    expect(relayFormFrom(saved)).toMatchObject({ host: "smtp.example.net", port: "587", username: "apikey", password: "" });
  });

  it("checks the host, port and sign-in fields like the API does", () => {
    expect(checkRelayHost("smtp.example.net")).toBeNull();
    expect(checkRelayHost("203.0.113.10")).toBeNull();
    expect(checkRelayHost("")).toMatch(/Enter/);
    expect(checkRelayHost("https://smtp.example.net")).toMatch(/without http/);
    expect(checkRelayHost("smtp.example.net:587")).toMatch(/port/);
    expect(checkPort("465")).toBeNull();
    expect(checkPort("0")).toMatch(/1 to 65535/);
    expect(checkPort("abc")).toMatch(/port number/);
    expect(checkRelayUsername("user:name")).toMatch(/colons/);
    expect(checkRelayUsername("apikey")).toBeNull();
    expect(checkRelayPassword(" secret")).toMatch(/start or end/);
    expect(checkRelayPassword("se cret")).toBeNull();
  });

  it("keeps the stored password when the field is left empty", () => {
    const form = { ...relayFormFrom(saved), port: "2525" };
    expect(relayInputFrom(form, saved)).toEqual({ host: "smtp.example.net", port: 2525, tlsMode: "starttls", enabled: true });
    expect(relayFormProblems(form, saved)).toEqual({});
  });

  it("sends a new user name and password together", () => {
    const form = { ...relayFormFrom(null), host: "SMTP.Example.NET.", username: "u1", password: "p@ss word" };
    expect(relayInputFrom(form, null)).toEqual({ host: "smtp.example.net", port: 587, tlsMode: "starttls", enabled: true, username: "u1", password: "p@ss word" });
  });

  it("asks for the missing half of a sign-in", () => {
    expect(relayFormProblems({ ...relayFormFrom(null), host: "smtp.example.net", username: "u1" }, null).password).toMatch(/password/);
    expect(relayFormProblems({ ...relayFormFrom(null), host: "smtp.example.net", password: "x" }, null).username).toMatch(/user name/);
    // A changed user name needs the password again.
    expect(relayFormProblems({ ...relayFormFrom(saved), username: "other" }, saved).password).toMatch(/password/);
  });

  it("only sends clearCredentials when clearing", () => {
    const form = { ...relayFormFrom(saved), clearCredentials: true, password: "ignored" };
    expect(relayInputFrom(form, saved)).toEqual({ host: "smtp.example.net", port: 587, tlsMode: "starttls", enabled: true, clearCredentials: true });
  });
});

describe("MTA-STS", () => {
  it("reads a list of extra MX hosts", () => {
    expect(parseHostList("mx2.example.net\n*.example.com, MX2.example.net.  ")).toEqual(["mx2.example.net", "*.example.com"]);
    expect(checkMxList("mx2.example.net\n*.example.com")).toBeNull();
    expect(checkMxList("not a host!")).toMatch(/not a host name/);
    expect(checkMxList(Array.from({ length: 11 }, (_, i) => `mx${i}.example.net`).join("\n"))).toMatch(/at most 10/);
  });
});

describe("reports and held mail", () => {
  it("works out shares without dividing by zero", () => {
    expect(percent(1, 3)).toBe(33);
    expect(percent(5, 0)).toBe(0);
  });
  it("names TLS failure kinds in plain words", () => {
    expect(tlsResultLabel("certificate-expired")).toBe("The certificate has expired");
    expect(tlsResultLabel("something-new")).toBe("something-new");
  });
  it("checks how long held mail is kept", () => {
    expect(checkRetentionDays("14")).toBeNull();
    expect(checkRetentionDays("0")).toMatch(/1 to 30/);
    expect(checkRetentionDays("31")).toMatch(/1 to 30/);
  });
  it("formats the spam score", () => {
    expect(formatScore(17.234)).toBe("17.2");
    expect(formatScore(null)).toBe("Unknown");
  });
  it("reads the review link's token from the address", () => {
    expect(tokenFromSearch("?token=abc.def")).toBe("abc.def");
    expect(tokenFromSearch("")).toBeNull();
    expect(tokenFromSearch(`?token=${"a".repeat(700)}`)).toBeNull();
  });
  it("explains the held-mail errors people will meet", () => {
    expect(heldMailError(new ApiError({ status: 409, code: "no_longer_held", message: "x" }))).toMatch(/no longer held/);
    expect(heldMailError(new ApiError({ status: 502, code: "mailops_unavailable", message: "x" }))).toMatch(/could not be reached/);
    expect(heldMailError(new ApiError({ status: 400, code: "other", message: "Plain sentence." }))).toBe("Plain sentence.");
  });
});
