/**
 * Send through: the providers a campaign sending domain can send through.
 * Everything the settings page shows about a provider comes from here
 * (GET /campaign-sending-providers), so the API and the admin panel never disagree:
 * the SMTP presets, where the credentials are, how its webhook is checked,
 * what to tick, and the DNS records it asks for.
 */

export const PROVIDER_KINDS = [
  'ses',
  'mailgun',
  'sendgrid',
  'brevo',
  'mailjet',
  'sparkpost',
  'postmark',
  'elasticemail',
  'smtp2go',
  'mailersend',
  'smtp',
] as const;
export type ProviderKind = (typeof PROVIDER_KINDS)[number];

/**
 * How the events URL knows a request is from the provider. The token in the
 * URL is always needed; these come on top of it.
 * - mailgun, sendgrid, mailersend: the provider signs each request.
 * - sns: Amazon SNS signs each message with an AWS certificate.
 * - basic: no signature exists; Rexo makes a user name and password that the
 *   provider sends (in the URL, or as the X-Rexo-Webhook-Secret header).
 * - basic_optional: the token is enough; a user name and password, when the
 *   request carries one, must be right (Brevo).
 * - token: no signature and no way to send a password; the unguessable URL is all there is.
 * - none: the provider has no webhooks; bounces come back to this server by mail.
 */
export type WebhookAuth = 'mailgun' | 'sns' | 'sendgrid' | 'mailersend' | 'basic' | 'basic_optional' | 'token' | 'none';

/** The header a provider can send instead of basic auth (Postmark, Brevo and SparkPost custom headers). */
export const WEBHOOK_SECRET_HEADER = 'x-rexo-webhook-secret';

export interface ProviderPort {
  port: number;
  tlsMode: 'starttls' | 'tls';
}

export interface ProviderRegion {
  value: string;
  label: string;
  host: string;
}

export interface DnsHint {
  recordType: 'TXT' | 'CNAME' | 'MX';
  name: string;
  value: string;
  note: string;
}

export interface ProviderInfo {
  kind: ProviderKind;
  label: string;
  /** Null for Other SMTP: the person types the host. */
  host: string | null;
  regions: ProviderRegion[] | null;
  defaultRegion: string;
  ports: ProviderPort[];
  /** Set when every account uses the same SMTP user name (SendGrid's "apikey"). */
  fixedUsername: string | null;
  usernameLabel: string;
  passwordLabel: string;
  /** Where the SMTP user name and password are found. */
  credentialsHelp: string;
  webhookAuth: WebhookAuth;
  /** For mailgun, sendgrid and mailersend: what the key to paste is called. */
  signingKeyLabel: string | null;
  /** Where to paste the events URL and which events to tick. */
  webhookHelp: string;
  /** The SPF include the sending domain's record needs; null when unknown (Other SMTP). */
  spfInclude: string | null;
  /** Anything else the person must know. */
  note: string | null;
}

const STARTTLS_587: ProviderPort = { port: 587, tlsMode: 'starttls' };
const TLS_465: ProviderPort = { port: 465, tlsMode: 'tls' };
const STARTTLS_2525: ProviderPort = { port: 2525, tlsMode: 'starttls' };

/** Amazon SES regions with an SMTP endpoint (email-smtp.<region>.amazonaws.com). */
export const SES_REGIONS: Array<[string, string]> = [
  ['us-east-1', 'US East (N. Virginia)'],
  ['us-east-2', 'US East (Ohio)'],
  ['us-west-1', 'US West (N. California)'],
  ['us-west-2', 'US West (Oregon)'],
  ['ca-central-1', 'Canada (Central)'],
  ['sa-east-1', 'South America (São Paulo)'],
  ['eu-west-1', 'Europe (Ireland)'],
  ['eu-west-2', 'Europe (London)'],
  ['eu-west-3', 'Europe (Paris)'],
  ['eu-central-1', 'Europe (Frankfurt)'],
  ['eu-central-2', 'Europe (Zurich)'],
  ['eu-south-1', 'Europe (Milan)'],
  ['eu-north-1', 'Europe (Stockholm)'],
  ['il-central-1', 'Israel (Tel Aviv)'],
  ['me-south-1', 'Middle East (Bahrain)'],
  ['me-central-1', 'Middle East (UAE)'],
  ['af-south-1', 'Africa (Cape Town)'],
  ['ap-south-1', 'Asia Pacific (Mumbai)'],
  ['ap-northeast-1', 'Asia Pacific (Tokyo)'],
  ['ap-northeast-2', 'Asia Pacific (Seoul)'],
  ['ap-northeast-3', 'Asia Pacific (Osaka)'],
  ['ap-southeast-1', 'Asia Pacific (Singapore)'],
  ['ap-southeast-2', 'Asia Pacific (Sydney)'],
  ['ap-southeast-3', 'Asia Pacific (Jakarta)'],
  ['us-gov-west-1', 'AWS GovCloud (US-West)'],
];

