import { execFileSync } from 'node:child_process';
import { createHmac, generateKeyPairSync, sign } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DnsRecordResult } from '../../src/domains/dns-health.service';
import { dnsHints, PROVIDER_KINDS, PROVIDERS, presetHost } from '../../src/campaigns/providers/catalog';
import {
  messageIdCandidates,
  parseBrevo,
  parseElasticEmail,
  parseMailersend,
  parseMailgun,
  parseMailjet,
  parsePostmark,
  parseSendgrid,
  parseSes,
  parseSmtp2go,
  parseSparkpost,
  parserFor,
  tokenCandidates,
} from '../../src/campaigns/providers/events';
import { providerHeaders } from '../../src/campaigns/providers/headers';
import {
  asSnsMessage,
  isSnsUrl,
  MAILGUN_MAX_AGE_SECONDS,
  readablePublicKey,
  type SnsMessage,
  snsStringToSign,
  verifyBasicAuth,
  verifyBodyHmac,
  verifyMailgun,
  verifySendgrid,
  verifySns,
  verifyWebhookPassword,
} from '../../src/campaigns/providers/signatures';
import { providerDnsRecord } from '../../src/campaigns/sending-domains.service';

const TOKEN = `${'0123456789abcdef'.repeat(2)}a1b2c3d4e5f6`;

describe('send through: provider catalog', () => {
  it('offers the providers in order, each with a TLS-only preset', () => {
    expect(PROVIDER_KINDS).toEqual(['ses', 'mailgun', 'sendgrid', 'brevo', 'mailjet', 'sparkpost', 'postmark', 'elasticemail', 'smtp2go', 'mailersend', 'smtp']);
    for (const kind of PROVIDER_KINDS) {
      const info = PROVIDERS[kind];
      expect(info.ports.length, kind).toBeGreaterThan(0);
      for (const p of info.ports) {
        // 465 is TLS from the first byte; everything else must use STARTTLS.
        expect(p.tlsMode, `${kind}:${p.port}`).toBe(p.port === 465 ? 'tls' : 'starttls');
        expect(p.port, kind).not.toBe(25);
      }
      if (kind !== 'smtp' && kind !== 'ses') expect(presetHost(kind, info.defaultRegion), kind).toMatch(/^[a-z0-9.-]+\.[a-z]+$/);
      if (kind !== 'smtp') expect(info.spfInclude, kind).toMatch(/^[a-z0-9_.-]+$/);
    }
  });

  it('has regional hosts for Amazon SES, Mailgun and SparkPost', () => {
    expect(presetHost('ses', 'eu-west-1')).toBe('email-smtp.eu-west-1.amazonaws.com');
    expect(presetHost('mailgun', 'eu')).toBe('smtp.eu.mailgun.org');
    expect(presetHost('mailgun', 'us')).toBe('smtp.mailgun.org');
    expect(presetHost('sparkpost', 'eu')).toBe('smtp.eu.sparkpostmail.com');
    expect(presetHost('mailgun', 'mars')).toBeNull();
    expect(presetHost('postmark', '')).toBe('smtp-broadcasts.postmarkapp.com');
  });

  it('gives DNS hints for the provider and none for Other SMTP', () => {
    expect(dnsHints('sendgrid', 'news.example.org', '').map((h) => h.recordType)).toEqual(['CNAME', 'CNAME']);
    expect(dnsHints('ses', 'news.example.org', 'eu-west-1')[1]?.value).toBe('10 feedback-smtp.eu-west-1.amazonses.com');
    expect(dnsHints('smtp', 'news.example.org', '')).toEqual([]);
  });
});

