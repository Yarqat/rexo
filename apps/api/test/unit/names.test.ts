import { describe, expect, it } from 'vitest';
import { parseAliasSource } from '../../src/aliases/aliases.service';
import { ApiError } from '../../src/common/errors';
import { normalizeDomainName, normalizeEmailAddress, normalizeLocalPart, slugify } from '../../src/common/names';

describe('domain names', () => {
  it.each([
    ['example.org', 'example.org'],
    ['Example.ORG', 'example.org'],
    ['  example.org.  ', 'example.org'],
    ['sub.domain.example.co.uk', 'sub.domain.example.co.uk'],
    ['bücher.example', 'xn--bcher-kva.example'],
    ['BÜCHER.example', 'xn--bcher-kva.example'],
    ['例え.jp', 'xn--r8jz45g.jp'],
    ['xn--bcher-kva.example', 'xn--bcher-kva.example'],
    ['a-b.example.org', 'a-b.example.org'],
    ['1example.org', '1example.org'],
  ])('accepts %s as %s', (input, expected) => {
    expect(normalizeDomainName(input)).toEqual({ ok: true, value: expected });
  });

  it.each([
    [''],
    ['   '],
    ['localhost'],
    ['example'],
    ['203.0.113.25'],
    ['2001:db8::1'],
    ['exa mple.org'],
    ['exa_mple.org'],
    ['-example.org'],
    ['example-.org'],
    ['example..org'],
    ['.example.org'],
    ['example.org/path'],
    ['user@example.org'],
    ['http://example.org'],
    ['*.example.org'],
    ['example.123'],
    ['example.local'],
    ['example.invalid'],
    ['example.test'],
    ['printer.lan'],
    [`${'a'.repeat(64)}.example.org`],
    [`${'a.'.repeat(130)}org`],
  ])('rejects %j', (input) => {
    const result = normalizeDomainName(input);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.message.length).toBeGreaterThan(10);
  });

  it('rejects values that are not text', () => {
    for (const value of [null, undefined, 42, {}, ['example.org']]) {
      expect(normalizeDomainName(value).ok).toBe(false);
    }
  });
});

describe('local parts', () => {
  it.each([['hana'], ['hana.sato'], ['h'], ['first_last'], ['team-1'], ['a1'], ['x'.repeat(64)]])('accepts %s', (input) => {
    expect(normalizeLocalPart(input, 'mailbox')).toEqual({ ok: true, value: input });
  });

  it('lowercases', () => {
    expect(normalizeLocalPart('  Hana.Sato ', 'mailbox')).toEqual({ ok: true, value: 'hana.sato' });
  });

  it.each([[''], ['.hana'], ['hana.'], ['ha..na'], ['ha na'], ['hana+tag'], ['hana@x'], ['häna'], ['-hana'], ['hana-'], ['x'.repeat(65)], ['"quoted"'], ['a,b'], ['a;b'], ['a/b'], ["a'b"]])(
    'rejects %j',
    (input) => {
      expect(normalizeLocalPart(input, 'mailbox').ok).toBe(false);
    },
  );

  it('reserves system names for everyone', () => {
    for (const name of ['root', 'mailer-daemon', 'MAILER-DAEMON', 'nobody', 'postfix', 'dovecot', 'vmail']) {
      expect(normalizeLocalPart(name, 'mailbox').ok, name).toBe(false);
      expect(normalizeLocalPart(name, 'alias').ok, name).toBe(false);
    }
  });

  it('keeps role addresses for aliases, with a message that says so', () => {
    for (const name of ['postmaster', 'abuse', 'hostmaster', 'webmaster']) {
      const asMailbox = normalizeLocalPart(name, 'mailbox');
      expect(asMailbox.ok).toBe(false);
      if (!asMailbox.ok) expect(asMailbox.message).toMatch(/alias/);
      expect(normalizeLocalPart(name, 'alias')).toEqual({ ok: true, value: name });
    }
  });
});

describe('destination addresses', () => {
  it('normalises case and international domains', () => {
    expect(normalizeEmailAddress(' Hana@Example.ORG ')).toEqual({ ok: true, value: 'hana@example.org' });
    expect(normalizeEmailAddress('info@bücher.example')).toEqual({ ok: true, value: 'info@xn--bcher-kva.example' });
    expect(normalizeEmailAddress('first.last+tag@example.net')).toEqual({ ok: true, value: 'first.last+tag@example.net' });
  });

  it.each([[''], ['plain'], ['@example.org'], ['hana@'], ['hana@localhost'], ['ha na@example.org'], ['hana@@example.org'], ['.hana@example.org'], ['hana.@example.org'], ['hana@exa_mple.org'], [`${'a'.repeat(65)}@example.org`], ['a@b'], ['hana@example.org, omar@example.org'], ['<hana@example.org>']])(
    'rejects %j',
    (input) => {
      expect(normalizeEmailAddress(input).ok).toBe(false);
    },
  );
});

describe('alias source parsing', () => {
  it('accepts a local part or a full address on the domain', () => {
    expect(parseAliasSource({ source: 'Sales' }, 'example.org')).toEqual({ localPart: 'sales', catchAll: false });
    expect(parseAliasSource({ source: 'sales@EXAMPLE.org' }, 'example.org')).toEqual({ localPart: 'sales', catchAll: false });
    expect(parseAliasSource({ localPart: 'sales' }, 'example.org')).toEqual({ localPart: 'sales', catchAll: false });
    expect(parseAliasSource({ source: 'info@bücher.example' }, 'xn--bcher-kva.example')).toEqual({ localPart: 'info', catchAll: false });
  });

  it('recognises the catch-all spellings', () => {
    for (const source of ['*', '@example.org', '*@example.org']) {
      expect(parseAliasSource({ source }, 'example.org')).toEqual({ localPart: '', catchAll: true });
    }
  });

  it('refuses another domain, an empty source and bad characters', () => {
    expect(() => parseAliasSource({ source: 'sales@example.net' }, 'example.org')).toThrow(ApiError);
    expect(() => parseAliasSource({}, 'example.org')).toThrow(ApiError);
    expect(() => parseAliasSource({ source: 'sa les' }, 'example.org')).toThrow(ApiError);
    expect(() => parseAliasSource({ source: 'root' }, 'example.org')).toThrow(ApiError);
  });
});

describe('slugs', () => {
  it.each([
    ['Example Org', 'example-org'],
    ['  Blue Café & Sons  ', 'blue-cafe-sons'],
    ['ÅÄÖ', 'aao'],
    ['---', 'organization'],
    ['日本', 'organization'],
    ['a'.repeat(80), 'a'.repeat(48)],
  ])('%j becomes %s', (input, expected) => {
    expect(slugify(input)).toBe(expected);
  });
});
