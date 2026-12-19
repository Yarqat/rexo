import { describe, expect, it } from 'vitest';
import { normaliseMessageId, summariseRecipients } from '../../src/delivery/delivery.service';
import { explain, isLocalRelay } from '../../src/delivery/reasons';

describe('delivery reasons in plain words', () => {
  it('explains common results', () => {
    expect(explain('sent', '2.0.0', '250 OK', 'mx.example.net[203.0.113.25]:25')).toMatch(/Accepted by the recipient/);
    expect(explain('sent', '2.0.0', '250 Saved', 'dovecot-core[172.20.0.3]:24')).toMatch(/mailbox on this server/);
    expect(explain('bounced', '5.1.1', 'host mx said: 550 5.1.1 <b@example.net>: Recipient address rejected: User unknown', null)).toMatch(/does not exist/);
    expect(explain('deferred', '4.4.1', 'connect to mx.example.net[203.0.113.25]:25: Connection timed out', 'none')).toMatch(/could not be reached/);
    expect(explain('deferred', '4.7.1', 'host mx said: 450 4.7.1 Greylisted, please try again later', null)).toMatch(/try again later/);
    expect(explain('bounced', '5.2.2', 'host mx said: 552 5.2.2 Mailbox full', null)).toMatch(/mailbox is full/);
    expect(explain('bounced', '5.7.1', 'host mx said: 554 5.7.1 Service unavailable; Client host [203.0.113.25] blocked using zen.spamhaus.org', null)).toMatch(/blocklist/);
    expect(explain('bounced', '5.7.26', 'host mx said: 550 5.7.26 Unauthenticated email from example.org is not accepted due to domain’s DMARC policy', null)).toMatch(/SPF, DKIM, DMARC/);
    expect(explain('bounced', '5.4.4', 'Host or domain name not found. Name service error for name=example.invalid type=MX', 'none')).toMatch(/domain does not exist/);
    expect(explain('expired', null, 'returned to sender', null)).toMatch(/gave up/);
  });

  it('falls back on the DSN code, then on a general sentence', () => {
    expect(explain('bounced', '5.2.1', 'odd words', null)).toMatch(/switched off/);
    expect(explain('deferred', '4.3.0', 'zzz', null)).toMatch(/Delivery is delayed/);
    expect(explain('bounced', null, '', null)).toMatch(/refused the message/);
    // "generate" contains "rate"; it must not read as rate limiting.
    expect(explain('bounced', '5.0.0', 'could not generate a reply', null)).not.toMatch(/limiting/);
  });

  it('knows local delivery', () => {
    expect(isLocalRelay('dovecot-core[172.20.0.3]:24')).toBe(true);
    expect(isLocalRelay('none')).toBe(false);
    expect(isLocalRelay(null)).toBe(false);
  });
});

describe('delivery helpers', () => {
  it('normalises Message-IDs', () => {
    expect(normaliseMessageId('<abc@example.org>')).toBe('abc@example.org');
    expect(normaliseMessageId(' abc@example.org ')).toBe('abc@example.org');
    expect(normaliseMessageId('')).toBeNull();
    expect(normaliseMessageId('has space@example.org')).toBeNull();
    expect(normaliseMessageId(null)).toBeNull();
  });

  it('summarises recipients by their latest result', () => {
    const row = (recipient: string, status: string, minute: number, relay: string | null = 'none') => ({
      id: `${recipient}-${minute}`,
      recipient,
      origRecipient: null,
      status,
      dsn: null,
      detail: '',
      relay,
      at: new Date(Date.UTC(2026, 11, 11, 9, minute)),
      createdAt: new Date(Date.UTC(2026, 11, 11, 9, minute)),
    });
    const out = summariseRecipients([row('b@example.net', 'sent', 5, 'mx[203.0.113.1]:25'), row('b@example.net', 'deferred', 1), row('a@example.net', 'expired', 9)]);
    expect(out.map((r) => [r.address, r.state, r.events.length])).toEqual([
      ['a@example.net', 'bounced', 1],
      ['b@example.net', 'delivered', 2],
    ]);
    expect(out[1]?.events.map((e) => e.status)).toEqual(['deferred', 'sent']);
  });
});
