import { describe, expect, it } from 'vitest';
import { providerOf } from '../../src/campaigns/lib/addresses';
import { BURST_LINKS, classifyAgent, clickVerdict, isBurst, openVerdict, reportProviderOf, tooSoon } from '../../src/campaigns/lib/agents';
import { renderFor, withWebVersionLine } from '../../src/campaigns/lib/render';
import { csvCell, csvLine, dayKeys, exportFileName, recipientState } from '../../src/campaigns/lib/report';
import { campaignIdsOf, cleanCondition, conditionSql, usesEngagement } from '../../src/campaigns/lib/segments';
import { clickMap, WEB_VERSION_CSP, webPage } from '../../src/campaigns/lib/web-version';

const UA = {
  appleMailMac: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)',
  appleMailIphone: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148',
  safariMac: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Safari/605.1.15',
  chromeWindows: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  chromeAndroid: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
  outlookDesktop: 'Microsoft Office/16.0 (Windows NT 10.0; Microsoft Outlook 16.0.17328; Pro)',
  thunderbird: 'Mozilla/5.0 (X11; Linux x86_64; rv:115.0) Gecko/20100101 Thunderbird/115.9.0',
  gmailProxy: 'Mozilla/5.0 (Windows NT 5.1; rv:11.0) Gecko Firefox/11.0 (via ggpht.com GoogleImageProxy)',
  yahooProxy: 'YahooMailProxy; https://help.yahoo.com/kb/yahoo-mail-proxy-SLN28749.html',
  barracuda: 'Mozilla/5.0 (compatible; Barracuda Sentinel)',
  python: 'python-requests/2.31.0',
  googlebot: 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)',
};

describe('mail apps and systems from the user agent', () => {
  it('recognises common mail apps and systems', () => {
    expect(classifyAgent(UA.appleMailMac)).toMatchObject({ client: 'apple_mail', os: 'macos', scanner: false, applePrivacy: false });
    expect(classifyAgent(UA.appleMailIphone)).toMatchObject({ client: 'apple_mail', os: 'ios' });
    expect(classifyAgent(UA.safariMac)).toMatchObject({ client: 'browser', os: 'macos' });
    expect(classifyAgent(UA.chromeWindows)).toMatchObject({ client: 'browser', os: 'windows' });
    expect(classifyAgent(UA.chromeAndroid)).toMatchObject({ client: 'browser', os: 'android' });
    expect(classifyAgent(UA.outlookDesktop)).toMatchObject({ client: 'outlook', os: 'windows' });
    expect(classifyAgent(UA.thunderbird)).toMatchObject({ client: 'thunderbird', os: 'linux' });
    expect(classifyAgent('')).toMatchObject({ client: 'unknown', os: 'unknown' });
    expect(classifyAgent('SomethingElse/1.0')).toMatchObject({ client: 'other', os: 'other' });
  });

  it('spots image proxies and Apple Mail Privacy Protection', () => {
    expect(classifyAgent(UA.gmailProxy)).toMatchObject({ client: 'gmail', imageProxy: true });
    expect(classifyAgent(UA.chromeWindows, '66.102.8.10')).toMatchObject({ client: 'gmail', imageProxy: true });
    expect(classifyAgent(UA.yahooProxy)).toMatchObject({ client: 'yahoo', imageProxy: true });
    expect(classifyAgent('Mozilla/5.0', '203.0.113.5')).toMatchObject({ client: 'apple_mail', applePrivacy: true });
    expect(classifyAgent(UA.appleMailMac, '17.58.1.20')).toMatchObject({ applePrivacy: true });
    expect(classifyAgent(UA.appleMailMac, '::ffff:17.58.1.20')).toMatchObject({ applePrivacy: true });
    expect(classifyAgent(UA.appleMailMac, '203.0.113.5')).toMatchObject({ applePrivacy: false });
  });

  it('spots security scanners and scripts', () => {
    for (const ua of [UA.barracuda, UA.python, UA.googlebot, 'curl/8.4.0', 'Go-http-client/1.1', 'Mozilla/5.0 HeadlessChrome/120']) {
      expect(classifyAgent(ua).scanner, ua).toBe(true);
    }
    for (const ua of [UA.appleMailMac, UA.chromeWindows, UA.outlookDesktop, UA.thunderbird]) expect(classifyAgent(ua).scanner, ua).toBe(false);
  });
});

