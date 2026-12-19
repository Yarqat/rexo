/**
 * Contract test for the marketing switch (Server settings): the panel's
 * client (src/lib/api/system.ts) against the real API, field by field, what
 * /auth/me says, and what campaign routes answer while marketing is off.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApi, type Api } from "../../src/lib/api";
import { ApiError, createHttp } from "../../src/lib/api/client";
import { CAMPAIGNS_OFF, marketingOn } from "../../src/lib/marketing";
import { pageItems } from "../../src/lib/palette/items";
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

const SETTING = ["enabled", "source", "changedAt", "changedBy", "kept"];
const KEPT = ["lists", "subscribers", "campaigns", "workflows", "sendingDomains"];

describe("marketing switch on a new install that answered No", () => {
  let stack: Stack;
  let owner: Api;
  let orgId: string;

  beforeAll(async () => {
    stack = await startStack({ env: { REXO_CAMPAIGNS: "0" } });
    owner = browser(stack);
    const setup = await owner.setup.bootstrap({
      token: stack.bootstrapToken,
      name: "Olive Owner",
      email: "owner@example.org",
      password: "correct-horse-battery-1",
      organizationName: "Example Trading Ltd",
    });
    orgId = setup.organization.id;
  });

  afterAll(async () => {
    await stack?.stop();
  });

  it("says marketing is off in /auth/me and in Server settings", async () => {
    const me = await owner.auth.me();
    expect(me.campaignsEnabled).toBe(false);
    expect(marketingOn(me)).toBe(false);
    // The menu and the search window offer no campaign page.
    expect(pageItems(me.roles, marketingOn(me)).some((p) => p.href?.startsWith("/campaigns"))).toBe(false);
    expect(pageItems(me.roles, marketingOn(me)).some((p) => p.href === "/settings")).toBe(true);

    const setting = await owner.system.campaigns();
    expectShape(setting, SETTING);
    expectShape(setting.kept, KEPT);
    expect(setting).toEqual({ enabled: false, source: "installer", changedAt: null, changedBy: null, kept: { lists: 0, subscribers: 0, campaigns: 0, workflows: 0, sendingDomains: 0 } });

    // The setup checklist never mentions campaigns.
    const checklist = await owner.system.setupChecklist();
    expect(JSON.stringify([checklist.items, checklist.notes])).not.toMatch(/campaign|newsletter|marketing/i);
  });

  it("answers campaign calls with 409 campaigns_off, in words the panel can show", async () => {
    for (const call of [owner.campaigns.lists.list(), owner.campaigns.sendingDomains.list(), owner.campaignAccess.list()]) {
      const error = await failure(call);
      expect(error.status).toBe(409);
      expect(error.code).toBe(CAMPAIGNS_OFF);
      expect(error.message).toBe("Marketing is turned off on this server.");
    }
    // Everything else answers as usual.
    expect((await owner.organizations.list()).items.map((o) => o.id)).toEqual([orgId]);
  });

  it("is turned on and off by the owner, and /auth/me follows", async () => {
    const on = await owner.system.saveCampaigns(true);
    expectShape(on, SETTING);
    expect(on).toMatchObject({ enabled: true, source: "owner", changedBy: "owner@example.org" });
    expect(typeof on.changedAt).toBe("string");
    expect((await owner.auth.me()).campaignsEnabled).toBe(true);
    expect((await owner.campaigns.lists.list({ organizationId: orgId })).items).toEqual([]);

    const off = await owner.system.saveCampaigns(false);
    expect(off.enabled).toBe(false);
    expect((await owner.auth.me()).campaignsEnabled).toBe(false);
    expect((await failure(owner.campaigns.lists.list())).code).toBe(CAMPAIGNS_OFF);
  });

  it("is for the server owner only", async () => {
    await owner.admins.create({ email: "admin@example.org", name: "Org Admin", password: "org-admin-pass-1", roles: [{ role: "org_admin", organizationId: orgId }] });
    const admin = browser(stack);
    await admin.auth.login({ email: "admin@example.org", password: "org-admin-pass-1" });
    expect((await admin.auth.me()).campaignsEnabled).toBe(false);
    expect((await failure(admin.system.campaigns())).status).toBe(403);
    expect((await failure(admin.system.saveCampaigns(true))).status).toBe(403);
  });
});

describe("marketing switch on a server installed before the question", () => {
  let stack: Stack;

  afterAll(async () => {
    await stack?.stop();
  });

  it("keeps marketing on", async () => {
    stack = await startStack();
    const owner = browser(stack);
    await owner.setup.bootstrap({ token: stack.bootstrapToken, name: "Olive Owner", email: "owner@example.org", password: "correct-horse-battery-1", organizationName: "Example Org" });
    expect((await owner.auth.me()).campaignsEnabled).toBe(true);
    expect(await owner.system.campaigns()).toMatchObject({ enabled: true, source: "default" });
  });
});
