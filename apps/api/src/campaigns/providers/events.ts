import { createHash } from 'node:crypto';
import type { ProviderKind } from './catalog';

/**
 * Turns a provider's webhook body into Rexo's own events. One parser per
 * provider; each returns the events it understood and how many it skipped
 * (opens, clicks, "processed" and anything new). Nothing here touches the
 * database: the service matches each event to the message it is about.
 */

export type ProviderEventKind = 'hard_bounce' | 'soft_bounce' | 'deferred' | 'delivered' | 'complaint' | 'unsubscribe';

export interface ProviderEvent {
  /** Unique per event: the provider's event id, or a hash of what makes the event unique. Stored to drop retries. */
  key: string;
  kind: ProviderEventKind;
  /** The recipient, lower case. */
  email: string;
  /** Anything that can name the message: the token Rexo put in a header, the bounce address, the Message-ID. */
  refs: string[];
  /** SMTP status and text, or the provider's reason. */
  detail: string;
  /** Complaints: the feedback type (abuse, fraud, ...). */
  feedbackType?: string;
}

export interface ParsedEvents {
  events: ProviderEvent[];
  skipped: number;
}

type Obj = Record<string, unknown>;

export const MAX_EVENTS_PER_REQUEST = 1000;

const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown): string => (typeof v === 'string' ? v : typeof v === 'number' && Number.isFinite(v) ? String(v) : '');
const lower = (v: unknown): string => str(v).trim().toLowerCase();

export function keyOf(...parts: unknown[]): string {
  return createHash('sha256').update(parts.map((p) => (typeof p === 'string' ? p : JSON.stringify(p ?? null))).join('\u0000')).digest('hex');
}

/** Strings found in a value (one level of objects and arrays deep enough for custom data), for matching. */
export function stringsIn(value: unknown, depth = 3): string[] {
  if (typeof value === 'string') return [value];
  if (depth <= 0) return [];
  if (Array.isArray(value)) return value.flatMap((v) => stringsIn(v, depth - 1));
  if (isObj(value)) return Object.values(value).flatMap((v) => stringsIn(v, depth - 1));
  return [];
}

function list(body: unknown): unknown[] {
  const items = Array.isArray(body) ? body : body === null || body === undefined ? [] : [body];
  return items.slice(0, MAX_EVENTS_PER_REQUEST);
}

function event(kind: ProviderEventKind, email: unknown, key: string, refs: unknown[], detail: unknown, feedbackType?: string): ProviderEvent | null {
  const address = lower(email);
  if (!address.includes('@') || address.length > 320) return null;
  return { key, kind, email: address, refs: refs.flatMap((r) => stringsIn(r)).filter((s) => s && s.length <= 2000).slice(0, 60), detail: str(detail).replace(/\s+/g, ' ').trim().slice(0, 500), ...(feedbackType ? { feedbackType } : {}) };
}

function collect(items: unknown[], each: (item: Obj) => Array<ProviderEvent | null> | ProviderEvent | null): ParsedEvents {
  const out: ProviderEvent[] = [];
  let skipped = 0;
  for (const item of items) {
    if (!isObj(item)) {
      skipped += 1;
      continue;
    }
    const got = each(item);
    const events = (Array.isArray(got) ? got : [got]).filter((e): e is ProviderEvent => e !== null);
    if (events.length === 0) skipped += 1;
    out.push(...events);
  }
  return { events: out, skipped };
}

// --- Amazon SES (the SNS notification's Message) --------------------------------------

function sesHeaderValues(mail: Obj): string[] {
  const headers = Array.isArray(mail.headers) ? mail.headers : [];
  const wanted = new Set(['x-rexo-message', 'message-id']);
  return headers.filter(isObj).filter((h) => wanted.has(lower(h.name))).map((h) => str(h.value));
}

/**
 * Bounce, Complaint, Delivery and (with event publishing) DeliveryDelay.
 * The envelope sender (mail.source) is Rexo's bounce address, so it names
 * the message even without the original headers.
 * https://docs.aws.amazon.com/ses/latest/dg/notification-contents.html
 */
