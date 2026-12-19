import { describe, expect, it } from 'vitest';
import { prepareContent, withPreheader } from '../../src/campaigns/lib/prepare';
import { imagesWithoutAlt, subjectFindings, textLooksEmpty } from '../../src/campaigns/lib/presend';
import { withWebVersionLine } from '../../src/campaigns/lib/render';
import {
  estimateFinish,
  inQuietMinutes,
  isLocalDateTime,
  isTimeZone,
  localDeliveryWindow,
  personalSendAt,
  quietUntil,
  utcToLocal,
  zonedToUtc,
} from '../../src/campaigns/lib/schedule';
import { campaignSlug, cleanDomains, hostAllowed, tagHtml, tagText, tagUrl } from '../../src/campaigns/lib/utm';
import { hourlyLimit } from '../../src/campaigns/sending/delivery-gate.service';
import { plannedStart } from '../../src/campaigns/sending/estimate.service';
import { hostProblem } from '../../src/campaigns/sending/link-check';
import { readSpamAnswer } from '../../src/campaigns/sending/spam-check';

const HOUR = 3_600_000;

describe('time zones', () => {
  it('accept IANA names only', () => {
    expect(isTimeZone('Europe/Berlin')).toBe(true);
    expect(isTimeZone('America/Argentina/Buenos_Aires')).toBe(true);
    expect(isTimeZone('UTC')).toBe(true);
    expect(isTimeZone('Etc/GMT-14')).toBe(true);
    for (const bad of ['', 'Berlin', 'EST', '+02:00', 'Mars/Olympus', 'Europe/Berlin; DROP', 42, null]) expect(isTimeZone(bad)).toBe(false);
  });

  it('check wall-clock times', () => {
    expect(isLocalDateTime('2027-02-28T23:59')).toBe(true);
    expect(isLocalDateTime('2027-02-29T09:00')).toBe(false);
    expect(isLocalDateTime('2027-03-01T24:00')).toBe(false);
    expect(isLocalDateTime('2027-03-01 09:00')).toBe(false);
  });

  it('place a wall-clock time in a zone, across clock changes', () => {
    expect(zonedToUtc('2027-03-27T09:00', 'Europe/Berlin').toISOString()).toBe('2027-03-27T08:00:00.000Z');
    expect(zonedToUtc('2027-03-28T09:00', 'Europe/Berlin').toISOString()).toBe('2027-03-28T07:00:00.000Z');
    expect(zonedToUtc('2027-03-14T09:00', 'America/New_York').toISOString()).toBe('2027-03-14T13:00:00.000Z');
    expect(zonedToUtc('2027-03-13T09:00', 'America/New_York').toISOString()).toBe('2027-03-13T14:00:00.000Z');
    expect(zonedToUtc('2027-01-01T00:00', 'Asia/Kolkata').toISOString()).toBe('2026-12-31T18:30:00.000Z');
    // The hour skipped when clocks go forward is read with the offset before the change (as PostgreSQL does)...
    expect(zonedToUtc('2027-03-28T02:30', 'Europe/Berlin').toISOString()).toBe('2027-03-28T01:30:00.000Z');
    // ...and the hour that happens twice as the later one.
    expect(zonedToUtc('2027-10-31T02:30', 'Europe/Berlin').toISOString()).toBe('2027-10-31T01:30:00.000Z');
    expect(utcToLocal(new Date('2027-03-28T07:00:00Z'), 'Europe/Berlin')).toBe('2027-03-28T09:00');
  });

  it('spread delivery in each person\'s zone over about 26 hours', () => {
    const w = localDeliveryWindow('2027-03-14T09:00');
    expect(w.first.toISOString()).toBe('2027-03-13T19:00:00.000Z');
    expect(w.last.toISOString()).toBe('2027-03-14T21:00:00.000Z');
    expect((w.last.getTime() - w.first.getTime()) / HOUR).toBe(26);
  });
});