const EVENTS_HINT = 'Paste the events URL shown below.';

export const PROVIDERS: Record<ProviderKind, ProviderInfo> = {
  ses: {
    kind: 'ses',
    label: 'Amazon SES',
    host: null,
    regions: SES_REGIONS.map(([value, label]) => ({ value, label, host: `email-smtp.${value}.amazonaws.com` })),
    defaultRegion: 'us-east-1',
    ports: [STARTTLS_587, TLS_465, STARTTLS_2525],
    fixedUsername: null,
    usernameLabel: 'SMTP user name',
    passwordLabel: 'SMTP password',
    credentialsHelp:
      'In the Amazon SES console, open SMTP settings and choose Create SMTP credentials. Use the SMTP user name and password it shows once; they are not your AWS access keys. Verify the sending domain in SES first (Identities).',
    webhookAuth: 'sns',
    signingKeyLabel: null,
    webhookHelp:
      `In Amazon SNS, create a topic and an HTTPS subscription to it. ${EVENTS_HINT} Rexo confirms the subscription itself. Then, in SES under Identities > the sending domain > Notifications, send Bounce and Complaint feedback to that topic (Delivery is optional). Turning on "Include original email headers" helps match each report.`,
    spfInclude: 'amazonses.com',
    note: 'Amazon SES rewrites the Message-ID, which breaks Rexo\'s own DKIM signature. Publish the Easy DKIM records SES shows for the domain, so its mail is signed for your domain.',
  },
  mailgun: {
    kind: 'mailgun',
    label: 'Mailgun',
    host: null,
    regions: [
      { value: 'us', label: 'US', host: 'smtp.mailgun.org' },
      { value: 'eu', label: 'EU', host: 'smtp.eu.mailgun.org' },
    ],
    defaultRegion: 'us',
    ports: [STARTTLS_587, TLS_465, STARTTLS_2525],
    fixedUsername: null,
    usernameLabel: 'SMTP user name',
    passwordLabel: 'SMTP password',
    credentialsHelp:
      'In Mailgun, open Sending > Domain settings for the sending domain, then SMTP credentials. The user name looks like postmaster@news.example.org; reset the password there to see it. Use the region the domain was added in.',
    webhookAuth: 'mailgun',
    signingKeyLabel: 'HTTP webhook signing key',
    webhookHelp: `In Mailgun, open Sending > Webhooks for the sending domain and add the events URL for Permanent failure, Temporary failure, Spam complaints, Unsubscribes and Delivered messages. The signing key is under Settings > API security > HTTP webhook signing key.`,
    spfInclude: 'mailgun.org',
    note: null,
  },
  sendgrid: {
    kind: 'sendgrid',
    label: 'SendGrid',
    host: 'smtp.sendgrid.net',
    regions: null,
    defaultRegion: '',
    ports: [STARTTLS_587, TLS_465, STARTTLS_2525],
    fixedUsername: 'apikey',
    usernameLabel: 'SMTP user name',
    passwordLabel: 'API key',
    credentialsHelp: 'In SendGrid, open Settings > API Keys and create a key with Mail Send access. The SMTP user name is always "apikey". Authenticate the sending domain under Settings > Sender Authentication.',
    webhookAuth: 'sendgrid',
    signingKeyLabel: 'Verification key',
    webhookHelp:
      'In SendGrid, open Settings > Mail Settings > Event Webhook, paste the events URL and tick Bounced, Dropped, Deferred, Delivered, Spam reports and Unsubscribes. Turn on Signed Event Webhook and copy the verification key it shows.',
    spfInclude: 'sendgrid.net',
    note: null,
  },
  brevo: {
    kind: 'brevo',
    label: 'Brevo',
    host: 'smtp-relay.brevo.com',
    regions: null,
    defaultRegion: '',
    ports: [STARTTLS_587, TLS_465, STARTTLS_2525],
    fixedUsername: null,
    usernameLabel: 'SMTP login',
    passwordLabel: 'SMTP key',
    credentialsHelp: 'In Brevo, open SMTP & API > SMTP. The login is shown there; generate an SMTP key to use as the password. Authenticate the sending domain under Senders, domains & dedicated IPs.',
    webhookAuth: 'basic_optional',
    signingKeyLabel: null,
    webhookHelp:
      'In Brevo, open Transactional > Settings > Webhook (or Settings > Webhooks), add a webhook with the events URL and tick Delivered, Soft bounce, Hard bounce, Invalid email, Deferred, Marked as spam and Unsubscribed. The unguessable URL is enough; use the URL with the user name and password in it for a second check.',
    spfInclude: 'spf.brevo.com',
    note: null,
  },
  mailjet: {
    kind: 'mailjet',
    label: 'Mailjet',
    host: 'in-v3.mailjet.com',
    regions: null,
    defaultRegion: '',
    ports: [STARTTLS_587, TLS_465, STARTTLS_2525],
    fixedUsername: null,
    usernameLabel: 'API key',
    passwordLabel: 'Secret key',
    credentialsHelp: 'In Mailjet, open Account settings > SMTP and SEND API settings (or API key management). The API key is the user name and the secret key is the password.',
    webhookAuth: 'basic',
    signingKeyLabel: null,
    webhookHelp:
      'In Mailjet, open Account settings > Event notifications (webhooks) and paste the events URL with the user name and password in it for Bounce, Blocked, Spam and Unsub, and Sent if you want delivery reports.',
    spfInclude: 'spf.mailjet.com',
    note: null,
  },
  sparkpost: {
    kind: 'sparkpost',
    label: 'SparkPost',
    host: null,
    regions: [
      { value: 'us', label: 'US', host: 'smtp.sparkpostmail.com' },
      { value: 'eu', label: 'EU', host: 'smtp.eu.sparkpostmail.com' },
    ],
    defaultRegion: 'us',
    ports: [STARTTLS_587, STARTTLS_2525],
    fixedUsername: 'SMTP_Injection',
    usernameLabel: 'SMTP user name',
    passwordLabel: 'API key',
    credentialsHelp: 'In SparkPost, open Configuration > API Keys and create a key with "Send via SMTP" permission. The SMTP user name is always SMTP_Injection. Use the region your account is in.',
    webhookAuth: 'basic',
    signingKeyLabel: null,
    webhookHelp: 'In SparkPost, open Configuration > Webhooks, add the events URL, choose Basic Auth with the user name and password below, and select Bounce, Out of band, Spam complaint, List unsubscribe, Link unsubscribe, Delivery and Delay.',
    spfInclude: 'sparkpostmail.com',
    note: null,
  },
  postmark: {
    kind: 'postmark',
    label: 'Postmark',
    host: 'smtp-broadcasts.postmarkapp.com',
    regions: null,
    defaultRegion: '',
    ports: [STARTTLS_587, STARTTLS_2525],
    fixedUsername: null,
    usernameLabel: 'Access key',
    passwordLabel: 'Secret key',
    credentialsHelp:
      'Campaign mail must go through a Broadcast message stream. In Postmark, open the server, then the Broadcast stream > Settings > SMTP, and create an SMTP token: the access key is the user name and the secret key the password. With the server API token instead, enter the stream ID below so Rexo sets the X-PM-Message-Stream header.',
    webhookAuth: 'basic',
    signingKeyLabel: null,
    webhookHelp:
      'In Postmark, open the Broadcast stream > Webhooks > Add webhook, paste the events URL with the user name and password in it (or add the custom header X-Rexo-Webhook-Secret with the password below) and tick Bounce, Spam complaint, Subscription change and Delivery.',
    spfInclude: 'spf.mtasv.net',
    note: 'Campaign mail needs the Broadcast stream. Use that stream\'s SMTP token, or give its stream ID so the X-PM-Message-Stream header is set on every message.',
  },
  elasticemail: {
    kind: 'elasticemail',
    label: 'Elastic Email',
    host: 'smtp.elasticemail.com',
    regions: null,
    defaultRegion: '',
    ports: [STARTTLS_2525, STARTTLS_587, TLS_465],
    fixedUsername: null,
    usernameLabel: 'SMTP user name',
    passwordLabel: 'SMTP password',
    credentialsHelp: 'In Elastic Email, open Settings > SMTP and create SMTP credentials. The user name is shown there with the password.',
    webhookAuth: 'token',
    signingKeyLabel: null,
    webhookHelp:
      'In Elastic Email, turn on "Allow custom headers" under Settings > Sending, so each event names its message. Then open Settings > Notifications, add the events URL and tick Bounce/Error, Complaint and Unsubscribe, plus Sent if you want delivery reports.',
    spfInclude: '_spf.elasticemail.com',
    note: 'Rexo checks Elastic Email notifications by the unguessable events URL only, so keep it private. Make a new URL here if it ever leaks.',
  },
  smtp2go: {
    kind: 'smtp2go',
    label: 'SMTP2GO',
    host: 'mail.smtp2go.com',
    regions: null,
    defaultRegion: '',
    ports: [STARTTLS_587, STARTTLS_2525, TLS_465],
    fixedUsername: null,
    usernameLabel: 'SMTP user name',
    passwordLabel: 'SMTP password',
    credentialsHelp: 'In SMTP2GO, open Sending > SMTP Users and add a user. The user name and password are shown there.',
    webhookAuth: 'basic',
    signingKeyLabel: null,
    webhookHelp:
      'In SMTP2GO, open Settings > Webhooks, add the events URL with the user name and password in it, choose JSON, tick Bounce, Spam, Unsubscribe and Delivered, and add X-Rexo-Message under custom headers so each event names its message.',
    spfInclude: 'spf.smtp2go.com',
    note: null,
  },
  mailersend: {
    kind: 'mailersend',
    label: 'MailerSend',
    host: 'smtp.mailersend.net',
    regions: null,
    defaultRegion: '',
    ports: [STARTTLS_587, STARTTLS_2525],
    fixedUsername: null,
    usernameLabel: 'SMTP user name',
    passwordLabel: 'SMTP password',
    credentialsHelp: 'In MailerSend, open Domains > the sending domain > SMTP and generate an SMTP user. The user name and password are shown there.',
    webhookAuth: 'mailersend',
    signingKeyLabel: 'Signing secret',
    webhookHelp:
      'In MailerSend, open Domains > the sending domain > Webhooks, add the events URL and tick Hard bounced, Soft bounced, Spam complaint, Unsubscribed and Delivered. Copy the signing secret it shows.',
    spfInclude: '_spf.mailersend.net',
    note: null,
  },
  smtp: {
    kind: 'smtp',
    label: 'Other SMTP',
    host: null,
    regions: null,
    defaultRegion: '',
    ports: [STARTTLS_587, TLS_465, STARTTLS_2525],
    fixedUsername: null,
    usernameLabel: 'User name',
    passwordLabel: 'Password or API key',
    credentialsHelp: 'Use the SMTP host, port, user name and password your provider gives you. The connection is always encrypted and the certificate must be valid.',
    webhookAuth: 'none',
    signingKeyLabel: null,
    webhookHelp: 'Rexo has no reader for this provider\'s webhooks. If the provider keeps Rexo\'s bounce address as the envelope sender, bounce reports come back to this server by mail and are handled as usual.',
    spfInclude: null,
    note: null,
  },
};

