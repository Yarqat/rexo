import { describe, expect, it } from 'vitest';
import { aheadMetric, cleanVariants, compareRates, pickWinner, splitSizes, storedVariants, testGroupSize, trackingProblem, variantLetter } from '../../src/campaigns/lib/abtest';
import { cleanCondition, cleanRule, conditionSql, eligibleWhere, likeEscape, ruleSql, storedRule, usesEngagement } from '../../src/campaigns/lib/segments';

const NOW = new Date('2026-12-18T12:00:00Z');

describe('segment conditions', () => {
  it('tidies valid conditions', () => {
    expect(cleanCondition({ field: 'email', op: 'ends_with', value: ' @Example.COM ' })).toEqual({ ok: true, value: { field: 'email', op: 'ends_with', value: '@example.com' } });
    expect(cleanCondition({ field: 'domain', op: 'is', value: '@Gmail.com' })).toEqual({ ok: true, value: { field: 'domain', op: 'is', value: 'gmail.com' } });
    expect(cleanCondition({ field: 'name', op: 'is_empty', value: 'ignored' })).toEqual({ ok: true, value: { field: 'name', op: 'is_empty' } });
    expect(cleanCondition({ field: 'field', key: 'company', op: 'contains', value: ' Ltd ' })).toEqual({ ok: true, value: { field: 'field', op: 'contains', key: 'company', value: 'Ltd' } });
    expect(cleanCondition({ field: 'joined', op: 'before', value: '2026-05-01' })).toMatchObject({ ok: true });
    expect(cleanCondition({ field: 'joined', op: 'in_last_days', value: 30 })).toEqual({ ok: true, value: { field: 'joined', op: 'in_last_days', value: '30' } });
    expect(cleanCondition({ field: 'source', op: 'is_not', value: 'import' })).toMatchObject({ ok: true });
    expect(cleanCondition({ field: 'check', op: 'is', value: 'unchecked' })).toMatchObject({ ok: true });
    expect(cleanCondition({ field: 'clicked', op: 'in_last_days', value: '90' })).toMatchObject({ ok: true });
    expect(cleanCondition({ field: 'inactive', op: 'last_campaigns', value: '5' })).toMatchObject({ ok: true });
  });

  it('explains what is wrong in plain words', () => {
    const message = (input: unknown): string => {
      const result = cleanCondition(input);
      return result.ok ? '' : result.message;
    };
    expect(message({ field: 'shoe size', op: 'is', value: '9' })).toMatch(/what the condition looks at/);
    expect(message({ field: 'email', op: 'before', value: 'x' })).toMatch(/how to compare the email address/);
    expect(message({ field: 'email', op: 'is', value: '' })).toMatch(/Enter the address/);
    expect(message({ field: 'field', op: 'is', value: 'x' })).toMatch(/merge field/);
    expect(message({ field: 'field', key: 'bad key!', op: 'is', value: 'x' })).toMatch(/merge field/);
    expect(message({ field: 'joined', op: 'after', value: '2026-02-30' })).toMatch(/YYYY-MM-DD/);
    expect(message({ field: 'joined', op: 'in_last_days', value: '0' })).toMatch(/1 to 3650/);
    expect(message({ field: 'source', op: 'is', value: 'carrier pigeon' })).toMatch(/sign-up form, import/);
    expect(message({ field: 'check', op: 'is', value: 'bad' })).toMatch(/good, risky or not checked/);
    expect(message({ field: 'inactive', op: 'last_campaigns', value: '51' })).toMatch(/1 to 50/);
    expect(message({ field: 'name', op: 'is', value: 'x'.repeat(201) })).toMatch(/under 200/);
  });

  it('checks a whole segment and names the condition at fault', () => {
    expect(cleanRule('some', [])).toMatchObject({ ok: false, field: 'match' });
    expect(cleanRule('all', [])).toMatchObject({ ok: false, field: 'conditions', message: 'Add at least one condition.' });
    expect(cleanRule('any', [{ field: 'email', op: 'is', value: 'a@b.co' }, { field: 'joined', op: 'before', value: 'soon' }])).toMatchObject({
      ok: false,
      message: 'Condition 2: Enter a date as YYYY-MM-DD.',
    });
    expect(cleanRule('all', Array.from({ length: 21 }, () => ({ field: 'name', op: 'is_empty' })))).toMatchObject({ ok: false, message: 'Use at most 20 conditions.' });
    // A stored rule that no longer checks out reads as null, which matches nobody.
    expect(storedRule('all', [{ field: 'gone', op: 'is' }])).toBeNull();
    expect(ruleSql(null, NOW).sql).toBe('FALSE');
  });

  it('escapes LIKE wildcards so they match literally', () => {
    expect(likeEscape('50%_off\\')).toBe('50\\%\\_off\\\\');
    const sql = conditionSql({ field: 'name', op: 'contains', value: '100%' }, NOW);
    expect(sql.sql).toContain('LIKE');
    expect(sql.values).toEqual(['%100\\%%']);
  });

  it('turns conditions into parameterised SQL', () => {
    const domain = conditionSql({ field: 'domain', op: 'is', value: 'gmail.com' }, NOW);
    expect(domain.sql).toBe("lower(split_part(s.email, '@', 2)) = ?");
    expect(domain.values).toEqual(['gmail.com']);
    const field = conditionSql({ field: 'field', key: 'company', op: 'is_not_empty' }, NOW);
    expect(field.sql).toBe("btrim(coalesce(s.fields ->> ?, '')) <> ''");
    expect(field.values).toEqual(['company']);
    const after = conditionSql({ field: 'joined', op: 'after', value: '2026-05-01' }, NOW);
    expect(after.values).toEqual([new Date('2026-05-02T00:00:00Z')]);
    const recent = conditionSql({ field: 'joined', op: 'in_last_days', value: '7' }, NOW);
    expect(recent.values).toEqual([new Date('2026-12-11T12:00:00Z')]);
    expect(conditionSql({ field: 'check', op: 'is_not', value: 'unchecked' }, NOW).sql).toBe('NOT (s.verification IS NULL)');
    expect(conditionSql({ field: 'clicked', op: 'in_last_days', value: '30' }, NOW).sql).toContain('m.clicked_at >=');
    expect(conditionSql({ field: 'inactive', op: 'last_campaigns', value: '3' }, NOW).sql).toContain('c.track_opens OR c.track_clicks');
    // Values never end up in the SQL text.
    expect(conditionSql({ field: 'email', op: 'is', value: "x'; DROP TABLE campaigns; --" }, NOW).sql).not.toContain('DROP');
  });

  it('joins conditions with AND or OR and keeps the usual exclusions', () => {
    const rule = { match: 'any' as const, conditions: [{ field: 'source' as const, op: 'is', value: 'form' }, { field: 'check' as const, op: 'is', value: 'good' }] };
    expect(ruleSql(rule, NOW).sql).toContain(') OR (');
    const where = eligibleWhere('0b6b6a2e-6a1f-4c3d-9a55-0b7f2e1d4c11', false, rule, NOW).sql;
    expect(where).toContain("s.status = 'subscribed'");
    expect(where).toContain("s.verification <> 'bad'");
    expect(where).toContain('campaign_suppressions');
    expect(where).toContain('s.consent_source = ?');
    expect(eligibleWhere('0b6b6a2e-6a1f-4c3d-9a55-0b7f2e1d4c11', false, undefined, NOW).sql).not.toContain('consent_source');
    expect(usesEngagement(rule)).toBe(false);
    expect(usesEngagement({ match: 'all', conditions: [{ field: 'opened', op: 'in_last_days', value: '9' }] })).toBe(true);
  });
});

