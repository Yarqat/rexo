import { describe, expect, it } from 'vitest';
import { normalizeEmail, providerOf } from '../../src/campaigns/lib/addresses';
import { buildMessage, encodeWords, quotedPrintable } from '../../src/campaigns/lib/mime';
import { nextWarmupDay, pauseReason, providerSlowdown, warmupCap, warmupDaysToTarget } from '../../src/campaigns/lib/pacing';
import { classifyBounce, parseInbound } from '../../src/campaigns/lib/reports';
import { merge, renderFor, trackableLinks, withFooter } from '../../src/campaigns/lib/render';
import { dotStuff, xtext } from '../../src/campaigns/lib/smtp';
import { CampaignTokens } from '../../src/campaigns/lib/tokens';
import { NeverBounceProvider, VerificationError, ZeroBounceProvider } from '../../src/campaigns/verification/providers';

const ID_A = '0b6b6a2e-6a1f-4c3d-9a55-0b7f2e1d4c11';
const ID_B = '7d1c0f9e-2b3a-4e5f-8a6b-1c2d3e4f5a6b';

describe('campaign addresses', () => {
  it('accepts plain addresses and refuses what Postfix cannot send to', () => {
    expect(normalizeEmail(' Hana@Example.ORG ')).toBe('hana@example.org');
    expect(normalizeEmail('first.last+tag@sub.example.co.uk')).toBe('first.last+tag@sub.example.co.uk');
    for (const bad of ['', 'plain', '@example.org', 'a@b', 'a..b@example.org', 'josé@example.org', 'a@exa mple.org', `${'x'.repeat(65)}@example.org`]) {
      expect(normalizeEmail(bad), bad).toBeNull();
    }
  });

  it('groups addresses by the mailbox provider that throttles them', () => {
    expect(providerOf('a@gmail.com')).toBe('gmail');
    expect(providerOf('a@googlemail.com')).toBe('gmail');
    expect(providerOf('a@hotmail.co.uk')).toBe('outlook');
    expect(providerOf('a@outlook.com')).toBe('outlook');
    expect(providerOf('a@yahoo.co.jp')).toBe('yahoo');
    expect(providerOf('a@aol.com')).toBe('yahoo');
    expect(providerOf('a@example.org')).toBe('other');
    expect(providerOf('a@notgmail.com')).toBe('other');
  });
});

describe('campaign tokens', () => {
  const tokens = new CampaignTokens(Buffer.alloc(32, 7));

  it('round-trip ids and refuse tampering, other purposes and other keys', () => {
    const token = tokens.sign('unsubscribe', ID_A, ID_B);
    expect(token).toMatch(/^[0-9a-f]+$/);
    expect(tokens.verify('unsubscribe', token, 2)).toEqual([ID_A, ID_B]);
    const flipped = token.slice(0, -1) + (token.endsWith('0') ? '1' : '0');
    expect(tokens.verify('unsubscribe', flipped, 2)).toBeNull();
    expect(tokens.verify('click', token, 2)).toBeNull();
    expect(new CampaignTokens(Buffer.alloc(32, 8)).verify('unsubscribe', token, 2)).toBeNull();
    expect(tokens.verify('unsubscribe', token.toUpperCase(), 2)).toBeNull();
  });

  it('keep the bounce address local part within 64 characters', () => {
    expect(`bounces+${tokens.sign('bounce', ID_A)}`.length).toBeLessThanOrEqual(64);
  });
});

