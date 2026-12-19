import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { emptyDesign, newBlock } from '../../src/campaigns/lib/email-design';
import { PUBLIC_IP, type Client, startApp, type TestApp, verifyDomain } from './harness';
import { SmtpSink } from './smtp-sink';

// A 640x480 PNG header (enough for sniffing and the size) plus filler.
const PNG = Buffer.concat([Buffer.from('89504e470d0a1a0a0000000d4948445200000280000001e00806000000', 'hex'), Buffer.alloc(64, 7)]);
const GIF = Buffer.concat([Buffer.from('GIF89a', 'latin1'), Buffer.from([0x20, 0x00, 0x10, 0x00]), Buffer.alloc(16)]);

describe('campaign designer', () => {
  let t: TestApp;
  let sink: SmtpSink;
  let owner: Client;
  let adminB: Client;
  let orgA: string;
  let orgB: string;
  let listId: string;
  let sendingId: string;

  /** The harness client only sends JSON; uploads send the file itself. */
  async function upload(client: Client | null, body: Buffer, type: string, query = '', csrf = true): Promise<{ status: number; body: any; headers: Headers }> {
    const headers: Record<string, string> = { 'Content-Type': type, Accept: 'application/json' };
    if (client) {
      headers.Cookie = [...client.cookies].map(([k, v]) => `${k}=${v}`).join('; ');
      if (csrf) headers['X-Rexo-CSRF'] = client.cookies.get('rexo_csrf') ?? '';
    }
    const res = await fetch(`${t.baseUrl}/api/v1/campaign-images${query}`, { method: 'POST', headers, body: new Uint8Array(body) });
    const text = await res.text();
    let parsed: unknown = text;
    try {
      parsed = JSON.parse(text);
    } catch {
      // not JSON
    }
    return { status: res.status, body: parsed, headers: res.headers };
  }

  /** A design as the admin panel sends it: these blocks, then the footer. */
  function designWith(blocks: object[]) {
    const base = emptyDesign('foot');
    return { ...base, blocks: [...blocks, ...base.blocks] };
  }

  beforeAll(async () => {
    sink = new SmtpSink();
    await sink.start();
    t = await startApp({ REXO_CAMPAIGNS_SMTP_ADDR: sink.addr, REXO_CAMPAIGNS_ENGINE_TIMER: '0' });
    owner = await t.bootstrap();
    orgA = (await owner.get('/organizations')).body.items[0].id;
    orgB = (await owner.post('/organizations', { name: 'Bravo' })).body.id;
    expect((await owner.post('/admins', { email: 'admin@bravo.example.com', name: 'Bravo admin', password: 'bravo-admin-pass-1', roles: [{ role: 'org_admin', organizationId: orgB }] })).status).toBe(201);
    adminB = t.client();
    expect((await adminB.login('admin@bravo.example.com', 'bravo-admin-pass-1')).status).toBe(200);

    const domain = (await owner.post('/domains', { organizationId: orgA, name: 'example.org' })).body;
    await verifyDomain(t, owner, domain);
    const created = await owner.post('/sending-domains', { parentDomainId: domain.id, name: 'news' });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    sendingId = created.body.id;
    t.dns.mxRecords.set('news.example.org', [{ priority: 10, exchange: 'mail.example.org' }]);
    t.dns.txtRecords.set('news.example.org', ['v=spf1 mx ~all']);
    t.dns.txtRecords.set(created.body.dkimRecord.name, [created.body.dkimRecord.value]);
    t.dns.txtRecords.set('_dmarc.example.org', ['v=DMARC1; p=none']);
    t.dns.ptrRecords.set(PUBLIC_IP, ['mail.example.org']);
    expect((await owner.post(`/sending-domains/${sendingId}/check`)).body.status).toBe('verified');
    const list = await owner.post('/campaign-lists', { name: 'Newsletter', sendingDomainId: sendingId, fromName: 'Example News', postalAddress: '1 Example Street, Example Town' });
    expect(list.status, JSON.stringify(list.body)).toBe(201);
    listId = list.body.id;
    expect((await owner.post(`/campaign-lists/${listId}/subscribers`, { email: 'ana@example.com', name: 'Ana Lima', consentNote: 'Signed up at the shop', consentConfirmed: true })).status).toBe(201);
  });
  afterAll(async () => {
    await t.close();
    await sink.stop();
  });

  describe('images', () => {
    let first: any;

    it('stores an upload in the organisation and serves it publicly at an unguessable address', async () => {
      const res = await upload(owner, PNG, 'image/png', `?organizationId=${orgA}&fileName=hero.png`);
      expect(res.status, JSON.stringify(res.body)).toBe(201);
      first = res.body;
      expect(first).toMatchObject({ organizationId: orgA, contentType: 'image/png', size: PNG.length, width: 640, height: 480, fileName: 'hero.png' });
      expect(first.url).toMatch(new RegExp(`^${t.config.campaigns.publicUrl}/api/v1/public/campaigns/i/[A-Za-z0-9_-]{43}\\.png$`));

      const served = await fetch(first.url.replace(t.config.campaigns.publicUrl, t.baseUrl));
      expect(served.status).toBe(200);
      expect(served.headers.get('content-type')).toBe('image/png');
      expect(served.headers.get('cache-control')).toBe('public, max-age=31536000, immutable');
      expect(served.headers.get('cross-origin-resource-policy')).toBe('cross-origin');
      expect(served.headers.get('x-content-type-options')).toBe('nosniff');
      expect(Buffer.from(await served.arrayBuffer()).equals(PNG)).toBe(true);
      expect(served.headers.get('set-cookie')).toBeNull();
    });

    it('gives the same picture uploaded again the same address', async () => {
      const again = await upload(owner, PNG, 'image/png', `?organizationId=${orgA}`);
      expect(again.status).toBe(201);
      expect(again.body.id).toBe(first.id);
      expect(again.body.url).toBe(first.url);
    });

    it('trusts the file, not the declared type, and only takes PNG, JPEG, GIF and WebP', async () => {
      const gif = await upload(owner, GIF, 'image/png', `?organizationId=${orgA}`);
      expect(gif.status).toBe(201);
      expect(gif.body.contentType).toBe('image/gif');
      expect(gif.body.url).toMatch(/\.gif$/);
      const svg = await upload(owner, Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'), 'image/svg+xml', `?organizationId=${orgA}`);
      expect(svg.status).toBe(415);
      expect(svg.body.error.code).toBe('image_type_not_allowed');
      const html = await upload(owner, Buffer.from('<html><script>alert(1)</script></html>'), 'image/png', `?organizationId=${orgA}`);
      expect(html.status).toBe(415);
      const empty = await upload(owner, Buffer.alloc(0), 'image/png', `?organizationId=${orgA}`);
      expect(empty.status).toBe(400);
    });

    it('refuses files over 2 MB, non-image bodies, missing CSRF headers and anonymous uploads', async () => {
      const big = await upload(owner, Buffer.concat([PNG, Buffer.alloc(2 * 1024 * 1024)]), 'image/png', `?organizationId=${orgA}`);
      expect(big.status).toBe(413);
      expect(big.body.error.code).toBe('image_too_large');
      const form = await upload(owner, PNG, 'application/x-www-form-urlencoded', `?organizationId=${orgA}`);
      expect(form.status).toBe(415);
      expect((await upload(owner, PNG, 'image/png', `?organizationId=${orgA}`, false)).status).toBe(403);
      expect((await upload(null, PNG, 'image/png', `?organizationId=${orgA}`)).status).toBe(401);
      expect(await t.db.campaignImage.count()).toBe(2);
    });

    it('keeps each organisation’s pictures to itself, while the public address works for anyone', async () => {
      const listA = await owner.get(`/campaign-images?organizationId=${orgA}`);
      expect(listA.status).toBe(200);
      expect(listA.body.items.map((i: any) => i.id)).toContain(first.id);
      const listB = await adminB.get('/campaign-images');
      expect(listB.status).toBe(200);
      expect(listB.body.items).toEqual([]);
      expect((await adminB.get(`/campaign-images?organizationId=${orgA}`)).body.items).toEqual([]);
      const intoA = await upload(adminB, PNG, 'image/png', `?organizationId=${orgA}`);
      expect(intoA.status).toBe(404);
      const own = await upload(adminB, PNG, 'image/png');
      expect(own.status).toBe(201);
      expect(own.body.organizationId).toBe(orgB);
      expect(own.body.id).not.toBe(first.id);
      expect(own.body.url).not.toBe(first.url);
    });

    it('answers 404 for unknown addresses and a wrong extension', async () => {
      const token = /i\/([A-Za-z0-9_-]{43})\.png$/.exec(first.url)?.[1] as string;
      const base = `${t.baseUrl}/api/v1/public/campaigns/i`;
      expect((await fetch(`${base}/${token}.gif`)).status).toBe(404);
      expect((await fetch(`${base}/${'a'.repeat(43)}.png`)).status).toBe(404);
      expect((await fetch(`${base}/..%2F..%2Fetc.png`)).status).toBe(404);
      expect((await fetch(`${base}/${token}`)).status).toBe(404);
    });

    it('is not open to domain administrators', async () => {
      const domain = (await owner.get('/domains')).body.items.find((d: { name: string }) => d.name === 'example.org');
      expect((await owner.post('/admins', { email: 'dom@example.org', name: 'Dom', password: 'domain-admin-pass-1', roles: [{ role: 'domain_admin', domainId: domain.id }] })).status).toBe(201);
      const dom = t.client();
      expect((await dom.login('dom@example.org', 'domain-admin-pass-1')).status).toBe(200);
      expect((await dom.get('/campaign-images')).status).toBe(403);
      expect((await upload(dom, PNG, 'image/png')).status).toBe(403);
    });
  });

  describe('designs', () => {
    const blocks = [
      { ...newBlock('heading', 'h'), text: 'Hello {{ first_name | there }}' },
      { ...newBlock('html', 'raw'), html: '<p onclick="steal()">Raw</p><script>alert(1)</script>' },
      { ...newBlock('button', 'btn'), label: 'Shop', url: 'javascript:alert(1)' },
      { ...newBlock('button', 'btn2'), label: 'Read', url: 'https://example.com/read' },
    ];
    let templateId: string;

    it('renders a template’s HTML from its design on the server, ignoring HTML sent with it', async () => {
      const res = await owner.post('/campaign-templates', { organizationId: orgA, name: 'Designed', subject: 'Hi', html: '<p>ignored</p><script>x</script>', design: designWith(blocks) });
      expect(res.status, JSON.stringify(res.body)).toBe(201);
      templateId = res.body.id;
      expect(res.body.html).toMatch(/^<!DOCTYPE html>/);
      expect(res.body.html).not.toContain('ignored');
      expect(res.body.html).not.toMatch(/<script|onclick|javascript:/);
      expect(res.body.html).toContain('<p>Raw</p>');
      expect(res.body.html).toContain('Hello {{ first_name | there }}');
      expect(res.body.html).toContain('{{ unsubscribe_url }}');
      expect(res.body.design.blocks.map((b: any) => b.id)).toEqual(['h', 'raw', 'btn', 'btn2', 'foot']);
      // The design itself is kept as written; only the HTML made from it is cleaned.
      expect(res.body.design.blocks[1].html).toContain('<script>');

      const got = await owner.get(`/campaign-templates/${templateId}`);
      expect(got.body.design).toEqual(res.body.design);
      expect(got.body.html).toBe(res.body.html);
    });

    it('copies a designed template’s design into a new campaign and re-renders on every change', async () => {
      const created = await owner.post('/campaigns', { name: 'From design', listId, sendingDomainId: sendingId, templateId, fromLocalPart: 'news' });
      expect(created.status, JSON.stringify(created.body)).toBe(201);
      const tpl = (await owner.get(`/campaign-templates/${templateId}`)).body;
      expect(created.body.design).toEqual(tpl.design);
      expect(created.body.html).toBe(tpl.html);

      const changed = designWith([{ ...newBlock('text', 'p1'), html: '<p>Changed for {{ name }}</p>' }]);
      const updated = await owner.patch(`/campaigns/${created.body.id}`, { design: changed, html: '<p>not this</p>' });
      expect(updated.status, JSON.stringify(updated.body)).toBe(200);
      expect(updated.body.html).toContain('Changed for {{ name }}</p>');
      expect(updated.body.html).not.toContain('not this');

      const preview = await owner.post(`/campaigns/${created.body.id}/preview`, {});
      expect(preview.status).toBe(200);
      expect(preview.body.unknownTags).toEqual([]);
      expect(preview.body.html).toContain('Changed for Ana Lima');
      expect(preview.body.html).toContain('1 Example Street, Example Town');
      expect(preview.body.html.match(/Unsubscribe/g)).toHaveLength(1);
      expect(preview.body.text).toContain('Changed for Ana Lima');

      // Switching to HTML keeps the HTML and drops the design.
      const html = await owner.patch(`/campaigns/${created.body.id}`, { design: null, html: '<p>Hand written</p>' });
      expect(html.body.design).toBeNull();
      expect(html.body.html).toBe('<p>Hand written</p>');
      const row = await t.db.campaign.findUniqueOrThrow({ where: { id: created.body.id } });
      expect(row.design).toBeNull();
    });

    it('keeps HTML when a campaign is started from a template but given its own HTML', async () => {
      const created = await owner.post('/campaigns', { name: 'Own HTML', listId, sendingDomainId: sendingId, templateId, fromLocalPart: 'news', html: '<p>Mine</p>' });
      expect(created.status).toBe(201);
      expect(created.body.design).toBeNull();
      expect(created.body.html).toBe('<p>Mine</p>');
    });

    it('turns a template back into HTML with design: null', async () => {
      const res = await owner.patch(`/campaign-templates/${templateId}`, { design: null });
      expect(res.status).toBe(200);
      expect(res.body.design).toBeNull();
      expect(res.body.html).toMatch(/^<!DOCTYPE html>/);
    });

    it('refuses things that are not designs and designs that are too large', async () => {
      const notDesign = await owner.post('/campaign-templates', { organizationId: orgA, name: 'Bad', design: { blocks: 'no' } });
      expect(notDesign.status).toBe(400);
      expect(notDesign.body.error.fields.design).toBeTruthy();
      const notObject = await owner.post('/campaign-templates', { organizationId: orgA, name: 'Bad', design: 'x' });
      expect(notObject.status).toBe(400);
      const huge = designWith(Array.from({ length: 30 }, (_, i) => ({ ...newBlock('html', `b${i}`), html: 'x'.repeat(3000) })));
      const tooLarge = await owner.post('/campaign-templates', { organizationId: orgA, name: 'Huge', design: huge });
      expect(tooLarge.status).toBe(400);
      expect(tooLarge.body.error.fields.design).toMatch(/too large/);
    });

    it('keeps another organisation out of a designed template', async () => {
      const res = await owner.post('/campaign-templates', { organizationId: orgA, name: 'Private', design: designWith([]) });
      expect((await adminB.get(`/campaign-templates/${res.body.id}`)).status).toBe(404);
      expect((await adminB.patch(`/campaign-templates/${res.body.id}`, { design: designWith([]) })).status).toBe(404);
    });
  });
});
