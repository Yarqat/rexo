import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Client, startApp, type TestApp, verifyDomain } from './harness';

const TOKEN = 'internal-test-token-0123456789abcdef0123';
// A 640x480 PNG header (enough for sniffing and the size) plus filler.
const PNG = Buffer.concat([Buffer.from('89504e470d0a1a0a0000000d4948445200000280000001e00806000000', 'hex'), Buffer.alloc(64, 7)]);
const GIF = Buffer.concat([Buffer.from('GIF89a', 'latin1'), Buffer.from([0x20, 0x00, 0x10, 0x00]), Buffer.alloc(16)]);

/** Pictures for designed automatic replies, uploaded by webmail through the internal API. */
describe('automatic reply pictures', () => {
  let t: TestApp;
  let owner: Client;
  let hana: { id: string };

  async function upload(mailbox: string | null, body: Buffer, type: string, query = '', token = TOKEN): Promise<{ status: number; body: any }> {
    const headers: Record<string, string> = { 'Content-Type': type, Accept: 'application/json', 'X-Rexo-Internal-Token': token };
    if (mailbox) headers['X-Rexo-Mailbox'] = mailbox;
    const res = await fetch(`${t.baseUrl}/api/v1/internal/reply-images${query}`, { method: 'POST', headers, body: new Uint8Array(body) });
    const text = await res.text();
    try {
      return { status: res.status, body: JSON.parse(text) };
    } catch {
      return { status: res.status, body: text };
    }
  }
  const list = (mailbox: string) => t.client().get('/internal/reply-images', { headers: { 'X-Rexo-Internal-Token': TOKEN, 'X-Rexo-Mailbox': mailbox } });

  beforeAll(async () => {
    t = await startApp({ REXO_INTERNAL_TOKEN: TOKEN });
    owner = await t.bootstrap();
    const org = (await owner.get('/organizations')).body.items[0].id;
    const domain = (await owner.post('/domains', { organizationId: org, name: 'example.org' })).body;
    await verifyDomain(t, owner, domain);
    hana = (await owner.post('/mailboxes', { domainId: domain.id, localPart: 'hana', password: 'hana-password-123' })).body;
    await owner.post('/mailboxes', { domainId: domain.id, localPart: 'omar', password: 'omar-password-123' });
  });
  afterAll(async () => {
    await t.close();
  });

  it('stores a picture and serves it publicly at an unguessable address', async () => {
    const res = await upload('hana@example.org', PNG, 'image/png', '?fileName=logo.png');
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body).toMatchObject({ contentType: 'image/png', width: 640, height: 480, fileName: 'logo.png' });
    expect(res.body.url).toMatch(/\/api\/v1\/public\/campaigns\/i\/[A-Za-z0-9_-]{43}\.png$/);
    const path = new URL(res.body.url).pathname;
    const served = await fetch(`${t.baseUrl}${path}`);
    expect(served.status).toBe(200);
    expect(served.headers.get('content-type')).toBe('image/png');
    expect(Buffer.from(await served.arrayBuffer()).equals(PNG)).toBe(true);
    // The same picture again is the same upload.
    expect((await upload('hana@example.org', PNG, 'image/png')).body.id).toBe(res.body.id);
    const audit = await t.db.auditEvent.findFirst({ where: { action: 'mail_rules.reply_image.upload' } });
    expect(audit).toMatchObject({ actor: 'hana@example.org', target: 'logo.png' });
  });

  it('lists only the mailbox’s own pictures', async () => {
    await upload('omar@example.org', GIF, 'image/gif');
    expect((await list('hana@example.org')).body.items.map((i: { contentType: string }) => i.contentType)).toEqual(['image/png']);
    expect((await list('omar@example.org')).body.items.map((i: { contentType: string }) => i.contentType)).toEqual(['image/gif']);
    // They are not in the organisation's campaign picture library.
    expect((await owner.get('/campaign-images')).body.total).toBe(0);
    const rows = await t.db.campaignImage.findMany({ select: { createdBy: true }, orderBy: { createdBy: 'asc' } });
    expect(rows.map((r) => r.createdBy)).toEqual(['reply:hana@example.org', 'reply:omar@example.org']);
  });

  it('refuses what is not a picture, a picture that is too large, and requests not from webmail', async () => {
    expect((await upload('hana@example.org', Buffer.from('<svg></svg>'), 'image/svg+xml')).status).toBe(415);
    expect((await upload('hana@example.org', Buffer.concat([PNG, Buffer.alloc(2 * 1024 * 1024)]), 'image/png')).status).toBe(413);
    expect((await upload('hana@example.org', PNG, 'image/png', '', 'wrong-token-0123456789abcdef0123456789')).status).toBe(401);
    expect((await upload(null, PNG, 'image/png')).status).toBe(401);
  });

  it('follows the webmail sign-in switch', async () => {
    await owner.patch(`/mailboxes/${hana.id}`, { loginWebmail: false });
    expect((await upload('hana@example.org', GIF, 'image/gif')).status).toBe(403);
    await owner.patch(`/mailboxes/${hana.id}`, { loginWebmail: true });
  });
});
