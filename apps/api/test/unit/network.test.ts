import { describe, expect, it } from 'vitest';
import { loadConfig } from '../../src/config/config';
import { DnsHealthService } from '../../src/domains/dns-health.service';
import { DnsLookupError, type DnsResolver, type MxAnswer } from '../../src/domains/dns-resolver';
import {
  canonicalIp,
  changesWaiting,
  classifyDnsbl,
  dnsblQuery,
  type IpChoice,
  isPublicIp,
  isSingleAddress,
  parseIpsFile,
  parseNetworkStatus,
  pickFromPool,
  resolveSendingIp,
  spamhausMeaning,
  spfCovers,
  spfWithAddresses,
  validHeloName,
} from '../../src/network/lib';

const ip = (id: string, address: string, purpose = 'general', enabled = true, family = 4): IpChoice => ({ id, address, purpose, enabled, family });

describe('multi-ip: addresses', () => {
  it.each([
    ['203.0.113.25', '203.0.113.25', 4],
    [' 198.51.100.7 ', '198.51.100.7', 4],
    ['2001:DB8:0:0:0:0:0:1', '2001:db8::1', 6],
    ['2001:db8::0001', '2001:db8::1', 6],
  ])('canonical form of %j', (text, address, family) => {
    expect(canonicalIp(text)).toEqual({ address, family });
  });

  it.each(['', '1.2.3', '256.1.1.1', '01.2.3.4', 'example.org', 'fe80::1%eth0', '1.2.3.4/32'])('refuses %j', (text) => {
    expect(canonicalIp(text)).toBeNull();
  });

  it.each([
    ['203.0.113.25', true],
    ['198.51.100.7', true],
    ['10.0.0.5', false],
    ['172.20.1.1', false],
    ['192.168.1.1', false],
    ['100.64.0.1', false],
    ['127.0.0.1', false],
    ['169.254.1.1', false],
    ['224.0.0.1', false],
    ['2001:db8::25', true],
    ['fe80::1', false],
    ['fd00::1', false],
    ['::1', false],
  ])('%s is public: %s', (address, expected) => {
    expect(isPublicIp(address)).toBe(expected);
  });

  it.each([
    ['mail2.example.org', true],
    ['a.b', true],
    ['xn--bcher-kva.example', true],
    ['localhost', false],
    ['Mail.example.org', false],
    ['mail.example.org.', false],
    ['-mail.example.org', false],
    ['mail_2.example.org', false],
    ['mail.example.123', false],
    ['a..b', false],
    [`${'a'.repeat(64)}.org`, false],
    ["mail.example.org' OR 1=1", false],
  ])('HELO name %j is valid: %s', (name, expected) => {
    expect(validHeloName(name)).toBe(expected);
  });
});

describe('multi-ip: precedence', () => {
  const def = ip('d', '203.0.113.25', 'both');
  const two = ip('2', '198.51.100.7');
  const three = ip('3', '198.51.100.8');
  const news = ip('n', '198.51.100.9', 'campaigns');

  it('campaign pool, then domain, then organisation, then the server default', () => {
    expect(resolveSendingIp({ poolIp: news, domainIp: two, organizationIp: three, defaultIp: def })).toEqual({ ip: news, from: 'pool' });
    expect(resolveSendingIp({ domainIp: two, organizationIp: three, defaultIp: def })).toEqual({ ip: two, from: 'domain' });
    expect(resolveSendingIp({ organizationIp: three, defaultIp: def })).toEqual({ ip: three, from: 'organization' });
    expect(resolveSendingIp({ defaultIp: def })).toEqual({ ip: def, from: 'default' });
  });

  it('skips a level whose address is off, IPv6 or of the wrong purpose', () => {
    expect(resolveSendingIp({ domainIp: ip('x', '198.51.100.7', 'general', false), organizationIp: three, defaultIp: def }).from).toBe('organization');
    expect(resolveSendingIp({ domainIp: ip('6', '2001:db8::7', 'general', true, 6), defaultIp: def }).from).toBe('default');
    expect(resolveSendingIp({ domainIp: news, defaultIp: def }).from).toBe('default');
    expect(resolveSendingIp({ poolIp: two, domainIp: three, defaultIp: def }).from).toBe('domain');
  });

  it('takes turns in a rotating pool, and keeps to the first usable address otherwise', () => {
    const pool = [ip('a', '198.51.100.1', 'campaigns'), ip('b', '198.51.100.2', 'both'), ip('off', '198.51.100.3', 'campaigns', false), ip('c', '198.51.100.4', 'campaigns')];
    expect([1, 2, 3, 4, 5, 6].map((n) => pickFromPool(pool, n, true)?.id)).toEqual(['b', 'c', 'a', 'b', 'c', 'a']);
    expect([1, 2, 3].map((n) => pickFromPool(pool, n, false)?.id)).toEqual(['a', 'a', 'a']);
    expect(pickFromPool([ip('g', '198.51.100.5', 'general')], 1, true)).toBeNull();
    expect(pickFromPool([], 1, true)).toBeNull();
  });
});

