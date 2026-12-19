import { describe, expect, it } from "vitest";
import { HttpError } from "@/lib/server/errors";
import { pickAction, pickSource } from "@/lib/server/migration";

describe("move my mail here: what webmail passes on", () => {
  const source = { provider: "gmail", host: " imap.gmail.com ", port: 993, tls: "imaps", username: " hana@gmail.com ", password: "app pw", extra: "dropped" };

  it("keeps only the fields the API knows, trimmed", () => {
    expect(pickSource(source)).toEqual({ provider: "gmail", host: "imap.gmail.com", port: 993, tls: "imaps", username: "hana@gmail.com", password: "app pw" });
    expect(pickSource({ ...source, port: "143", tls: "starttls", listPrefix: " INBOX " })).toMatchObject({ port: 143, tls: "starttls", listPrefix: "INBOX" });
  });

  it("refuses missing or malformed details with the field named", () => {
    for (const [change, field] of [
      [{ password: "" }, "source.password"],
      [{ host: 5 }, "source.host"],
      [{ port: "x" }, "source.port"],
      [{ tls: "none" }, "source.tls"],
    ] as const) {
      try {
        pickSource({ ...source, ...change });
        throw new Error("accepted");
      } catch (err) {
        expect(err).toBeInstanceOf(HttpError);
        expect(Object.keys((err as HttpError).fields ?? {})).toContain(field);
      }
    }
    expect(() => pickSource(null)).toThrow(HttpError);
  });

  it("allows only known actions on a real id", () => {
    const id = "11111111-2222-4333-8444-555555555555";
    expect(pickAction({ id, action: "run" })).toEqual({ id, action: "run" });
    expect(pickAction({ id, action: "password", password: "new" })).toEqual({ id, action: "password", password: "new" });
    expect(() => pickAction({ id: "../etc", action: "run" })).toThrow(/not found/);
    expect(() => pickAction({ id, action: "drop" })).toThrow(HttpError);
    expect(() => pickAction({ id, action: "password" })).toThrow(/new password/);
  });
});