describe('quiet hours', () => {
  const quiet = { zone: 'Europe/Berlin', start: 21 * 60, end: 8 * 60 };

  it('know which minutes are quiet, also past midnight', () => {
    expect(inQuietMinutes(22 * 60, quiet)).toBe(true);
    expect(inQuietMinutes(7 * 60 + 59, quiet)).toBe(true);
    expect(inQuietMinutes(8 * 60, quiet)).toBe(false);
    expect(inQuietMinutes(12 * 60, { start: 12 * 60, end: 14 * 60 })).toBe(true);
    expect(inQuietMinutes(12 * 60, { start: 12 * 60, end: 12 * 60 })).toBe(false);
  });

  it('say when the quiet time ends', () => {
    expect(quietUntil(new Date('2026-12-21T20:30:00Z'), quiet)?.toISOString()).toBe('2026-12-22T07:00:00.000Z');
    expect(quietUntil(new Date('2026-12-22T05:00:00Z'), quiet)?.toISOString()).toBe('2026-12-22T07:00:00.000Z');
    expect(quietUntil(new Date('2026-12-22T07:00:00Z'), quiet)).toBeNull();
    // The night the clocks go forward ends at 08:00 summer time.
    expect(quietUntil(new Date('2027-03-27T21:00:00Z'), quiet)?.toISOString()).toBe('2027-03-28T06:00:00.000Z');
  });
});

describe("quiet hours in each person's time zone", () => {
  const night = { start: 21 * 60, end: 8 * 60 };

  it('leave a time outside quiet hours alone', () => {
    expect(personalSendAt('2027-03-14T09:00', 'America/New_York', night).toISOString()).toBe('2027-03-14T13:00:00.000Z');
    expect(personalSendAt('2027-03-14T07:00', 'America/New_York', null).toISOString()).toBe(zonedToUtc('2027-03-14T07:00', 'America/New_York').toISOString());
  });

  it('move a time inside quiet hours to their end, in the person\'s own zone', () => {
    // 07:00 in New York on the day US clocks go forward: 08:00 daylight time.
    expect(personalSendAt('2027-03-14T07:00', 'America/New_York', night).toISOString()).toBe('2027-03-14T12:00:00.000Z');
    // The same wall-clock time in Tokyo and Berlin ends at 08:00 there.
    expect(personalSendAt('2027-03-14T07:00', 'Asia/Tokyo', night).toISOString()).toBe('2027-03-13T23:00:00.000Z');
    expect(personalSendAt('2027-03-14T07:00', 'Europe/Berlin', night).toISOString()).toBe('2027-03-14T07:00:00.000Z');
    // A window that does not cross midnight ends the same day.
    expect(personalSendAt('2027-06-01T12:30', 'Europe/Berlin', { start: 12 * 60, end: 14 * 60 }).toISOString()).toBe('2027-06-01T12:00:00.000Z');
  });

  it('carry an evening time over midnight to the next morning', () => {
    expect(personalSendAt('2027-03-14T23:00', 'Asia/Tokyo', night).toISOString()).toBe('2027-03-14T23:00:00.000Z');
    expect(personalSendAt('2026-12-31T22:15', 'America/Los_Angeles', night).toISOString()).toBe('2027-01-01T16:00:00.000Z');
  });

  it('read quiet hours on the person\'s clock across clock changes', () => {
    // 02:30 does not exist in Berlin on 28 March 2027; it is read as 03:30 summer time, after quiet hours of 01:00 to 03:00.
    expect(personalSendAt('2027-03-28T02:30', 'Europe/Berlin', { start: 60, end: 180 }).toISOString()).toBe('2027-03-28T01:30:00.000Z');
    // Quiet hours that span the night clocks go back end at 04:00 winter time.
    expect(personalSendAt('2027-10-31T02:30', 'Europe/Berlin', { start: 120, end: 240 }).toISOString()).toBe('2027-10-31T03:00:00.000Z');
    // Clocks go forward inside the quiet hours: they end at 08:00 summer time.
    expect(personalSendAt('2027-03-27T23:00', 'Europe/Berlin', night).toISOString()).toBe('2027-03-28T06:00:00.000Z');
  });

  it('widen the delivery window by quiet hours', () => {
    const w = localDeliveryWindow('2027-03-14T07:00', night);
    // 08:00 at UTC+14 and at UTC-12.
    expect(w.first.toISOString()).toBe('2027-03-13T18:00:00.000Z');
    expect(w.last.toISOString()).toBe('2027-03-14T20:00:00.000Z');
  });
});

