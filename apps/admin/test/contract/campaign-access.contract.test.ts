/**
 * Contract test for campaign access: the panel's client
 * (src/lib/api/campaign-access.ts) against the real API, field by field, and
 * what a campaign-only account sees of /auth/me.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApi, type Api } from "../../src/lib/api";
import { ApiError, createHttp } from "../../src/lib/api/client";
import { startStack } from "./stack.mjs";

type Stack = Awaited<ReturnType<typeof startStack>>;

function browser(stack: Stack): Api {
  const cookies = new Map<string, string>();
  const jarFetch = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const headers = new Headers(init.headers);
    if (cookies.size) headers.set("Cookie", [...cookies].map(([k, v]) => `${k}=${v}`).join("; "));
    const response = await fetch(input, { ...init, headers, credentials: undefined });
    for (const line of response.headers.getSetCookie()) {
      const [pair = ""] = line.split(";");
      const eq = pair.indexOf("=");
      cookies.set(pair.slice(0, eq).trim(), pair.slice(eq + 1).trim());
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

function expectShape(value: unknown, required: string[]): void {
  expect(value).toBeTypeOf("object");
  expect(Object.keys(value as object).sort(), "fields differ from the panel's types").toEqual([...required].sort());
}

async function failure(promise: Promise<unknown>): Promise<ApiError> {
  const result = await promise.then(
    () => null,
    (error: unknown) => error,
  );
  expect(result).toBeInstanceOf(ApiError);
  return result as ApiError;
}

const PERSON = [
  "adminId",
  "name",
  "email",
  "signIn",
  "organizationId",
  "organizationName",
  "grantedAt",
  "lastLoginAt",
  "disabled",
  "mfaEnabled",
  "otherAccess",
];

describe("campaign access", () => {
  let stack: Stack;
  let owner: Api;
  let orgId: string;
  let mailboxId: string;

  beforeAll(async () => {
    stack = await startStack();
    owner = browser(stack);
    const setup = await owner.setup.bootstrap({
      token: stack.bootstrapToken,
      name: "Olive Owner",
      email: "owner@example.org",
      password: "correct-horse-battery-1",
      organizationName: "Example Trading Ltd",
    });
    orgId = setup.organization.id;
    const domain = await owner.domains.create({ name: "example.org", organizationId: orgId });
    stack.dns.setTxt(domain.verification.name, [domain.verification.value]);
    expect((await owner.domains.verify(domain.id)).verified).toBe(true);
    mailboxId = (await owner.mailboxes.create({ domainId: domain.id, localPart: "sara", displayName: "Sara", password: "sara-mailbox-pass-1" })).id;
  });

  afterAll(async () => {
    await stack?.stop();
  });

  it("gives a mailbox user access, and lists them", async () => {
    const person = await owner.campaignAccess.grant({ signIn: "mailbox", mailboxId });
    expectShape(person, PERSON);
    expect(person).toMatchObject({ email: "sara@example.org", signIn: "mailbox", organizationId: orgId, organizationName: "Example Trading Ltd" });
    const page = await owner.campaignAccess.list({ organizationId: orgId });
    expectShape(page, ["items", "total", "page", "pageSize"]);
    expect(page.items.map((p) => p.email)).toEqual(["sara@example.org"]);
    const again = await failure(owner.campaignAccess.grant({ signIn: "mailbox", mailboxId }));
    expect(again.code).toBe("already_has_access");
  });

  it("signs the mailbox user in to campaigns only, with organisation names in /auth/me", async () => {
    const sara = browser(stack);
    await sara.auth.login({ email: "sara@example.org", password: "sara-mailbox-pass-1" });
    const me = await sara.auth.me();
    expect(me.admin.mailboxSignIn).toBe(true);
    expect(me.roles).toEqual([{ role: "campaign_manager", organizationId: orgId, domainId: null }]);
    expect(me.organizations).toEqual([{ id: orgId, name: "Example Trading Ltd" }]);
    expect((await sara.campaigns.lists.list()).items).toEqual([]);
    expect((await failure(sara.organizations.list())).status).toBe(403);
    expect((await failure(sara.campaignAccess.list())).status).toBe(403);
  });

  it("creates a separate sign-in and removes it with its access", async () => {
    const person = await owner.campaignAccess.grant({ signIn: "separate", name: "Carl Agency", email: "carl@agency.example", password: "carl-password-1" });
    expectShape(person, PERSON);
    expect(person.signIn).toBe("separate");
    const removed = await owner.campaignAccess.revoke(person.adminId, { organizationId: orgId, deleteAccount: true });
    expect(removed).toEqual({ ok: true, accountDeleted: true });
    const mailboxUser = (await owner.campaignAccess.list()).items[0]!;
    expect(await owner.campaignAccess.revoke(mailboxUser.adminId)).toEqual({ ok: true, accountDeleted: true });
    expect((await owner.campaignAccess.list()).total).toBe(0);
  });
});