describe('merge fields and rendering', () => {
  const ctx = { email: 'ana@example.com', name: 'Ana <b>', fields: { company: 'Example & Co' }, unsubscribeUrl: 'https://x.example/u/1', postalAddress: '1 Example Street', listName: 'News' };

  it('escapes values in HTML, uses defaults, and keeps headers on one line', () => {
    expect(merge('Hi {{ name }} at {{company}}', ctx, 'html')).toBe('Hi Ana &lt;b&gt; at Example &amp; Co');
    expect(merge('Hi {{ nickname | friend }}', ctx, 'text')).toBe('Hi friend');
    expect(merge('{{ first_name }}', { ...ctx, name: 'Ana Maria' }, 'text')).toBe('Ana');
    expect(merge('Hello {{ name }}', { ...ctx, name: 'A\r\nBcc: x@example.org' }, 'header')).toBe('Hello A Bcc: x@example.org');
  });

  it('always adds an unsubscribe link and the postal address unless the template places them', () => {
    const added = withFooter({ subject: 's', html: '<body><p>Hi</p></body>', text: 'Hi' });
    expect(added.html).toContain('{{unsubscribe_url}}');
    expect(added.html).toMatch(/<\/p><\/body>$/);
    expect(added.text).toContain('Unsubscribe: {{unsubscribe_url}}');
    const placed = withFooter({ subject: 's', html: '<a href="{{ unsubscribe_url }}">Leave</a> {{postal_address}}', text: 'x {{unsubscribe_url}} {{postal_address}}' });
    expect(placed.html).toBe('<a href="{{ unsubscribe_url }}">Leave</a> {{postal_address}}');
  });

  it('rewrites only plain links for click tracking and makes a text part from HTML', () => {
    const html = '<p><a href="https://example.com/a?x=1&amp;y=2">A</a> <a href="https://example.com/{{email}}">B</a> <a href="mailto:x@example.org">C</a></p>';
    expect(trackableLinks(html)).toEqual(['https://example.com/a?x=1&y=2']);
    const out = renderFor({ subject: 'S', html, text: '' }, { ...ctx, clickUrls: ['https://t.example/c/0'] }, { links: ['https://example.com/a?x=1&y=2'], openPixelUrl: 'https://t.example/o.gif' });
    expect(out.html).toContain('href="https://t.example/c/0"');
    expect(out.html).toContain('href="https://example.com/ana@example.com"');
    expect(out.html).toContain('src="https://t.example/o.gif"');
    expect(out.text).toContain('A (https://example.com/a?x=1&y=2)');
    expect(out.text).toContain('Unsubscribe: https://x.example/u/1');
  });
});

describe('message building', () => {
  it('encodes quoted-printable lines under 77 characters without splitting escapes', () => {
    const qp = quotedPrintable(`${'é'.repeat(60)}\n= trailing `);
    for (const line of qp.split('\r\n')) expect(line.length).toBeLessThanOrEqual(76);
    expect(qp).toContain('=3D');
    expect(qp).toMatch(/=20$/);
    const decoded = Buffer.from(qp.replace(/=\r\n/g, '').replace(/=([0-9A-F]{2})/g, (_m, h: string) => String.fromCharCode(parseInt(h, 16))), 'latin1').toString('utf8');
    expect(decoded).toBe(`${'é'.repeat(60)}\r\n= trailing `);
  });

  it('encodes non-English subjects as encoded words', () => {
    expect(encodeWords('Plain')).toBe('Plain');
    expect(encodeWords('Grüße')).toBe(`=?UTF-8?B?${Buffer.from('Grüße').toString('base64')}?=`);
  });

  it('builds a two-part message with the extra headers', () => {
    const raw = buildMessage({
      from: { name: 'News', address: 'news@news.example.org' },
      to: 'ana@example.com',
      subject: 'Hello',
      html: '<p>Hi</p>',
      text: 'Hi',
      messageId: 'abc@news.example.org',
      headers: [['List-Unsubscribe-Post', 'List-Unsubscribe=One-Click']],
    });
    expect(raw).toContain('\r\nList-Unsubscribe-Post: List-Unsubscribe=One-Click\r\n');
    expect(raw).toContain('Content-Type: multipart/alternative;');
    expect(raw).toContain('Content-Type: text/plain; charset=utf-8');
    expect(raw).toContain('Content-Type: text/html; charset=utf-8');
    expect(raw).not.toMatch(/[^\r]\n/);
  });

  it('dot-stuffs and xtext-encodes for SMTP', () => {
    expect(dotStuff('a\n.b\r\n..c')).toBe('a\r\n..b\r\n...c\r\n');
    expect(xtext('a+b=c d')).toBe('a+2Bb+3Dc+20d');
  });
});

const DSN = (action: string, status: string, diagnostic: string): string =>
  [
    'Content-Type: multipart/report; report-type=delivery-status;',
    '\tboundary="XYZ"',
    '',
    '--XYZ',
    'Content-Type: text/plain',
    '',
    'Sorry.',
    '--XYZ',
    'Content-Type: message/delivery-status',
    '',
    'Reporting-MTA: dns; mx.example.net',
    'Original-Envelope-Id: abc123',
    '',
    'Final-Recipient: rfc822; Ana@Example.com',
    `Action: ${action}`,
    `Status: ${status}`,
    `Diagnostic-Code: smtp; ${diagnostic}`,
    '',
    '--XYZ--',
  ].join('\r\n');

