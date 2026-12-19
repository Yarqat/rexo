/**
 * Pure helpers for "Send through" on a campaign sending domain: the form,
 * its checks and the wording, kept apart from the screen so they are tested.
 */

import type { ProviderInfo, ProviderKind, ProviderTestStage, SendingProvider, SendingProviderInput, WebhookAuth } from "./api/send-through-types";
import { checkPort, checkRelayHost, checkRelayPassword, checkRelayUsername } from "./mail-ops";
import type { Check } from "./validate";

export type SendThroughChoice = "server" | ProviderKind;

export interface SendThroughForm {
  kind: SendThroughChoice;
  region: string;
  host: string;
  port: string;
  tlsMode: "starttls" | "tls";
  username: string;
  password: string;
  signingKey: string;
  publicKey: string;
  messageStream: string;
  configurationSet: string;
  spfInclude: string;
}

export const SERVER_FORM: SendThroughForm = {
  kind: "server",
  region: "",
  host: "",
  port: "587",
  tlsMode: "starttls",
  username: "",
  password: "",
  signingKey: "",
  publicKey: "",
  messageStream: "",
  configurationSet: "",
  spfInclude: "",
};

/** The form for what is saved now. Secrets always start empty: they are never sent back. */
export function sendThroughFormFrom(provider: SendingProvider | null): SendThroughForm {
  if (!provider) return { ...SERVER_FORM };
  return {
    kind: provider.kind,
    region: provider.region,
    host: provider.kind === "smtp" ? provider.host : "",
    port: String(provider.port),
    tlsMode: provider.tlsMode,
    username: provider.username,
    password: "",
    signingKey: "",
    publicKey: provider.webhook.publicKey ?? "",
    messageStream: provider.messageStream,
    configurationSet: provider.configurationSet,
    spfInclude: provider.spfInclude,
  };
}

/** Switching provider: its presets, nothing carried over from the last one. */
export function formForKind(kind: SendThroughChoice, info: ProviderInfo | undefined, saved: SendingProvider | null): SendThroughForm {
  if (kind === "server" || !info) return { ...SERVER_FORM };
  if (saved && saved.kind === kind) return sendThroughFormFrom(saved);
  const first = info.ports[0] ?? { port: 587, tlsMode: "starttls" as const };
  return { ...SERVER_FORM, kind, region: info.defaultRegion, port: String(first.port), tlsMode: first.tlsMode, username: info.fixedUsername ?? "" };
}

/** The host the form will send to, as shown under the fields. */
export function hostFor(form: SendThroughForm, info: ProviderInfo | undefined): string {
  if (!info || form.kind === "server") return "";
  if (form.kind === "smtp") return form.host.trim().toLowerCase();
  if (info.regions) return info.regions.find((r) => r.value === form.region)?.host ?? "";
  return info.host ?? "";
}

function checkUsername(form: SendThroughForm, info: ProviderInfo, saved: SendingProvider | null): Check {
  if (info.fixedUsername) return null;
  if (!form.username.trim()) return saved?.kind === form.kind ? null : `Enter the ${info.usernameLabel.toLowerCase()} from ${info.label}.`;
  return checkRelayUsername(form.username.trim());
}

