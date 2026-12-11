import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { APP_PASSWORD_RE, newAppPassword, passwordFingerprint } from '../../src/identity/app-passwords/app-passwords.service';
import { escapeFilterValue } from '../../src/identity/sso/ldap.service';
import { isLoopbackHost } from '../../src/identity/sso/sso-providers.service';
import { checkTarget, isPublicAddress, mappedIpv4, urlProblem, type WebhookNetworkPolicy } from '../../src/identity/webhooks/address-policy';
import { EVENT_PATTERN_RE, matchesEventType } from '../../src/identity/webhooks/event-types';
import { signature } from '../../src/identity/webhooks/webhook-sender';
import { retryDelaySeconds } from '../../src/identity/webhooks/webhooks.dispatcher';

describe('webhook address checks', () => {
  it.each([
    '127.0.0.1', '127.1.2.3', '10.0.0.1', '172.16.0.1', '172.31.255.255', '192.168.0.1', '169.254.169.254',
    '100.64.0.1', '100.100.100.200', '0.0.0.0', '255.255.255.255', '224.0.0.1', '192.0.2.1', '198.51.100.7',
    '203.0.113.25', '198.18.0.1', '::', '::1', 'fe80::1', 'fc00::1', 'fd00:ec2::254', 'ff02::1', '2001:db8::1',
    '::ffff:127.0.0.1', '::ffff:7f00:1', '::ffff:10.0.0.1', '::ffff:a9fe:a9fe', '0:0:0:0:0:ffff:127.0.0.1',
    '64:ff9b::7f00:1', '2002:7f00:1::', '2001:0:4136:e378::1', '::127.0.0.1', '[::1]', 'fe80::1%eth0',
    'not-an-ip', '', '1.2.3', '01.2.3.4',
  ])('refuses %s', (address) => {
    expect(isPublicAddress(address)).toBe(false);
  });

  it.each(['93.184.216.34', '8.8.8.8', '1.1.1.1', '172.32.0.1', '2606:4700:4700::1111', '::ffff:8.8.8.8', '2a00:1450::1'])(
    'accepts %s',
    (address) => {
      expect(isPublicAddress(address)).toBe(true);
    },
  );

  it('reads IPv4-mapped forms', () => {
    expect(mappedIpv4('::ffff:7f00:1')).toBe('127.0.0.1');
    expect(mappedIpv4('::FFFF:192.168.1.1')).toBe('192.168.1.1');
    expect(mappedIpv4('2001:db8::1')).toBeNull();
  });

  it('explains bad addresses', () => {
    expect(urlProblem('http://example.com/')).toMatch(/https/);
    expect(urlProblem('https://u:p@example.com/')).toMatch(/user name/);
    expect(urlProblem('nope')).toMatch(/https/);
    expect(urlProblem('https://example.com/hook')).toBeNull();
  });

  it('refuses a name with any private answer and pins the first address', async () => {
    const policy = (answers: string[]): WebhookNetworkPolicy => ({ allowPrivateAddresses: false, resolve: async () => answers });
    await expect(checkTarget('https://a.example.com/', policy(['93.184.216.34', '127.0.0.1']))).rejects.toThrow(/private or local/);
    await expect(checkTarget('https://a.example.com/', policy([]))).rejects.toThrow(/could not be found/);
    const ok = await checkTarget('https://a.example.com:8443/x?y=1', policy(['93.184.216.34']));
    expect(ok).toMatchObject({ hostname: 'a.example.com', address: '93.184.216.34', family: 4 });
    const v6 = await checkTarget('https://[2606:4700:4700::1111]/', policy([]));
    expect(v6).toMatchObject({ address: '2606:4700:4700::1111', family: 6 });
  });
});

describe('webhook signing and retries', () => {
  it('signs timestamp and body with HMAC-SHA256', () => {
    const body = '{"a":1}';
    expect(signature('whsec_x', 1700000000, body)).toBe(
      `sha256=${createHmac('sha256', 'whsec_x').update(`1700000000.${body}`).digest('hex')}`,
    );
  });

  it('backs off and then repeats the longest wait', () => {
    expect([1, 2, 3, 4, 5, 6, 7, 8, 20].map(retryDelaySeconds)).toEqual([60, 300, 900, 3600, 10800, 21600, 43200, 43200, 43200]);
  });

  it('matches event patterns', () => {
    expect(matchesEventType(['*'], 'domain.verified')).toBe(true);
    expect(matchesEventType(['domain.*'], 'domain.verified')).toBe(true);
    expect(matchesEventType(['domain.*'], 'domainx.verified')).toBe(false);
    expect(matchesEventType(['mailbox.created'], 'mailbox.deleted')).toBe(false);
    for (const ok of ['*', 'domain.*', 'campaign.sent', 'message.delivery.*']) expect(EVENT_PATTERN_RE.test(ok), ok).toBe(true);
    for (const bad of ['', 'domain', '*.x', 'Domain.created', 'a..b', 'domain.**']) expect(EVENT_PATTERN_RE.test(bad), bad).toBe(false);
  });
});

describe('app passwords', () => {
  it('look like abcd-efgh-ijkl-mnop with no look-alike characters', () => {
    const seen = new Set<string>();
    for (let i = 0; i < 200; i += 1) {
      const p = newAppPassword();
      expect(p).toMatch(APP_PASSWORD_RE);
      expect(p).not.toMatch(/[01ilo]/);
      seen.add(p);
    }
    expect(seen.size).toBe(200);
  });

  it('fingerprint the stored hash the way the view does (sha256 hex)', () => {
    expect(passwordFingerprint('$2b$12$abc')).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe('single sign-on helpers', () => {
  it('escapes LDAP filter values (RFC 4515)', () => {
    expect(escapeFilterValue('*)(uid=*')).toBe('\\2a\\29\\28uid=\\2a');
    expect(escapeFilterValue('a\\b\u0000')).toBe('a\\5cb\\00');
    expect(escapeFilterValue('plain.user@example.com')).toBe('plain.user@example.com');
  });

  it('accepts http only for a provider on this machine', () => {
    expect(isLoopbackHost('127.0.0.1')).toBe(true);
    expect(isLoopbackHost('localhost')).toBe(true);
    expect(isLoopbackHost('[::1]')).toBe(true);
    expect(isLoopbackHost('idp.example.com')).toBe(false);
    expect(isLoopbackHost('127.0.0.1.example.com')).toBe(false);
  });
});