describe('subject-line tests', () => {
  it('names variants A to D and reads stored ones safely', () => {
    expect([0, 1, 2, 3].map(variantLetter)).toEqual(['A', 'B', 'C', 'D']);
    expect(storedVariants([{ subject: 'Hi', fromName: 'Ana' }, null, { subject: 3 }])).toEqual([
      { subject: 'Hi', fromName: 'Ana' },
      { subject: '', fromName: '' },
    ]);
    expect(storedVariants('nope')).toEqual([]);
  });

  it('needs 2 to 4 different subjects', () => {
    expect(cleanVariants([{ subject: 'One' }])).toMatchObject({ ok: false, message: 'Test 2 to 4 subject lines.' });
    expect(cleanVariants([{ subject: 'One' }, { subject: '  ' }])).toMatchObject({ ok: false, message: 'Write subject B.' });
    expect(cleanVariants([{ subject: 'Same' }, { subject: 'Same ' }])).toMatchObject({ ok: false, message: expect.stringMatching(/Subject B is the same/) });
    expect(cleanVariants([{ subject: 'Same' }, { subject: 'Same', fromName: 'Ana at Example' }])).toMatchObject({ ok: true });
  });

  it('asks for the tracking the chosen metric needs', () => {
    expect(trackingProblem('clicks', false, true)).toMatch(/Count link clicks/);
    expect(trackingProblem('opens', true, false)).toMatch(/Estimate opens/);
    expect(trackingProblem('clicks', true, false)).toBeNull();
    expect(trackingProblem('manual', false, false)).toBeNull();
    expect(trackingProblem('split', false, false)).toBeNull();
  });

  it('sizes the test group and splits it evenly', () => {
    expect(testGroupSize(1000, 20, 2, 'clicks')).toBe(200);
    expect(testGroupSize(1001, 10, 3, 'opens')).toBe(100);
    expect(testGroupSize(5, 10, 4, 'clicks')).toBe(4);
    expect(testGroupSize(3, 10, 4, 'clicks')).toBe(3);
    expect(testGroupSize(250, 20, 2, 'split')).toBe(250);
    expect(testGroupSize(0, 20, 2, 'clicks')).toBe(0);
    expect(splitSizes(200, 2)).toEqual([100, 100]);
    expect(splitSizes(10, 3)).toEqual([4, 3, 3]);
    expect(splitSizes(10, 4).reduce((a, b) => a + b, 0)).toBe(10);
  });

  it('compares shares without rounding errors', () => {
    expect(compareRates(1, 3, 2, 6)).toBe(0);
    expect(compareRates(1, 3, 1, 4)).toBeGreaterThan(0);
    expect(compareRates(0, 0, 1, 5)).toBeLessThan(0);
    expect(compareRates(0, 0, 0, 0)).toBe(0);
  });

  it('picks the highest share, then the fewest problems, then the earliest', () => {
    const r = (index: number, sent: number, engaged: number, bounced = 0, complained = 0) => ({ index, sent, engaged, bounced, complained });
    const clear = pickWinner([r(0, 100, 5), r(1, 100, 9), r(2, 100, 7)], 'clicks');
    expect(clear.winner).toBe(1);
    expect(clear.reason).toMatch(/^Subject B had the highest share of people who clicked\. A: 5 of 100 clicked \(5\.0%\); B: 9 of 100/);
    // Shares, not counts: 10 of 101 is less than 10 of 99.
    expect(pickWinner([r(0, 101, 10), r(1, 99, 10)], 'opens').winner).toBe(1);
    const tie = pickWinner([r(0, 100, 5, 3, 0), r(1, 100, 5, 1, 1)], 'clicks');
    expect(tie.winner).toBe(1);
    expect(tie.reason).toMatch(/fewer bounces and spam reports/);
    const dead = pickWinner([r(0, 100, 5, 1), r(1, 100, 5, 0, 1)], 'opens');
    expect(dead.winner).toBe(0);
    expect(dead.reason).toMatch(/so subject A was used/);
    expect(dead.reason).toMatch(/opened \(estimated\)/);
    expect(pickWinner([r(0, 0, 0), r(1, 0, 0)], 'clicks').winner).toBe(0);
    expect(pickWinner([], 'clicks').winner).toBe(0);
  });

  it('says which subject is ahead when nobody chose: clicks, else opens, else bounces and spam reports, then A', () => {
    expect(aheadMetric(true, true)).toBe('clicks');
    expect(aheadMetric(true, false)).toBe('clicks');
    expect(aheadMetric(false, true)).toBe('opens');
    expect(aheadMetric(false, false)).toBe('none');
    const r = (index: number, sent: number, engaged: number, bounced = 0, complained = 0) => ({ index, sent, engaged, bounced, complained });
    const human = pickWinner([r(0, 10, 1), r(1, 10, 3)], 'clicks', { humanClicks: true });
    expect(human.winner).toBe(1);
    expect(human.reason).toMatch(/clicked \(link scanners left out\)/);
    // Neither counted: the fewest bounces and spam reports for the number sent ...
    const none = pickWinner([r(0, 10, 0, 2), r(1, 10, 0, 0, 1), r(2, 10, 0, 1, 1)], 'none');
    expect(none.winner).toBe(1);
    expect(none.reason).toMatch(/^Clicks and opens are not counted for this campaign; subject B had the fewest bounces and spam reports\. A: 2 of 10 bounced or reported as spam \(20%\); B: 1 of 10/);
    // ... and on a tie, subject A.
    const tied = pickWinner([r(0, 10, 0, 1), r(1, 10, 0, 0, 1)], 'none');
    expect(tied.winner).toBe(0);
    expect(tied.reason).toMatch(/tied on bounces and spam reports, so subject A was used/);
    expect(pickWinner([r(0, 0, 0), r(1, 0, 0)], 'none').winner).toBe(0);
  });
});