describe('send through: headers on outgoing mail', () => {
  const get = (h: Array<[string, string]>, name: string) => h.find(([n]) => n.toLowerCase() === name.toLowerCase())?.[1];

  it('puts the bounce token where each provider echoes it back', () => {
    expect(JSON.parse(get(providerHeaders('mailgun', TOKEN), 'X-Mailgun-Variables') ?? '{}')).toEqual({ rexo: TOKEN });
    expect(JSON.parse(get(providerHeaders('sendgrid', TOKEN), 'X-SMTPAPI') ?? '{}').unique_args).toEqual({ rexo: TOKEN });
    expect(get(providerHeaders('brevo', TOKEN), 'X-Mailin-custom')).toBe(TOKEN);
    expect(get(providerHeaders('mailjet', TOKEN), 'X-MJ-CustomID')).toBe(TOKEN);
    expect(JSON.parse(get(providerHeaders('sparkpost', TOKEN), 'X-MSYS-API') ?? '{}').metadata).toEqual({ rexo: TOKEN });
    expect(get(providerHeaders('postmark', TOKEN), 'X-PM-Metadata-rexo')).toBe(TOKEN);
    expect(get(providerHeaders('elasticemail', TOKEN), 'X-ElasticEmail-Postback')).toBe(TOKEN);
    expect(get(providerHeaders('mailersend', TOKEN), 'X-MailerSend-Tags')).toBe(`rexo-${TOKEN}`);
    expect(providerHeaders('smtp', TOKEN)).toEqual([]);
  });

  it('switches provider tracking off and sets the Postmark stream only when given', () => {
    expect(get(providerHeaders('mailgun', TOKEN), 'X-Mailgun-Track')).toBe('no');
    expect(get(providerHeaders('postmark', TOKEN), 'X-PM-Message-Stream')).toBeUndefined();
    expect(get(providerHeaders('postmark', TOKEN), 'X-PM-KeepID')).toBe('true');
    expect(get(providerHeaders('postmark', TOKEN, { messageStream: 'broadcast' }), 'X-PM-Message-Stream')).toBe('broadcast');
    expect(get(providerHeaders('ses', TOKEN, { configurationSet: 'rexo-events' }), 'X-SES-CONFIGURATION-SET')).toBe('rexo-events');
    for (const kind of PROVIDER_KINDS) for (const [, value] of providerHeaders(kind, TOKEN, { messageStream: 'b' })) expect(value).not.toMatch(/[\r\n]/);
  });
});

