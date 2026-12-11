/**
 * Contract test for the campaigns section: the panel's client
 * (src/lib/api/campaigns.ts) against the real API, field by field against
 * src/lib/api/campaigns-types.ts. Campaign mail is handed to a small SMTP
 * stand-in instead of Postfix.
 */
import { createServer, type Server } from "node:net";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApi, type Api } from "../../src/lib/api";
import { ApiError, createHttp } from "../../src/lib/api/client";
import { startStack } from "./stack.mjs";

type Stack = Awaited<ReturnType<typeof startStack>>;

/** Accepts every message and remembers who it was for. */
class Sink {
  server: Server;
  recipients: string[] = [];
  port = 0;
  constructor() {
    this.server = createServer((socket) => {
      let buffer = "";
      let inData = false;
      let to = "";
      socket.write("220 sink ESMTP\r\n");
      socket.on("error", () => undefined);
      socket.on("data", (chunk) => {
        buffer += chunk.toString();
        let index: number;
        while ((index = buffer.indexOf("\r\n")) !== -1) {
          const line = buffer.slice(0, index);
          buffer = buffer.slice(index + 2);
          if (inData) {
            if (line === ".") {
              inData = false;
              this.recipients.push(to);
              socket.write("250 ok\r\n");
            }
            continue;
          }
          const upper = line.toUpperCase();
          if (upper.startsWith("EHLO")) socket.write("250-sink\r\n250 DSN\r\n");
          else if (upper.startsWith("RCPT TO:")) {
            to = /<([^>]*)>/.exec(line)?.[1] ?? "";
            socket.write("250 ok\r\n");
          } else if (upper === "DATA") {
            inData = true;
            socket.write("354 go\r\n");
          } else if (upper === "QUIT") {
            socket.end("221 bye\r\n");
          } else socket.write("250 ok\r\n");
        }
      });
    });
  }
  async start(): Promise<void> {
    await new Promise<void>((resolve) => this.server.listen(0, "127.0.0.1", resolve));
    this.port = (this.server.address() as AddressInfo).port;
  }
  async stop(): Promise<void> {
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
  }
}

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