describe('estimated finish', () => {
  const base = { start: new Date('2027-01-04T10:00:00Z'), usedToday: 0, perHour: null, paceHour: 14_400, quiet: null };

  it('is quick when nothing holds sending back', () => {
    const r = estimateFinish({ ...base, due: [{ at: base.start, count: 1000 }], dailyCap: () => 100_000 });
    expect(r.limits).toEqual([]);
    expect(r.finishAt!.getTime() - base.start.getTime()).toBeLessThanOrEqual(HOUR / 10);
  });

  it('carries on after midnight UTC when the daily limit is reached, following the warm-up', () => {
    const caps = [50, 100, 250];
    const r = estimateFinish({ ...base, due: [{ at: base.start, count: 300 }], dailyCap: (d) => caps[d] ?? 1000 });
    expect(r.limits).toContain('daily_limit');
    expect(r.finishAt!.toISOString().slice(0, 10)).toBe('2027-01-06');
  });

  it('follows the speed setting and quiet hours', () => {
    const speed = estimateFinish({ ...base, due: [{ at: base.start, count: 30 }], dailyCap: () => 100_000, perHour: 10 });
    expect(speed.limits).toEqual(['speed']);
    expect(speed.finishAt!.toISOString()).toBe('2027-01-04T13:00:00.000Z');
    const quiet = estimateFinish({ ...base, due: [{ at: base.start, count: 30 }], dailyCap: () => 100_000, perHour: 10, quiet: { zone: 'UTC', start: 11 * 60, end: 12 * 60 } });
    expect(quiet.limits).toEqual(['speed', 'quiet_hours']);
    expect(quiet.finishAt!.toISOString()).toBe('2027-01-04T14:00:00.000Z');
  });

  it("waits for each person's time", () => {
    const r = estimateFinish({
      ...base,
      due: [
        { at: new Date('2027-01-04T10:00:00Z'), count: 5 },
        { at: new Date('2027-01-04T20:00:00Z'), count: 5 },
      ],
      dailyCap: () => 100_000,
    });
    expect(r.limits).toContain('time_zones');
    expect(r.finishAt!.getTime()).toBeGreaterThanOrEqual(new Date('2027-01-04T20:00:00Z').getTime());
    expect(r.finishAt!.getTime()).toBeLessThan(new Date('2027-01-04T21:00:00Z').getTime());
  });

  it('gives up after the limit of days', () => {
    expect(estimateFinish({ ...base, due: [{ at: base.start, count: 10_000 }], dailyCap: () => 10, maxDays: 5 }).finishAt).toBeNull();
  });

  it('starts at the planned time', () => {
    const now = new Date('2027-01-04T10:00:00Z');
    const draft = { status: 'draft', scheduledAt: null, timeZone: 'Europe/Berlin', localDelivery: false };
    expect(plannedStart({ ...draft, sendAtLocal: '' }, now)).toBe(now);
    expect(plannedStart({ ...draft, sendAtLocal: '2027-01-05T09:00' }, now).toISOString()).toBe('2027-01-05T08:00:00.000Z');
    expect(plannedStart({ ...draft, sendAtLocal: '2027-01-05T09:00', localDelivery: true }, now).toISOString()).toBe('2027-01-04T19:00:00.000Z');
    expect(plannedStart({ ...draft, sendAtLocal: '2027-01-01T09:00' }, now)).toBe(now);
  });

  it('turns a spread over hours into an hourly limit', () => {
    expect(hourlyLimit({ maxPerHour: 50, spreadHours: null, totalRecipients: 1000 })).toBe(50);
    expect(hourlyLimit({ maxPerHour: null, spreadHours: 8, totalRecipients: 1001 })).toBe(126);
    expect(hourlyLimit({ maxPerHour: null, spreadHours: 8, totalRecipients: 0 })).toBe(1);
    expect(hourlyLimit({ maxPerHour: null, spreadHours: null, totalRecipients: 10 })).toBeNull();
  });
});