describe('machine opens and clicks', () => {
  const sentAt = new Date('2026-12-18T10:00:00Z');
  const timing = { sentAt, deliveredAt: null };
  const later = new Date('2026-12-18T11:00:00Z');
  const soon = new Date(sentAt.getTime() + 5_000);

  it('counts an open as automatic for Apple privacy, scanners and fetches right after sending', () => {
    expect(openVerdict(classifyAgent(UA.appleMailMac), later, timing)).toEqual({ machine: false, reason: '' });
    expect(openVerdict(classifyAgent('Mozilla/5.0', '17.1.1.1'), later, timing)).toEqual({ machine: true, reason: 'apple_privacy' });
    expect(openVerdict(classifyAgent(UA.barracuda), later, timing)).toEqual({ machine: true, reason: 'scanner' });
    expect(openVerdict(classifyAgent(UA.appleMailMac), soon, timing)).toEqual({ machine: true, reason: 'too_soon' });
    // An image proxy fetching later is the person opening; right after delivery it is a prefetch.
    expect(openVerdict(classifyAgent(UA.gmailProxy), later, timing)).toEqual({ machine: false, reason: '' });
    expect(openVerdict(classifyAgent(UA.gmailProxy), soon, timing)).toEqual({ machine: true, reason: 'image_proxy' });
  });

  it('counts a click as automatic for scanners, HEAD requests and clicks right after delivery', () => {
    expect(clickVerdict(classifyAgent(UA.chromeWindows), later, timing)).toEqual({ machine: false, reason: '' });
    expect(clickVerdict(classifyAgent(UA.chromeWindows), later, timing, 'HEAD')).toEqual({ machine: true, reason: 'scanner' });
    expect(clickVerdict(classifyAgent(UA.python), later, timing)).toEqual({ machine: true, reason: 'scanner' });
    expect(clickVerdict(classifyAgent(UA.chromeWindows), soon, timing)).toEqual({ machine: true, reason: 'too_soon' });
    const delivered = { sentAt, deliveredAt: new Date('2026-12-18T10:30:00Z') };
    expect(tooSoon(new Date('2026-12-18T10:30:10Z'), delivered)).toBe(true);
    expect(tooSoon(new Date('2026-12-18T10:31:00Z'), delivered)).toBe(false);
    expect(tooSoon(later, { sentAt: null, deliveredAt: null })).toBe(false);
  });

  it('calls many different links within seconds a burst', () => {
    const at = new Date('2026-12-18T11:00:05Z');
    const recent = [
      { linkIdx: 0, at: new Date('2026-12-18T11:00:02Z') },
      { linkIdx: 1, at: new Date('2026-12-18T11:00:04Z') },
    ];
    expect(BURST_LINKS).toBe(3);
    expect(isBurst(recent, 2, at)).toBe(true);
    expect(isBurst(recent, 1, at)).toBe(false);
    expect(isBurst([{ linkIdx: 0, at: new Date('2026-12-18T10:59:00Z') }, ...recent.slice(1)], 2, at)).toBe(false);
  });
});

describe('providers in reports', () => {
  it('matches the engine and adds iCloud', () => {
    for (const email of ['a@gmail.com', 'a@googlemail.com', 'a@hotmail.co.uk', 'a@outlook.com', 'a@yahoo.co.jp', 'a@aol.com', 'a@verizon.net', 'a@example.com']) {
      expect(reportProviderOf(email)).toBe(providerOf(email));
    }
    expect(reportProviderOf('a@icloud.com')).toBe('icloud');
    expect(reportProviderOf('a@me.com')).toBe('icloud');
    expect(reportProviderOf('a@MAC.com')).toBe('icloud');
  });
});

describe('report helpers', () => {
  const base = { status: 'sent', delivery: 'pending', bounceType: null, openCount: 0, clickCount: 0, unsubscribedAt: null, complainedAt: null };
  it('says where each recipient got to', () => {
    expect(recipientState(base)).toBe('sent');
    expect(recipientState({ ...base, delivery: 'delivered' })).toBe('delivered');
    expect(recipientState({ ...base, delivery: 'delivered', openCount: 2 })).toBe('opened');
    expect(recipientState({ ...base, openCount: 2, clickCount: 1 })).toBe('clicked');
    expect(recipientState({ ...base, clickCount: 1, unsubscribedAt: new Date() })).toBe('unsubscribed');
    expect(recipientState({ ...base, unsubscribedAt: new Date(), complainedAt: new Date() })).toBe('complained');
    expect(recipientState({ ...base, delivery: 'bounced', bounceType: 'hard' })).toBe('bounced_hard');
    expect(recipientState({ ...base, delivery: 'bounced' })).toBe('bounced_soft');
    expect(recipientState({ ...base, status: 'held' })).toBe('held');
    expect(recipientState({ ...base, status: 'queued' })).toBe('queued');
    expect(recipientState({ ...base, status: 'failed' })).toBe('failed');
  });

  it('writes CSV that spreadsheets read as text', () => {
    expect(csvCell('plain')).toBe('plain');
    expect(csvCell('a,b')).toBe('"a,b"');
    expect(csvCell('say "hi"')).toBe('"say ""hi"""');
    expect(csvCell('=SUM(A1)')).toBe("'=SUM(A1)");
    expect(csvCell('+1 555')).toBe("'+1 555");
    expect(csvCell('-x')).toBe("'-x");
    expect(csvCell('@cmd')).toBe("'@cmd");
    expect(csvCell(-3)).toBe('-3');
    expect(csvCell(null)).toBe('');
    expect(csvCell(new Date('2026-12-18T00:00:00Z'))).toBe('2026-12-18T00:00:00.000Z');
    expect(csvLine(['a', 1, null, 'line\nbreak'])).toBe('a,1,,"line\nbreak"\r\n');
  });

  it('lists days and names files safely', () => {
    expect(dayKeys(new Date('2026-12-30T15:00:00Z'), new Date('2027-01-02T01:00:00Z'))).toEqual(['2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02']);
    expect(exportFileName('Dec news: "Best" of 2026!', 'not_opened')).toBe('dec-news-best-of-2026-recipients-not-opened.csv');
    expect(exportFileName('***', undefined)).toBe('campaign-recipients.csv');
  });
});

