import { describe, expect, it } from "vitest";
import type { ProviderInfo, SendingProvider } from "./api/send-through-types";
import {
  eventLabel,
  formForKind,
  hostFor,
  PROVIDER_TEST_STAGE,
  SERVER_FORM,
  sendThroughFormFrom,
  sendThroughInput,
  sendThroughProblems,
  webhookCheckText,
} from "./send-through";

const base = {
  defaultRegion: "",
  regions: null,
  host: null,
  fixedUsername: null,
  usernameLabel: "SMTP user name",
  passwordLabel: "SMTP password",
  credentialsHelp: "",
  signingKeyLabel: null,
  webhookHelp: "",
  spfInclude: null,
  note: null,
};

const MAILGUN: ProviderInfo = {
  ...base,
  kind: "mailgun",
  label: "Mailgun",
  regions: [
    { value: "us", label: "US", host: "smtp.mailgun.org" },
    { value: "eu", label: "EU", host: "smtp.eu.mailgun.org" },
  ],
  defaultRegion: "us",
  ports: [
    { port: 587, tlsMode: "starttls" },
    { port: 465, tlsMode: "tls" },
  ],
  webhookAuth: "mailgun",
  signingKeyLabel: "HTTP webhook signing key",
  spfInclude: "mailgun.org",
};
const SENDGRID: ProviderInfo = { ...base, kind: "sendgrid", label: "SendGrid", host: "smtp.sendgrid.net", ports: [{ port: 587, tlsMode: "starttls" }], fixedUsername: "apikey", passwordLabel: "API key", webhookAuth: "sendgrid" };
const POSTMARK: ProviderInfo = { ...base, kind: "postmark", label: "Postmark", host: "smtp-broadcasts.postmarkapp.com", ports: [{ port: 587, tlsMode: "starttls" }], webhookAuth: "basic" };
const SMTP: ProviderInfo = { ...base, kind: "smtp", label: "Other SMTP", ports: [{ port: 587, tlsMode: "starttls" }], webhookAuth: "none" };

const savedMailgun: SendingProvider = {
  kind: "mailgun",
  label: "Mailgun",
  region: "eu",
  host: "smtp.eu.mailgun.org",
  port: 465,
  tlsMode: "tls",
  username: "postmaster@news.example.org",
  passwordSet: true,
  passwordHint: "7781",
  messageStream: "",
  configurationSet: "",
  spfInclude: "",
  webhook: {
    url: "https://mail.example.org/api/v1/public/campaigns/provider-events/abc",
    urlWithPassword: null,
    auth: "mailgun",
    username: null,
    password: null,
    signingKeySet: true,
    signingKeyHint: "66bb",
    publicKey: null,
    topicArn: null,
    lastEventAt: null,
    lastEventType: null,
    eventCount: 0,
    lastRejectedAt: null,
    lastRejectedReason: null,
  },
  lastTest: null,
  routing: { applied: true, message: null },
  dnsHints: [],
  updatedAt: "2026-12-20T00:00:00Z",
};