describe('UTM tags', () => {
  const s = { source: 'newsletter', medium: 'email', campaign: 'spring sale', domains: [] as string[] };

  it('add the tags and keep the rest of the address as written', () => {
    expect(tagUrl('https://shop.example.com/a', s)).toBe('https://shop.example.com/a?utm_source=newsletter&utm_medium=email&utm_campaign=spring%20sale');
    expect(tagUrl('https://shop.example.com/a?b=1#c', s)).toBe('https://shop.example.com/a?b=1&utm_source=newsletter&utm_medium=email&utm_campaign=spring%20sale#c');
    expect(tagUrl('https://shop.example.com/?utm_source=x', s)).toBe('https://shop.example.com/?utm_source=x&utm_medium=email&utm_campaign=spring%20sale');
    expect(tagUrl('https://shop.example.com/?', s)).toBe('https://shop.example.com/?utm_source=newsletter&utm_medium=email&utm_campaign=spring%20sale');
  });

  it('leave alone what must not be tagged', () => {
    expect(tagUrl('mailto:hi@example.com', s)).toBe('mailto:hi@example.com');
    expect(tagUrl('{{ unsubscribe_url }}', s)).toBe('{{ unsubscribe_url }}');
    expect(tagUrl('https://shop.example.com/{{ id }}', s)).toBe('https://shop.example.com/{{ id }}');
    expect(tagUrl('https://mail.example.org/api/v1/public/x', s, (u) => u.startsWith('https://mail.example.org/api/v1/public/'))).toBe('https://mail.example.org/api/v1/public/x');
    expect(tagUrl('https://other.example.net/', { ...s, domains: ['example.com'] })).toBe('https://other.example.net/');
    expect(tagUrl('https://a.b.example.com/', { ...s, domains: ['example.com'] })).toContain('utm_source');
  });

  it('rewrite links in HTML and plain text', () => {
    const html = '<a href="https://x.example.com/?a=1&amp;b=2">x</a> <a class="b" href=\'https://y.example.com\'>y</a> <a href="#top">top</a>';
    const out = tagHtml(html, { ...s, campaign: 'c' });
    expect(out).toContain('href="https://x.example.com/?a=1&amp;b=2&amp;utm_source=newsletter&amp;utm_medium=email&amp;utm_campaign=c"');
    expect(out).toContain("href='https://y.example.com?utm_source=newsletter");
    expect(out).toContain('href="#top"');
    expect(tagText('Shop: https://x.example.com/sale. Thanks', { ...s, campaign: 'c' })).toBe('Shop: https://x.example.com/sale?utm_source=newsletter&utm_medium=email&utm_campaign=c. Thanks');
  });

  it('clean domain lists and campaign names', () => {
    expect(cleanDomains(['https://Shop.Example.com/path', '*.example.org', 'shop.example.com', ''])).toEqual({ ok: true, value: ['shop.example.com', 'example.org'] });
    expect(cleanDomains(['not a domain']).ok).toBe(false);
    expect(hostAllowed('SHOP.example.com', ['example.com'])).toBe(true);
    expect(hostAllowed('badexample.com', ['example.com'])).toBe(false);
    expect(campaignSlug('Spring sale — 2027!')).toBe('spring-sale-2027');
    expect(campaignSlug('!!!')).toBe('campaign');
  });
});

