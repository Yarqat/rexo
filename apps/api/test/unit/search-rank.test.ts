import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { describe, expect, it } from 'vitest';
import { capGroups, escapeLike, matchRank, normalizeQuery, sortByRank } from '../../src/search/rank';
import { SearchQueryDto } from '../../src/search/search.dto';

describe('search ranking', () => {
  it('ranks exact, then starts with, then a word that starts with, then anywhere', () => {
    expect(matchRank('alice@example.org', 'alice@example.org')).toBe(0);
    expect(matchRank('alice@example.org', 'ALI')).toBe(1);
    expect(matchRank('sales@example.org', 'example')).toBe(2);
    expect(matchRank('Monthly news', 'news')).toBe(2);
    expect(matchRank('mail-team@example.org', 'team')).toBe(2);
    expect(matchRank('malice@example.org', 'lic')).toBe(3);
    expect(matchRank('bob@example.org', 'zed')).toBe(4);
    expect(matchRank('anything', '')).toBe(4);
  });

  it('finds a later word start after an earlier plain match', () => {
    // "ex" first appears inside "alex", then at the start of "example".
    expect(matchRank('alex@example.org', 'ex')).toBe(2);
  });

  it('sorts by rank, then shorter titles, and ranks secondary fields after titles', () => {
    const rows = [
      { t: 'malice@example.org', n: '' },
      { t: 'bob@example.org', n: 'Alice Bob' },
      { t: 'alice.long@example.org', n: '' },
      { t: 'alice@example.org', n: '' },
    ];
    const sorted = sortByRank(rows, 'alice', (r) => [r.t, r.n]).map((r) => r.t);
    expect(sorted).toEqual(['alice@example.org', 'alice.long@example.org', 'bob@example.org', 'malice@example.org']);
  });

  it('caps results fairly across groups, keeping their order', () => {
    const g = (name: string, n: number) => Array.from({ length: n }, (_, i) => `${name}${i}`);
    expect(capGroups([g('a', 5), g('b', 5), g('c', 1)], 7)).toEqual([g('a', 3), g('b', 3), g('c', 1)]);
    expect(capGroups([g('a', 2), [], g('b', 5)], 25)).toEqual([g('a', 2), [], g('b', 5)]);
    expect(capGroups([g('a', 5)], 0)).toEqual([[]]);
    const many = capGroups(Array.from({ length: 13 }, (_, i) => g(`t${i}-`, 5)), 25);
    expect(many.flat()).toHaveLength(25);
    expect(Math.max(...many.map((x) => x.length)) - Math.min(...many.map((x) => x.length))).toBeLessThanOrEqual(1);
  });

  it('trims the query and folds spaces', () => {
    expect(normalizeQuery('  alice   smith ')).toBe('alice smith');
  });

  it('escapes LIKE wildcards', () => {
    expect(escapeLike('50%_off\\now')).toBe('50\\%\\_off\\\\now');
    expect(escapeLike('plain')).toBe('plain');
  });
});

describe('search query', () => {
  const check = async (input: Record<string, unknown>) => validate(plainToInstance(SearchQueryDto, input));

  it('accepts up to 100 characters and a limit of 1 to 25', async () => {
    expect(await check({ q: 'x'.repeat(100) })).toHaveLength(0);
    expect(await check({ q: 'x'.repeat(101) })).not.toHaveLength(0);
    expect(await check({ q: 'ab', limit: '25' })).toHaveLength(0);
    expect(await check({ q: 'ab', limit: '26' })).not.toHaveLength(0);
    expect(await check({ q: 'ab', limit: '0' })).not.toHaveLength(0);
    expect(await check({})).not.toHaveLength(0);
  });
});
