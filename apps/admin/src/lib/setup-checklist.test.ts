import { describe, expect, it } from "vitest";
import type { SetupChecklist, SetupItem } from "./api/system";
import {
  allCommands,
  attentionText,
  helpFor,
  linksFor,
  pillFor,
  progressPercent,
  progressText,
  reportAge,
  reportIsOld,
  reverseDnsSteps,
  showOnDashboard,
} from "./setup-checklist";

function item(id: SetupItem["id"], status: SetupItem["status"], extra: Partial<SetupItem> = {}): SetupItem {
  return { id, status, title: id, detail: "", fix: null, facts: [], records: [], ports: [], commands: [], source: "live", checking: false, ...extra };
}

const domain = { id: "d1", name: "example.org", displayName: "example.org", verified: true, dnsOk: false, failing: ["MX"], dnsCheckedAt: null };

describe("setup checklist pills", () => {
  it("names every status in words, amber for attention and never red", () => {
    expect(pillFor(item("hostname", "ok"))).toEqual({ label: "Done", tone: "pass" });
    expect(pillFor(item("hostname", "warn"))).toEqual({ label: "Needs attention", tone: "warn" });
    expect(pillFor(item("domain", "todo"))).toEqual({ label: "To do", tone: "neutral" });
    expect(pillFor(item("firewall", "unknown"))).toEqual({ label: "Could not check", tone: "neutral" });
  });

  it("says Checking while a live check runs, unless the item is already done", () => {
    expect(pillFor(item("certificate", "unknown", { checking: true })).label).toBe("Checking");
    expect(pillFor(item("hostname", "warn", { checking: true })).label).toBe("Checking");
    expect(pillFor(item("hostname", "ok", { checking: true })).label).toBe("Done");
  });
});

describe("setup checklist links", () => {
  it("links each server item that is not done to its section of the guide", () => {
    expect(helpFor(item("hostname", "warn"))).toBe("https://rexo.email/docs/troubleshooting#dns-not-pointing");
    expect(helpFor(item("reverse_dns", "warn"))).toMatch(/#reverse-dns$/);
    expect(helpFor(item("firewall", "unknown"))).toMatch(/#firewall$/);
    expect(helpFor(item("port25_out", "warn"))).toMatch(/#port-25$/);
    expect(helpFor(item("certificate", "warn"))).toMatch(/#certificate$/);
    expect(helpFor(item("certificate", "ok"))).toBeNull();
    expect(helpFor(item("domain", "todo"))).toBeNull();
  });

  it("offers the Outbound relay page when port 25 is blocked", () => {
    expect(linksFor(item("port25_out", "warn"), { domain: null, mailbox: null })).toEqual([{ label: "Outbound relay", href: "/relay", external: false, primary: false }]);
    expect(linksFor(item("port25_out", "ok"), { domain: null, mailbox: null })).toEqual([]);
  });

  it("goes from Add a domain to the domain, then to its DNS records", () => {
    expect(linksFor(item("domain", "todo"), { domain: null, mailbox: null })[0]).toMatchObject({ href: "/domains/new", primary: true });
    expect(linksFor(item("domain", "warn"), { domain: { ...domain, verified: false }, mailbox: null })[0]).toMatchObject({ label: "Open example.org", href: "/domains/d1" });
    expect(linksFor(item("domain", "warn"), { domain, mailbox: null })[0]).toMatchObject({ label: "View DNS records", href: "/domains/d1#dns", primary: true });
    expect(linksFor(item("domain", "ok"), { domain: { ...domain, dnsOk: true }, mailbox: null })[0]).toMatchObject({ primary: false });
  });

  it("opens webmail for the first mailbox, outside the panel, with the address in the fragment", () => {
    const mailbox = { id: "m1", address: "hana@example.org" };
    expect(linksFor(item("mailbox", "todo"), { domain, mailbox: null })).toEqual([{ label: "Go to Mailboxes", href: "/mailboxes", external: false, primary: true }]);
    expect(linksFor(item("mailbox", "ok"), { domain, mailbox })).toEqual([{ label: "Open webmail", href: "/login#address=hana%40example.org", external: true, primary: false }]);
    expect(linksFor(item("test_email", "todo"), { domain, mailbox }).map((l) => l.label)).toEqual(["Open webmail"]);
    expect(linksFor(item("test_email", "warn"), { domain, mailbox }).map((l) => l.label)).toEqual(["Open webmail", "Message trace"]);
  });
});

describe("setup checklist summary", () => {
  const checklist = { done: 5, total: 8, hidden: false } as Pick<SetupChecklist, "done" | "total" | "hidden">;

  it("counts the steps done", () => {
    expect(progressText(checklist)).toBe("5 of 8 done");
    expect(progressPercent(checklist)).toBe(63);
    expect(progressPercent({ done: 0, total: 0 })).toBe(0);
    expect(attentionText(0)).toMatch(/few steps/);
    expect(attentionText(1)).toBe("1 step needs attention.");
    expect(attentionText(3)).toBe("3 steps need attention.");
  });

  it("shows on the dashboard while steps are open and it is not hidden", () => {
    expect(showOnDashboard(checklist)).toBe(true);
    expect(showOnDashboard({ ...checklist, hidden: true })).toBe(false);
    expect(showOnDashboard({ ...checklist, done: 8 })).toBe(false);
  });

  it("says how old the install report is", () => {
    const now = new Date("2026-12-19T12:00:00Z");
    expect(reportAge("2026-12-19T01:00:00Z", now)).toBe("today");
    expect(reportAge("2026-12-18T23:00:00Z", now)).toBe("yesterday");
    expect(reportAge("2026-12-10T10:00:00Z", now)).toBe("9 days ago");
    expect(reportAge("not a date", now)).toBe("");
    expect(reportIsOld("2026-12-10T10:00:00Z", now)).toBe(true);
    expect(reportIsOld("2026-12-18T10:00:00Z", now)).toBe(false);
  });

  it("gives reverse DNS steps with the address and host name filled in", () => {
    const steps = reverseDnsSteps("203.0.113.10", "mail.example.org");
    expect(steps.map((s) => s.provider)).toEqual(["Hetzner Cloud", "DigitalOcean", "Vultr", "Hostinger"]);
    expect(steps.find((s) => s.provider === "DigitalOcean")?.steps).toMatch(/Rename the Droplet to mail\.example\.org/);
    expect(steps.find((s) => s.provider === "Vultr")?.steps).toMatch(/203\.0\.113\.10/);
  });

  it("copies every command at once, one per line", () => {
    expect(allCommands(["ufw allow 25/tcp", "ufw allow 80/tcp"])).toBe("ufw allow 25/tcp\nufw allow 80/tcp");
  });
});
