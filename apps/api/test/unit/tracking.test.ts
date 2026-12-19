import { describe, expect, it } from 'vitest';
import { clientClass, isProxy, networkPrefix } from '../../src/tracking/clients';
import { newPublicId, TOKEN_LENGTH, TrackingKeys } from '../../src/tracking/tokens';
import { cleanTrackedUrl } from '../../src/tracking/tracking.service';

const MASTER = Buffer.alloc(32, 7);
const OTHER = Buffer.alloc(32, 8);

describe('tracking tokens', () => {
  const keys = new TrackingKeys(MASTER);
  const id = newPublicId();

  it('round-trips the public id and link index, at a fixed length', () => {
    for (const index of [0, 1, 199]) {
      const token = keys.sign('click', id, index);
      expect(token).toHaveLength(TOKEN_LENGTH);
      expect(token).toMatch(/^[A-Za-z0-9_-]+$/);
      expect(keys.read('click', token)).toEqual({ publicId: id, index, valid: true });
    }
    expect(keys.sign('open', id)).toHaveLength(TOKEN_LENGTH);
  });

  it('refuses a token of the other kind, signed with another key, or changed anywhere', () => {
    const token = keys.sign('click', id, 3);
    expect(keys.read('open', token).valid).toBe(false);
    expect(keys.read('click', keys.sign('open', id)).valid).toBe(false);
    expect(new TrackingKeys(OTHER).read('click', token).valid).toBe(false);
    const raw = Buffer.from(token, 'base64url');
    for (let i = 0; i < raw.length; i++) {
      const changed = Buffer.from(raw);
      changed[i] = changed[i]! ^ 0x01;
      expect(keys.read('click', changed.toString('base64url')).valid, `byte ${i}`).toBe(false);
    }
  });

  it('reads malformed input as a dummy id without throwing', () => {
    for (const bad of ['', 'abc', 'A'.repeat(47), 'A'.repeat(49), '!'.repeat(48), `${'A'.repeat(47)}=`]) {
      const read = keys.read('click', bad);
      expect(read.valid).toBe(false);
      expect(read.publicId).toMatch(/^[A-Za-z0-9_-]{22}$/);
    }
  });

  it('refuses to sign an index outside the link limit', () => {
    expect(() => keys.sign('click', id, 200)).toThrow();
    expect(() => keys.sign('click', id, -1)).toThrow();
    expect(() => keys.sign('click', 'not-an-id', 0)).toThrow();
  });

  it('hashes networks per message, so the same reader looks different in two messages', () => {
    const a = keys.networkHash(id, '198.51.100.0/24');
    expect(a).toMatch(/^[a-f0-9]{32}$/);
    expect(keys.networkHash(id, '198.51.100.0/24')).toBe(a);
    expect(keys.networkHash(newPublicId(), '198.51.100.0/24')).not.toBe(a);
    expect(keys.networkHash(id, '198.51.101.0/24')).not.toBe(a);
  });
});

describe('tracking clients', () => {
  it('reduces addresses to their /24 or /48', () => {
    expect(networkPrefix('198.51.100.77')).toBe('198.51.100.0/24');
    expect(networkPrefix('::ffff:198.51.100.77')).toBe('198.51.100.0/24');
    expect(networkPrefix('2001:db8:abcd:12::1')).toBe('2001:db8:abcd::/48');
    expect(networkPrefix('2001:0db8:abcd:0012:0000:0000:0000:0001')).toBe('2001:db8:abcd::/48');
    expect(networkPrefix('unknown')).toBe('unknown');
  });

  it('recognises image proxies by user agent and address range', () => {
    expect(isProxy('Mozilla/5.0 (via ggpht.com ImageProxy)', '203.0.113.25')).toBe(true);
    expect(isProxy('SomeMailProxy/1.0', '203.0.113.25')).toBe(true);
    expect(isProxy('Mozilla/5.0', '17.58.0.1')).toBe(true);
    expect(isProxy('Mozilla/5.0', '66.249.84.10')).toBe(true);
    expect(isProxy('Mozilla/5.0', '203.0.113.25')).toBe(false);
  });

  it('puts user agents in a coarse class', () => {
    const ip = '203.0.113.25';
    expect(clientClass('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148', ip)).toBe('mobile');
    expect(clientClass('Mozilla/5.0 (Linux; Android 15) AppleWebKit/537.36 Chrome/130.0 Mobile Safari/537.36', ip)).toBe('mobile');
    expect(clientClass('Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15', ip)).toBe('webmail');
    expect(clientClass('Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/605.1.15 (KHTML, like Gecko)', ip)).toBe('desktop');
    expect(clientClass('Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:128.0) Gecko/20100101 MailApp/128.0', ip)).toBe('desktop');
    expect(clientClass('Mozilla/5.0 (Windows NT 10.0) ImageProxy', ip)).toBe('proxy');
    expect(clientClass('', ip)).toBe('unknown');
    expect(clientClass('curl/8.0', ip)).toBe('unknown');
  });
});

describe('tracked addresses', () => {
  it('keeps complete http(s) addresses in their normal form', () => {
    expect(cleanTrackedUrl('https://example.net/a?b=1#c')).toBe('https://example.net/a?b=1#c');
    expect(cleanTrackedUrl('HTTPS://Example.NET')).toBe('https://example.net/');
    expect(cleanTrackedUrl('https://bücher.example/ä')).toBe('https://xn--bcher-kva.example/%C3%A4');
  });

  it('refuses anything else', () => {
    for (const bad of ['javascript:alert(1)', 'mailto:a@example.net', 'tel:+15551234', '#top', '/path', '//example.net/', 'https://', 'https://exa mple.net', 'https://example.net/\nLocation: x', `https://example.net/${'a'.repeat(2100)}`, 'ftp://example.net/']) {
      expect(cleanTrackedUrl(bad), bad).toBeNull();
    }
  });
});
