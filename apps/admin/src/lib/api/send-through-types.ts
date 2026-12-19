/**
 * Send through: types for a campaign sending domain's outside provider
 * (apps/api/src/campaigns/providers/providers.dto.ts and catalog.ts).
 */

export type ProviderKind =
  | "ses"
  | "mailgun"
  | "sendgrid"
  | "brevo"
  | "mailjet"
  | "sparkpost"
  | "postmark"
  | "elasticemail"
  | "smtp2go"
  | "mailersend"
  | "smtp";

export type WebhookAuth = "mailgun" | "sns" | "sendgrid" | "mailersend" | "basic" | "basic_optional" | "token" | "none";

export type ProviderTlsMode = "starttls" | "tls";

export interface ProviderPort {
  port: number;
  tlsMode: ProviderTlsMode;
}

export interface ProviderRegion {
  value: string;
  label: string;
  host: string;
}

export interface ProviderDnsHint {
  recordType: "TXT" | "CNAME" | "MX";
  name: string;
  value: string;
  note: string;
}

export interface ProviderInfo {
  kind: ProviderKind;
  label: string;
  host: string | null;
  regions: ProviderRegion[] | null;
  defaultRegion: string;
  ports: ProviderPort[];
  fixedUsername: string | null;
  usernameLabel: string;
  passwordLabel: string;
  credentialsHelp: string;
  webhookAuth: WebhookAuth;
  signingKeyLabel: string | null;
  webhookHelp: string;
  spfInclude: string | null;
  note: string | null;
}

export interface ProviderCatalog {
  items: ProviderInfo[];
}

export type ProviderTestStage = "connect" | "tls" | "auth" | "send" | "done";

export interface ProviderTestResult {
  at: string;
  ok: boolean;
  stage: ProviderTestStage;
  message: string;
}

export interface ProviderWebhook {
  /** Null for people with campaign access only. */
  url: string | null;
  urlWithPassword: string | null;
  auth: WebhookAuth;
  username: string | null;
  password: string | null;
  signingKeySet: boolean;
  signingKeyHint: string | null;
  publicKey: string | null;
  topicArn: string | null;
  lastEventAt: string | null;
  lastEventType: string | null;
  eventCount: number;
  lastRejectedAt: string | null;
  lastRejectedReason: string | null;
}

export interface SendingProvider {
  kind: ProviderKind;
  label: string;
  region: string;
  host: string;
  port: number;
  tlsMode: ProviderTlsMode;
  username: string;
  passwordSet: boolean;
  passwordHint: string | null;
  messageStream: string;
  configurationSet: string;
  spfInclude: string;
  webhook: ProviderWebhook;
  lastTest: ProviderTestResult | null;
  routing: { applied: boolean; message: string | null };
  dnsHints: ProviderDnsHint[];
  updatedAt: string;
}

export interface SendThrough {
  sendingDomainId: string;
  name: string;
  /** Null: this server sends. */
  provider: SendingProvider | null;
}

/** What PUT /sending-domains/:id/send-through takes. Leave secrets out to keep the stored ones. */
export interface SendingProviderInput {
  kind: ProviderKind;
  region?: string;
  host?: string;
  port?: number;
  tlsMode?: ProviderTlsMode;
  username?: string;
  password?: string;
  signingKey?: string;
  publicKey?: string;
  messageStream?: string;
  configurationSet?: string;
  spfInclude?: string;
}

export interface SendingProviderTestInput {
  to: string;
  from?: string;
}