describe("send through form", () => {
  it("starts from what is saved, with secrets always empty", () => {
    expect(sendThroughFormFrom(null)).toEqual(SERVER_FORM);
    const form = sendThroughFormFrom(savedMailgun);
    expect(form).toMatchObject({ kind: "mailgun", region: "eu", port: "465", tlsMode: "tls", username: "postmaster@news.example.org", password: "", signingKey: "" });
  });

  it("takes the provider's presets when switching, and nothing from the last provider", () => {
    expect(formForKind("sendgrid", SENDGRID, savedMailgun)).toMatchObject({ kind: "sendgrid", port: "587", tlsMode: "starttls", username: "apikey", password: "" });
    expect(formForKind("mailgun", MAILGUN, savedMailgun).region).toBe("eu");
    expect(formForKind("mailgun", MAILGUN, null)).toMatchObject({ region: "us", port: "587" });
    expect(formForKind("server", undefined, savedMailgun)).toEqual(SERVER_FORM);
  });

  it("names the host the mail goes to", () => {
    expect(hostFor({ ...SERVER_FORM, kind: "mailgun", region: "eu" }, MAILGUN)).toBe("smtp.eu.mailgun.org");
    expect(hostFor({ ...SERVER_FORM, kind: "sendgrid" }, SENDGRID)).toBe("smtp.sendgrid.net");
    expect(hostFor({ ...SERVER_FORM, kind: "smtp", host: " SMTP.Example.net " }, SMTP)).toBe("smtp.example.net");
  });

  it("asks for credentials the first time and keeps saved ones when left empty", () => {
    const fresh = formForKind("mailgun", MAILGUN, null);
    expect(sendThroughProblems(fresh, MAILGUN, null)).toMatchObject({ username: expect.stringMatching(/user name/), password: expect.stringMatching(/password/) });
    expect(sendThroughProblems(sendThroughFormFrom(savedMailgun), MAILGUN, savedMailgun)).toEqual({});
    expect(sendThroughProblems({ ...formForKind("sendgrid", SENDGRID, null), password: "SG.key" }, SENDGRID, null)).toEqual({});
    expect(sendThroughProblems({ ...SERVER_FORM, kind: "smtp", host: "http://x", port: "70000", username: "u", password: "p" }, SMTP, null)).toMatchObject({
      host: expect.any(String),
      port: expect.any(String),
    });
    expect(sendThroughProblems({ ...formForKind("postmark", POSTMARK, null), username: "a", password: "b", messageStream: "Bad Stream" }, POSTMARK, null).messageStream).toBeDefined();
  });

  it("sends only what the API takes for the provider, and secrets only when typed", () => {
    const kept = sendThroughInput(sendThroughFormFrom(savedMailgun), MAILGUN);
    expect(kept).toEqual({ kind: "mailgun", port: 465, region: "eu", username: "postmaster@news.example.org" });
    const typed = sendThroughInput({ ...sendThroughFormFrom(savedMailgun), password: "pw", signingKey: " key-1 " }, MAILGUN);
    expect(typed).toMatchObject({ password: "pw", signingKey: "key-1" });
    expect(sendThroughInput({ ...formForKind("sendgrid", SENDGRID, null), password: "SG.x", publicKey: " MFk " }, SENDGRID)).toEqual({ kind: "sendgrid", port: 587, password: "SG.x", publicKey: "MFk" });
    expect(sendThroughInput({ ...formForKind("postmark", POSTMARK, null), username: "a", password: "b", messageStream: "broadcast" }, POSTMARK)).toMatchObject({ messageStream: "broadcast" });
    expect(sendThroughInput({ ...SERVER_FORM, kind: "smtp", host: "SMTP.example.net", port: "465", tlsMode: "tls", username: "u", password: "p", spfInclude: "include:spf.example.net" }, SMTP)).toEqual({
      kind: "smtp",
      port: 465,
      host: "smtp.example.net",
      tlsMode: "tls",
      spfInclude: "spf.example.net",
      username: "u",
      password: "p",
    });
  });
});

describe("send through wording", () => {
  it("explains each webhook check plainly", () => {
    expect(webhookCheckText("mailgun", "Mailgun")).toMatch(/signing key/);
    expect(webhookCheckText("sns", "Amazon SES")).toMatch(/confirmed topic/);
    expect(webhookCheckText("basic", "Postmark")).toMatch(/X-Rexo-Webhook-Secret/);
    expect(webhookCheckText("token", "Elastic Email")).toMatch(/only check/);
    for (const text of [webhookCheckText("basic_optional", "Brevo"), webhookCheckText("none", "Other SMTP"), webhookCheckText("sendgrid", "SendGrid"), webhookCheckText("mailersend", "MailerSend")]) {
      expect(text).not.toMatch(/beta|preview|not tested/i);
    }
  });

  it("names test steps and events", () => {
    expect(PROVIDER_TEST_STAGE.auth).toBe("Signing in");
    expect(PROVIDER_TEST_STAGE.send).toBe("Sender or recipient refused");
    expect(eventLabel("hard_bounce")).toBe("a hard bounce");
    expect(eventLabel(null)).toBe("an event");
  });
});
