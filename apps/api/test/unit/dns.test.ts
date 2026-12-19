import { describe, expect, it } from 'vitest';
import { loadConfig } from '../../src/config/config';
import { pickSigningKey, selectorFor } from '../../src/domains/dkim.service';
import { DnsHealthService, parseTags, reverseName, spfAuthorises } from '../../src/domains/dns-health.service';
import { DnsLookupError, type DnsResolver, type MxAnswer } from '../../src/domains/dns-resolver';

const config = loadConfig({
  REXO_HOSTNAME: 'mail.example.org',
  DATABASE_URL: 'postgresql://u:p@localhost:5432/rexo',
  REDIS_URL: 'redis://localhost:6379',
  REXO_SECRET_KEY: 'ab'.repeat(32),
  REXO_BOOTSTRAP_TOKEN: 'a-long-bootstrap-token-value',
  REXO_QUEUE_AGENT_TOKEN: 'queue-token',
});

class Fake {
  txtRecords: Record<string, string[]> = {};
  mxRecords: Record<string, MxAnswer[]> = {};
  aRecords: Record<string, string[]> = {};
  aaaaRecords: Record<string, string[]> = {};
  ptrRecords: Record<string, string[]> = {};
  failing = new Set<string>();
  private check(name: string): void {
    if (this.failing.has(name)) throw new DnsLookupError(name, 'ETIMEOUT');
  }
  async txt(name: string): Promise<string[]> {
    this.check(name);
    return this.txtRecords[name] ?? [];
  }
  async mx(name: string): Promise<MxAnswer[]> {
    this.check(name);
    return this.mxRecords[name] ?? [];
  }
  async a(name: string): Promise<string[]> {
    this.check(name);
    return this.aRecords[name] ?? [];
  }
  async aaaa(name: string): Promise<string[]> {
    this.check(name);
    return this.aaaaRecords[name] ?? [];
  }
  async ptr(ip: string): Promise<string[]> {
    this.check(ip);
    return this.ptrRecords[ip] ?? [];
  }
}

function service(fake: Fake, overrides: Partial<typeof config> = {}): DnsHealthService {
  return new DnsHealthService(fake as unknown as DnsResolver, { ...config, ...overrides });
}

const input = { domain: 'example.org', dkimSelector: 'rexo202612', dkimPublicKey: 'MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEA' };

describe('DNS record helpers', () => {
  it('parses tag lists', () => {
    const tags = parseTags(' v=DKIM1 ; k = rsa;p=abc=def ; ; junk');
    expect(tags.get('v')).toBe('DKIM1');
    expect(tags.get('k')).toBe('rsa');
    expect(tags.get('p')).toBe('abc=def');
  });

  it('builds reverse-lookup names', () => {
    expect(reverseName('203.0.113.25')).toBe('25.113.0.203.in-addr.arpa');
    expect(reverseName('2001:db8::1')).toBe('1.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.8.b.d.0.1.0.0.2.ip6.arpa');
  });

  it.each([
    ['v=spf1 mx ~all', true],
    ['v=spf1 +mx -all', true],
    ['v=spf1 include:_spf.example.net mx -all', true],
    ['v=spf1 a:mail.example.org -all', true],
    ['v=spf1 ip4:203.0.113.25 -all', true],
    ['V=SPF1 MX -ALL', true],
    ['v=spf1 -mx ~all', false],
    ['v=spf1 include:_spf.example.net -all', false],
    ['v=spf1 ip4:203.0.113.26 -all', false],
    ['v=spf1 a:other.example.org -all', false],
    ['v=spf1 -all', false],
  ])('SPF %j authorises this server: %s', (record, expected) => {
    expect(spfAuthorises(record, 'mail.example.org', ['203.0.113.25'])).toBe(expected);
  });
});

