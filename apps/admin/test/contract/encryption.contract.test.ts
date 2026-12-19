/**
 * Contract test for encrypted storage: the panel's client (src/lib/api)
 * against the real API, with a stand-in for the migration agent in the
 * Dovecot container (which makes the keys). Every answer is checked field by
 * field against the panel's types.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApi } from "../../src/lib/api";
import { ApiError, createHttp } from "../../src/lib/api/client";
import type { Mailbox } from "../../src/lib/api/types";
import { resetNeedsConfirmation } from "../../src/lib/encryption";
import { FakeMigrationAgent, MIGRATION_AGENT_TOKEN } from "../../../api/test/integration/fake-agents";
import { startStack } from "./stack.mjs";

type Stack = Awaited<ReturnType<typeof startStack>>;

function browser(stack: Stack) {
  const cookies = new Map<string, string>();
  const jarFetch = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const headers = new Headers(init.headers);
    if (cookies.size) headers.set("Cookie", [...cookies].map(([k, v]) => `${k}=${v}`).join("; "));
    const response = await fetch(input, { ...init, headers, credentials: undefined });
    for (const line of response.headers.getSetCookie()) {
      const [pair = ""] = line.split(";");
      const eq = pair.indexOf("=");
      const name = pair.slice(0, eq).trim();
      const value = pair.slice(eq + 1).trim();
      if (!value || /Expires=Thu, 01 Jan 1970/i.test(line)) cookies.delete(name);
      else cookies.set(name, value);
    }
    return response;
  }) as typeof fetch;
  return createApi(
    createHttp({
      baseUrl: stack.apiUrl,
      fetch: jarFetch,
      getCookies: () =>
        [...cookies]
          .filter(([k]) => k !== "rexo_session")
          .map(([k, v]) => `${k}=${v}`)
          .join("; "),
    }),
  );
}

function expectShape(value: unknown, keys: string[]): void {
  expect(value).toBeTypeOf("object");
  expect(Object.keys(value as object).sort()).toEqual([...keys].sort());
}

const MAILBOX_ENCRYPTION = ["state", "choice", "keys", "recoveryKeySaved"];
const ORG_ENCRYPTION = ["organizationId", "encryptedStorage", "counts"];
const COUNTS = ["mailboxes", "on", "waiting", "locked", "off"];

describe("encrypted storage, against the real API", () => {
  let stack: Stack;
  let agent: FakeMigrationAgent;
  let owner: ReturnType<typeof browser>;
  let orgId: string;
  let domainId: string;
  let hana: Mailbox;

  beforeAll(async () => {
    agent = new FakeMigrationAgent();
    await agent.start();
    stack = await startStack({ env: { REXO_MIGRATION_AGENT_URL: agent.url, REXO_MIGRATION_AGENT_TOKEN: MIGRATION_AGENT_TOKEN } });
    owner = browser(stack);
    const setup = await owner.setup.bootstrap({
      token: stack.bootstrapToken,
      name: "Olive Owner",
      email: "owner@example.org",
      password: "correct-horse-battery-1",
      organizationName: "Example Org",
    });
    orgId = setup.organization.id;
    domainId = (await owner.domains.create({ name: "example.org", organizationId: orgId })).id;
    hana = await owner.mailboxes.create({ domainId, localPart: "hana", password: "mailbox-password-1" });
  });
  afterAll(async () => {
    await stack?.stop();
    await agent?.stop();
  });

  it("is off by default, for the organisation and every mailbox", async () => {
    const setting = await owner.organizationEncryption.get(orgId);
    expectShape(setting, ORG_ENCRYPTION);
    expectShape(setting.counts, COUNTS);
    expect(setting).toEqual({ organizationId: orgId, encryptedStorage: false, counts: { mailboxes: 1, on: 0, waiting: 0, locked: 0, off: 1 } });
    expectShape(hana.encryption, MAILBOX_ENCRYPTION);
    expect(hana.encryption).toEqual({ state: "off", choice: "organization", keys: false, recoveryKeySaved: false });
  });

  it("turns on: existing mailboxes wait for their next sign-in, new ones get keys at once", async () => {
    const on = await owner.organizationEncryption.update(orgId, { encryptedStorage: true });
    expect(on.counts).toMatchObject({ mailboxes: 1, waiting: 1 });
    const listed = (await owner.mailboxes.list()).items.find((m) => m.id === hana.id)!;
    expect(listed.encryption.state).toBe("waiting");

    const jun = await owner.mailboxes.create({ domainId, localPart: "jun", password: "mailbox-password-2" });
    expect(jun.encryption).toMatchObject({ state: "on", keys: true });
    expect(agent.cryptKeys.has("jun@example.org")).toBe(true);
  });

  it("lets one mailbox follow the organisation or choose for itself", async () => {
    const choice = await owner.mailboxEncryption.update(hana.id, { choice: "off" });
    expectShape(choice, MAILBOX_ENCRYPTION);
    expect(choice).toMatchObject({ state: "off", choice: "off" });
    expect(await owner.mailboxEncryption.get(hana.id)).toEqual(choice);
    expect((await owner.mailboxEncryption.update(hana.id, { choice: "organization" })).state).toBe("waiting");
  });

  it("refuses a password reset that would lock encrypted mail until the address is typed", async () => {
    const jun = (await owner.mailboxes.list({ q: "jun" })).items[0]!;
    expect(resetNeedsConfirmation(jun.encryption)).toBe(true);
    const refused = await owner.mailboxes.setPassword(jun.id, "a-brand-new-password-9").then(
      () => null,
      (err: unknown) => err,
    );
    expect(refused).toBeInstanceOf(ApiError);
    expect((refused as ApiError).status).toBe(409);
    expect((refused as ApiError).code).toBe("encrypted_storage_reset");
    expect((refused as ApiError).fields.confirmAddress).toBeTruthy();

    expect(await owner.mailboxes.setPassword(jun.id, "a-brand-new-password-9", jun.address)).toEqual({ ok: true });
    expect((await owner.mailboxes.get(jun.id)).encryption).toMatchObject({ state: "locked", keys: true });
    expect((await owner.organizationEncryption.get(orgId)).counts).toMatchObject({ locked: 1 });
  });

  it("resets a mailbox without keys exactly as before", async () => {
    expect(resetNeedsConfirmation((await owner.mailboxes.get(hana.id)).encryption)).toBe(false);
    expect(await owner.mailboxes.setPassword(hana.id, "another-new-password-1")).toEqual({ ok: true });
    // The password is known now, so the waiting mailbox gets its keys.
    expect((await owner.mailboxes.get(hana.id)).encryption.state).toBe("on");
  });
});