export function parseSes(message: unknown): ParsedEvents {
  return collect([message], (n) => {
    const type = str(n.notificationType || n.eventType);
    const mail = isObj(n.mail) ? n.mail : {};
    const common = isObj(mail.commonHeaders) ? mail.commonHeaders : {};
    const refs = [mail.source, ...sesHeaderValues(mail), common.messageId];
    const sesId = str(mail.messageId);
    if (type === 'Bounce' && isObj(n.bounce)) {
      const b = n.bounce;
      const bounceType = str(b.bounceType);
      const subType = str(b.bounceSubType);
      // An out-of-office answer is not a failure.
      if (bounceType === 'Transient' && subType === 'AutoReply') return null;
      const kind: ProviderEventKind = bounceType === 'Permanent' ? 'hard_bounce' : 'soft_bounce';
      const recipients = Array.isArray(b.bouncedRecipients) ? b.bouncedRecipients.filter(isObj) : [];
      return recipients.map((r) =>
        event(kind, r.emailAddress, keyOf('ses', 'bounce', b.feedbackId || sesId, lower(r.emailAddress)), refs, [r.status, r.diagnosticCode || `${bounceType} ${subType}`].filter(Boolean).join(' ')),
      );
    }
    if (type === 'Complaint' && isObj(n.complaint)) {
      const c = n.complaint;
      const feedback = str(c.complaintFeedbackType) || 'abuse';
      if (feedback === 'not-spam') return null;
      const recipients = Array.isArray(c.complainedRecipients) ? c.complainedRecipients.filter(isObj) : [];
      return recipients.map((r) => event('complaint', r.emailAddress, keyOf('ses', 'complaint', c.feedbackId || sesId, lower(r.emailAddress)), refs, `Reported through Amazon SES (${feedback}).`, feedback));
    }
    if (type === 'Delivery' && isObj(n.delivery)) {
      const d = n.delivery;
      const recipients = Array.isArray(d.recipients) ? d.recipients : [];
      return recipients.map((r) => event('delivered', r, keyOf('ses', 'delivery', sesId, lower(r)), refs, d.smtpResponse));
    }
    if (type === 'DeliveryDelay' && isObj(n.deliveryDelay)) {
      const d = n.deliveryDelay;
      const recipients = Array.isArray(d.delayedRecipients) ? d.delayedRecipients.filter(isObj) : [];
      return recipients.map((r) => event('deferred', r.emailAddress, keyOf('ses', 'delay', sesId, lower(r.emailAddress), d.timestamp), refs, [r.status, r.diagnosticCode || d.delayType].filter(Boolean).join(' ')));
    }
    return null;
  });
}

// --- Mailgun -----------------------------------------------------------------------------

/**
 * { signature, "event-data": { event, severity, reason, recipient, id, "user-variables", message.headers, delivery-status } }
 * https://documentation.mailgun.com/docs/mailgun/user-manual/webhooks/webhook-payloads
 */
export function parseMailgun(body: unknown): ParsedEvents {
  const data = isObj(body) && isObj(body['event-data']) ? body['event-data'] : body;
  return collect(list(data), (e) => {
    const kind = str(e.event);
    const id = str(e.id) || keyOf(e);
    const headers = isObj(e.message) && isObj(e.message.headers) ? e.message.headers : {};
    const envelope = isObj(e.envelope) ? e.envelope : {};
    const refs = [e['user-variables'], headers['message-id'], envelope.sender];
    const status = isObj(e['delivery-status']) ? e['delivery-status'] : {};
    const detail = [str(status.code), str(status.message || status.description), str(e.reason)].filter(Boolean).join(' ');
    const key = keyOf('mailgun', id);
    if (kind === 'failed') {
      if (str(e.severity) !== 'permanent') return event('deferred', e.recipient, key, refs, detail);
      const reason = str(e.reason);
      if (reason === 'suppress-complaint') return event('complaint', e.recipient, key, refs, 'Mailgun has this address on its complaints list.', 'abuse');
      if (reason === 'suppress-unsubscribe') return event('unsubscribe', e.recipient, key, refs, 'Mailgun has this address on its unsubscribes list.');
      // "old" (gave up after retrying), "espblock" and "generic" say nothing certain about the address.
      const soft = str(status['bounce-type']) === 'soft' || ['old', 'espblock', 'generic'].includes(reason);
      return event(soft ? 'soft_bounce' : 'hard_bounce', e.recipient, key, refs, detail);
    }
    if (kind === 'complained') return event('complaint', e.recipient, key, refs, 'Reported as spam through Mailgun.', 'abuse');
    if (kind === 'unsubscribed') return event('unsubscribe', e.recipient, key, refs, 'Unsubscribed through Mailgun.');
    if (kind === 'delivered') return event('delivered', e.recipient, key, refs, detail);
    return null;
  });
}