describe('delivery reports', () => {
  it('reads Postfix-style DSNs and tells hard from soft', () => {
    const hard = parseInbound(DSN('failed', '5.1.1', '550 5.1.1 User unknown'));
    expect(hard).toMatchObject({ kind: 'dsn', envid: 'abc123', recipients: [{ recipient: 'ana@example.com', action: 'failed', status: '5.1.1', bounceType: 'hard' }] });
    expect(parseInbound(DSN('failed', '5.2.2', '552 Mailbox full'))).toMatchObject({ recipients: [{ bounceType: 'soft' }] });
    expect(parseInbound(DSN('delayed', '4.4.1', 'connect timeout'))).toMatchObject({ recipients: [{ action: 'delayed', bounceType: null }] });
    expect(parseInbound(DSN('relayed', '2.0.0', '250 ok'))).toMatchObject({ recipients: [{ action: 'relayed' }] });
    expect(parseInbound('Subject: Out of office\r\n\r\nI am away.')).toEqual({ kind: 'other' });
  });

  it('classifies bounces by status and wording', () => {
    expect(classifyBounce('5.1.1', '')).toBe('hard');
    expect(classifyBounce('5.1.10', 'null MX')).toBe('hard');
    expect(classifyBounce('5.2.1', 'disabled')).toBe('hard');
    expect(classifyBounce('5.7.1', 'blocked by policy')).toBe('soft');
    expect(classifyBounce('5.7.1', '550 5.7.1 Recipient address rejected: user unknown')).toBe('hard');
    expect(classifyBounce('4.2.2', 'over quota')).toBe('soft');
  });

  it('reads abuse reports (ARF) with the quoted original', () => {
    const report = parseInbound(
      [
        'Content-Type: multipart/report; report-type=feedback-report; boundary="b"',
        '',
        '--b',
        'Content-Type: text/plain',
        '',
        'Report',
        '--b',
        'Content-Type: message/feedback-report',
        '',
        'Feedback-Type: abuse',
        'Original-Mail-From: <bounces+abc@news.example.org>',
        'Original-Rcpt-To: <ana@example.com>',
        '',
        '--b',
        'Content-Type: text/rfc822-headers',
        '',
        'X-Rexo-Message: abc',
        'Subject: Hi',
        '',
        '--b--',
      ].join('\n'),
    );
    expect(report.kind).toBe('complaint');
    if (report.kind !== 'complaint') return;
    expect(report.feedbackType).toBe('abuse');
    expect(report.originalMailFrom).toBe('bounces+abc@news.example.org');
    expect(report.originalRcptTo).toBe('ana@example.com');
    expect(report.originalHeaders?.get('x-rexo-message')).toEqual(['abc']);
  });
});

