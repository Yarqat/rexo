/**
 * Contract test for workflows and tags: the panel's client
 * (src/lib/api/workflows.ts) against the real API, field by field against
 * src/lib/api/workflows-types.ts. Mail goes to a small SMTP stand-in.
 */
import { createServer, type Server } from "node:net";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApi, type Api } from "../../src/lib/api";
import { ApiError, createHttp } from "../../src/lib/api/client";
import type { WorkflowStep } from "../../src/lib/api/workflows-types";
import { ROOT_SLOT, type Graph, insertStep, makeStep } from "../../src/lib/workflows";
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
  const deadline = Date.now() + 45000;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}.`);
    await new Promise((r) => setTimeout(r, 200));
  }
}

const PAGE = ["items", "total", "page", "pageSize"];
const PEOPLE_COUNTS = ["active", "finished", "stopped"];
const SUMMARY = [
  "id",
  "organizationId",
  "name",
  "listId",
  "listName",
  "sendingDomainId",
  "sendingDomain",
  "status",
  "pausedReason",
  "trigger",
  "triggerLabel",
  "stepCount",
  "emailCount",
  "people",
  "activatedAt",
  "createdAt",
  "updatedAt",
];
const WORKFLOW = [
  ...SUMMARY,
  "description",
  "fromName",
  "fromLocalPart",
  "fromAddress",
  "replyTo",
  "waitingReason",
  "trackOpens",
  "trackClicks",
  "timeZone",
  "window",
  "allowReentry",
  "maxVisits",
  "segmentId",
  "segmentName",
  "exitOnSegmentLeave",
  "frequencyCapHours",
  "audience",
  "rootId",
  "steps",
  "version",
  "problems",
  "stats",
  "createdBy",
];
const STEP = ["id", "type", "name", "config", "next"];
const STATS = ["waiting", "entered", "sent", "opened", "clicked"];
const TEMPLATE = ["key", "name", "description", "trigger", "rootId", "steps"];
const STEP_REPORT = ["stepId", "type", "name", "label", "deleted", "waiting", "entered", "paths", "email", "actions"];
const EMAIL_REPORT = ["queued", "sent", "failed", "skipped", "delivered", "deferred", "bounced", "complained", "unsubscribed", "opens", "clicks"];
const PERSON = ["id", "subscriberId", "email", "status", "exitReason", "round", "stepId", "dueAt", "enteredAt", "endedAt", "visits"];
const VISIT = ["stepId", "stepType", "stepLabel", "round", "enteredAt", "leftAt", "outcome", "detail"];
const TAG = ["id", "organizationId", "name", "subscribers", "createdAt"];

function email(subject: string): WorkflowStep {
  const step = makeStep("email");
  step.config = { subject, preheader: "A short preview", html: `<p>Hello {{ first_name | there }}, this is ${subject}.</p>`, text: "", design: null };
  return step;
}

describe("workflows: the panel's client against the real API", () => {
  let stack: Stack;
  let sink: Sink;
  let api: Api;
  let organizationId: string;
  let listId: string;
  let anaId: string;
  let sendingDomainId: string;

  beforeAll(async () => {
    sink = new Sink();
    await sink.start();
    stack = await startStack({
      env: { REXO_CAMPAIGNS_SMTP_ADDR: `127.0.0.1:${sink.port}`, REXO_POSTFIX_ADDR: `127.0.0.1:${sink.port}`, REXO_CAMPAIGNS_ENGINE_TIMER: "0" },
    });
    api = browser(stack);
    const setup = await api.setup.bootstrap({ token: stack.bootstrapToken, name: "Olive Owner", email: "owner@example.org", password: "correct-horse-battery-1", organizationName: "Example Trading Ltd" });
    organizationId = setup.organization.id;
    const domain = await api.domains.create({ name: "example.org", organizationId });
    stack.dns.setTxt(domain.verification.name, [domain.verification.value]);
    expect((await api.domains.verify(domain.id)).verified).toBe(true);
    const created = await api.campaigns.sendingDomains.create({ parentDomainId: domain.id, name: "news" });
    stack.dns.setMx("news.example.org", [{ priority: 10, exchange: stack.hostname }]);
    stack.dns.setTxt("news.example.org", ["v=spf1 mx ~all"]);
    stack.dns.setTxt(created.dkimRecord!.name, [created.dkimRecord!.value]);
    stack.dns.setTxt("_dmarc.example.org", ["v=DMARC1; p=none"]);
    stack.dns.setPtr(stack.publicIp, [stack.hostname]);
    expect((await api.campaigns.sendingDomains.check(created.id)).status).toBe("verified");
    sendingDomainId = created.id;
    const list = await api.campaigns.lists.create({ name: "Customers", sendingDomainId, fromName: "Example", fromLocalPart: "news", postalAddress: "1 Example Street" });
    listId = list.id;
    const ana = await api.campaigns.lists.addSubscriber(listId, { email: "ana@example.com", name: "Ana", consentNote: "At the shop", consentConfirmed: true });
    anaId = ana.id;
    expect(ana.tags).toEqual([]);
  });

  afterAll(async () => {
    await stack?.stop();
    await sink?.stop();
  });

  it("offers templates and creates a workflow from one", async () => {
    const templates = await api.workflows.templates();
    expect(templates.map((t) => t.key)).toEqual(expect.arrayContaining(["blank", "welcome", "reengage", "birthday", "onboarding", "tag_followup"]));
    for (const t of templates) {
      expectShape(t, TEMPLATE);
      for (const s of t.steps) expectShape(s, STEP);
    }
    const created = await api.workflows.create({ name: "Welcome series", listId, sendingDomainId, fromLocalPart: "hello", template: "welcome" });
    expectShape(created, WORKFLOW);
    expectShape(created.people, PEOPLE_COUNTS);
    expect(created).toMatchObject({ status: "draft", audience: null, trigger: { type: "list_join" }, fromAddress: "hello@news.example.org", frequencyCapHours: 0 });
    // The frequency limit is off by default and can be turned on per workflow.
    expect((await api.workflows.update(created.id, { frequencyCapHours: 48 })).frequencyCapHours).toBe(48);
    expect(created.steps.length).toBeGreaterThan(0);
    const template = templates.find((t) => t.key === "welcome")!;
    // New ids, same shape as the template.
    expect(created.steps.map((s) => s.type)).toEqual(template.steps.map((s) => s.type));
    expect(created.steps.some((s) => template.steps.some((t) => t.id === s.id))).toBe(false);
    for (const s of created.steps) {
      expectShape(s, STEP);
      if (created.stats[s.id]) expectShape(created.stats[s.id], STATS);
    }
    expect(await api.workflows.remove(created.id)).toEqual({ ok: true });
  });

  it("saves the graph, refuses an old version, runs, and reports on it", async () => {
    const created = await api.workflows.create({ name: "Onboarding", listId, sendingDomainId, fromLocalPart: "hello", template: "blank" });
    expect(created.steps).toEqual([]);
    expect(created.problems.map((p) => p.message)).toContain("Add at least one step.");

    const welcome = email("Welcome");
    const wait = makeStep("wait");
    wait.config = { kind: "duration", amount: 3, unit: "days" };
    const tips = email("Tips");
    const tag = makeStep("tag");
    tag.config = { action: "add", tag: "onboarded" };
    let graph: Graph = { rootId: null, steps: [] };
    graph = insertStep(graph, ROOT_SLOT, welcome);
    graph = insertStep(graph, { parentId: welcome.id, key: "next" }, tag);
    graph = insertStep(graph, { parentId: tag.id, key: "next" }, wait);
    graph = insertStep(graph, { parentId: wait.id, key: "next" }, tips);

    const saved = await api.workflows.saveGraph(created.id, { version: created.version, trigger: { type: "list_join", includeImports: false }, rootId: graph.rootId, steps: graph.steps });
    expectShape(saved, WORKFLOW);
    expect(saved.version).toBe(created.version + 1);
    expect(saved.rootId).toBe(welcome.id);
    expect(saved.steps.map((s) => s.id).sort()).toEqual([welcome.id, tag.id, wait.id, tips.id].sort());
    expect(saved.problems).toEqual([]);
    expect(saved.emailCount).toBe(2);

    const stale = await failure(api.workflows.saveGraph(created.id, { version: created.version, trigger: { type: "list_join" }, rootId: null, steps: [] }));
    expect(stale.status).toBe(409);
    expect(stale.code).toBe("workflow_changed");
    const broken = await failure(api.workflows.saveGraph(created.id, { version: saved.version, trigger: { type: "list_join" }, rootId: null, steps: graph.steps }));
    expect(broken.status).toBe(400);
    expect(broken.code).toBe("invalid_graph");

    const preview = await api.workflows.preview(created.id, welcome.id);
    expectShape(preview, ["subject", "html", "text", "unknownTags"]);
    expect(preview.subject).toBe("Welcome");
    expect(preview.html).toContain("Hello Ana");
    const test = await api.workflows.test(created.id, welcome.id, ["me@example.net"]);
    expectShape(test, ["sent", "failed"]);

    const on = await api.workflows.activate(created.id, "everyone");
    expect(on).toMatchObject({ status: "active", audience: "everyone" });
    await until(async () => (await api.workflows.get(created.id)).stats[welcome.id]?.sent === 1, "the welcome email to go");
    expect(sink.recipients).toContain("ana@example.com");
    const running = await api.workflows.get(created.id);
    expectShape(running.stats[welcome.id], STATS);
    expect(running.stats[wait.id]?.waiting).toBe(1);

    const report = await api.workflows.report(created.id);
    expectShape(report, ["workflowId", "status", "people", "steps"]);
    expectShape(report.people, [...PEOPLE_COUNTS, "exitedBy"]);
    const welcomeReport = report.steps.find((s) => s.stepId === welcome.id)!;
    expectShape(welcomeReport, STEP_REPORT);
    expectShape(welcomeReport.email, EMAIL_REPORT);
    expect(welcomeReport.email?.sent).toBe(1);
    expect(report.steps.find((s) => s.stepId === tag.id)?.email).toBeNull();

    const people = await api.workflows.people(created.id, { status: "active", q: "ana" });
    expectShape(people, PAGE);
    expectShape(people.items[0], PERSON);
    expect(people.items[0]).toMatchObject({ email: "ana@example.com", stepId: wait.id, status: "active" });
    const person = await api.workflows.person(created.id, people.items[0]!.id);
    expectShape(person, [...PERSON, "context", "activity"]);
    expect(person.activity.length).toBeGreaterThanOrEqual(3);
    for (const v of person.activity) expectShape(v, VISIT);
    // The tag step ran: Ana now has the tag.
    expect((await api.campaigns.subscribers.get(anaId)).tags).toContain("onboarded");

    const all = await api.workflows.list({ status: "active" });
    expectShape(all, PAGE);
    expectShape(all.items[0], SUMMARY);

    expect((await api.workflows.pause(created.id)).status).toBe("paused");
    expect((await api.workflows.resume(created.id)).status).toBe("active");
    expect(await api.workflows.removePerson(created.id, people.items[0]!.id)).toEqual({ ok: true });
    expect((await api.workflows.person(created.id, people.items[0]!.id)).exitReason).toBe("removed_by_admin");
    const copy = await api.workflows.duplicate(created.id);
    expect(copy).toMatchObject({ status: "draft", name: expect.stringContaining("Onboarding") });
    expect(copy.steps).toHaveLength(4);
    expect((await api.workflows.deactivate(created.id)).status).toBe("draft");
    expect(await api.workflows.remove(created.id)).toEqual({ ok: true });
    expect(await api.workflows.remove(copy.id)).toEqual({ ok: true });
  });

  it("adds people by hand, edits tags and takes events", async () => {
    const created = await api.workflows.create({ name: "By hand", listId, template: "blank", trigger: { type: "manual" } });
    expect(created).toMatchObject({ sendingDomainId: null, fromAddress: null, trigger: { type: "manual" } });
    const tag = makeStep("tag");
    tag.config = { action: "add", tag: "added-by-hand" };
    const saved = await api.workflows.saveGraph(created.id, { version: created.version, trigger: { type: "manual" }, rootId: tag.id, steps: [{ ...tag, next: { next: null } }] });
    expect(saved.problems).toEqual([]);
    await api.workflows.activate(created.id, "new");
    const added = await api.workflows.addPeople(created.id, { subscriberIds: [anaId] });
    expectShape(added, ["added", "skipped"]);
    expect(added).toEqual({ added: 1, skipped: 0 });
    expect((await api.workflows.addPeople(created.id, { subscriberIds: [anaId] })).skipped).toBe(1);

    const withTag = await api.tags.setOnSubscriber(anaId, { add: ["vip", "Customer"] });
    expect(withTag.tags).toEqual(expect.arrayContaining(["vip", "Customer"]));
    const removed = await api.tags.setOnSubscriber(anaId, { remove: ["vip"] });
    expect(removed.tags).not.toContain("vip");
    const tags = await api.tags.list(organizationId);
    for (const t of tags) expectShape(t, TAG);
    const customer = tags.find((t) => t.name === "Customer")!;
    expect(customer.subscribers).toBe(1);
    const fresh = await api.tags.create({ organizationId, name: "Trial" });
    expectShape(fresh, TAG);
    expect(await api.tags.remove(fresh.id)).toEqual({ ok: true });

    const event = await api.tags.postEvent({ organizationId, email: "ana@example.com", name: "order.paid", properties: { plan: "pro", amount: 12 } });
    expect(event).toEqual({ accepted: true, subscribers: 1 });
    expect((await failure(api.tags.postEvent({ organizationId, email: "ana@example.com", name: "bad name!" }))).status).toBe(400);

    await api.workflows.deactivate(created.id);
    await api.workflows.remove(created.id);
  });

  it("keeps the organisation's webhook settings and signing secret", async () => {
    const settings = await api.workflows.settings(organizationId);
    expectShape(settings, ["organizationId", "allowInternalWebhooks", "secretLast4"]);
    expect(settings.allowInternalWebhooks).toBe(false);
    const on = await api.workflows.updateSettings({ organizationId, allowInternalWebhooks: true });
    expect(on.allowInternalWebhooks).toBe(true);
    const secret = await api.workflows.rotateSecret(organizationId);
    expectShape(secret, ["secret"]);
    expect((await api.workflows.settings(organizationId)).secretLast4).toBe(secret.secret.slice(-4));
    await api.workflows.updateSettings({ organizationId, allowInternalWebhooks: false });
  });
});
