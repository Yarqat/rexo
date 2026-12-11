import { describe, expect, it } from "vitest";
import type { MailboxAppPassword, WebhookDelivery } from "./api/types";
import {
  appPasswordState,
  checkWebhookUrl,
  describeDelivery,
  describeEventTypes,
  passkeyErrorMessage,
  ssoErrorMessage,
  toggleEventType,
} from "./identity";

describe("passkey prompt errors", () => {
  it("explains each way the browser prompt can fail", () => {
    const cancelled = passkeyErrorMessage({ name: "NotAllowedError" });
    const duplicate = passkeyErrorMessage({ name: "InvalidStateError" });
    const insecure = passkeyErrorMessage({ name: "SecurityError" });
    const unsupported = passkeyErrorMessage({ name: "NotSupportedError" });
    const other = passkeyErrorMessage(new Error("boom"));
    expect(new Set([cancelled, duplicate, insecure, unsupported, other]).size).toBe(5);
    expect(passkeyErrorMessage({ code: "ERROR_AUTHENTICATOR_PREVIOUSLY_REGISTERED" })).toBe(duplicate);
    expect(passkeyErrorMessage(null)).toBe(other);
  });
});

describe("single sign-on errors", () => {
  it("turns the API's codes into sentences and ignores a missing one", () => {
    expect(ssoErrorMessage(null)).toBeNull();
    expect(ssoErrorMessage("")).toBeNull();
    const known = ["sso_no_account", "sso_disabled_account", "sso_email_unverified", "sso_expired", "sso_failed"].map(ssoErrorMessage);
    expect(new Set(known).size).toBe(5);
    // Anything unexpected still gets a readable message, never the raw code.
    expect(ssoErrorMessage("<script>")).toBe(ssoErrorMessage("sso_failed"));
  });
});

describe("webhook address check", () => {
  it("accepts https addresses only", () => {
    expect(checkWebhookUrl("https://example.org/hooks")).toBeNull();
    expect(checkWebhookUrl("https://example.org:8443/hooks?x=1")).toBeNull();
    expect(checkWebhookUrl("")).toMatch(/Enter/);
    expect(checkWebhookUrl("http://example.org")).toMatch(/https/);
    expect(checkWebhookUrl("example.org")).toMatch(/https/);
    expect(checkWebhookUrl("ftp://example.org")).toMatch(/https/);
    expect(checkWebhookUrl("https://user:pw@example.org")).toMatch(/user name/);
  });
});

describe("event type selection", () => {
  it("summarises a selection", () => {
    expect(describeEventTypes([])).toBe("No events");
    expect(describeEventTypes(["*", "domain.*"])).toBe("Every event");
    expect(describeEventTypes(["domain.*"])).toBe("domain.*");
    expect(describeEventTypes(["domain.*", "mailbox.created", "alias.created", "campaign.*"])).toBe("domain.*, mailbox.created and 2 more");
  });
  it("keeps every event on its own", () => {
    expect(toggleEventType(["domain.*"], "mailbox.*")).toEqual(["domain.*", "mailbox.*"]);
    expect(toggleEventType(["domain.*", "mailbox.*"], "domain.*")).toEqual(["mailbox.*"]);
    expect(toggleEventType(["domain.*"], "*")).toEqual(["*"]);
    expect(toggleEventType(["*"], "domain.*")).toEqual(["domain.*"]);
    expect(toggleEventType(["*"], "*")).toEqual([]);
  });
});

describe("deliveries and app passwords", () => {
  const delivery = (over: Partial<WebhookDelivery>): WebhookDelivery => ({
    id: "d",
    eventId: "e",
    eventType: "domain.verified",
    status: "pending",
    attempts: 0,
    lastStatusCode: null,
    lastError: null,
    nextAttemptAt: null,
    deliveredAt: null,
    createdAt: "2026-12-11T10:00:00Z",
    ...over,
  });
  it("describes the last attempt", () => {
    expect(describeDelivery(delivery({}))).toBe("Not sent yet");
    expect(describeDelivery(delivery({ status: "delivered", attempts: 1, lastStatusCode: 204 }))).toBe("Answered 204");
    expect(describeDelivery(delivery({ status: "pending", attempts: 2, lastStatusCode: 500 }))).toBe("2 attempts: Answered 500");
    expect(describeDelivery(delivery({ status: "failed", attempts: 1, lastError: "Timed out" }))).toBe("1 attempt: Timed out");
  });
  it("says whether an app password still works", () => {
    const item: MailboxAppPassword = { id: "a", name: "Phone", kind: "app", createdAt: "2026-12-01T00:00:00Z", expiresAt: null, stoppedReason: null };
    const now = new Date("2026-12-11T00:00:00Z");
    expect(appPasswordState(item, now).working).toBe(true);
    expect(appPasswordState({ ...item, stoppedReason: "password_changed" }, now).working).toBe(false);
    expect(appPasswordState({ ...item, kind: "webmail", expiresAt: "2026-12-10T00:00:00Z" }, now)).toEqual({ working: false, label: "Expired" });
    expect(appPasswordState({ ...item, kind: "webmail", expiresAt: "2026-12-30T00:00:00Z" }, now).working).toBe(true);
  });
});