describe('pacing and warm-up', () => {
  it('follows the cautious schedule up to the target', () => {
    expect(warmupCap(1, 10000)).toBe(50);
    expect(warmupCap(4, 10000)).toBe(100);
    expect(warmupCap(30, 10000)).toBe(5000);
    expect(warmupCap(31, 10000)).toBe(7500);
    expect(warmupCap(40, 10000)).toBe(10000);
    expect(warmupCap(12, 300)).toBe(300);
    expect(warmupDaysToTarget(5000)).toBe(27);
  });

  it('advances after a healthy, busy day, holds after a quiet one and steps back after a bad one', () => {
    expect(nextWarmupDay(5, { sent: 80, delivered: 79, deferred: 0, bounced: 1, complained: 0 }, 100).day).toBe(6);
    expect(nextWarmupDay(5, { sent: 10, delivered: 10, deferred: 0, bounced: 0, complained: 0 }, 100).day).toBe(5);
    const bad = nextWarmupDay(5, { sent: 100, delivered: 90, deferred: 0, bounced: 5, complained: 0 }, 100);
    expect(bad.day).toBe(2);
    expect(bad.note).toMatch(/5% of yesterday's messages bounced/);
    expect(nextWarmupDay(2, { sent: 1000, delivered: 1000, deferred: 0, bounced: 0, complained: 4 }, 1000).day).toBe(1);
  });

  it('slows down a provider that deferred too much', () => {
    const slow = providerSlowdown('outlook', { sent: 100, delivered: 80, deferred: 20, bounced: 0, complained: 0 }, '2026-12-11');
    expect(slow).toMatchObject({ factor: 0.5, until: '2026-12-13' });
    expect(slow?.reason).toMatch(/Outlook and Hotmail delayed 20%/);
    expect(providerSlowdown('gmail', { sent: 100, delivered: 99, deferred: 1, bounced: 0, complained: 0 }, '2026-12-11')).toBeNull();
    expect(providerSlowdown('gmail', { sent: 5, delivered: 0, deferred: 5, bounced: 0, complained: 0 }, '2026-12-11')).toBeNull();
  });

  it('pauses on bounces or complaints above the safe levels only with enough mail sent', () => {
    expect(pauseReason({ sent: 40, bounced: 10, complained: 0 })).toBeNull();
    expect(pauseReason({ sent: 100, bounced: 5, complained: 0 })).toBeNull();
    expect(pauseReason({ sent: 100, bounced: 6, complained: 0 })).toMatch(/6 of 100 messages bounced/);
    expect(pauseReason({ sent: 1000, bounced: 0, complained: 4 })).toMatch(/4 people reported/);
    expect(pauseReason({ sent: 50, bounced: 0, complained: 10 })).toMatch(/10 people/);
  });
});

describe('verification providers', () => {
  const fake =
    (answer: (url: string, init?: RequestInit) => unknown, status = 200) =>
    async (url: string, init?: RequestInit): Promise<Response> =>
      new Response(JSON.stringify(answer(url, init)), { status, headers: { 'Content-Type': 'application/json' } });

  it('maps ZeroBounce verdicts and errors', async () => {
    const zb = new ZeroBounceProvider('https://zb.example', fake((url) => (url.includes('getcredits') ? { Credits: '42' } : { address: 'a@example.com', status: 'catch-all', sub_status: '' })));
    expect(await zb.credits('k')).toBe(42);
    expect(await zb.checkOne('k', 'a@example.com')).toEqual({ result: 'risky', detail: 'catch-all' });
    const badKey = new ZeroBounceProvider('https://zb.example', fake(() => ({ Credits: '-1' })));
    await expect(badKey.credits('k')).rejects.toMatchObject({ code: 'invalid_key' });
    const noCredits = new ZeroBounceProvider('https://zb.example', fake(() => ({ error: 'Invalid API key or your account ran out of credits' })));
    await expect(noCredits.checkOne('k', 'a@example.com')).rejects.toBeInstanceOf(VerificationError);
    const down = new ZeroBounceProvider('https://zb.example', fake(() => ({}), 503));
    await expect(down.credits('k')).rejects.toMatchObject({ code: 'unavailable', transient: true });
    const batch = new ZeroBounceProvider(
      'https://zb.example',
      fake((_url, init) => {
        const body = JSON.parse(init?.body as string) as { timeout: unknown; email_batch: Array<{ email_address: string }> };
        expect(body.timeout).toBe('60');
        return { email_batch: body.email_batch.map((e) => ({ address: e.email_address.toUpperCase(), status: 'spamtrap', sub_status: '' })), errors: [] };
      }),
    );
    expect((await batch.checkMany('k', ['x@example.com'])).get('x@example.com')).toEqual({ result: 'bad', detail: 'spamtrap' });
  });

  it('maps NeverBounce verdicts and errors', async () => {
    const nb = new NeverBounceProvider(
      'https://nb.example',
      fake((url) => (url.includes('account/info') ? { status: 'success', credits_info: { paid_credits_remaining: 10, free_credits_remaining: 5 } } : { status: 'success', result: 'disposable' })),
    );
    expect(await nb.credits('k')).toBe(15);
    expect(await nb.checkOne('k', 'a@example.com')).toEqual({ result: 'bad', detail: 'disposable' });
    expect((await nb.checkMany('k', ['a@example.com', 'b@example.com'])).size).toBe(2);
    const auth = new NeverBounceProvider('https://nb.example', fake(() => ({ status: 'auth_failure', message: 'Invalid API key' })));
    await expect(auth.checkOne('k', 'a@example.com')).rejects.toMatchObject({ code: 'invalid_key' });
  });
});