describe('send through: webhook signatures', () => {
  it('Mailgun: HMAC-SHA256 of timestamp and token with the signing key', () => {
    const key = 'rexo-unit-test-signing-secret';
    const now = 1_766_000_000_000;
    const timestamp = String(now / 1000);
    const token = 'a8ce0edb2dd8301dee6c2405235584e45aa91d1e9f979f3de0';
    const body = { signature: { timestamp, token, signature: createHmac('sha256', key).update(timestamp + token).digest('hex') }, 'event-data': { event: 'delivered' } };
    expect(verifyMailgun(body, key, now)).toEqual({ ok: true });
    expect(verifyMailgun(body, 'key-other', now).ok).toBe(false);
    expect(verifyMailgun({ ...body, signature: { ...body.signature, token: 'x' + token.slice(1) } }, key, now).ok).toBe(false);
    expect(verifyMailgun(body, key, now + (MAILGUN_MAX_AGE_SECONDS + 10) * 1000).ok).toBe(false);
    expect(verifyMailgun({ 'event-data': {} }, key, now)).toEqual({ ok: false, reason: 'The request had no Mailgun signature.' });
  });

  it('SendGrid: ECDSA P-256 over timestamp and raw body with the verification key', () => {
    const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    const spki = publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
    expect(readablePublicKey(spki)).toBe(true);
    expect(readablePublicKey('bm90IGEga2V5')).toBe(false);
    const raw = Buffer.from(JSON.stringify([{ email: 'a@example.com', event: 'bounce', sg_event_id: 'ZmFrZQ==' }]) + '\r\n');
    const timestamp = '1766000000';
    const signature = sign('sha256', Buffer.concat([Buffer.from(timestamp), raw]), privateKey).toString('base64');
    const headers = { 'x-twilio-email-event-webhook-signature': signature, 'x-twilio-email-event-webhook-timestamp': timestamp };
    expect(verifySendgrid(raw, headers, spki)).toEqual({ ok: true });
    // One byte changed in the body, or a re-serialised body, fails.
    expect(verifySendgrid(Buffer.from(raw.toString().trim()), headers, spki).ok).toBe(false);
    expect(verifySendgrid(raw, { ...headers, 'x-twilio-email-event-webhook-timestamp': '1766000001' }, spki).ok).toBe(false);
    expect(verifySendgrid(raw, {}, spki).ok).toBe(false);
  });

  it('MailerSend: HMAC-SHA256 of the raw body in the Signature header', () => {
    const secret = 'ms-signing-secret-0123456789';
    const raw = Buffer.from('{"type":"activity.hard_bounced","data":{"id":"1"}}');
    const good = createHmac('sha256', secret).update(raw).digest('hex');
    expect(verifyBodyHmac(raw, good, secret, 'MailerSend')).toEqual({ ok: true });
    expect(verifyBodyHmac(raw, good.toUpperCase(), secret, 'MailerSend')).toEqual({ ok: true });
    expect(verifyBodyHmac(Buffer.from(raw.toString() + ' '), good, secret, 'MailerSend').ok).toBe(false);
    expect(verifyBodyHmac(raw, undefined, secret, 'MailerSend').ok).toBe(false);
  });

  it('basic auth, the secret header, and the optional mode', () => {
    const basic = (u: string, p: string) => `Basic ${Buffer.from(`${u}:${p}`).toString('base64')}`;
    expect(verifyBasicAuth(basic('rexo', 'pw-1'), 'pw-1')).toEqual({ ok: true });
    expect(verifyBasicAuth(basic('rexo', 'pw-2'), 'pw-1').ok).toBe(false);
    expect(verifyBasicAuth(basic('admin', 'pw-1'), 'pw-1').ok).toBe(false);
    expect(verifyBasicAuth(undefined, 'pw-1').ok).toBe(false);
    expect(verifyWebhookPassword(undefined, 'pw-1', 'pw-1')).toEqual({ ok: true });
    expect(verifyWebhookPassword(undefined, 'pw-x', 'pw-1').ok).toBe(false);
    expect(verifyWebhookPassword(undefined, undefined, 'pw-1').ok).toBe(false);
    expect(verifyWebhookPassword(undefined, undefined, 'pw-1', true)).toEqual({ ok: true });
    expect(verifyWebhookPassword(basic('rexo', 'wrong'), undefined, 'pw-1', true).ok).toBe(false);
  });

  describe('Amazon SNS', () => {
    let dir: string;
    let certPem: string;
    let keyPem: string;
    let otherCert: string;

    beforeAll(() => {
      dir = mkdtempSync(path.join(tmpdir(), 'rexo-sns-'));
      const make = (cn: string, name: string) =>
        execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-subj', `/CN=${cn}`, '-days', '2', '-keyout', path.join(dir, `${name}.key`), '-out', path.join(dir, `${name}.pem`)], { stdio: 'ignore' });
      make('sns.amazonaws.com', 'sns');
      make('evil.example.net', 'evil');
      certPem = readFileSync(path.join(dir, 'sns.pem'), 'utf8');
      keyPem = readFileSync(path.join(dir, 'sns.key'), 'utf8');
      otherCert = readFileSync(path.join(dir, 'evil.pem'), 'utf8');
    });
    afterAll(() => rmSync(dir, { recursive: true, force: true }));

    const certUrl = 'https://sns.eu-west-1.amazonaws.com/SimpleNotificationService-0123456789abcdef.pem';
    function signed(msg: Omit<SnsMessage, 'Signature'>, key = keyPem): SnsMessage {
      const text = snsStringToSign({ ...msg, Signature: '' }) ?? '';
      const algo = msg.SignatureVersion === '1' ? 'sha1' : 'sha256';
      return { ...msg, Signature: sign(algo, Buffer.from(text), key).toString('base64') };
    }
    const notification = (version = '2'): SnsMessage =>
      signed({
        Type: 'Notification',
        MessageId: '22b80b92-fdea-4c2c-8f9d-bdfb0c7bf324',
        TopicArn: 'arn:aws:sns:eu-west-1:123456789012:rexo-news',
        Message: '{"notificationType":"Bounce"}',
        Timestamp: '2026-12-20T10:00:00.000Z',
        SignatureVersion: version,
        SigningCertURL: certUrl,
      });

    it('builds the string to sign in the documented order, with a trailing newline', () => {
      const text = snsStringToSign(notification());
      expect(text).toBe(
        'Message\n{"notificationType":"Bounce"}\nMessageId\n22b80b92-fdea-4c2c-8f9d-bdfb0c7bf324\nTimestamp\n2026-12-20T10:00:00.000Z\nTopicArn\narn:aws:sns:eu-west-1:123456789012:rexo-news\nType\nNotification\n',
      );
      const confirm = snsStringToSign({ ...notification(), Type: 'SubscriptionConfirmation', SubscribeURL: 'https://sns.eu-west-1.amazonaws.com/?Action=ConfirmSubscription', Token: 'tok' });
      expect(confirm).toMatch(/^Message\n.*\nMessageId\n.*\nSubscribeURL\n.*\nTimestamp\n.*\nToken\ntok\nTopicArn\n.*\nType\nSubscriptionConfirmation\n$/s);
    });

    it('accepts a signature made by the certificate on an SNS host (versions 1 and 2)', async () => {
      const fetcher = async (url: string) => {
        expect(url).toBe(certUrl);
        return certPem;
      };
      const now = new Date();
      expect(await verifySns(notification('2'), fetcher, now)).toEqual({ ok: true });
      expect(await verifySns(notification('1'), fetcher, now)).toEqual({ ok: true });
    });

    it('refuses a changed message, a foreign certificate and certificate URLs off Amazon SNS', async () => {
      const fetcher = async () => certPem;
      expect((await verifySns({ ...notification(), Message: '{"notificationType":"Complaint"}' }, fetcher)).ok).toBe(false);
      expect((await verifySns(notification(), async () => otherCert)).ok).toBe(false);
      for (const url of [
        'https://sns.eu-west-1.amazonaws.com.evil.test/cert.pem',
        'http://sns.eu-west-1.amazonaws.com/cert.pem',
        'https://evil.test/sns.eu-west-1.amazonaws.com.pem',
        'https://user@sns.eu-west-1.amazonaws.com/cert.pem',
        'https://sns.eu-west-1.amazonaws.com:8443/cert.pem',
        'https://s3.amazonaws.com/cert.pem',
      ]) {
        expect(isSnsUrl(url, true), url).toBe(false);
        expect((await verifySns({ ...notification(), SigningCertURL: url }, fetcher)).ok, url).toBe(false);
      }
      expect(isSnsUrl(certUrl, true)).toBe(true);
      expect(isSnsUrl('https://sns.cn-north-1.amazonaws.com.cn/x.pem', true)).toBe(true);
      expect((await verifySns({ ...notification(), SignatureVersion: '3' }, fetcher)).ok).toBe(false);
      expect(asSnsMessage({ Type: 'Notification' })).toBeNull();
    });
  });
});

