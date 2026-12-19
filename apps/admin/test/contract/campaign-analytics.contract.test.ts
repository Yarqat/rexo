/**
 * Contract test for campaign reports, the analytics overview and subscriber
 * profiles: the panel's client (src/lib/api/analytics.ts) against the real
 * API, field by field against src/lib/api/analytics-types.ts.
 */
import { createServer, type Server } from "node:net";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApi, type Api } from "../../src/lib/api";
import { createHttp } from "../../src/lib/api/client";
import { startStack } from "./stack.mjs";

type Stack = Awaited<ReturnType<typeof startStack>>;

/** Accepts every message and keeps it. */
class Sink {
  server: Server;
  messages: { to: string; data: string }[] = [];
  port = 0;
  constructor() {
    this.server = createServer((socket) => {
      let buffer = "";
      let inData = false;
      let to = "";
      let data: string[] = [];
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
              this.messages.push({ to, data: data.join("\n") });
              data = [];
              socket.write("250 ok\r\n");
            } else data.push(line.startsWith("..") ? line.slice(1) : line);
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
          } else if (upper === "QUIT") socket.end("221 bye\r\n");
          else socket.write("250 ok\r\n");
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

const cookies = new Map<string, string>();
function browser(stack: Stack): Api {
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

async function until(check: () => Promise<boolean>, what: string): Promise<void> {
  const deadline = Date.now() + 20000;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}.`);
    await new Promise((r) => setTimeout(r, 100));
  }
}

function decodeQp(raw: string): string {
  return raw.replace(/=\r?\n/g, "").replace(/=([0-9A-F]{2})/g, (_m, hex: string) => String.fromCharCode(parseInt(hex, 16)));
}

const PAGE = ["items", "total", "page", "pageSize"];
const POINT = ["at", "opens", "clicks", "unsubscribes"];
const PROVIDER = ["provider", "sent", "delivered", "deferred", "bounced", "complained"];
const SHARE = ["key", "people", "opens", "clicks"];
const ACTIVITY_ROW = [
  "id",
  "subscriberId",
  "email",
  "name",
  "state",
  "status",
  "delivery",
  "bounceType",
  "detail",
  "provider",
  "sentAt",
  "deliveredAt",
  "firstOpenAt",
  "lastOpenAt",
  "opens",
  "machineOpensOnly",
  "clicks",
  "machineClicksOnly",
  "links",
  "webViews",
  "unsubscribedAt",
  "complainedAt",
  "variant",
];

describe("campaign reports: the panel's client against the real API", () => {
  let stack: Stack;
  let sink: Sink;
  let api: Api;
  let campaignId: string;
  let anaId: string;

  beforeAll(async () => {
    sink = new Sink();
    await sink.start();
    stack = await startStack({ env: { REXO_CAMPAIGNS_SMTP_ADDR: `127.0.0.1:${sink.port}`, REXO_CAMPAIGNS_ENGINE_TIMER: "0" } });
    api = browser(stack);
    const setup = await api.setup.bootstrap({ token: stack.bootstrapToken, name: "Olive Owner", email: "owner@example.org", password: "correct-horse-battery-1", organizationName: "Example Trading Ltd" });
    const orgId = setup.organization.id;
    const domain = await api.domains.create({ name: "example.org", organizationId: orgId });
    stack.dns.setTxt(domain.verification.name, [domain.verification.value]);
    await api.domains.verify(domain.id);
    const sending = await api.campaigns.sendingDomains.create({ parentDomainId: domain.id, name: "news" });
    stack.dns.setMx("news.example.org", [{ priority: 10, exchange: stack.hostname }]);
    stack.dns.setTxt("news.example.org", ["v=spf1 mx ~all"]);
    stack.dns.setTxt(sending.dkimRecord!.name, [sending.dkimRecord!.value]);
    stack.dns.setTxt("_dmarc.example.org", ["v=DMARC1; p=none"]);
    stack.dns.setPtr(stack.publicIp, [stack.hostname]);
    await api.campaigns.sendingDomains.check(sending.id);
    const list = await api.campaigns.lists.create({ name: "Newsletter", sendingDomainId: sending.id, fromName: "Example News", fromLocalPart: "news", postalAddress: "1 Example Street" });
    anaId = (await api.campaigns.lists.addSubscriber(list.id, { email: "ana@example.com", name: "Ana", consentNote: "At the shop", consentConfirmed: true })).id;
    await api.campaigns.lists.addSubscriber(list.id, { email: "ben@icloud.com", name: "Ben", consentNote: "At the shop", consentConfirmed: true });
    const campaign = await api.campaigns.campaigns.create({
      name: "December news",
      listId: list.id,
      sendingDomainId: sending.id,
      fromLocalPart: "news",
      subject: "Hello",
      html: '<p>Hi {{ first_name | there }}, <a href="https://example.com/offer">our offer</a></p>',
      trackOpens: true,
      trackClicks: true,
    });
    expect(campaign.webVersionLink).toBe(true);
    campaignId = campaign.id;
    await api.campaigns.campaigns.schedule(campaign.id);
    await until(async () => (await api.campaigns.campaigns.get(campaign.id)).status === "sent", "the campaign to be sent");
    // Ana opens, clicks and views the web version in a browser.
    const origin = stack.apiUrl.replace(/\/api\/v1$/, "");
    const body = decodeQp(sink.messages.find((m) => m.to === "ana@example.com")!.data);
    const path = (re: RegExp) => `${origin}/api/v1/public/campaigns/${re.exec(body)![1]}`;
    const ua = { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36" };
    // So soon after sending these count as automatic; the shapes are what matter here.
    await fetch(path(/\/api\/v1\/public\/campaigns\/(o\/[0-9a-f]+\.gif)/), { headers: ua });
    await fetch(path(/\/api\/v1\/public\/campaigns\/(c\/[0-9a-f]+\/0)/), { headers: ua, redirect: "manual" });
    await fetch(path(/\/api\/v1\/public\/campaigns\/(v\/[0-9a-f]+)/), { headers: ua });
  });

  afterAll(async () => {
    await stack?.stop();
    await sink?.stop();
  });

  it("reads a campaign's report", async () => {
    const r = await api.analytics.report(campaignId);
    expectShape(r, ["campaignId", "status", "trackOpens", "trackClicks", "startedAt", "retentionDays", "summary", "hourly", "daily", "links", "clients", "systems", "providers"]);
    expectShape(r.summary, [
      "recipients",
      "queued",
      "held",
      "sent",
      "delivered",
      "deferred",
      "hardBounced",
      "softBounced",
      "complained",
      "unsubscribed",
      "failed",
      "skipped",
      "opens",
      "clicks",
      "webViews",
    ]);
    expectShape(r.summary.opens, ["unique", "total", "likelyHuman", "machine", "machineByReason"]);
    expectShape(r.summary.clicks, ["unique", "total", "likelyHuman", "machine", "machineByReason"]);
    expectShape(r.summary.webViews, ["unique", "total"]);
    expect(r.summary).toMatchObject({ sent: 2, opens: { unique: 1 }, clicks: { unique: 1 } });
    expect(r.hourly).toHaveLength(48);
    expectShape(r.hourly[0], POINT);
    expectShape(r.daily[0], POINT);
    expectShape(r.links[0], ["index", "url", "clicks", "humanClicks", "uniqueClickers"]);
    expectShape(r.clients[0], SHARE);
    expectShape(r.systems[0], SHARE);
    expect(r.providers.map((p) => p.provider)).toEqual(["gmail", "outlook", "yahoo", "icloud", "other"]);
    expectShape(r.providers[0], PROVIDER);
    expectShape(await api.analytics.clickMap(campaignId), ["html"]);
  });

  it("pages recipients, exports them and makes a segment", async () => {
    const page = await api.analytics.recipients(campaignId, { filter: "opened" });
    expectShape(page, PAGE);
    expect(page.total).toBe(1);
    expectShape(page.items[0], ACTIVITY_ROW);
    // Seconds after sending, her click looks automatic, so no link is listed as clicked by a person.
    expect(page.items[0]).toMatchObject({ email: "ana@example.com", subscriberId: anaId, clicks: 1, links: [] });
    const url = api.analytics.exportUrl(campaignId, { filter: "not_opened" });
    expect(url).toBe(`/api/v1/campaigns/${campaignId}/activity/export?filter=not_opened`);
    const res = await fetch(`${stack.apiUrl.replace(/\/api\/v1$/, "")}${url}`, { headers: { Cookie: [...cookies].map(([k, v]) => `${k}=${v}`).join("; ") } });
    expect(res.status).toBe(200);
    expect((await res.text()).trim().split("\r\n")).toHaveLength(2);
    const segment = await api.analytics.segmentFromReport(campaignId, { name: "Did not open December", activity: "not_opened" });
    expect(segment).toMatchObject({ count: 1, conditions: [{ field: "campaign", op: "not_opened", value: campaignId }] });
  });

  it("reads the overview", async () => {
    const o = await api.analytics.overview({ days: 30 });
    expectShape(o, ["days", "from", "to", "totals", "daily", "lists", "providers", "campaigns"]);
    expectShape(o.totals, ["campaigns", "sent", "delivered", "openTracked", "opened", "clickTracked", "clicked", "unsubscribed", "bounced", "complained"]);
    expectShape(o.daily[0], ["day", "sent", "opened", "clicked", "unsubscribed", "bounced", "complained"]);
    expectShape(o.lists[0], ["listId", "name", "subscribed", "joined", "unsubscribed", "days"]);
    expectShape(o.lists[0]!.days[0], ["day", "joined", "unsubscribed"]);
    expectShape(o.providers[0], PROVIDER);
    expectShape(o.campaigns[0], ["id", "name", "status", "startedAt", "trackOpens", "trackClicks", "sent", "delivered", "opened", "clicked", "unsubscribed", "bounced", "complained"]);
    expect(o.totals).toMatchObject({ campaigns: 1, sent: 2 });
  });

  it("reads a subscriber's profile and activity", async () => {
    const p = await api.analytics.profile(anaId);
    expectShape(p, ["subscriberId", "organizationId", "email", "name", "consent", "lists", "suppression", "segments", "totals"]);
    expectShape(p.consent, ["listName", "source", "at", "by", "ip", "note", "confirmedAt"]);
    expectShape(p.lists[0], ["subscriberId", "listId", "listName", "status", "joinedAt", "unsubscribedAt"]);
    expectShape(p.totals, ["campaigns", "opened", "clicked", "workflowMessages"]);
    expect(p.segments).toEqual([]);
    const events = await api.analytics.profileActivity(anaId);
    expectShape(events, PAGE);
    expectShape(events.items[0], ["at", "type", "source", "sourceId", "sourceName", "detail", "machine"]);
    expect(events.items.map((e) => e.type)).toEqual(expect.arrayContaining(["sent", "opened", "clicked", "web_view"]));
  });
});