/** Problems with the form, by field. Empty secrets keep the saved ones when the provider is unchanged. */
export function sendThroughProblems(form: SendThroughForm, info: ProviderInfo | undefined, saved: SendingProvider | null): Partial<Record<keyof SendThroughForm, string>> {
  const out: Partial<Record<keyof SendThroughForm, string>> = {};
  if (form.kind === "server" || !info) return out;
  const sameKind = saved?.kind === form.kind;
  if (form.kind === "smtp") {
    const host = checkRelayHost(form.host);
    if (host) out.host = host.replace("relay's", "provider's");
    const port = checkPort(form.port);
    if (port) out.port = port;
  }
  const username = checkUsername(form, info, saved);
  if (username) out.username = username;
  if (!form.password && !sameKind) out.password = `Enter the ${info.passwordLabel.toLowerCase()} from ${info.label}.`;
  const password = checkRelayPassword(form.password);
  if (password) out.password = password;
  if (form.signingKey && /\s/.test(form.signingKey.trim())) out.signingKey = "Paste the key without spaces.";
  if (form.messageStream && !/^[a-z0-9-]{1,64}$/.test(form.messageStream.trim())) out.messageStream = "Use lowercase letters, digits and hyphens, as Postmark shows the stream ID.";
  if (form.configurationSet && !/^[A-Za-z0-9_-]{1,64}$/.test(form.configurationSet.trim())) out.configurationSet = "Use letters, digits, hyphens and underscores only.";
  if (form.spfInclude && !/^(include:)?([a-z0-9_-]+\.)+[a-z]{2,}$/i.test(form.spfInclude.trim())) out.spfInclude = 'Enter the name after "include:", such as spf.example.net.';
  return out;
}

/** The body for PUT /send-through: only what the API takes for this provider, secrets only when typed. */
export function sendThroughInput(form: SendThroughForm, info: ProviderInfo): SendingProviderInput {
  const kind = form.kind as ProviderKind;
  const input: SendingProviderInput = { kind, port: Number(form.port) };
  if (info.regions || kind === "ses") input.region = form.region;
  if (kind === "smtp") {
    input.host = form.host.trim().toLowerCase();
    input.tlsMode = form.tlsMode;
    input.spfInclude = form.spfInclude.trim().toLowerCase().replace(/^include:/, "");
  }
  if (!info.fixedUsername && form.username.trim()) input.username = form.username.trim();
  if (form.password) input.password = form.password;
  if ((info.webhookAuth === "mailgun" || info.webhookAuth === "mailersend") && form.signingKey.trim()) input.signingKey = form.signingKey.trim();
  if (info.webhookAuth === "sendgrid") input.publicKey = form.publicKey.trim();
  if (kind === "postmark") input.messageStream = form.messageStream.trim();
  if (kind === "ses") input.configurationSet = form.configurationSet.trim();
  return input;
}

export const PROVIDER_TEST_STAGE: Record<ProviderTestStage, string> = {
  connect: "Connecting",
  tls: "Starting a secure connection",
  auth: "Signing in",
  send: "Sender or recipient refused",
  done: "Done",
};

/** How the events URL is checked, in a sentence for the settings page. */
export function webhookCheckText(auth: WebhookAuth, label: string): string {
  switch (auth) {
    case "mailgun":
      return `Each request is checked against ${label}'s signature, made with the webhook signing key.`;
    case "sendgrid":
      return `Each request is checked against ${label}'s signature, with the verification key from the signed Event Webhook.`;
    case "mailersend":
      return `Each request is checked against ${label}'s Signature header, made with the signing secret.`;
    case "sns":
      return "Each message is checked against Amazon SNS's signature and certificate, and only the confirmed topic is accepted.";
    case "basic":
      return `${label} does not sign its webhooks, so each request must bring the user name and password below (in the URL) or the password in the X-Rexo-Webhook-Secret header.`;
    case "basic_optional":
      return `The unguessable URL is checked. When ${label} sends a user name and password, they must be the ones below.`;
    case "token":
      return `${label} does not sign its webhooks or send a password, so the unguessable URL is the only check. Keep it private and make a new one if it leaks.`;
    case "none":
      return "Bounce reports come back to this server by mail, as long as the provider keeps Rexo's bounce address.";
  }
}

const EVENT_LABEL: Record<string, string> = {
  hard_bounce: "a hard bounce",
  soft_bounce: "a soft bounce",
  deferred: "a delay",
  delivered: "a delivery",
  complaint: "a spam report",
  unsubscribe: "an unsubscribe",
  subscription_confirmed: "the subscription confirmation",
};

export function eventLabel(type: string | null): string {
  return type ? (EVENT_LABEL[type] ?? type) : "an event";
}