describe('send through: provider events to Rexo events', () => {
  it('Amazon SES: permanent bounces are hard, transient soft, auto-replies ignored', () => {
    const mail = { source: `bounces+${TOKEN}@news.example.org`, messageId: 'ses-1', headers: [{ name: 'X-Rexo-Message', value: TOKEN }], commonHeaders: {} };
    const hard = parseSes({ notificationType: 'Bounce', mail, bounce: { bounceType: 'Permanent', bounceSubType: 'General', feedbackId: 'fb-1', bouncedRecipients: [{ emailAddress: 'Ana@Example.com', status: '5.1.1', diagnosticCode: 'smtp; 550 5.1.1 user unknown' }] } });
    expect(hard.events).toHaveLength(1);
    expect(hard.events[0]).toMatchObject({ kind: 'hard_bounce', email: 'ana@example.com' });
    expect(hard.events[0]?.refs).toContain(TOKEN);
    expect(parseSes({ notificationType: 'Bounce', mail, bounce: { bounceType: 'Transient', bounceSubType: 'MailboxFull', bouncedRecipients: [{ emailAddress: 'a@example.com' }] } }).events[0]?.kind).toBe('soft_bounce');
    expect(parseSes({ notificationType: 'Bounce', mail, bounce: { bounceType: 'Transient', bounceSubType: 'AutoReply', bouncedRecipients: [{ emailAddress: 'a@example.com' }] } }).events).toEqual([]);
    const complaint = parseSes({ eventType: 'Complaint', mail, complaint: { feedbackId: 'fb-2', complaintFeedbackType: 'abuse', complainedRecipients: [{ emailAddress: 'b@example.com' }] } });
    expect(complaint.events[0]).toMatchObject({ kind: 'complaint', email: 'b@example.com', feedbackType: 'abuse' });
    expect(parseSes({ notificationType: 'Delivery', mail, delivery: { recipients: ['c@example.com'], smtpResponse: '250 ok' } }).events[0]?.kind).toBe('delivered');
  });

  it('Mailgun: severity and reason decide hard, soft, complaint and unsubscribe', () => {
    const base = { id: 'evt-1', recipient: 'ana@example.com', 'user-variables': { rexo: TOKEN }, message: { headers: { 'message-id': 'x@news.example.org' } } };
    const ev = (data: Record<string, unknown>) => parseMailgun({ signature: {}, 'event-data': { ...base, ...data } }).events[0];
    expect(ev({ event: 'failed', severity: 'permanent', reason: 'bounce', 'delivery-status': { code: 550, message: 'No such user' } })).toMatchObject({ kind: 'hard_bounce', detail: '550 No such user bounce' });
    expect(ev({ event: 'failed', severity: 'temporary', reason: 'generic' })?.kind).toBe('deferred');
    expect(ev({ event: 'failed', severity: 'permanent', reason: 'old' })?.kind).toBe('soft_bounce');
    expect(ev({ event: 'failed', severity: 'permanent', reason: 'suppress-complaint' })?.kind).toBe('complaint');
    expect(ev({ event: 'complained' })?.kind).toBe('complaint');
    expect(ev({ event: 'unsubscribed' })?.kind).toBe('unsubscribe');
    expect(ev({ event: 'delivered' })?.kind).toBe('delivered');
    expect(ev({ event: 'opened' })).toBeUndefined();
    expect(ev({ event: 'delivered' })?.refs).toContain(TOKEN);
  });

  it('SendGrid: bounce type, dropped reasons, spam reports and unique args', () => {
    const parsed = parseSendgrid([
      { email: 'a@example.com', event: 'bounce', type: 'bounce', status: '5.1.1', reason: 'user unknown', sg_event_id: 'e1', rexo: TOKEN },
      { email: 'b@example.com', event: 'bounce', type: 'blocked', sg_event_id: 'e2' },
      { email: 'c@example.com', event: 'dropped', reason: 'Bounced Address', sg_event_id: 'e3' },
      { email: 'd@example.com', event: 'dropped', reason: 'Spam Reporting Address', sg_event_id: 'e4' },
      { email: 'e@example.com', event: 'spamreport', sg_event_id: 'e5' },
      { email: 'f@example.com', event: 'group_unsubscribe', sg_event_id: 'e6' },
      { email: 'g@example.com', event: 'open', sg_event_id: 'e7' },
      'not an object',
    ]);
    expect(parsed.events.map((e) => e.kind)).toEqual(['hard_bounce', 'soft_bounce', 'hard_bounce', 'complaint', 'complaint', 'unsubscribe']);
    expect(parsed.skipped).toBe(2);
    expect(parsed.events[0]?.refs).toContain(TOKEN);
  });

  it('Postmark: bounce types, spam complaints, subscription changes and metadata', () => {
    expect(parsePostmark({ RecordType: 'Bounce', ID: 4323372036854775, Type: 'HardBounce', TypeCode: 1, Email: 'a@example.com', Metadata: { rexo: TOKEN }, Description: 'The server was unable to deliver' }).events[0]).toMatchObject({
      kind: 'hard_bounce',
      refs: [TOKEN],
    });
    expect(parsePostmark({ RecordType: 'Bounce', ID: 2, Type: 'SoftBounce', Email: 'a@example.com' }).events[0]?.kind).toBe('soft_bounce');
    expect(parsePostmark({ RecordType: 'SpamComplaint', ID: 3, Email: 'a@example.com' }).events[0]?.kind).toBe('complaint');
    expect(parsePostmark({ RecordType: 'SubscriptionChange', MessageID: 'm', Recipient: 'a@example.com', SuppressSending: true, SuppressionReason: 'ManualSuppression', ChangedAt: 'x' }).events[0]?.kind).toBe('unsubscribe');
    expect(parsePostmark({ RecordType: 'SubscriptionChange', Recipient: 'a@example.com', SuppressSending: false }).events).toEqual([]);
  });

  it('Brevo: hard, soft, spam, unsubscribe and X-Mailin-custom', () => {
    const ev = (event: string) => parseBrevo({ event, email: 'a@example.com', 'message-id': '<m@news.example.org>', ts_event: 1766000000, 'X-Mailin-custom': TOKEN, reason: 'r' }).events[0];
    expect(ev('hard_bounce')?.kind).toBe('hard_bounce');
    expect(ev('invalid_email')?.kind).toBe('hard_bounce');
    expect(ev('soft_bounce')?.kind).toBe('soft_bounce');
    expect(ev('spam')?.kind).toBe('complaint');
    expect(ev('unsubscribed')?.kind).toBe('unsubscribe');
    expect(ev('opened')).toBeUndefined();
    expect(ev('hard_bounce')?.refs).toContain(TOKEN);
  });

  it('Mailjet: hard_bounce flag, blocked reasons, spam, unsub and CustomID', () => {
    const base = { time: 1430812195, MessageID: 13792286917004336, Message_GUID: '1ab23cd4', email: 'bounce@example.com', CustomID: TOKEN, Payload: '' };
    const parsed = parseMailjet([
      { ...base, event: 'bounce', blocked: false, hard_bounce: true, error_related_to: 'recipient', error: 'user unknown', comment: 'Host or domain name not found' },
      { ...base, event: 'bounce', hard_bounce: false, error_related_to: 'mailbox', error: 'full' },
      { ...base, event: 'blocked', error_related_to: 'recipient', error: 'user unknown' },
      { ...base, event: 'blocked', error_related_to: 'domain', error: 'blacklisted' },
      { ...base, event: 'spam', source: 'JMRPP' },
      { ...base, event: 'unsub', mj_list_id: 1 },
      { ...base, event: 'sent', smtp_reply: 'sent (250 OK)' },
      { ...base, event: 'open' },
    ]);
    expect(parsed.events.map((e) => e.kind)).toEqual(['hard_bounce', 'soft_bounce', 'hard_bounce', 'soft_bounce', 'complaint', 'unsubscribe', 'delivered']);
    expect(parsed.events[0]?.refs).toContain(TOKEN);
  });

  it('SparkPost: bounce classes 10, 30 and 90 are hard, the rest soft', () => {
    const ev = (type: string, extra: Record<string, unknown> = {}) => ({ msys: { message_event: { type, event_id: `${type}-${JSON.stringify(extra)}`, rcpt_to: 'a@example.com', rcpt_meta: { rexo: TOKEN }, ...extra } } });
    const parsed = parseSparkpost([
      ev('bounce', { bounce_class: '10', reason: '550 5.1.1 unknown' }),
      ev('bounce', { bounce_class: '21' }),
      ev('out_of_band', { bounce_class: '30' }),
      ev('bounce', { bounce_class: '50' }),
      ev('spam_complaint', { fbtype: 'abuse' }),
      ev('delivery'),
      ev('delay'),
      { msys: { unsubscribe_event: { type: 'list_unsubscribe', event_id: 'u1', rcpt_to: 'a@example.com' } } },
      { msys: { track_event: { type: 'click', event_id: 'c1', rcpt_to: 'a@example.com' } } },
    ]);
    expect(parsed.events.map((e) => e.kind)).toEqual(['hard_bounce', 'soft_bounce', 'hard_bounce', 'soft_bounce', 'complaint', 'delivered', 'deferred', 'unsubscribe']);
    expect(parsed.events[0]?.refs).toContain(TOKEN);
  });

  it('Elastic Email: error categories, abuse reports, unsubscribes and postback (query string or JSON)', () => {
    const ev = (status: string, category = '') => parseElasticEmail({ status, category, to: 'A@example.com', transaction: 't-1', messageid: 'm-1', date: '12/20/2026 10:00:00 AM', postback: TOKEN }).events[0];
    expect(ev('Error', 'NoMailbox')).toMatchObject({ kind: 'hard_bounce', email: 'a@example.com' });
    expect(ev('Error', 'AccountProblem')?.kind).toBe('hard_bounce');
    expect(ev('Error', 'Throttled')?.kind).toBe('soft_bounce');
    expect(ev('Error', 'ManualCancel')).toBeUndefined();
    expect(ev('AbuseReport')?.kind).toBe('complaint');
    expect(ev('Unsubscribed')?.kind).toBe('unsubscribe');
    expect(ev('Sent')?.kind).toBe('delivered');
    expect(ev('Opened')).toBeUndefined();
    expect(ev('Error', 'NoMailbox')?.refs).toContain(TOKEN);
  });

  it('SMTP2GO: bounce hard or soft, spam, unsubscribe and the echoed X-Rexo-Message header', () => {
    const ev = (event: string, extra: Record<string, unknown> = {}) =>
      parseSmtp2go({ event, id: `w-${event}`, email_id: '1abcde-0001', rcpt: 'a@example.com', sender: `bounces+${TOKEN}@news.example.org`, 'X-Rexo-Message': TOKEN, ...extra }).events[0];
    expect(ev('bounce', { bounce: 'hard', host: 'mx.example.com', message: '550 unknown' })?.kind).toBe('hard_bounce');
    expect(ev('bounce', { bounce: 'soft' })?.kind).toBe('soft_bounce');
    expect(ev('spam')?.kind).toBe('complaint');
    expect(ev('unsubscribe')?.kind).toBe('unsubscribe');
    expect(ev('delivered')?.kind).toBe('delivered');
    expect(ev('processed')).toBeUndefined();
    expect(tokenCandidates(ev('spam')?.refs ?? [])).toEqual([TOKEN]);
  });

  it('MailerSend: activity types, both payload shapes, and the rexo tag', () => {
    const older = { type: 'activity.hard_bounced', data: { id: 'a1', email: { tags: [`rexo-${TOKEN}`], recipient: { email: 'a@example.com' } }, morph: { reason: 'Host or domain name not found' } } };
    const newer = { type: 'activity.soft_bounced', data: { id: 'a2', message_id: 'm', recipient: 'b@example.com', tags: [`rexo-${TOKEN}`], meta: { bounce_type: 'soft', bounce_reason: 'mailbox full' } } };
    expect(parseMailersend(older).events[0]).toMatchObject({ kind: 'hard_bounce', email: 'a@example.com' });
    expect(parseMailersend(newer).events[0]).toMatchObject({ kind: 'soft_bounce', email: 'b@example.com' });
    expect(tokenCandidates(parseMailersend(older).events[0]?.refs ?? [])).toEqual([TOKEN]);
    expect(parseMailersend({ type: 'activity.spam_complaint', data: { id: 'a3', recipient: { email: 'c@example.com' } } }).events[0]?.kind).toBe('complaint');
    expect(parseMailersend({ type: 'activity.unsubscribed', data: { id: 'a4', recipient: { email: 'c@example.com' } } }).events[0]?.kind).toBe('unsubscribe');
    expect(parseMailersend({ type: 'activity.opened', data: { id: 'a5', recipient: { email: 'c@example.com' } } }).events).toEqual([]);
  });

  it('keys stay the same for a retried event and differ between events', () => {
    const a = parseSendgrid([{ email: 'a@example.com', event: 'bounce', type: 'bounce', sg_event_id: 'same' }]).events[0]?.key;
    const b = parseSendgrid([{ email: 'a@example.com', event: 'bounce', type: 'bounce', sg_event_id: 'same' }]).events[0]?.key;
    const c = parseSendgrid([{ email: 'a@example.com', event: 'bounce', type: 'bounce', sg_event_id: 'other' }]).events[0]?.key;
    expect(a).toBe(b);
    expect(a).not.toBe(c);
    expect(parserFor('smtp')).toBeNull();
    for (const kind of PROVIDER_KINDS) if (kind !== 'smtp') expect(parserFor(kind), kind).toBeTypeOf('function');
  });

  it('finds tokens and Rexo Message-IDs only on the sending domain', () => {
    expect(tokenCandidates([`bounces+${TOKEN}@news.example.org`, `rexo-${TOKEN}`, 'nothing'])).toEqual([TOKEN]);
    expect(tokenCandidates([`${TOKEN}0`])).toEqual([]);
    const hex = '0123456789abcdef0123456789abcdef';
    expect(messageIdCandidates([`<${hex}.aaaaaaaaaaaa@news.example.org>`], 'news.example.org')).toEqual([hex]);
    expect(messageIdCandidates([`<${hex}.aaaaaaaaaaaa@other.example.org>`], 'news.example.org')).toEqual([]);
  });
});

