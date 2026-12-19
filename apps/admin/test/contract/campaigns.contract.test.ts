/**
 * Contract test for the campaigns section: the panel's client
 * (src/lib/api/campaigns.ts) against the real API, field by field against
 * src/lib/api/campaigns-types.ts. Campaign mail is handed to a small SMTP
 * stand-in instead of Postfix.
 */
import { createServer, type Server } from "node:net";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { normalizeDesign, renderDesign } from "../../src/components/campaigns/designer/email-design";
import { STARTERS } from "../../src/components/campaigns/designer/starters";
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
  "sendThrough",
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
const SUBSCRIBER = ["id", "listId", "email", "name", "fields", "status", "consent", "unsubscribedAt", "softBounces", "verification", "verificationDetail", "verifiedAt", "createdAt", "tags", "timeZone"];
// Sending settings (src/lib/api/campaign-sending-types.ts).
const CAMPAIGN_SENDING = [
  "preheader",
  "footerText",
  "includeTargets",
  "excludeTargets",
  "frequencyCapHours",
  "timeZone",
  "localDelivery",
  "sendAtLocal",
  "maxPerHour",
  "spreadHours",
  "utm",
  "resend",
  "resendOf",
  "audience",
];
const UTM = ["enabled", "source", "medium", "campaign", "domains"];
const RESEND = ["enabled", "afterDays", "subject", "campaignId", "campaignName", "campaignStatus", "dueAt"];
const TARGET = ["listId", "listName", "segmentId", "segmentName"];
const AUDIENCE = ["matched", "excluded", "capped"];
const ORG_SETTINGS = [
  "organizationId",
  "fromName",
  "fromLocalPart",
  "replyTo",
  "postalAddress",
  "footerText",
  "timeZone",
  "frequencyCapHours",
  "quietHoursEnabled",
  "quietStart",
  "quietEnd",
  "trackClicks",
  "trackOpens",
  "utm",
  "canEdit",
  "updatedBy",
  "updatedAt",
];
const ESTIMATE = ["recipients", "total", "startAt", "finishAt", "limits", "summary", "todayCap", "sentToday", "warmup"];
const PRESEND = ["ready", "items", "spam", "links", "summary", "checkedAt"];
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
  "design",
  "status",
  "scheduledAt",
  "startedAt",
  "finishedAt",
  "pausedReason",
  "waitingReason",
  "trackOpens",
  "trackClicks",
  "skipRisky",
  "webVersionLink",
  "totalRecipients",
  "sent",
  "createdBy",
  "createdAt",
  "segmentId",
  "segmentName",
  "abTest",
  ...CAMPAIGN_SENDING,
];
const SEGMENT = ["id", "organizationId", "listId", "name", "match", "conditions", "count", "activeCampaigns", "createdBy", "createdAt", "updatedAt"];
const AB_TEST = ["variants", "testPercent", "waitHours", "winnerBy", "chooseHours", "phase", "decideAt", "winner", "winnerReason", "decidedAt", "decidedBy"];
const AB_RESULT = ["recipients", "sent", "delivered", "bounced", "opens", "clicks", "unsubscribed", "complained"];
const RECIPIENT = ["id", "email", "provider", "status", "delivery", "bounceType", "detail", "sentAt", "deliveredAt", "complainedAt", "unsubscribedAt", "variant"];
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
  "segmentName",
  "abTest",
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
    expectShape(template, ["id", "organizationId", "name", "subject", "html", "text", "design", "createdAt", "updatedAt"]);
    expect(template.design).toBeNull();
    templateId = template.id;
    expect((await api.campaigns.templates.update(template.id, { text: "Hi" })).text).toBe("Hi");
    expectShape(await api.campaigns.templates.list(), PAGE);
  });

  it("saves a designed template: the API renders the HTML from the design", async () => {
    const design = STARTERS.find((s) => s.id === "announcement")!.build(() => `b${Math.random().toString(36).slice(2, 10)}`);
    const template = await api.campaigns.templates.create({ organizationId: orgId, name: "Designed", design, html: "<p>left out by the client</p>" });
    expect(template.design).toEqual(normalizeDesign(design));
    expect(template.html).toBe(renderDesign(design));
    const plain = await api.campaigns.templates.update(template.id, { design: null, html: template.html });
    expect(plain.design).toBeNull();
    await api.campaigns.templates.remove(template.id);
  });

  it("uploads a picture for the designer and serves it publicly", async () => {
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 2, 0, 0, 0, 1, 8, 6, 0, 0, 0]);
    const image = await api.campaigns.images.upload(new Blob([png], { type: "image/png" }), { organizationId: orgId, fileName: "dot.png" });
    expectShape(image, ["id", "organizationId", "url", "contentType", "size", "width", "height", "fileName", "createdAt"]);
    expect(image).toMatchObject({ contentType: "image/png", width: 2, height: 1, fileName: "dot.png" });
    const list = await api.campaigns.images.list({ organizationId: orgId });
    expectShape(list, PAGE);
    expect(list.items.map((i) => i.id)).toContain(image.id);
    const bad = await failure(api.campaigns.images.upload(new Blob(["<svg/>"], { type: "image/svg+xml" }), { organizationId: orgId }));
    expect(bad.code).toBe("image_type_not_allowed");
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
    expectShape(recipients.items[0], RECIPIENT);
    const notEditable = await failure(api.campaigns.campaigns.update(campaign.id, { name: "Changed" }));
    expect(notEditable.code).toBe("campaign_not_editable");
  });

  it("saves segments with a live count and sends to one", async () => {
    expect(await api.campaigns.lists.fields(listId)).toEqual({ fields: ["company"] });
    const rule = { match: "all" as const, conditions: [{ field: "field" as const, key: "company", op: "is_not_empty" }] };
    const counted = await api.campaigns.lists.countSegment(listId, rule);
    expectShape(counted, ["count", "total"]);
    expect(counted).toEqual({ count: 1, total: 2 });
    const bad = await failure(api.campaigns.lists.countSegment(listId, { match: "all", conditions: [{ field: "joined", op: "before", value: "soon" }] }));
    expect(bad.fields.conditions).toMatch(/Condition 1/);
    const segment = await api.campaigns.lists.createSegment(listId, { name: "Companies", ...rule });
    expectShape(segment, SEGMENT);
    expect(segment.count).toBe(1);
    expect((await api.campaigns.lists.segments(listId)).items.map((s) => s.id)).toEqual([segment.id]);
    expect((await api.campaigns.segments.update(segment.id, { name: "With a company" })).name).toBe("With a company");
    expect((await api.campaigns.segments.get(segment.id)).name).toBe("With a company");

    const campaign = await api.campaigns.campaigns.create({ name: "Company news", listId, sendingDomainId, fromLocalPart: "news", subject: "For companies", html: "<p>Hi</p>", segmentId: segment.id });
    expect(campaign).toMatchObject({ segmentId: segment.id, segmentName: "With a company", abTest: null });
    expect((await api.campaigns.campaigns.preview(campaign.id)).recipients).toBe(1);
    const scheduled = await api.campaigns.campaigns.schedule(campaign.id, new Date(Date.now() + 3600_000).toISOString());
    expect(scheduled.status).toBe("scheduled");
    expect((await failure(api.campaigns.segments.remove(segment.id))).code).toBe("segment_in_use");
    await api.campaigns.campaigns.cancel(campaign.id);
    expect(await api.campaigns.segments.remove(segment.id)).toEqual({ ok: true });
  });

  it("tests subject lines and lets the administrator choose", async () => {
    const noTracking = await failure(
      api.campaigns.campaigns.create({ name: "Test", listId, sendingDomainId, fromLocalPart: "news", html: "<p>Hi</p>", abTest: { variants: [{ subject: "A" }, { subject: "B" }], winnerBy: "clicks" } }),
    );
    expect(noTracking.fields.abTest).toMatch(/click/);
    const campaign = await api.campaigns.campaigns.create({
      name: "Subject test",
      listId,
      sendingDomainId,
      fromLocalPart: "news",
      html: "<p>Hi</p>",
      abTest: { variants: [{ subject: "First idea" }, { subject: "Second idea", fromName: "Ana at Example" }], testPercent: 50, winnerBy: "manual", chooseHours: 12 },
    });
    expectShape(campaign.abTest, AB_TEST);
    expectShape(campaign.abTest!.variants[0], ["subject", "fromName"]);
    expect(campaign.subject).toBe("First idea");
    expect(campaign.abTest).toMatchObject({ chooseHours: 12, decidedBy: "" });
    const badDeadline = await failure(
      api.campaigns.campaigns.update(campaign.id, { abTest: { variants: [{ subject: "First idea" }, { subject: "Second idea" }], winnerBy: "manual", chooseHours: 200 } }),
    );
    expect(badDeadline.status).toBe(400);
    const sending = await api.campaigns.campaigns.schedule(campaign.id);
    expect(sending.abTest?.phase).toBe("testing");
    await until(async () => (await api.campaigns.campaigns.report(campaign.id)).abTest?.canChoose === true, "the test group to be sent");
    const report = await api.campaigns.campaigns.report(campaign.id);
    expectShape(report.abTest, [
      "winnerBy",
      "phase",
      "testPercent",
      "waitHours",
      "chooseHours",
      "decideAt",
      "winner",
      "winnerReason",
      "decidedAt",
      "decidedBy",
      "ahead",
      "variants",
      "rest",
      "waiting",
      "canChoose",
    ]);
    // Rexo sends the subject that is ahead 12 hours after the test group, unless someone chooses.
    expect(report.abTest).toMatchObject({ chooseHours: 12, ahead: 0 });
    expect(new Date(report.abTest!.decideAt!).getTime()).toBeGreaterThan(Date.now() + 11.9 * 3600_000);
    expectShape(report.abTest!.variants[0], [...AB_RESULT, "index", "letter", "subject", "fromName", "winner"]);
    expect(report.abTest!.variants.map((v) => v.sent)).toEqual([1, 1]);
    const held = await api.campaigns.campaigns.recipients(campaign.id, { status: "held" });
    expect(held.total).toBe(0);
    const chosen = await api.campaigns.campaigns.chooseWinner(campaign.id, 1);
    expect(chosen.abTest).toMatchObject({ winner: 1, phase: "winner", decidedBy: "admin" });
    expect((await failure(api.campaigns.campaigns.chooseWinner(campaign.id, 0))).code).toBe("ab_not_waiting");
  });

  it("keeps organisation defaults and sending settings, and estimates and checks before sending", async () => {
    const settings = await api.campaigns.settings.get(orgId);
    expectShape(settings, ORG_SETTINGS);
    expectShape(settings.utm, UTM);
    const saved = await api.campaigns.settings.update({ organizationId: orgId, fromLocalPart: "hello", quietStart: "22:00", utm: { enabled: true, source: "newsletter", medium: "email" } });
    expect(saved).toMatchObject({ fromLocalPart: "hello", quietStart: "22:00", canEdit: true, utm: { enabled: true, campaign: "" } });
    const bad = await failure(api.campaigns.settings.update({ organizationId: orgId, timeZone: "Atlantis" }));
    expect(bad.fields.timeZone).toMatch(/time zone/);

    const partners = await api.campaigns.lists.create({ name: "Partners", sendingDomainId, postalAddress: "1 Example Street, Example Town" });
    const cleo = await api.campaigns.lists.addSubscriber(partners.id, { email: "cleo@example.com", consentNote: "Asked at the fair", consentConfirmed: true, timeZone: "Europe/Berlin" });
    expect(cleo.timeZone).toBe("Europe/Berlin");
    await api.campaigns.lists.addSubscriber(partners.id, { email: "ben@example.com", consentNote: "Asked at the fair", consentConfirmed: true });
    const campaign = await api.campaigns.campaigns.create({
      name: "Spring settings",
      listId,
      sendingDomainId,
      subject: "Spring",
      html: "<p>Hello {{ first_name | there }}, here is our spring news with plenty to read.</p>",
      preheader: "Fresh news",
      includeTargets: [{ listId: partners.id }],
      timeZone: "Europe/London",
    });
    expectShape(campaign, CAMPAIGN);
    expectShape(campaign.utm, UTM);
    expectShape(campaign.resend, RESEND);
    expectShape(campaign.includeTargets[0], TARGET);
    expect(campaign).toMatchObject({ fromLocalPart: "hello", preheader: "Fresh news", audience: null, resendOf: null });

    const estimate = await api.campaigns.campaigns.estimate(campaign.id, { maxPerHour: 1 });
    expectShape(estimate, ESTIMATE);
    expectShape(estimate.recipients, AUDIENCE);
    // ana and ben on the first list, ben again and cleo on the second: three people.
    expect(estimate.total).toBe(3);
    expect(estimate.limits).toContain("speed");

    const checks = await api.campaigns.campaigns.checks(campaign.id);
    expectShape(checks, PRESEND);
    expectShape(checks.summary, ["recipients", "total", "sender", "replyTo", "subjects", "schedule", "startAt", "finishAt", "estimate"]);
    expectShape(checks.spam, ["status", "score", "required", "action", "symbols", "reason"]);
    expectShape(checks.items[0], ["id", "level", "section", "title", "detail"]);
    // No spam filter runs next to the contract API: the check says so and does not block.
    expect(checks.spam.status).toBe("unavailable");
    expect(checks.ready).toBe(true);

    const scheduled = await api.campaigns.campaigns.scheduleAt(campaign.id, { localTime: "2027-03-14T09:00", timeZone: "Europe/London", localDelivery: true });
    expect(scheduled).toMatchObject({ status: "scheduled", scheduledAt: "2027-03-13T19:00:00.000Z", localDelivery: true, sendAtLocal: "2027-03-14T09:00" });
    await api.campaigns.campaigns.cancel(campaign.id);
    await api.campaigns.settings.update({ organizationId: orgId, fromLocalPart: "", utm: { enabled: false } });
  });

  it("shows the address-checking settings without any key", async () => {
    const settings = await api.campaigns.verification.get(orgId);
    expectShape(settings, ["organizationId", "provider", "keySet", "keyLast4", "updatedAt", "providers"]);
    expect(settings.keySet).toBe(false);
    expect(settings.providers.map((p) => p.id)).toEqual(["zerobounce", "neverbounce"]);
    expect((await failure(api.campaigns.verification.credits(orgId))).code).toBe("verification_not_set_up");
  });
});