describe('prepared content', () => {
  const base = { name: 'Spring', html: '<html><body><p>Hi <a href="https://shop.example.com/">shop</a></p></body></html>', text: '', preheader: '', footerText: '', utmEnabled: false, utmSource: '', utmMedium: '', utmCampaign: '', utmDomains: [] };

  it('hides the preview text after <body> and keeps merge fields working', () => {
    const html = withPreheader('<html><body class="x"><p>Hi</p></body></html>', 'Deals for {{ name | you }} & <friends>');
    expect(html).toMatch(/^<html><body class="x"><div style="display:none[^>]*>Deals for \{\{ name \| you \}\} &amp; &lt;friends&gt;/);
    expect(withPreheader('<p>Hi</p>', '')).toBe('<p>Hi</p>');
    // The "View in browser" line goes after it, so the inbox still shows the preview text first.
    const withLine = withWebVersionLine({ subject: '', html, text: '' }).html;
    expect(withLine.indexOf('View in browser')).toBeGreaterThan(withLine.indexOf('Deals for'));
  });

  it('makes the text version from the HTML before adding the preview text, with tags and footer', () => {
    const out = prepareContent({ ...base, preheader: 'Hidden', footerText: 'Thanks for reading.', utmEnabled: true, utmSource: 'news', utmMedium: 'email' }, () => false);
    expect(out.text).toContain('https://shop.example.com/?utm_source=news&utm_medium=email&utm_campaign=spring');
    expect(out.text).toContain('Thanks for reading.');
    expect(out.text).not.toContain('Hidden');
    expect(out.html).toContain('Hidden');
    const written = prepareContent({ ...base, text: 'See https://shop.example.com/', footerText: 'Bye', utmEnabled: true, utmSource: 'news', utmMedium: 'email' }, () => false);
    expect(written.text).toBe('See https://shop.example.com/?utm_source=news&utm_medium=email&utm_campaign=spring\n\nBye\n');
  });
});

describe('pre-send content checks', () => {
  it('warn about subjects', () => {
    const ids = (s: string) => subjectFindings(s).map((f) => f.id);
    expect(ids('Our spring news')).toEqual([]);
    expect(ids('BUY NOW AT OUR SHOP')).toContain('subject_caps');
    expect(ids('Hello {{ NAME }}, news')).not.toContain('subject_caps');
    expect(ids('Wow!!')).toContain('subject_exclamation');
    expect(ids('a'.repeat(70))).toEqual(['subject_length']);
    expect(subjectFindings('a'.repeat(120))[0]?.level).toBe('warn');
    expect(ids('Get it free today')).toContain('subject_spammy');
  });

  it('count pictures without alternative text, not the open-estimate image', () => {
    expect(imagesWithoutAlt('<img src="a.png"><img src="b.png" alt=""><IMG SRC="c.png" ALT="C"><img src="o.gif" width="1" height="1">')).toBe(1);
  });

  it('notice a message that is nearly all pictures', () => {
    expect(textLooksEmpty('', '<img src="a.png">')).toBe(true);
    expect(textLooksEmpty('Hello there, this is our spring newsletter with plenty of words in it to read.', '')).toBe(false);
  });
});

describe('link checks', () => {
  it('refuse private, local and internal hosts before any lookup', () => {
    for (const host of ['127.0.0.1', '10.0.0.8', '192.168.1.1', '169.254.169.254', '[::1]', 'fd00::1', 'localhost', 'redis', 'rspamd-ctl', 'postgres', 'printer.local', 'db.internal']) {
      expect(hostProblem(host), host).not.toBeNull();
    }
    expect(hostProblem('shop.example.com')).toBeNull();
    expect(hostProblem('93.184.216.34')).toBeNull();
    expect(hostProblem('mail.example.org', ['mail.example.org'])).not.toBeNull();
  });
});

describe('spam score', () => {
  it('reads Rspamd /checkv2 answers in plain words', () => {
    const r = readSpamAnswer({
      score: 6.234,
      required_score: 15,
      action: 'add header',
      symbols: { MIME_HTML_ONLY: { name: 'MIME_HTML_ONLY', score: 0.2 }, X_OWN: { name: 'X_OWN', score: 2, description: 'Own rule' }, GOOD: { name: 'GOOD', score: -1 } },
    });
    expect(r).toEqual({
      status: 'ok',
      score: 6.23,
      required: 15,
      action: 'add header',
      symbols: [
        { name: 'X_OWN', score: 2, description: 'Own rule' },
        { name: 'MIME_HTML_ONLY', score: 0.2, description: 'The message has HTML but no plain-text version.' },
      ],
    });
    expect(readSpamAnswer({ nothing: true }).status).toBe('unavailable');
    expect(readSpamAnswer(null).status).toBe('unavailable');
  });
});