/** The SMTP host for a provider and region, or null when the region is not one of the provider's. */
export function presetHost(kind: ProviderKind, region: string): string | null {
  const info = PROVIDERS[kind];
  if (info.regions) return info.regions.find((r) => r.value === region)?.host ?? null;
  return info.host;
}

/**
 * The DNS records the provider asks for, as hints: the values are made per
 * account, so the provider's own page has the exact ones.
 */
export function dnsHints(kind: ProviderKind, domain: string, region: string): DnsHint[] {
  const where = `${PROVIDERS[kind].label} shows the exact value`;
  switch (kind) {
    case 'ses':
      return [
        { recordType: 'CNAME', name: `<token>._domainkey.${domain}`, value: '<token>.dkim.amazonses.com', note: `Three Easy DKIM records. ${where} under Identities > ${domain} > Authentication.` },
        { recordType: 'MX', name: `bounce.${domain}`, value: `10 feedback-smtp.${region || 'us-east-1'}.amazonses.com`, note: 'Optional: a custom MAIL FROM domain, so SPF aligns with your domain.' },
      ];
    case 'mailgun':
      return [{ recordType: 'TXT', name: `<selector>._domainkey.${domain}`, value: 'k=rsa; p=…', note: `Mailgun's DKIM key. ${where} under Sending > Domain settings > DNS records.` }];
    case 'sendgrid':
      return [
        { recordType: 'CNAME', name: `s1._domainkey.${domain}`, value: 's1.domainkey.u<id>.wl<n>.sendgrid.net', note: `DKIM, with s2 alongside. ${where} under Settings > Sender Authentication.` },
        { recordType: 'CNAME', name: `em<id>.${domain}`, value: 'u<id>.wl<n>.sendgrid.net', note: 'The return path SendGrid uses for bounces.' },
      ];
    case 'brevo':
      return [
        { recordType: 'TXT', name: domain, value: 'brevo-code:<code>', note: `Proves the domain is yours. ${where} under Senders, domains & dedicated IPs.` },
        { recordType: 'CNAME', name: `brevo1._domainkey.${domain}`, value: `b1.${domain.replace(/\./g, '-')}.dkim.brevo.com`, note: 'DKIM, with brevo2 alongside.' },
      ];
    case 'mailjet':
      return [{ recordType: 'TXT', name: `mailjet._domainkey.${domain}`, value: 'k=rsa; p=…', note: `Mailjet's DKIM key. ${where} under Account settings > Domains & senders.` }];
    case 'sparkpost':
      return [
        { recordType: 'TXT', name: `scph<date>._domainkey.${domain}`, value: 'v=DKIM1; k=rsa; h=sha256; p=…', note: `SparkPost's DKIM key. ${where} under Configuration > Domains.` },
        { recordType: 'CNAME', name: `bounces.${domain}`, value: region === 'eu' ? 'eu.sparkpostmail.com' : 'sparkpostmail.com', note: 'Optional: a bounce domain, so SPF aligns with your domain.' },
      ];
    case 'postmark':
      return [
        { recordType: 'TXT', name: `<date>pm._domainkey.${domain}`, value: 'k=rsa; p=…', note: `Postmark's DKIM key. ${where} under Sender signatures > ${domain}.` },
        { recordType: 'CNAME', name: `pm-bounces.${domain}`, value: 'pm.mtasv.net', note: 'Optional: a custom Return-Path, so SPF aligns with your domain.' },
      ];
    case 'elasticemail':
      return [{ recordType: 'TXT', name: `api._domainkey.${domain}`, value: 'k=rsa; p=…', note: `Elastic Email's DKIM key. ${where} under Settings > Domains.` }];
    case 'smtp2go':
      return [
        { recordType: 'CNAME', name: `s<id>._domainkey.${domain}`, value: 'dkim.smtp2go.net', note: `DKIM. ${where} under Sending > Verified senders.` },
        { recordType: 'CNAME', name: `em<id>.${domain}`, value: 'return.smtp2go.net', note: 'The return path SMTP2GO uses for bounces.' },
      ];
    case 'mailersend':
      return [
        { recordType: 'CNAME', name: `mlsend2._domainkey.${domain}`, value: 'mlsend2._domainkey.mailersend.net', note: `DKIM. ${where} under Domains > ${domain}.` },
        { recordType: 'CNAME', name: `mta.${domain}`, value: 'mailersend.net', note: 'The return path MailerSend uses for bounces.' },
      ];
    case 'smtp':
      return [];
  }
}