// --- SendGrid ----------------------------------------------------------------------------

/**
 * An array of events. Unique arguments from the X-SMTPAPI header come back
 * as top-level fields (here "rexo").
 * https://www.twilio.com/docs/sendgrid/for-developers/tracking-events/event
 */
export function parseSendgrid(body: unknown): ParsedEvents {
  return collect(list(body), (e) => {
    const kind = str(e.event);
    const key = keyOf('sendgrid', str(e.sg_event_id) || keyOf(e));
    const refs = [e.rexo, e['smtp-id']];
    const detail = [str(e.status), str(e.reason || e.response)].filter(Boolean).join(' ');
    if (kind === 'bounce') return event(str(e.type) === 'blocked' ? 'soft_bounce' : 'hard_bounce', e.email, key, refs, detail);
    if (kind === 'dropped') {
      const reason = str(e.reason);
      if (/spam reporting/i.test(reason)) return event('complaint', e.email, key, refs, `SendGrid: ${reason}`, 'abuse');
      if (/unsubscribed/i.test(reason)) return event('unsubscribe', e.email, key, refs, `SendGrid: ${reason}`);
      if (/bounced address|invalid/i.test(reason)) return event('hard_bounce', e.email, key, refs, `SendGrid: ${reason}`);
      return null;
    }
    if (kind === 'deferred') return event('deferred', e.email, key, refs, detail);
    if (kind === 'delivered') return event('delivered', e.email, key, refs, detail);
    if (kind === 'spamreport') return event('complaint', e.email, key, refs, 'Reported as spam through SendGrid.', 'abuse');
    if (kind === 'unsubscribe' || kind === 'group_unsubscribe') return event('unsubscribe', e.email, key, refs, 'Unsubscribed through SendGrid.');
    return null;
  });
}

// --- Postmark ----------------------------------------------------------------------------

const POSTMARK_HARD = new Set(['HardBounce', 'BadEmailAddress', 'ManuallyDeactivated']);
const POSTMARK_SOFT = new Set(['SoftBounce', 'Transient', 'DnsError', 'Blocked', 'SMTPApiError', 'ContentRelated', 'SpamNotification', 'Undeliverable', 'Unknown']);

/**
 * One record per request: RecordType Bounce, SpamComplaint, Delivery or
 * SubscriptionChange. Metadata comes from the X-PM-Metadata-rexo header.
 * https://postmarkapp.com/developer/webhooks/webhooks-overview
 */
export function parsePostmark(body: unknown): ParsedEvents {
  return collect(list(body), (e) => {
    const type = str(e.RecordType);
    const refs = [e.Metadata];
    if (type === 'Bounce') {
      const bounce = str(e.Type);
      const key = keyOf('postmark', 'bounce', str(e.ID) || keyOf(e));
      const detail = [str(e.Description), str(e.Details)].filter(Boolean).join(' ');
      if (bounce === 'Unsubscribe') return event('unsubscribe', e.Email, key, refs, 'Unsubscribed through Postmark.');
      if (bounce === 'SpamComplaint') return event('complaint', e.Email, key, refs, 'Reported as spam through Postmark.', 'abuse');
      if (POSTMARK_HARD.has(bounce)) return event('hard_bounce', e.Email, key, refs, detail);
      if (POSTMARK_SOFT.has(bounce)) return event(e.Inactive === true ? 'hard_bounce' : 'soft_bounce', e.Email, key, refs, detail);
      return null;
    }
    if (type === 'SpamComplaint') return event('complaint', e.Email, keyOf('postmark', 'complaint', str(e.ID) || keyOf(e)), refs, 'Reported as spam through Postmark.', 'abuse');
    if (type === 'Delivery') return event('delivered', e.Recipient, keyOf('postmark', 'delivery', e.MessageID, lower(e.Recipient)), refs, e.Details);
    if (type === 'SubscriptionChange') {
      if (e.SuppressSending !== true) return null;
      const reason = str(e.SuppressionReason);
      const key = keyOf('postmark', 'subscription', e.MessageID, lower(e.Recipient), e.ChangedAt);
      if (reason === 'HardBounce') return event('hard_bounce', e.Recipient, key, refs, 'Postmark stopped sending to this address after a hard bounce.');
      if (reason === 'SpamComplaint') return event('complaint', e.Recipient, key, refs, 'Reported as spam through Postmark.', 'abuse');
      if (reason === 'ManualSuppression') return event('unsubscribe', e.Recipient, key, refs, 'Unsubscribed through Postmark.');
      return null;
    }
    return null;
  });
}