describe('web version', () => {
  const ctx = { email: 'ana@example.com', name: 'Ana', fields: {}, unsubscribeUrl: 'https://x/u', postalAddress: '1 Street', listName: 'News', webVersionUrl: 'https://x/v/abc' };

  it('adds a "View in browser" line unless the message has its own link', () => {
    const out = renderFor({ subject: 'S', html: '<html><body><p>Hi</p></body></html>', text: 'Hi' }, ctx, { webVersionLine: true });
    expect(out.html).toMatch(/<body><p[^>]*><a href="https:\/\/x\/v\/abc"[^>]*>View in browser<\/a><\/p><p>Hi/);
    expect(out.text.startsWith('View in browser: https://x/v/abc\n\nHi')).toBe(true);
    const own = renderFor({ subject: 'S', html: '<p><a href="{{ web_version_url }}">Web</a></p>', text: 'Web: {{web_version_url}}' }, ctx, { webVersionLine: true });
    expect(own.html).not.toContain('View in browser');
    expect(own.html).toContain('href="https://x/v/abc"');
    expect(own.text).toBe('Web: https://x/v/abc\n\n--\nYou are receiving this because you subscribed to News.\nUnsubscribe: https://x/u\n1 Street\n');
    expect(renderFor({ subject: 'S', html: '<p>Hi</p>', text: '' }, ctx).html).not.toContain('View in browser');
    expect(withWebVersionLine({ subject: 'S', html: '<p>x</p>', text: 'x' }).html.startsWith('<p style')).toBe(true);
  });

  it('wraps a fragment in a page and keeps a whole document', () => {
    expect(webPage('Hello <you>', '<p>Hi</p>')).toContain('<title>Hello &lt;you&gt;</title>');
    expect(webPage('S', '<html><head><title>T</title></head><body>x</body></html>')).toContain('<head><meta name="robots" content="noindex"><title>T</title>');
    expect(WEB_VERSION_CSP).toContain('sandbox');
    expect(WEB_VERSION_CSP).not.toContain('script-src');
  });

  it('labels links on the click map with their share', () => {
    const html = '<p><a href="https://e.com/a?x=1&amp;y=2">A</a> and <a class="b" href="https://e.com/b">B</a> and <a href="https://e.com/c">C</a></p>';
    const out = clickMap(html, [
      { url: 'https://e.com/a?x=1&y=2', clicks: 3 },
      { url: 'https://e.com/b', clicks: 1 },
    ]);
    expect(out).toContain('A</a><span title="75% of clicks (3)"');
    expect(out).toContain('B</a><span title="25% of clicks (1)"');
    expect(out).toContain('<a href="https://e.com/c">C</a></p>');
    expect(clickMap(html, [{ url: 'https://e.com/b', clicks: 0 }])).toContain('0%');
  });
});

describe('segments: activity in one campaign', () => {
  const id = '6f1c2b0e-8a3d-4b7e-9c1f-2d3e4f5a6b7c';
  it('takes a campaign id and one of the activities', () => {
    expect(cleanCondition({ field: 'campaign', op: 'not_opened', value: id.toUpperCase() })).toEqual({ ok: true, value: { field: 'campaign', op: 'not_opened', value: id } });
    expect(cleanCondition({ field: 'campaign', op: 'not_opened', value: 'x' })).toEqual({ ok: false, message: 'Choose the campaign.' });
    expect(cleanCondition({ field: 'campaign', op: 'loved', value: id })).toMatchObject({ ok: false });
  });

  it('becomes SQL on that campaign only, and counts as engagement', () => {
    const sql = conditionSql({ field: 'campaign', op: 'not_clicked', value: id }, new Date());
    expect(sql.sql).toContain('m.campaign_id = ?::uuid AND m.organization_id = s.organization_id');
    expect(sql.sql).toContain("m.status = 'sent' AND m.click_count = 0");
    expect(sql.values).toEqual([id]);
    const rule = { match: 'all' as const, conditions: [{ field: 'campaign' as const, op: 'opened', value: id }, { field: 'email' as const, op: 'is', value: 'a@b.c' }] };
    expect(usesEngagement(rule)).toBe(true);
    expect(campaignIdsOf(rule)).toEqual([id]);
  });
});
