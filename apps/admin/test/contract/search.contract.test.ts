/**
 * Contract test for search: the panel's client (src/lib/api/search.ts) and
 * the search window's own logic (src/lib/palette) against the real API. It
 * does what the window does when it opens and someone types: lists the
 * pages and actions for the role, sends the query, groups the answer, and
 * checks the seeded mailbox is there and leads to its page.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApi, type Me, type SearchHit } from "../../src/lib/api";
import { ApiError, createHttp } from "../../src/lib/api/client";
import { actionItems, buildGroups, flatten, pageItems } from "../../src/lib/palette/items";
import { startStack } from "./stack.mjs";

type Stack = Awaited<ReturnType<typeof startStack>>;

const PASSWORD = "correct-horse-battery-1";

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

const HIT = ["type", "id", "title", "subtitle", "status", "organizationId", "organizationName", "parentId"];

function expectShape(value: unknown, required: string[]): void {
  expect(value).toBeTypeOf("object");
  const keys = Object.keys(value as object);
  for (const key of required) expect(keys, `missing field "${key}"`).toContain(key);
  expect(keys.filter((key) => !required.includes(key)), "fields the panel's types do not know about").toEqual([]);
}

/** What the window lists for `query` once the API has answered. */
async function openAndType(api: ReturnType<typeof browser>, me: Me, query: string) {
  const answer = await api.search.find(query);
  const groups = buildGroups({
    query,
    pages: pageItems(me.roles),
    actions: actionItems(me.roles, false),
    records: answer.items,
    recent: [],
    showOrganization: true,
  });
  return { answer, groups, options: flatten(groups) };
}

describe("search", () => {
  let stack: Stack;
  let owner: ReturnType<typeof browser>;
  let me: Me;
  let mailboxId: string;
  let orgId: string;

  beforeAll(async () => {
    stack = await startStack();
    owner = browser(stack);
    me = await owner.setup.bootstrap({ token: stack.bootstrapToken, name: "Olive Owner", email: "owner@example.org", password: PASSWORD, organizationName: "Example Org" });
    orgId = (await owner.organizations.list()).items[0].id;
    const domain = await owner.domains.create({ organizationId: orgId, name: "example.org" });
    stack.dns.setTxt(domain.verification.name, [domain.verification.value]);
    expect((await owner.domains.verify(domain.id)).verified).toBe(true);
    const mailbox = await owner.mailboxes.create({ domainId: domain.id, localPart: "annika", displayName: "Annika Berg", password: "annika-mailbox-pass-1" });
    mailboxId = mailbox.id;
  });

  afterAll(async () => {
    await stack?.stop();
  });

  it("opens the search window and finds the seeded mailbox", async () => {
    const { answer, groups, options } = await openAndType(owner, me, "anni");
    expect(answer.query).toBe("anni");
    for (const item of answer.items) expectShape(item, HIT);
    const hit = answer.items.find((h: SearchHit) => h.id === mailboxId);
    expect(hit).toEqual({
      type: "mailbox",
      id: mailboxId,
      title: "annika@example.org",
      subtitle: "Annika Berg",
      status: null,
      organizationId: orgId,
      organizationName: "Example Org",
      parentId: null,
    });

    const group = groups.find((g) => g.label === "Mailboxes");
    expect(group?.items[0]).toMatchObject({
      label: "annika@example.org",
      detail: "Annika Berg · Example Org",
      href: `/mailboxes?q=annika%40example.org&open=${mailboxId}`,
      ranges: [[0, 4]],
    });
    // Arrowing down reaches it, and help is always last.
    expect(options.some((o) => o.item.key === `record:mailbox:${mailboxId}`)).toBe(true);
    expect(groups.at(-1)?.label).toBe("Help");
  });

  it("matches the display name and ignores case", async () => {
    const { answer } = await openAndType(owner, me, "BERG");
    expect(answer.items.map((h) => h.id)).toContain(mailboxId);
  });

  it("answers nothing under two characters and refuses over 100", async () => {
    expect((await owner.search.find("a")).items).toEqual([]);
    const tooLong = await owner.search.find("x".repeat(101)).then(
      () => null,
      (error: unknown) => error,
    );
    expect(tooLong).toBeInstanceOf(ApiError);
    expect((tooLong as ApiError).status).toBe(400);
  });

  it("can be cancelled while it runs", async () => {
    const controller = new AbortController();
    const pending = owner.search.find("annika", { signal: controller.signal });
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  });

  it("gives the quick actions the server hostname", async () => {
    expect(await owner.search.context()).toEqual({ hostname: stack.hostname });
  });

  it("shows another organisation's administrator nothing from this one", async () => {
    const other = await owner.organizations.create({ name: "Bakery" });
    await owner.admins.create({ email: "admin@bakery.example", name: "Bakery admin", password: PASSWORD, roles: [{ role: "org_admin", organizationId: other.id }] });
    const bakery = browser(stack);
    const bakeryMe = await bakery.auth.login({ email: "admin@bakery.example", password: PASSWORD });
    const { answer, options } = await openAndType(bakery, bakeryMe, "annika");
    expect(answer.items).toEqual([]);
    expect(options.some((o) => o.item.kind === "record")).toBe(false);
  });
});