// --- Brevo -------------------------------------------------------------------------------

/**
 * One event per request (or several). "X-Mailin-custom" carries what Rexo
 * put in that header.
 * https://developers.brevo.com/docs/transactional-webhooks
 */
export function parseBrevo(body: unknown): ParsedEvents {
  return collect(list(body), (e) => {
    const kind = str(e.event);
    const key = keyOf('brevo', kind, e['message-id'], lower(e.email), e.ts_event ?? e.ts_epoch ?? e.ts);
    const refs = [e['X-Mailin-custom'], e['message-id']];
    if (kind === 'hard_bounce' || kind === 'invalid_email') return event('hard_bounce', e.email, key, refs, e.reason || kind);
    if (kind === 'soft_bounce') return event('soft_bounce', e.email, key, refs, e.reason);
    if (kind === 'deferred') return event('deferred', e.email, key, refs, e.reason);
    if (kind === 'delivered') return event('delivered', e.email, key, refs, '');
    if (kind === 'spam') return event('complaint', e.email, key, refs, 'Reported as spam through Brevo.', 'abuse');
    if (kind === 'unsubscribed') return event('unsubscribe', e.email, key, refs, 'Unsubscribed through Brevo.');
    return null;
  });
}

// --- Mailjet -----------------------------------------------------------------------------

/** Blocked before sending because the address itself is bad. */
const MAILJET_BAD_ADDRESS = /user unknown|invalid domain|no mail host|mailbox inactive|bad or empty template/i;

/**
 * One event per request, or an array with "Group events" on. CustomID
 * comes from the X-MJ-CustomID header.
 * https://dev.mailjet.com/docs/email-api/webhooks/event-types
 */
export function parseMailjet(body: unknown): ParsedEvents {
  return collect(list(body), (e) => {
    const kind = str(e.event);
    const key = keyOf('mailjet', kind, str(e.Message_GUID) || str(e.MessageID), lower(e.email), e.time);
    const refs = [e.CustomID, e.Payload];
    const detail = [str(e.error_related_to), str(e.error), str(e.comment)].filter(Boolean).join(' ');
    if (kind === 'bounce') return event(e.hard_bounce === true ? 'hard_bounce' : 'soft_bounce', e.email, key, refs, detail);
    if (kind === 'blocked') {
      if (str(e.error_related_to) === 'recipient' && MAILJET_BAD_ADDRESS.test(str(e.error))) return event('hard_bounce', e.email, key, refs, `Mailjet blocked it: ${detail}`);
      return event('soft_bounce', e.email, key, refs, `Mailjet blocked it: ${detail}`);
    }
    if (kind === 'spam') return event('complaint', e.email, key, refs, `Reported as spam through Mailjet (${str(e.source) || 'feedback loop'}).`, 'abuse');
    if (kind === 'unsub') return event('unsubscribe', e.email, key, refs, 'Unsubscribed through Mailjet.');
    if (kind === 'sent') return event('delivered', e.email, key, refs, e.smtp_reply);
    return null;
  });
}

// --- SparkPost ---------------------------------------------------------------------------

/** Bounce classes that say the address itself is bad: invalid recipient, no recipient, unsubscribe. */
const SPARKPOST_HARD = new Set(['10', '30', '90']);