describe('multi-ip: SPF', () => {
  it.each([
    ['v=spf1 mx ip4:198.51.100.7 ~all', true],
    ['v=spf1 ip4:198.51.100.0/24 -all', true],
    ['v=spf1 +ip4:198.51.100.7 -all', true],
    ['v=spf1 ip4:198.51.101.0/24 -all', false],
    ['v=spf1 -ip4:198.51.100.7 ~all', false],
    ['v=spf1 mx ~all', false],
    ['v=spf1 ip4:198.51.100.70 -all', false],
  ])('%j covers 198.51.100.7: %s', (record, expected) => {
    expect(spfCovers(record, '198.51.100.7')).toBe(expected);
  });

  it('accepts mx or a only for the primary address', () => {
    expect(spfCovers('v=spf1 mx ~all', '203.0.113.25', true)).toBe(true);
    expect(spfCovers('v=spf1 a -all', '203.0.113.25', true)).toBe(true);
    expect(spfCovers('v=spf1 ip6:2001:db8::/32 -all', '2001:db8::7')).toBe(true);
  });

  it('adds missing addresses before "all" and keeps the rest', () => {
    expect(spfWithAddresses(null, ['198.51.100.7'])).toBe('v=spf1 mx ip4:198.51.100.7 ~all');
    expect(spfWithAddresses('v=spf1 mx include:_spf.example.net -all', ['198.51.100.7', '198.51.100.8'])).toBe(
      'v=spf1 mx include:_spf.example.net ip4:198.51.100.7 ip4:198.51.100.8 -all',
    );
    expect(spfWithAddresses('v=spf1 mx ip4:198.51.100.0/24 ~all', ['198.51.100.7'])).toBe('v=spf1 mx ip4:198.51.100.0/24 ~all');
    expect(spfWithAddresses('v=spf1 mx redirect=_spf.example.org', ['198.51.100.7'])).toBe('v=spf1 mx ip4:198.51.100.7 redirect=_spf.example.org');
    expect(spfWithAddresses('not spf', ['198.51.100.7'])).toBe('v=spf1 mx ip4:198.51.100.7 ~all');
    expect(spfWithAddresses('v=spf1 mx ~all', [])).toBe('v=spf1 mx ~all');
  });
});

describe('multi-ip: blocklists', () => {
  it('builds the lookup name', () => {
    expect(dnsblQuery('198.51.100.7', 'zen.spamhaus.org')).toBe('7.100.51.198.zen.spamhaus.org');
    expect(dnsblQuery('2001:db8::1', 'zen.spamhaus.org')).toBe('1.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.8.b.d.0.1.0.0.2.zen.spamhaus.org');
    expect(dnsblQuery('nope', 'zen.spamhaus.org')).toBeNull();
  });

  it('never reads a refusal as a listing', () => {
    expect(classifyDnsbl([])).toEqual({ verdict: 'clean', codes: [] });
    expect(classifyDnsbl(['127.0.0.2'])).toEqual({ verdict: 'listed', codes: ['127.0.0.2'] });
    // Spamhaus: public resolver, typo'd zone, too many queries.
    expect(classifyDnsbl(['127.255.255.254']).verdict).toBe('unknown');
    expect(classifyDnsbl(['127.255.255.252']).verdict).toBe('unknown');
    expect(classifyDnsbl(['127.255.255.255']).verdict).toBe('unknown');
    expect(classifyDnsbl(['10.0.0.1']).verdict).toBe('unknown');
    expect(spamhausMeaning('127.0.0.11')).toContain('PBL');
    expect(spamhausMeaning('127.0.0.4')).toContain('XBL');
  });
});

