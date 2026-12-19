import { describe, expect, it } from "vitest";
import { needsProof, newDomainStage, newDomainStepper, setupStage, setupStepper } from "./domain-steps";

const verified = { verifiedAt: "2026-12-19T10:00:00.000Z" };
const pending = { verifiedAt: null };

describe("first-time setup steps", () => {
  it("leaves out Prove ownership when the owner's new domain comes back verified", () => {
    expect(setupStage(verified, "dns")).toBe("dns");
    expect(setupStepper(verified, "dns")).toEqual({
      steps: ["Your account", "Your domain", "DNS records", "First mailbox", "Ready"],
      current: 2,
    });
    expect(setupStepper(verified, "mailbox").current).toBe(3);
    expect(setupStepper(verified, "ready").current).toBe(4);
  });

  it("keeps Prove ownership for a domain that still needs it, such as one added before owners skipped it", () => {
    expect(needsProof(pending)).toBe(true);
    expect(setupStage(pending, "dns")).toBe("prove");
    expect(setupStepper(pending, "prove")).toEqual({
      steps: ["Your account", "Your domain", "Prove ownership", "DNS records", "First mailbox", "Ready"],
      current: 2,
    });
  });

  it("starts at the account, then the domain", () => {
    expect(setupStepper(null, "account")).toEqual({ steps: ["Your account", "Your domain", "DNS records", "First mailbox", "Ready"], current: 0 });
    expect(setupStage(null, "dns")).toBe("domain");
    expect(needsProof(null)).toBe(false);
  });
});

describe("Add a domain wizard steps", () => {
  it("goes straight to the DNS records for the server owner", () => {
    expect(newDomainStepper(null, true, "details")).toEqual({ steps: ["Domain details", "DNS records", "Done"], current: 0 });
    expect(newDomainStage("d1", verified, false, true)).toBe("dns");
    expect(newDomainStepper(verified, true, "dns").current).toBe(1);
    // While the new domain loads, the owner is not shown the proof step either.
    expect(newDomainStage("d1", undefined, false, true)).toBe("dns");
  });

  it("asks an organisation administrator to prove ownership first", () => {
    expect(newDomainStepper(null, false, "details").steps).toEqual(["Domain details", "Prove ownership", "DNS records", "Done"]);
    expect(newDomainStage("d1", pending, false, false)).toBe("prove");
    expect(newDomainStepper(pending, false, "prove").current).toBe(1);
    expect(newDomainStage("d1", verified, true, false)).toBe("done");
    expect(newDomainStepper(verified, false, "done")).toEqual({ steps: ["Domain details", "DNS records", "Done"], current: 2 });
  });

  it("shows the proof to the owner too for an older domain still pending", () => {
    expect(newDomainStage("d1", pending, false, true)).toBe("prove");
    expect(newDomainStepper(pending, true, "prove").steps).toContain("Prove ownership");
  });
});