describe('DNS health', () => {
  it('uses the hostname’s address for the PTR check when no public IP is configured', async () => {
    const fake = new Fake();
    fake.aRecords['mail.example.org'] = ['203.0.113.25'];
    fake.ptrRecords['203.0.113.25'] = ['mail.example.org'];
    const records = await service(fake).check(input);
    expect(records.find((r) => r.type === 'PTR')).toMatchObject({ status: 'ok', name: '25.113.0.203.in-addr.arpa', found: ['mail.example.org'] });
  });

  it('explains a hostname that has no address at all', async () => {
    const records = await service(new Fake()).check(input);
    const ptr = records.find((r) => r.type === 'PTR');
    expect(ptr).toMatchObject({ status: 'missing', lookupFailed: false });
    expect(ptr?.help).toMatch(/has no address record/);
  });

  it('marks only the failed lookups', async () => {
    const fake = new Fake();
    fake.failing.add('example.org');
    fake.failing.add('mail.example.org');
    const records = await service(fake).check(input);
    const failed = records.filter((r) => r.lookupFailed).map((r) => r.type);
    expect(failed).toEqual(['MX', 'SPF', 'PTR']);
    for (const r of records.filter((x) => x.lookupFailed)) expect(r.status).toBe('missing');
    expect(records.find((r) => r.type === 'DKIM')).toMatchObject({ status: 'missing', lookupFailed: false });
  });

  it('accepts an SPF record that authorises the server by address', async () => {
    const fake = new Fake();
    fake.txtRecords['example.org'] = ['v=spf1 ip4:203.0.113.25 -all'];
    const records = await service(fake, { publicIp: '203.0.113.25' }).check(input);
    expect(records.find((r) => r.type === 'SPF')?.status).toBe('ok');
  });

  it('warns about extra MX hosts but still reports ok', async () => {
    const fake = new Fake();
    fake.mxRecords['example.org'] = [
      { exchange: 'mail.example.org', priority: 10 },
      { exchange: 'backup.example.net', priority: 20 },
    ];
    const mx = (await service(fake).check(input)).find((r) => r.type === 'MX');
    expect(mx).toMatchObject({ status: 'ok', found: ['10 mail.example.org', '20 backup.example.net'] });
    expect(mx?.help).toContain('backup.example.net');
  });

  it('describes each DMARC policy', async () => {
    const fake = new Fake();
    fake.txtRecords['_dmarc.example.org'] = ['v=DMARC1; p=none'];
    expect((await service(fake).check(input)).find((r) => r.type === 'DMARC')).toMatchObject({ status: 'ok' });
    fake.txtRecords['_dmarc.example.org'] = ['v=DMARC1; p=reject'];
    expect((await service(fake).check(input)).find((r) => r.type === 'DMARC')?.help).toMatch(/reject/);
    fake.txtRecords['_dmarc.example.org'] = ['v=DMARC1; p=none', 'v=DMARC1; p=reject'];
    expect((await service(fake).check(input)).find((r) => r.type === 'DMARC')?.status).toBe('mismatch');
    fake.txtRecords['_dmarc.example.org'] = ['v=DMARC1; p=maybe'];
    expect((await service(fake).check(input)).find((r) => r.type === 'DMARC')?.status).toBe('mismatch');
  });

  it('says so when a domain has no DKIM key', async () => {
    const records = await service(new Fake()).check({ domain: 'example.org', dkimSelector: null, dkimPublicKey: null });
    expect(records.find((r) => r.type === 'DKIM')).toMatchObject({ status: 'missing', expected: '' });
  });
});

describe('DKIM selectors and signing key choice', () => {
  it('names selectors rexoYYYYMM in UTC', () => {
    expect(selectorFor(new Date('2026-12-11T10:00:00Z'))).toBe('rexo202612');
    expect(selectorFor(new Date('2027-01-01T00:00:00Z'))).toBe('rexo202701');
    expect(selectorFor(new Date('2026-12-31T23:59:59Z'))).toBe('rexo202612');
  });

  it('adds a letter when the month’s selector is taken', () => {
    const date = new Date('2026-12-11T10:00:00Z');
    expect(selectorFor(date, ['rexo202612'])).toBe('rexo202612b');
    expect(selectorFor(date, ['rexo202612', 'rexo202612b'])).toBe('rexo202612c');
    expect(selectorFor(date, ['rexo202611'])).toBe('rexo202612');
  });

  const key = (name: string, current: boolean, published: boolean, createdDaysAgo: number) => ({
    name,
    current,
    publishedAt: published ? new Date() : null,
    retireAt: current ? null : new Date(Date.now() + 86400000),
    createdAt: new Date(Date.now() - createdDaysAgo * 86400000),
  });

  it('signs with the only key', () => {
    expect(pickSigningKey([key('k1', true, false, 1)])?.name).toBe('k1');
    expect(pickSigningKey([])).toBeNull();
  });

  it('keeps the old key signing until the new one is seen in DNS', () => {
    expect(pickSigningKey([key('old', false, true, 30), key('new', true, false, 0)])?.name).toBe('old');
    expect(pickSigningKey([key('old', false, true, 30), key('new', true, true, 0)])?.name).toBe('new');
  });

  it('prefers the newest old key that was confirmed in DNS', () => {
    const keys = [key('k1', false, true, 60), key('k2', false, false, 30), key('k3', true, false, 0)];
    expect(pickSigningKey(keys)?.name).toBe('k1');
    const none = [key('k1', false, false, 60), key('k2', false, false, 30), key('k3', true, false, 0)];
    expect(pickSigningKey(none)?.name).toBe('k1');
  });
});
