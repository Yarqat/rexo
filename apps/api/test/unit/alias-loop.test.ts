import { describe, expect, it } from 'vitest';
import { type AliasWorld, findAliasLoop } from '../../src/aliases/alias-loop';

function world(aliases: Record<string, string[]>, mailboxes: string[] = [], catchAlls: Record<string, string[]> = {}): AliasWorld {
  return {
    aliasDestinations: async (address) => aliases[address] ?? null,
    mailboxExists: async (address) => mailboxes.includes(address),
    catchAllDestinations: async (domain) => catchAlls[domain] ?? null,
  };
}

describe('alias loop detection', () => {
  it('finds nothing when destinations are mailboxes or outside addresses', async () => {
    const w = world({}, ['hana@example.org']);
    expect(await findAliasLoop('sales@example.org', ['hana@example.org', 'someone@example.net'], w)).toBeNull();
  });

  it('finds an alias that points at itself', async () => {
    expect(await findAliasLoop('a@example.org', ['a@example.org'], world({}))).toEqual(['a@example.org', 'a@example.org']);
  });

  it('finds a two-step loop', async () => {
    const w = world({ 'b@example.org': ['a@example.org'] });
    expect(await findAliasLoop('a@example.org', ['b@example.org'], w)).toEqual(['a@example.org', 'b@example.org', 'a@example.org']);
  });

  it('finds a loop through a long chain and reports the path', async () => {
    const w = world({
      'b@example.org': ['c@example.org'],
      'c@example.org': ['hana@example.org', 'd@example.com'],
      'd@example.com': ['a@example.org'],
    }, ['hana@example.org']);
    expect(await findAliasLoop('a@example.org', ['b@example.org'], w)).toEqual([
      'a@example.org',
      'b@example.org',
      'c@example.org',
      'd@example.com',
      'a@example.org',
    ]);
  });

  it('accepts a chain that ends at a mailbox, and a diamond that is not a loop', async () => {
    const w = world(
      { 'b@example.org': ['d@example.org'], 'c@example.org': ['d@example.org'], 'd@example.org': ['hana@example.org'] },
      ['hana@example.org'],
    );
    expect(await findAliasLoop('a@example.org', ['b@example.org', 'c@example.org'], w)).toBeNull();
  });

  it('is not confused by a loop that already exists elsewhere and does not involve the new alias', async () => {
    const w = world({ 'x@example.org': ['y@example.org'], 'y@example.org': ['x@example.org'] });
    expect(await findAliasLoop('a@example.org', ['x@example.org'], w)).toBeNull();
  });

  it('refuses a catch-all that forwards to an address nobody owns on its own domain', async () => {
    expect(await findAliasLoop('@example.org', ['ghost@example.org'], world({}))).toEqual(['@example.org', 'ghost@example.org', '@example.org']);
  });

  it('accepts a catch-all that forwards to a mailbox, an alias or another domain', async () => {
    const w = world({ 'team@example.org': ['hana@example.org'] }, ['hana@example.org']);
    expect(await findAliasLoop('@example.org', ['hana@example.org'], w)).toBeNull();
    expect(await findAliasLoop('@example.org', ['team@example.org'], w)).toBeNull();
    expect(await findAliasLoop('@example.org', ['someone@example.net'], w)).toBeNull();
  });

  it('follows an existing catch-all when a destination has no owner', async () => {
    // a -> ghost@example.com -> (catch-all of example.com) -> a
    const w = world({}, [], { 'example.com': ['a@example.org'] });
    expect(await findAliasLoop('a@example.org', ['ghost@example.com'], w)).toEqual([
      'a@example.org',
      'ghost@example.com',
      '@example.com',
      'a@example.org',
    ]);
    const safe = world({}, ['hana@example.org'], { 'example.com': ['hana@example.org'] });
    expect(await findAliasLoop('a@example.org', ['ghost@example.com'], safe)).toBeNull();
  });

  it('gives up on an absurdly long chain instead of walking it for ever', async () => {
    const aliases: Record<string, string[]> = {};
    for (let i = 0; i < 2000; i += 1) aliases[`n${i}@example.org`] = [`n${i + 1}@example.org`];
    const result = await findAliasLoop('start@example.org', ['n0@example.org'], world(aliases));
    expect(result?.at(-1)).toBe('...');
  });
});
