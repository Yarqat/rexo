/**
 * Contract test for "Send through" on a campaign sending domain: the
 * panel's client (src/lib/api/campaigns.ts, sendThrough and
 * sendingProviders) against the real API, field by field against
 * src/lib/api/send-through-types.ts. The mail-ops agent is not running in
 * the stack, so the Postfix route stays unapplied and the test send answers
 * that the mail server cannot be reached.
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
  const keys = Object.keys(value as object).sort();
  expect(keys, "fields differ from the panel's types").toEqual([...required].sort());
}

async function failure(promise: Promise<unknown>): Promise<ApiError> {
  const result = await promise.then(
    () => null,
    (error: unknown) => error,
  );
  expect(result).toBeInstanceOf(ApiError);
  return result as ApiError;
}

const PROVIDER_INFO = [
  "kind",
  "label",
  "host",
  "regions",
  "defaultRegion",
  "ports",
  "fixedUsername",
  "usernameLabel",
  "passwordLabel",
  "credentialsHelp",
  "webhookAuth",
  "signingKeyLabel",
  "webhookHelp",
  "spfInclude",
  "note",
];
const SEND_THROUGH = ["sendingDomainId", "name", "provider"];
const PROVIDER = [
  "kind",
  "label",
  "region",
  "host",
  "port",
  "tlsMode",
  "username",
  "passwordSet",
  "passwordHint",
  "messageStream",
  "configurationSet",
  "spfInclude",
  "webhook",
  "lastTest",
  "routing",
  "dnsHints",
  "updatedAt",
];
const WEBHOOK = [
  "url",
  "urlWithPassword",
  "auth",
  "username",
  "password",
  "signingKeySet",
  "signingKeyHint",
  "publicKey",
  "topicArn",
  "lastEventAt",
  "lastEventType",
  "eventCount",
  "lastRejectedAt",
  "lastRejectedReason",
];

describe("send through: the panel's client against the real API", () => {
  let stack: Stack;
  let api: Api;
  let sendingDomainId: string;

  beforeAll(async () => {
    stack = await startStack({ env: { REXO_CAMPAIGNS_ENGINE_TIMER: "0" } });
    api = browser(stack);
    const setup = await api.setup.bootstrap({ token: stack.bootstrapToken, name: "Olive Owner", email: "owner@example.org", password: "correct-horse-battery-1", organizationName: "Example Trading Ltd" });
    const domain = await api.domains.create({ name: "example.org", organizationId: setup.organization.id });
    stack.dns.setTxt(domain.verification.name, [domain.verification.value]);
    expect((await api.domains.verify(domain.id)).verified).toBe(true);
    const created = await api.campaigns.sendingDomains.create({ parentDomainId: domain.id, name: "news" });
    sendingDomainId = created.id;
    expect(created.sendThrough).toBeNull();
  });

  afterAll(async () => {
    await stack?.stop();
  });

  it("lists the providers in the panel's shape", async () => {
    const catalog = await api.campaigns.sendingProviders();
    expectShape(catalog, ["items"]);
    expect(catalog.items).toHaveLength(11);
    for (const item of catalog.items) {
      expectShape(item, PROVIDER_INFO);
      for (const port of item.ports) expectShape(port, ["port", "tlsMode"]);
      for (const region of item.regions ?? []) expectShape(region, ["value", "label", "host"]);
    }
  });

  it("reads, saves, rotates and removes the provider", async () => {
    const empty = await api.campaigns.sendingDomains.sendThrough.get(sendingDomainId);
    expectShape(empty, SEND_THROUGH);
    expect(empty.provider).toBeNull();

    const saved = await api.campaigns.sendingDomains.sendThrough.save(sendingDomainId, {
      kind: "mailgun",
      region: "eu",
      port: 587,
      username: "postmaster@news.example.org",
      password: "mailgun-secret-4321",
      signingKey: "mailgun-signing-key-0001",
    });
    expectShape(saved, SEND_THROUGH);
    expectShape(saved.provider, PROVIDER);
    expectShape(saved.provider!.webhook, WEBHOOK);
    expectShape(saved.provider!.routing, ["applied", "message"]);
    for (const hint of saved.provider!.dnsHints) expectShape(hint, ["recordType", "name", "value", "note"]);
    expect(saved.provider).toMatchObject({ host: "smtp.eu.mailgun.org", passwordHint: "4321", routing: { applied: false } });
    expect(JSON.stringify(saved)).not.toContain("mailgun-secret-4321");
    expect((await api.campaigns.sendingDomains.get(sendingDomainId)).sendThrough).toEqual({ kind: "mailgun", label: "Mailgun" });

    const refused = await failure(api.campaigns.sendingDomains.sendThrough.save(sendingDomainId, { kind: "mailgun", region: "eu", port: 25 }));
    expect(refused.fields.port).toBeDefined();

    const test = await failure(api.campaigns.sendingDomains.sendThrough.test(sendingDomainId, { to: "ops@example.com" }));
    expect(test.code).toBe("mailops_unavailable");

    const rotated = await api.campaigns.sendingDomains.sendThrough.rotateWebhook(sendingDomainId);
    expect(rotated.provider!.webhook.url).not.toBe(saved.provider!.webhook.url);

    const removed = await api.campaigns.sendingDomains.sendThrough.remove(sendingDomainId);
    expectShape(removed, SEND_THROUGH);
    expect(removed.provider).toBeNull();
  });
});
