import { describe, expect, it } from "vitest";
import {
  normaliseCreatedToken,
  normaliseDns,
  normaliseDomain,
  normaliseEnrollment,
  normaliseMe,
  normalisePaged,
  normaliseQueue,
  normaliseQueueItem,
  normaliseRoles,
  normaliseServices,
} from "./normalise";

describe("normalisePaged", () => {
  it("passes the contract's list envelope through", () => {
    const paged = normalisePaged({ items: [1, 2], total: 40, page: 2, pageSize: 2 }, (n) => Number(n) * 10);
    expect(paged).toEqual({ items: [10, 20], total: 40, page: 2, pageSize: 2 });
  });
  it("accepts a bare array as a single page", () => {
    expect(normalisePaged(["a", "b", "c"], String)).toEqual({ items: ["a", "b", "c"], total: 3, page: 1, pageSize: 3 });
  });
  it("survives a malformed body without throwing", () => {
    expect(normalisePaged(null, String)).toEqual({ items: [], total: 0, page: 1, pageSize: 1 });
    expect(normalisePaged({ items: "nope" }, String).items).toEqual([]);
  });
});

describe("roles", () => {
  it("accepts plain role names", () => {
    expect(normaliseRoles(["owner"])).toEqual([{ role: "owner", organizationId: null, domainIds: [] }]);
  });
  it("merges one-row-per-domain grants", () => {
    const roles = normaliseRoles([
      { role: "domain_admin", organizationId: "o1", domainId: "d1" },
      { role: "domain_admin", organizationId: "o1", domainId: "d2" },
      { role: "org_admin", organizationId: "o2" },
    ]);
    expect(roles).toEqual([
      { role: "domain_admin", organizationId: "o1", domainIds: ["d1", "d2"] },
      { role: "org_admin", organizationId: "o2", domainIds: [] },
    ]);
  });
  it("drops roles it does not know, so an unknown role never grants menus", () => {
    expect(normaliseRoles(["superuser", { role: "root" }, 7])).toEqual([]);
  });
  it("reads /auth/me with roles beside the admin", () => {
    const me = normaliseMe({ admin: { id: "a", name: "Sam", email: "sam@example.org", totpEnabled: true }, roles: ["owner"] });
    expect(me.admin.mfaEnabled).toBe(true);
    expect(me.roles[0].role).toBe("owner");
    expect(me.admin.roles).toEqual(me.roles);
  });
});

describe("queue", () => {
  const postqueueLine = {
    queue_name: "deferred",
    queue_id: "4F9D21A03C7",
    arrival_time: 1765400000,
    message_size: 48213,
    sender: "hana@example.org",
    recipients: [{ address: "buyer@example.net", delay_reason: "Connection timed out" }],
  };

  it("reads a line of postqueue -j", () => {
    expect(normaliseQueueItem(postqueueLine)).toEqual({
      id: "4F9D21A03C7",
      queueName: "deferred",
      sender: "hana@example.org",
      recipients: [{ address: "buyer@example.net", reason: "Connection timed out" }],
      arrivedAt: new Date(1765400000 * 1000).toISOString(),
      sizeBytes: 48213,
    });
  });

  it("reads a camelCase variant too", () => {
    const item = normaliseQueueItem({ id: "ABC123", sender: "a@example.org", recipients: ["b@example.org"], arrivedAt: "2026-12-11T10:00:00.000Z", size: 10 });
    expect(item.id).toBe("ABC123");
    expect(item.recipients).toEqual([{ address: "b@example.org", reason: "" }]);
    expect(item.arrivedAt).toBe("2026-12-11T10:00:00.000Z");
    expect(item.sizeBytes).toBe(10);
  });

  it("searches and pages a bare array in the browser", () => {
    const all = Array.from({ length: 7 }, (_, i) => ({ ...postqueueLine, queue_id: `AAAAAA${i}`, sender: i === 3 ? "omar@example.org" : "hana@example.org" }));
    const page2 = normaliseQueue(all, { page: 2, pageSize: 3 });
    expect(page2.total).toBe(7);
    expect(page2.items.map((item) => item.id)).toEqual(["AAAAAA3", "AAAAAA4", "AAAAAA5"]);
    const found = normaliseQueue(all, { q: "OMAR" });
    expect(found.total).toBe(1);
    expect(found.items[0].id).toBe("AAAAAA3");
  });

  it("uses the API's own paging when it returns the list envelope", () => {
    const paged = normaliseQueue({ items: [postqueueLine], total: 90, page: 4, pageSize: 1 }, { page: 4, pageSize: 1 });
    expect(paged.total).toBe(90);
    expect(paged.page).toBe(4);
  });
});

describe("safety defaults", () => {
  it("never shows an unknown DNS status as correct", () => {
    const report = normaliseDns({ records: [{ type: "mx", name: "example.org", expected: "x", found: "y", status: "weird", help: "" }], checkedAt: null });
    expect(report.records[0].status).toBe("missing");
    expect(report.records[0].type).toBe("MX");
    expect(report.records[0].found).toEqual(["y"]);
  });
  it("never shows an unknown service status as running", () => {
    expect(normaliseServices([{ name: "postfix", status: "degraded" }])[0].status).toBe("down");
    expect(normaliseServices({ items: [{ name: "redis", status: "up" }] })[0].status).toBe("up");
  });
  it("treats an unknown domain status as not verified", () => {
    expect(normaliseDomain({ id: "1", name: "example.org", status: "active" }).status).toBe("pending");
    expect(normaliseDomain({ status: "verified", counts: { mailboxes: 3 } }).counts).toEqual({ mailboxes: 3, aliases: 0 });
  });
});

describe("one-time values", () => {
  it("finds the token secret in the likely shapes", () => {
    expect(normaliseCreatedToken({ id: "1", name: "CI", token: "rexo_abc" })).toMatchObject({ value: "rexo_abc", token: { id: "1", name: "CI" } });
    expect(normaliseCreatedToken({ apiToken: { id: "2", name: "CRM" }, token: "rexo_def" })).toMatchObject({ value: "rexo_def", token: { id: "2" } });
    expect(normaliseCreatedToken({ token: { id: "3", name: "X" }, value: "rexo_ghi" })).toMatchObject({ value: "rexo_ghi", token: { id: "3" } });
    expect(normaliseCreatedToken({ id: "4" }).value).toBe("");
  });
  it("finds the otpauth address under its likely names", () => {
    expect(normaliseEnrollment({ otpauthUrl: "otpauth://totp/a", secret: "S" })).toEqual({ otpauthUrl: "otpauth://totp/a", secret: "S" });
    expect(normaliseEnrollment({ otpauth_url: "otpauth://totp/b", secret: "S" }).otpauthUrl).toBe("otpauth://totp/b");
    expect(normaliseEnrollment({ url: "otpauth://totp/c", secret: "S" }).otpauthUrl).toBe("otpauth://totp/c");
  });
});