describe('send through: DNS check for provider-sent domains', () => {
  const spf = (found: string[]): DnsRecordResult => ({ type: 'SPF', recordType: 'TXT', name: 'news.example.org', expected: 'v=spf1 mx ~all', found, status: 'mismatch', help: '', lookupFailed: false });
  const mailgun = { kind: 'mailgun', options: {} };

  it('passes SPF when the provider is included, without this server', () => {
    expect(providerDnsRecord(spf(['v=spf1 include:mailgun.org ~all']), 'news.example.org', mailgun).status).toBe('ok');
  });

  it('asks for the include before the all part, keeping the rest', () => {
    const r = providerDnsRecord(spf(['v=spf1 mx ~all']), 'news.example.org', mailgun);
    expect(r.status).toBe('mismatch');
    expect(r.expected).toBe('v=spf1 mx include:mailgun.org ~all');
    expect(r.help).toMatch(/Mailgun/);
    const none = providerDnsRecord(spf([]), 'news.example.org', mailgun);
    expect(none).toMatchObject({ status: 'missing', expected: 'v=spf1 include:mailgun.org ~all' });
  });

  it('uses the include given for Other SMTP and leaves PTR out', () => {
    expect(providerDnsRecord(spf(['v=spf1 include:spf.example.net -all']), 'news.example.org', { kind: 'smtp', options: { spfInclude: 'spf.example.net' } }).status).toBe('ok');
    const ptr: DnsRecordResult = { type: 'PTR', recordType: 'PTR', name: '203.0.113.5', expected: 'mail.example.org', found: [], status: 'missing', help: '', lookupFailed: false };
    expect(providerDnsRecord(ptr, 'news.example.org', mailgun)).toMatchObject({ status: 'ok', help: expect.stringMatching(/Not needed/) });
  });
});