async function until(check: () => Promise<boolean>, what: string): Promise<void> {
  const deadline = Date.now() + 20000;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}.`);
    await new Promise((r) => setTimeout(r, 100));
  }
}

const PAGE = ["items", "total", "page", "pageSize"];
const DNS_RECORD = ["type", "recordType", "name", "expected", "found", "status", "help", "lookupFailed"];
const WARMUP = ["enabled", "target", "day", "startedAt", "note", "daysToTarget"];
const SENDING_DOMAIN = [
  "id",
  "organizationId",
  "parentDomainId",
  "name",
  "status",
  "verifiedAt",
  "dkimSelector",
  "dkimRecord",
  "dnsRecords",
  "dnsCheckedAt",
  "dailyCap",
  "todayCap",
  "sentToday",
  "warmup",
  "slowdowns",
  "createdAt",
];
const LIST = [
  "id",
  "organizationId",
  "name",
  "description",
  "sendingDomainId",
  "sendingDomain",
  "fromName",
  "fromLocalPart",
  "postalAddress",
  "redirectUrl",
  "formUrl",
  "counts",
  "createdAt",
];
const SUBSCRIBER = ["id", "listId", "email", "name", "fields", "status", "consent", "unsubscribedAt", "softBounces", "verification", "verificationDetail", "verifiedAt", "createdAt"];
const CAMPAIGN = [
  "id",
  "organizationId",
  "name",
  "listId",
  "listName",
  "sendingDomainId",
  "sendingDomain",
  "subject",
  "fromName",
  "fromLocalPart",
  "fromAddress",
  "replyTo",
  "html",
  "text",
  "status",
  "scheduledAt",
  "startedAt",
  "finishedAt",
  "pausedReason",
  "waitingReason",
  "trackOpens",
  "trackClicks",
  "skipRisky",
  "totalRecipients",
  "sent",
  "createdBy",
  "createdAt",
];
const REPORT = [
  "campaignId",
  "status",
  "recipients",
  "queued",
  "sent",
  "failed",
  "skipped",
  "delivered",
  "deferred",
  "bounced",
  "hardBounced",
  "softBounced",
  "complained",
  "unsubscribed",
  "opens",
  "clicks",
  "byProvider",
];

describe("campaigns: the panel's client against the real API", () => {
  let stack: Stack;
  let sink: Sink;
  let api: Api;
  let orgId: string;
  let sendingDomainId: string;
  let listId: string;
  let templateId: string;

  beforeAll(async () => {
    sink = new Sink();
    await sink.start();
    stack = await startStack({ env: { REXO_CAMPAIGNS_SMTP_ADDR: `127.0.0.1:${sink.port}`, REXO_CAMPAIGNS_ENGINE_TIMER: "0" } });
    api = browser(stack);
    const setup = await api.setup.bootstrap({ token: stack.bootstrapToken, name: "Olive Owner", email: "owner@example.org", password: "correct-horse-battery-1", organizationName: "Example Trading Ltd" });
    orgId = setup.organization.id;
    const domain = await api.domains.create({ name: "example.org", organizationId: orgId });
    stack.dns.setTxt(domain.verification.name, [domain.verification.value]);
    expect((await api.domains.verify(domain.id)).verified).toBe(true);
  });

  afterAll(async () => {
    await stack?.stop();
    await sink?.stop();
  });

  it("adds a sending domain, shows its records and verifies it", async () => {
    const parent = (await api.domains.list()).items[0]!;
    const created = await api.campaigns.sendingDomains.create({ parentDomainId: parent.id, name: "news" });
    expectShape(created, SENDING_DOMAIN);
    expectShape(created.warmup, WARMUP);
    expect(created.dnsRecords.map((r) => r.type)).toEqual(["MX", "SPF", "DKIM", "DMARC", "PTR"]);
    for (const record of created.dnsRecords) expectShape(record, DNS_RECORD);
    expectShape(created.dkimRecord, ["name", "value"]);
    sendingDomainId = created.id;

    stack.dns.setMx("news.example.org", [{ priority: 10, exchange: stack.hostname }]);
    stack.dns.setTxt("news.example.org", ["v=spf1 mx ~all"]);
    stack.dns.setTxt(created.dkimRecord!.name, [created.dkimRecord!.value]);
    stack.dns.setTxt("_dmarc.example.org", ["v=DMARC1; p=none"]);
    stack.dns.setPtr(stack.publicIp, [stack.hostname]);
    const checked = await api.campaigns.sendingDomains.check(created.id);
    expect(checked.status).toBe("verified");

    const warm = await api.campaigns.sendingDomains.startWarmup(created.id, 5000);
    expect(warm.warmup).toMatchObject({ enabled: true, day: 1, target: 5000 });
    expect((await api.campaigns.sendingDomains.stopWarmup(created.id)).warmup.enabled).toBe(false);
    expect((await api.campaigns.sendingDomains.update(created.id, { dailyCap: 1000 })).dailyCap).toBe(1000);

    const health = await api.campaigns.sendingDomains.health(created.id, 7);
    expectShape(health, ["sendingDomainId", "name", "todayCap", "warmup", "slowdowns", "days", "schedule"]);
    expectShape(health.days[0], ["day", "sent", "delivered", "deferred", "bounced", "complained", "cap", "providers"]);
    expectShape(health.schedule[0], ["day", "cap"]);
    const page = await api.campaigns.sendingDomains.list();
    expectShape(page, PAGE);
  });

  it("creates a list, adds people with consent, previews and runs an import", async () => {
    const list = await api.campaigns.lists.create({ name: "Newsletter", sendingDomainId, fromName: "Example News", fromLocalPart: "news", postalAddress: "1 Example Street" });
    expectShape(list, LIST);
    expectShape(list.counts, ["subscribed", "pending", "unsubscribed", "bounced", "complained"]);
    listId = list.id;
    const form = await api.campaigns.lists.form(list.id);
    expectShape(form, ["action", "html", "ready"]);
    expect(form.ready).toBe(true);

    const refused = await failure(api.campaigns.lists.addSubscriber(list.id, { email: "ana@example.com", consentNote: "At the shop", consentConfirmed: false }));
    expect(refused.status).toBe(400);
    expect(refused.fields.consentConfirmed).toMatch(/\S/);
    const ana = await api.campaigns.lists.addSubscriber(list.id, { email: "ana@example.com", name: "Ana", consentNote: "At the shop", consentConfirmed: true });
    expectShape(ana, SUBSCRIBER);
    expectShape(ana.consent, ["source", "at", "by", "ip", "note", "confirmedAt"]);

    const rows = [{ email: "ben@example.com", fields: { company: "Example Ltd" } }, { email: "nope" }, { email: "ana@example.com" }];
    const preview = await api.campaigns.lists.previewImport(list.id, rows);
    expectShape(preview, ["rows", "add", "skip"]);
    expectShape(preview.rows[0], ["row", "email", "outcome", "message"]);
    expect(preview).toMatchObject({ add: 1, skip: 2 });
    const started = await api.campaigns.lists.startImport(list.id, { fileName: "people.csv", consentStatement: "Customers who asked for news", consentConfirmed: true });
    expectShape(started, ["id", "listId", "fileName", "consentStatement", "confirmedBy", "added", "skipped", "createdAt"]);
    const imported = await api.campaigns.importRows(started.id, rows);
    expectShape(imported, ["added", "skipped", "rows"]);
    expect(imported.added).toBe(1);

    const subscribers = await api.campaigns.lists.subscribers(list.id, { status: "subscribed" });
    expectShape(subscribers, PAGE);
    expect(subscribers.total).toBe(2);
    const one = await api.campaigns.subscribers.update(ana.id, { name: "Ana L" });
    expect(one.name).toBe("Ana L");
  });

  it("keeps a suppression list", async () => {
    const entry = await api.campaigns.suppressions.create({ organizationId: orgId, email: "gone@example.com" });
    expectShape(entry, ["id", "organizationId", "email", "reason", "detail", "removable", "createdAt"]);
    expect((await api.campaigns.suppressions.list({ reason: "manual" })).total).toBe(1);
    expect(await api.campaigns.suppressions.remove(entry.id)).toEqual({ ok: true });
  });

  it("saves templates", async () => {
    const template = await api.campaigns.templates.create({ organizationId: orgId, name: "Monthly", subject: "Hello {{ first_name | there }}", html: "<p>Hi {{ name }}</p>" });
    expectShape(template, ["id", "organizationId", "name", "subject", "html", "text", "createdAt", "updatedAt"]);
    templateId = template.id;
    expect((await api.campaigns.templates.update(template.id, { text: "Hi" })).text).toBe("Hi");
    expectShape(await api.campaigns.templates.list(), PAGE);
  });

  it("writes, previews, tests, sends and reports on a campaign", async () => {
    const campaign = await api.campaigns.campaigns.create({ name: "May news", listId, sendingDomainId, templateId, fromLocalPart: "news" });
    expectShape(campaign, CAMPAIGN);
    expect(campaign.subject).toBe("Hello {{ first_name | there }}");
    const preview = await api.campaigns.campaigns.preview(campaign.id);
    expectShape(preview, ["subject", "html", "text", "unknownTags", "recipients"]);
    expect(preview).toMatchObject({ subject: "Hello Ana", recipients: 2 });

    const test = await api.campaigns.campaigns.test(campaign.id, ["me@example.net"]);
    expectShape(test, ["sent", "failed"]);
    expect(test.sent).toEqual(["me@example.net"]);

    const sending = await api.campaigns.campaigns.schedule(campaign.id);
    expect(["sending", "sent"]).toContain(sending.status);
    await until(async () => (await api.campaigns.campaigns.get(campaign.id)).status === "sent", "the campaign to be sent");
    expect(sink.recipients.filter((r) => r !== "me@example.net").sort()).toEqual(["ana@example.com", "ben@example.com"]);

    const report = await api.campaigns.campaigns.report(campaign.id);
    expectShape(report, REPORT);
    expect(report).toMatchObject({ recipients: 2, sent: 2, opens: null, clicks: null });
    expectShape(report.byProvider[0], ["provider", "sent", "delivered", "deferred", "bounced", "complained"]);
    const recipients = await api.campaigns.campaigns.recipients(campaign.id, { status: "sent" });
    expectShape(recipients, PAGE);
    expectShape(recipients.items[0], ["id", "email", "provider", "status", "delivery", "bounceType", "detail", "sentAt", "deliveredAt", "complainedAt", "unsubscribedAt"]);
    const notEditable = await failure(api.campaigns.campaigns.update(campaign.id, { name: "Changed" }));
    expect(notEditable.code).toBe("campaign_not_editable");
  });

  it("shows the address-checking settings without any key", async () => {
    const settings = await api.campaigns.verification.get(orgId);
    expectShape(settings, ["organizationId", "provider", "keySet", "keyLast4", "updatedAt", "providers"]);
    expect(settings.keySet).toBe(false);
    expect(settings.providers.map((p) => p.id)).toEqual(["zerobounce", "neverbounce"]);
    expect((await failure(api.campaigns.verification.credits(orgId))).code).toBe("verification_not_set_up");
  });
});
