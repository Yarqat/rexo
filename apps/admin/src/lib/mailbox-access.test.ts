import { describe, expect, it } from "vitest";
import { ACCESS_PRESETS, accessChangeMessage, accessPills, currentPreset } from "./mailbox-access";

const ON = { canLogin: true, canSend: true, loginWebmail: true, loginImap: true, loginSmtp: true, canReceive: true };
const preset = (id: string) => ACCESS_PRESETS.find((p) => p.id === id)!;

describe("mailbox access presets", () => {
  it("set the switches in one change, leaving receiving alone for SMTP only", () => {
    expect(preset("smtpOnly").apply(ON)).toEqual({ loginWebmail: false, loginImap: false, loginSmtp: true });
    expect(preset("smtpOnly").apply({ ...ON, canReceive: false })).not.toHaveProperty("canReceive");
    // A device that only sends must be allowed to send.
    expect(preset("smtpOnly").apply({ ...ON, canSend: false })).toMatchObject({ canSend: true });
    expect(preset("full").apply({ ...ON, loginImap: false })).toEqual({ loginWebmail: true, loginImap: true, loginSmtp: true });
  });

  it("recognise the preset the switches match", () => {
    expect(currentPreset(ON)).toBe("full");
    expect(currentPreset({ ...ON, loginWebmail: false, loginImap: false })).toBe("smtpOnly");
    expect(currentPreset({ ...ON, loginWebmail: false, loginImap: false, canReceive: false })).toBe("smtpOnly");
    expect(currentPreset({ ...ON, loginWebmail: false, loginImap: false, canSend: false })).toBeNull();
    expect(currentPreset({ ...ON, loginImap: false })).toBeNull();
  });
});

describe("mailbox status pills", () => {
  it("show nothing unusual for a mailbox with everything on", () => {
    expect(accessPills(ON)).toEqual([]);
  });

  it("name SMTP only, paused receiving and blocked sending", () => {
    expect(accessPills({ ...ON, loginWebmail: false, loginImap: false, canReceive: false }).map((p) => p.label)).toEqual(["SMTP only", "Receiving paused"]);
    expect(accessPills({ ...ON, canSend: false }).map((p) => p.label)).toEqual(["Sending blocked"]);
  });

  it("say which sign-in is off when only some are", () => {
    expect(accessPills({ ...ON, loginImap: false }).map((p) => p.label)).toEqual(["No mail apps"]);
    expect(accessPills({ ...ON, loginWebmail: false, loginSmtp: false }).map((p) => p.label)).toEqual(["No webmail or sending from apps"]);
  });

  it("show sign-in blocked when nothing can sign in, also for the old single switch", () => {
    expect(accessPills({ ...ON, loginWebmail: false, loginImap: false, loginSmtp: false })[0]?.label).toBe("Sign-in blocked");
    expect(accessPills({ ...ON, canLogin: false })[0]?.label).toBe("Sign-in blocked");
  });

  it("never use the error colour", () => {
    const all = accessPills({ ...ON, canLogin: false, canSend: false, canReceive: false });
    expect(all.every((p) => p.tone !== ("danger" as string))).toBe(true);
  });
});

describe("access change messages", () => {
  it("say plainly what changed", () => {
    expect(accessChangeMessage("hana@example.org", "canReceive", false)).toBe("hana@example.org now refuses incoming mail.");
    expect(accessChangeMessage("hana@example.org", "loginSmtp", true)).toBe("Apps can send as hana@example.org again.");
  });
});