/**
 * A batch: [{ msys: { message_event | unsubscribe_event | track_event: {...} } }].
 * rcpt_meta comes from the X-MSYS-API header's metadata.
 * https://developers.sparkpost.com/api/webhooks/
 */
export function parseSparkpost(body: unknown): ParsedEvents {
  return collect(list(body), (item) => {
    const msys = isObj(item.msys) ? item.msys : {};
    const e = [msys.message_event, msys.unsubscribe_event].find(isObj);
    if (!e) return null;
    const kind = str(e.type);
    const key = keyOf('sparkpost', str(e.event_id) || keyOf(e));
    const email = e.rcpt_to || e.raw_rcpt_to;
    const refs = [e.rcpt_meta, e.metadata, e.message_id];
    const detail = [str(e.error_code), str(e.reason || e.raw_reason)].filter(Boolean).join(' ');
    if (kind === 'bounce' || kind === 'out_of_band') {
      const hard = SPARKPOST_HARD.has(str(e.bounce_class));
      return event(hard ? 'hard_bounce' : 'soft_bounce', email, key, refs, `${detail} (class ${str(e.bounce_class) || 'unknown'})`);
    }
    if (kind === 'spam_complaint') return event('complaint', email, key, refs, 'Reported as spam through SparkPost.', str(e.fbtype) || 'abuse');
    if (kind === 'list_unsubscribe' || kind === 'link_unsubscribe') return event('unsubscribe', email, key, refs, 'Unsubscribed through SparkPost.');
    if (kind === 'delivery') return event('delivered', email, key, refs, '');
    if (kind === 'delay') return event('deferred', email, key, refs, detail);
    return null;
  });
}

// --- Elastic Email -----------------------------------------------------------------------

/** Error categories that say the address itself is bad. The rest may pass. */
const ELASTIC_HARD = new Set(['nomailbox', 'accountproblem']);
const ELASTIC_IGNORED = new Set(['ignore', 'manualcancel']);

/**
 * Query parameters (GET, the default) or the same fields as JSON: status
 * (Sent, Error, AbuseReport, Unsubscribed, ...), category, to, messageid,
 * transaction, date and postback (from X-ElasticEmail-Postback).
 * https://docs.elasticemail.com/knowledge-base/account/notification-settings
 */
export function parseElasticEmail(body: unknown): ParsedEvents {
  return collect(list(body), (e) => {
    const status = lower(e.status);
    const category = lower(e.category);
    const key = keyOf('elasticemail', str(e.transaction) || str(e.messageid), lower(e.to), status, category, str(e.date));
    const refs = [e.postback, e];
    if (status === 'error') {
      if (ELASTIC_IGNORED.has(category)) return null;
      return event(ELASTIC_HARD.has(category) ? 'hard_bounce' : 'soft_bounce', e.to, key, refs, `Elastic Email: ${str(e.category) || 'error'}`);
    }
    if (status === 'abusereport') return event('complaint', e.to, key, refs, 'Reported as spam through Elastic Email.', 'abuse');
    if (status === 'unsubscribed') return event('unsubscribe', e.to, key, refs, 'Unsubscribed through Elastic Email.');
    if (status === 'sent') return event('delivered', e.to, key, refs, '');
    return null;
  });
}

// --- SMTP2GO -----------------------------------------------------------------------------

/**
 * One event per request, JSON or a form: event (delivered, bounce, spam,
 * unsubscribe, ...), rcpt, bounce (hard or soft), id, email_id, and any
 * custom headers the webhook was told to pass on (X-Rexo-Message).
 * https://developers.smtp2go.com/docs/webhooks-overview
 */
export function parseSmtp2go(body: unknown): ParsedEvents {
  return collect(list(body), (e) => {
    const kind = lower(e.event);
    const key = keyOf('smtp2go', str(e.id) || keyOf(e.email_id, lower(e.rcpt), kind, e.time));
    const refs = [e['X-Rexo-Message'], e['x-rexo-message'], e['message-id'], e.sender, e];
    const detail = [str(e.host), str(e.message), str(e.context)].filter(Boolean).join(' ');
    if (kind === 'bounce') return event(lower(e.bounce) === 'hard' ? 'hard_bounce' : 'soft_bounce', e.rcpt, key, refs, detail);
    if (kind === 'spam') return event('complaint', e.rcpt, key, refs, 'Reported as spam through SMTP2GO.', 'abuse');
    if (kind === 'unsubscribe') return event('unsubscribe', e.rcpt, key, refs, 'Unsubscribed through SMTP2GO.');
    if (kind === 'delivered') return event('delivered', e.rcpt, key, refs, detail);
    return null;
  });
}

