import { describe, expect, it } from "vitest";
import type { MailboxEncryption } from "./api/types";
import { confirmsAddress, ENCRYPTION_CHOICES, encryptionPill, organizationCountsLine, resetNeedsConfirmation } from "./encryption";

const base: MailboxEncryption = { state: "off", choice: "organization", keys: false, recoveryKeySaved: false };

describe("encrypted storage in the admin panel", () => {
  it("names each state with a pill and an honest hint", () => {
    expect(encryptionPill({ ...base, state: "on", keys: true })).toMatchObject({ label: "Encrypted", tone: "brand" });
    expect(encryptionPill({ ...base, state: "on", keys: true }).hint).toMatch(/not confirmed saving a recovery key/);
    expect(encryptionPill({ ...base, state: "on", keys: true, recoveryKeySaved: true }).hint).toMatch(/saved a recovery key/);
    expect(encryptionPill({ ...base, state: "waiting" })).toMatchObject({ label: "Waiting for first sign-in", tone: "warn" });
    expect(encryptionPill({ ...base, state: "waiting" }).hint).toMatch(/after the person's next sign-in/);
    expect(encryptionPill({ ...base, state: "locked", keys: true })).toMatchObject({ label: "Needs recovery key", tone: "warn" });
    expect(encryptionPill(base)).toMatchObject({ label: "Off", tone: "neutral", hint: "Mail is stored unencrypted." });
    expect(encryptionPill({ ...base, keys: true }).hint).toMatch(/stays encrypted/);
    for (const state of ["on", "waiting", "locked", "off"] as const) {
      expect(encryptionPill({ ...base, state }).hint).not.toMatch(/end-to-end/i);
    }
  });

  it("asks for the address before resetting a password only when there are keys", () => {
    expect(resetNeedsConfirmation(base)).toBe(false);
    expect(resetNeedsConfirmation({ ...base, state: "waiting" })).toBe(false);
    expect(resetNeedsConfirmation({ ...base, state: "on", keys: true })).toBe(true);
    expect(resetNeedsConfirmation({ ...base, state: "off", keys: true })).toBe(true);
    expect(confirmsAddress("  Hana@Example.org ", "hana@example.org")).toBe(true);
    expect(confirmsAddress("hana@example.com", "hana@example.org")).toBe(false);
    expect(confirmsAddress("", "hana@example.org")).toBe(false);
  });

  it("offers the three mailbox choices", () => {
    expect(ENCRYPTION_CHOICES.map((c) => c.value)).toEqual(["organization", "on", "off"]);
  });

  it("sums up the organisation in one line", () => {
    const setting = { organizationId: "o", encryptedStorage: true, counts: { mailboxes: 5, on: 2, waiting: 2, locked: 1, off: 0 } };
    expect(organizationCountsLine(setting)).toBe("2 of 5 mailboxes encrypted · 2 waiting for first sign-in · 1 needs a recovery key");
    expect(organizationCountsLine({ ...setting, counts: { mailboxes: 1, on: 1, waiting: 0, locked: 0, off: 0 } })).toBe("1 of 1 mailbox encrypted");
    expect(organizationCountsLine({ ...setting, counts: { mailboxes: 0, on: 0, waiting: 0, locked: 0, off: 0 } })).toBe("No mailboxes yet.");
  });
});