describe('multi-ip: host files', () => {
  it('reads ips.json and leaves out anything malformed', () => {
    const file = parseIpsFile(
      JSON.stringify({
        version: 1,
        detectedAt: '2026-12-19T10:00:00Z',
        primary: '203.0.113.25',
        addresses: [
          { address: '203.0.113.25', family: 4, interface: 'eth0', primary: true },
          { address: '198.51.100.7', family: 4, interface: 'eth0', primary: false },
          { address: '198.51.100.7', family: 4, interface: 'eth0' },
          { address: 'not-an-ip', family: 4, interface: 'eth0' },
          { address: '2001:DB8::25', family: 6, interface: 'bad name; rm' },
          'junk',
        ],
      }),
    );
    expect(file?.primary).toBe('203.0.113.25');
    expect(file?.addresses).toEqual([
      { address: '203.0.113.25', family: 4, interface: 'eth0', primary: true },
      { address: '198.51.100.7', family: 4, interface: 'eth0', primary: false },
      { address: '2001:db8::25', family: 6, interface: '', primary: false },
    ]);
    expect(parseIpsFile('{nope')).toBeNull();
  });

  it('reads network-status.json', () => {
    const status = parseNetworkStatus(
      JSON.stringify({
        kind: 'apply',
        state: 'succeeded',
        startedAt: '2026-12-19T10:00:00Z',
        finishedAt: '2026-12-19T10:00:30Z',
        message: 'Applied.',
        applied: ['ip|0|203.0.113.25||1|1|1', 'ip|1|198.51.100.7|mail2.example.org|1|1|0', 'evil'],
        transports: [{ slot: 1, address: '198.51.100.7', ok: true, message: 'sends as mail2.example.org' }, { slot: 99, address: 'x' }],
      }),
    );
    expect(status?.applied).toEqual(['ip|0|203.0.113.25||1|1|1', 'ip|1|198.51.100.7|mail2.example.org|1|1|0']);
    expect(status?.transports).toEqual([{ slot: 1, address: '198.51.100.7', ok: true, message: 'sends as mail2.example.org' }]);
    expect(parseNetworkStatus(JSON.stringify({ state: 'weird' }))).toBeNull();
  });

  it('knows when changes are waiting and when nothing needs the host', () => {
    expect(changesWaiting(['b', 'a'], ['a', 'b'])).toBe(false);
    expect(changesWaiting(['a'], ['a', 'b'])).toBe(true);
    expect(changesWaiting(['ip|1|198.51.100.7|x.example.org|1|1|0'], ['ip|1|198.51.100.7|y.example.org|1|1|0'])).toBe(true);
    expect(isSingleAddress([])).toBe(true);
    expect(isSingleAddress(['ip|0|203.0.113.25||1|1|1'])).toBe(true);
    expect(isSingleAddress(['ip|0|203.0.113.25||1|1|1', 'ip|1|198.51.100.7|mail2.example.org|1|1|0'])).toBe(false);
    expect(isSingleAddress(['ip|0|203.0.113.25||1|1|0'])).toBe(false);
  });
});

// --- the DNS records page for a domain that sends from another address ---------------

const config = loadConfig({
  REXO_HOSTNAME: 'mail.example.org',
  DATABASE_URL: 'postgresql://u:p@localhost:5432/rexo',
  REDIS_URL: 'redis://localhost:6379',
  REXO_SECRET_KEY: 'ab'.repeat(32),
  REXO_BOOTSTRAP_TOKEN: 'a-long-bootstrap-token-value',
  REXO_QUEUE_AGENT_TOKEN: 'queue-token',
  REXO_PUBLIC_IP: '203.0.113.25',
});

class FakeDns {
  txtRecords: Record<string, string[]> = {};
  ptrRecords: Record<string, string[]> = {};
  async txt(name: string): Promise<string[]> {
    return this.txtRecords[name] ?? [];
  }
  async mx(): Promise<MxAnswer[]> {
    return [{ exchange: 'mail.example.org', priority: 10 }];
  }
  async a(): Promise<string[]> {
    return [];
  }
  async aaaa(): Promise<string[]> {
    return [];
  }
  async ptr(address: string): Promise<string[]> {
    if (address === 'timeout') throw new DnsLookupError(address, 'ETIMEOUT');
    return this.ptrRecords[address] ?? [];
  }
}

describe('multi-ip: SPF and reverse DNS advice on the DNS records page', () => {
  const input = { domain: 'example.org', dkimSelector: null, dkimPublicKey: null };

  it('asks for the extra address in SPF and checks its own reverse DNS', async () => {
    const dns = new FakeDns();
    dns.txtRecords['example.org'] = ['v=spf1 mx ~all'];
    dns.ptrRecords['198.51.100.7'] = ['mail2.example.org'];
    const health = new DnsHealthService(dns as unknown as DnsResolver, config);
    const records = await health.check({ ...input, extraSendingIps: ['198.51.100.7'], ptrTarget: { ip: '198.51.100.7', host: 'mail2.example.org' } });
    const spf = records.find((r) => r.type === 'SPF');
    expect(spf?.status).toBe('mismatch');
    expect(spf?.expected).toBe('v=spf1 mx ip4:198.51.100.7 ~all');
    expect(spf?.help).toContain('ip4:198.51.100.7');
    const ptr = records.find((r) => r.type === 'PTR');
    expect(ptr).toMatchObject({ status: 'ok', name: '7.100.51.198.in-addr.arpa', expected: 'mail2.example.org' });

    dns.txtRecords['example.org'] = ['v=spf1 mx ip4:198.51.100.7 ~all'];
    const fixed = await health.check({ ...input, extraSendingIps: ['198.51.100.7'] });
    expect(fixed.find((r) => r.type === 'SPF')?.status).toBe('ok');
  });

  it('is unchanged on a single-address server', async () => {
    const dns = new FakeDns();
    dns.txtRecords['example.org'] = ['v=spf1 mx ~all'];
    dns.ptrRecords['203.0.113.25'] = ['mail.example.org'];
    const records = await new DnsHealthService(dns as unknown as DnsResolver, config).check(input);
    expect(records.find((r) => r.type === 'SPF')).toMatchObject({ status: 'ok', expected: 'v=spf1 mx ~all' });
    expect(records.find((r) => r.type === 'PTR')).toMatchObject({ status: 'ok', expected: 'mail.example.org' });
  });
});