// --- MailerSend --------------------------------------------------------------------------

/**
 * { type: "activity.hard_bounced", data: {...} }. The recipient and tags sit
 * in data.email (older payloads) or directly in data (newer ones). The tag
 * rexo-<token> comes from the X-MailerSend-Tags header.
 * https://developers.mailersend.com/api/v1/webhooks.html
 */
export function parseMailersend(body: unknown): ParsedEvents {
  return collect(list(body), (e) => {
    const type = str(e.type);
    const data = isObj(e.data) ? e.data : {};
    const email = isObj(data.email) ? data.email : {};
    const recipientOf = (v: unknown): unknown => (isObj(v) ? v.email : v);
    const address = recipientOf(email.recipient) || recipientOf(data.recipient);
    const refs: unknown[] = [email.tags, data.tags, data.message_id, isObj(email.message) ? email.message.id : null];
    const key = keyOf('mailersend', str(data.id) || keyOf(e));
    const morph = isObj(data.morph) ? data.morph : {};
    const meta = isObj(data.meta) ? data.meta : {};
    const detail = [str(morph.reason || meta.bounce_reason || meta.reason), str(meta.bounce_code)].filter(Boolean).join(' ');
    if (type === 'activity.hard_bounced') return event('hard_bounce', address, key, refs, detail);
    if (type === 'activity.soft_bounced') return event('soft_bounce', address, key, refs, detail);
    if (type === 'activity.spam_complaint') return event('complaint', address, key, refs, 'Reported as spam through MailerSend.', 'abuse');
    if (type === 'activity.unsubscribed') return event('unsubscribe', address, key, refs, 'Unsubscribed through MailerSend.');
    if (type === 'activity.delivered') return event('delivered', address, key, refs, '');
    return null;
  });
}

/** The parser for a provider's webhook body (already authenticated). Amazon SES is parsed from the SNS message. */
export function parserFor(kind: ProviderKind): ((body: unknown) => ParsedEvents) | null {
  switch (kind) {
    case 'ses':
      return parseSes;
    case 'mailgun':
      return parseMailgun;
    case 'sendgrid':
      return parseSendgrid;
    case 'postmark':
      return parsePostmark;
    case 'brevo':
      return parseBrevo;
    case 'mailjet':
      return parseMailjet;
    case 'sparkpost':
      return parseSparkpost;
    case 'elasticemail':
      return parseElasticEmail;
    case 'smtp2go':
      return parseSmtp2go;
    case 'mailersend':
      return parseMailersend;
    case 'smtp':
      return null;
  }
}

// --- Matching an event to the message ------------------------------------------------------

/** Rexo's bounce token: a message id (32 hex) and its signature (12 hex). */
const TOKEN_RE = /(?<![0-9a-f])[0-9a-f]{44}(?![0-9a-f])/gi;
/** Rexo's Message-ID: <message id hex>.<campaign or workflow hex, 12>@<sending domain>. */
const MESSAGE_ID_RE = /(?<![0-9a-f])([0-9a-f]{32})\.[0-9a-f]{12}@([a-z0-9.-]+)/gi;

/** Possible bounce tokens in an event's references, in order, without repeats. */
export function tokenCandidates(refs: string[]): string[] {
  const out = new Set<string>();
  for (const ref of refs) for (const m of ref.toLowerCase().matchAll(TOKEN_RE)) out.add(m[0]);
  return [...out].slice(0, 10);
}

/** Message ids from Rexo Message-IDs on this sending domain (not signed: only used together with the recipient). */
export function messageIdCandidates(refs: string[], domain: string): string[] {
  const out = new Set<string>();
  for (const ref of refs) {
    for (const m of ref.toLowerCase().matchAll(MESSAGE_ID_RE)) if (m[2] === domain) out.add(m[1] as string);
  }
  return [...out].slice(0, 10);
}
