import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Client, OWNER, PUBLIC_IP, startApp, type TestApp, verifyDomain } from './harness';
import { SmtpSink } from './smtp-sink';

async function until(check: () => Promise<boolean>, what: string, timeoutMs = 20000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}.`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

/**
 * multi-ip: the server's addresses, pools and assignments through the API,
 * the SQL Postfix asks (run as the read-only mail role, the way Postfix
 * connects), and the bridge to the host.
 */

const TWO = '198.51.100.7';
const THREE = '198.51.100.8';

function put(client: Client, route: string, body: unknown) {
  return client.request('PUT', route, { body });
}

function ipsJson(addresses: string[]): string {
  return JSON.stringify({
    version: 1,
    detectedAt: '2026-12-19T10:00:00Z',
    primary: PUBLIC_IP,
    addresses: addresses.map((address) => ({ address, family: 4, interface: 'eth0', primary: address === PUBLIC_IP })),
  });
}

describe('multi-ip', () => {
  let t: TestApp;
  let owner: Client;
  let hostDir: string;
  let requestDir: string;
  let orgA: string;
  let orgB: string;
  let domain: { id: string; name: string; verificationToken: string };
  let other: { id: string; name: string; verificationToken: string };
  let primaryId: string;
  let twoId: string;
  let threeId: string;
  let poolId: string;
  let sink: SmtpSink;

  const senderIp = async (local: string, dom: string): Promise<string | null> => {
    const rows = await t.mailDb.$queryRaw<Array<{ ip: string | null }>>`SELECT ip FROM mail_sender_ip(${local}, ${dom}) AS t(ip)`;
    return rows[0]?.ip ?? null;
  };

  beforeAll(async () => {
    hostDir = await mkdtemp(path.join(tmpdir(), 'rexo-host-net-'));
    requestDir = path.join(hostDir, 'request');
    await mkdir(requestDir);
    await writeFile(path.join(hostDir, 'version.json'), JSON.stringify({ version: 'v1.2.0', updater: 'systemd', source: 'release', signed: true }));
    await writeFile(path.join(hostDir, 'ips.json'), ipsJson([PUBLIC_IP, TWO, THREE]));
    sink = new SmtpSink();
    await sink.start();
    t = await startApp({ REXO_HOST_DIR: hostDir, REXO_HOST_REQUEST_DIR: requestDir, REXO_CAMPAIGNS_SMTP_ADDR: sink.addr, REXO_CAMPAIGNS_ENGINE_TIMER: '0' });
    owner = await t.bootstrap();
    orgA = (await owner.get('/organizations')).body.items[0].id;
    orgB = (await owner.post('/organizations', { name: 'Bravo' })).body.id;
    domain = (await owner.post('/domains', { organizationId: orgA, name: 'example.org' })).body;
    other = (await owner.post('/domains', { organizationId: orgB, name: 'example.com' })).body;
    await verifyDomain(t, owner, domain);
    await verifyDomain(t, owner, other);
  });

  afterAll(async () => {
    await t.close();
    await sink.stop();
    await rm(hostDir, { recursive: true, force: true });
  });

  it('starts from the main address, as the server default, and lists what the host found', async () => {
    const res = await owner.get('/network');
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.ips).toHaveLength(1);
    const main = res.body.ips[0];
    expect(main).toMatchObject({ address: PUBLIC_IP, primary: true, isDefault: true, enabled: true, acceptIncoming: true, heloName: 'mail.example.org', live: true, presentOnHost: true });
    primaryId = main.id;
    expect(res.body.detected.map((d: { address: string; configured: boolean }) => `${d.address}:${d.configured}`)).toEqual([`${PUBLIC_IP}:true`, `${TWO}:false`, `${THREE}:false`]);
    expect(res.body.apply).toMatchObject({ state: 'idle', changesWaiting: false, available: true, mode: 'systemd' });
    // Opening the page twice adds nothing.
    expect((await owner.get('/network')).body.ips).toHaveLength(1);
  });

  it('adds addresses only when they are public, on this host and have a HELO name', async () => {
    const cases: Array<[Record<string, unknown>, number, string]> = [
      [{ address: '10.0.0.5', heloName: 'x.example.org' }, 400, 'private'],
      [{ address: '198.51.100.99', heloName: 'x.example.org' }, 400, 'not found on this server'],
      [{ address: 'nonsense' }, 400, 'valid'],
      [{ address: TWO }, 400, 'valid'],
      [{ address: TWO, heloName: 'localhost' }, 400, 'valid'],
      [{ address: TWO, heloName: 'mail2.example.org; rm -rf /' }, 400, 'valid'],
      [{ address: PUBLIC_IP, heloName: 'x.example.org' }, 409, 'already'],
    ];
    for (const [body, status, text] of cases) {
      const res = await owner.post('/network/ips', body);
      expect(res.status, JSON.stringify(body)).toBe(status);
      expect(JSON.stringify(res.body).toLowerCase()).toContain(text);
    }
    const two = await owner.post('/network/ips', { address: TWO, label: 'Second', heloName: 'Mail2.Example.org.', purpose: 'general' });
    expect(two.status, JSON.stringify(two.body)).toBe(201);
    expect(two.body).toMatchObject({ address: TWO, heloName: 'mail2.example.org', primary: false, isDefault: false, isNew: true, live: null });
    twoId = two.body.id;
    const three = await owner.post('/network/ips', { address: THREE, label: 'News', heloName: 'news-out.example.org', purpose: 'campaigns', acceptIncoming: false });
    expect(three.status).toBe(201);
    threeId = three.body.id;
    const audit = await t.db.auditEvent.findMany({ where: { action: 'network.ip_create' }, orderBy: { at: 'asc' } });
    expect(audit.map((a) => a.target)).toEqual([TWO, THREE]);
  });

  it('keeps pools from ever being empty and the default always sending', async () => {
    expect((await owner.post('/network/pools', { name: 'Newsletters', ipIds: [twoId] })).status).toBe(400);
    expect((await owner.post('/network/pools', { name: 'Newsletters', ipIds: [] })).status).toBe(400);
    const pool = await owner.post('/network/pools', { name: 'Newsletters', rotate: true, ipIds: [threeId] });
    expect(pool.status, JSON.stringify(pool.body)).toBe(201);
    poolId = pool.body.id;
    expect((await owner.post('/network/pools', { name: 'Newsletters', ipIds: [threeId] })).status).toBe(409);

    const off = await owner.patch(`/network/ips/${threeId}`, { enabled: false });
    expect(off.status).toBe(409);
    expect(off.body.error.code).toBe('pool_empty');
    expect((await owner.patch(`/network/ips/${threeId}`, { purpose: 'general' })).body.error.code).toBe('pool_empty');
    expect((await owner.delete(`/network/ips/${threeId}`)).body.error.code).toBe('pool_empty');

    expect((await owner.post(`/network/ips/${threeId}/default`)).body.error.code).toBe('default_ip');
    expect((await owner.patch(`/network/ips/${primaryId}`, { enabled: false })).body.error.code).toBe('default_ip');
    expect((await owner.delete(`/network/ips/${primaryId}`)).body.error.code).toBe('primary_ip');
    expect((await owner.patch(`/network/ips/${primaryId}`, { acceptIncoming: false })).status).toBe(400);
    expect((await owner.patch(`/network/ips/${primaryId}`, { heloName: 'other.example.org' })).status).toBe(400);

    // Moving the default works, and only one address is ever the default.
    expect((await owner.post(`/network/ips/${twoId}/default`)).body.isDefault).toBe(true);
    expect(await t.db.serverIp.count({ where: { isDefault: true } })).toBe(1);
    expect((await owner.delete(`/network/ips/${twoId}`)).body.error.code).toBe('default_ip');
    expect((await owner.post(`/network/ips/${primaryId}/default`)).status).toBe(200);
  });

  it('assigns organisations, domains and campaigns, refusing addresses of the wrong purpose', async () => {
    expect((await put(owner,`/network/domains/${domain.id}`, { ipId: threeId })).status).toBe(400);
    expect((await put(owner,`/network/domains/${domain.id}`, { ipId: 'not-a-uuid' })).status).toBe(400);
    const org = await put(owner,`/network/organizations/${orgA}`, { ipId: twoId });
    expect(org.status).toBe(200);
    expect(org.body).toMatchObject({ ipId: twoId, effectiveAddress: TWO, effectiveFrom: 'organization' });
    const dom = await owner.get(`/network/domains/${domain.id}`);
    expect(dom.body).toMatchObject({ ipId: null, effectiveAddress: TWO, effectiveFrom: 'organization', relay: null });
    // Assigned addresses cannot be switched to campaigns only.
    expect((await owner.patch(`/network/ips/${twoId}`, { purpose: 'campaigns' })).body.error.code).toBe('ip_assigned');
    const overview = (await owner.get('/network')).body;
    expect(overview.domains.find((d: { id: string }) => d.id === domain.id)).toMatchObject({ effectiveAddress: TWO, effectiveFrom: 'organization' });
    expect(overview.domains.find((d: { id: string }) => d.id === other.id)).toMatchObject({ effectiveAddress: PUBLIC_IP, effectiveFrom: 'default' });
    expect(await t.db.auditEvent.count({ where: { action: 'network.assign_organization' } })).toBe(1);
  });

  describe('what Postfix sees (as the mail role)', () => {
    it('resolves domain, then organisation, then nothing (the server default)', async () => {
      // example.org: no choice of its own, its organisation sends from TWO.
      expect(await senderIp('hana', 'example.org')).toBe(TWO);
      expect(await senderIp('hana', 'EXAMPLE.ORG')).toBe(TWO);
      // The domain's own choice wins over the organisation's.
      await put(owner,`/network/domains/${domain.id}`, { ipId: primaryId });
      expect(await senderIp('hana', 'example.org')).toBe(PUBLIC_IP);
      await put(owner,`/network/domains/${domain.id}`, { ipId: null });
      expect(await senderIp('hana', 'example.org')).toBe(TWO);
      // example.com has no choice anywhere: no row, so Postfix's default transport is used.
      expect(await senderIp('omar', 'example.com')).toBeNull();
      // Domains this server does not host, and the null sender.
      expect(await senderIp('someone', 'gmail.com')).toBeNull();
      expect(await senderIp('', '')).toBeNull();
      // An address that is turned off is skipped (the organisation's falls to the default).
      await t.db.serverIp.update({ where: { id: twoId }, data: { enabled: false } });
      expect(await senderIp('hana', 'example.org')).toBeNull();
      await t.db.serverIp.update({ where: { id: twoId }, data: { enabled: true } });
    });

    it('sends a campaign message from the address the API picked, and its sending subdomain like its parent', async () => {
      const sending = (await owner.post('/sending-domains', { parentDomainId: domain.id, name: 'news' })).body;
      const list = (await owner.post('/campaign-lists', { name: 'Customers', sendingDomainId: sending.id, fromName: 'News', postalAddress: '1 Example Street' })).body;
      const campaign = (await owner.post('/campaigns', { name: 'Winter', listId: list.id, sendingDomainId: sending.id, subject: 'Hi', html: '<p>x</p>', fromLocalPart: 'news' })).body;
      expect(campaign.id).toBeTruthy();
      // Test sends and confirmations (bounces+system@) follow the parent domain.
      expect(await senderIp('bounces+system', 'news.example.org')).toBe(TWO);

      const assigned = await put(owner,`/network/campaigns/${campaign.id}`, { poolId });
      expect(assigned.body).toMatchObject({ poolId, effectiveFrom: 'pool' });
      const msg = await t.db.campaignMessage.create({ data: { campaignId: campaign.id, organizationId: orgA, email: 'ana@example.com', provider: 'other', sendIp: THREE } });
      const token = `bounces+${msg.id.replace(/-/g, '')}${'a'.repeat(12)}`;
      expect(await senderIp(token, 'news.example.org')).toBe(THREE);
      // Upper case (some servers change it) still matches; a broken token falls back to the domain.
      expect(await senderIp(token.toUpperCase(), 'news.example.org')).toBe(THREE);
      expect(await senderIp(`bounces+${'g'.repeat(44)}`, 'news.example.org')).toBe(TWO);
      expect(await senderIp(`bounces+${'0'.repeat(44)}`, 'news.example.org')).toBe(TWO);
      expect(await senderIp("bounces+'; DROP TABLE domains; --", 'news.example.org')).toBe(TWO);
      // A pick whose address was turned off is not used.
      await t.db.campaignMessage.update({ where: { id: msg.id }, data: { sendIp: TWO } });
      expect(await senderIp(token, 'news.example.org')).toBe(TWO);
      await t.db.campaignMessage.update({ where: { id: msg.id }, data: { sendIp: '192.0.2.200' } });
      expect(await senderIp(token, 'news.example.org')).toBe(TWO);

      // The sending subdomain's DNS check asks for the pool's address in SPF.
      t.dns.txtRecords.set('news.example.org', ['v=spf1 mx ~all']);
      const checked = (await owner.post(`/sending-domains/${sending.id}/check`)).body;
      const spf = checked.dnsRecords.find((r: { type: string }) => r.type === 'SPF');
      expect(spf.expected).toContain(`ip4:${THREE}`);
      expect(spf.status).toBe('mismatch');

      // Deleting the pool is refused while a scheduled campaign uses it.
      await t.db.campaign.update({ where: { id: campaign.id }, data: { status: 'scheduled' } });
      expect((await owner.delete(`/network/pools/${poolId}`)).body.error.code).toBe('pool_in_use');
      await t.db.campaign.update({ where: { id: campaign.id }, data: { status: 'draft' } });
    });

    it('gives the mail role nothing but the function', async () => {
      for (const table of ['server_ips', 'ip_pools', 'ip_pool_members', 'campaign_messages']) {
        await expect(t.mailDb.$queryRawUnsafe(`SELECT * FROM ${table} LIMIT 1`), table).rejects.toThrow(/permission denied/);
      }
      await expect(t.mailDb.$queryRawUnsafe('SELECT * FROM host_network_config()')).rejects.toThrow(/permission denied/);
    });
  });

  it('asks for the address in SPF on the domain DNS page', async () => {
    t.dns.txtRecords.set('example.org', ['v=spf1 mx ~all']);
    t.dns.ptrRecords.set(TWO, ['mail2.example.org']);
    const dns = (await owner.get(`/domains/${domain.id}/dns`)).body;
    const spf = dns.records.find((r: { type: string }) => r.type === 'SPF');
    expect(spf).toMatchObject({ status: 'mismatch', expected: `v=spf1 mx ip4:${TWO} ~all` });
    const ptr = dns.records.find((r: { type: string }) => r.type === 'PTR');
    expect(ptr).toMatchObject({ status: 'ok', expected: 'mail2.example.org' });
    // A domain on the default address keeps the usual advice.
    t.dns.txtRecords.set('example.com', ['v=spf1 mx ~all']);
    const plain = (await owner.get(`/domains/${other.id}/dns`)).body;
    expect(plain.records.find((r: { type: string }) => r.type === 'SPF')).toMatchObject({ status: 'ok', expected: 'v=spf1 mx ~all' });
  });

  it('checks an address: reverse DNS, HELO name, SPF and blocklists', async () => {
    t.dns.aRecords.set('mail2.example.org', [TWO]);
    t.dns.aRecords.set(`7.100.51.198.zen.spamhaus.org`, ['127.0.0.3']);
    t.dns.aRecords.set(`7.100.51.198.bl.spamcop.net`, ['127.255.255.254']);
    const res = await owner.post(`/network/ips/${twoId}/check`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.ptr.status).toBe('ok');
    expect(res.body.helo.status).toBe('ok');
    expect(res.body.spf.status).toBe('warn');
    expect(res.body.spfDomains).toEqual([{ domain: 'example.org', via: 'organization', status: 'warn', found: 'v=spf1 mx ~all', suggested: `v=spf1 mx ip4:${TWO} ~all` }]);
    expect(res.body.blocklist.status).toBe('warn');
    const zen = res.body.blocklists.find((b: { id: string }) => b.id === 'spamhaus');
    expect(zen).toMatchObject({ verdict: 'listed' });
    expect(zen.detail).toContain('CSS');
    expect(res.body.blocklists.find((b: { id: string }) => b.id === 'spamcop').verdict).toBe('unknown');
    // At most once a minute.
    expect((await owner.post(`/network/ips/${twoId}/check`)).status).toBe(429);
    // Stored for the page.
    const stored = (await owner.get('/network')).body.ips.find((i: { id: string }) => i.id === twoId);
    expect(stored.health.ptr.status).toBe('ok');
    expect(stored.health.checkedAt).toBeTruthy();
  });

  it('sends a campaign with a rotating pool from each address in turn, and Postfix finds each pick', async () => {
    expect((await owner.patch(`/network/ips/${twoId}`, { purpose: 'both' })).status).toBe(200);
    const pool = (await owner.post('/network/pools', { name: 'Rotation', rotate: true, ipIds: [threeId, twoId] })).body;
    // A sending subdomain of example.com, whose SPF names both addresses.
    const created = (await owner.post('/sending-domains', { parentDomainId: other.id, name: 'bulk' })).body;
    t.dns.mxRecords.set('bulk.example.com', [{ priority: 10, exchange: 'mail.example.org' }]);
    t.dns.txtRecords.set('bulk.example.com', [`v=spf1 mx ip4:${THREE} ip4:${TWO} ~all`]);
    t.dns.txtRecords.set(created.dkimRecord.name, [created.dkimRecord.value]);
    t.dns.txtRecords.set('_dmarc.example.com', ['v=DMARC1; p=none']);
    t.dns.ptrRecords.set(PUBLIC_IP, ['mail.example.org']);
    const list = (await owner.post('/campaign-lists', { name: 'Rotation list', sendingDomainId: created.id, fromName: 'Bulk', postalAddress: '1 Example Street' })).body;
    for (const who of ['ana', 'ben', 'cleo', 'dan']) {
      expect((await owner.post(`/campaign-lists/${list.id}/subscribers`, { email: `${who}@example.net`, consentNote: 'Signed up', consentConfirmed: true })).status).toBe(201);
    }
    const campaign = (await owner.post('/campaigns', { name: 'Rotation', listId: list.id, sendingDomainId: created.id, subject: 'Hello', fromLocalPart: 'news', html: '<p>Hi</p>' })).body;
    await put(owner, `/network/campaigns/${campaign.id}`, { poolId: pool.id });
    // Its DNS check runs after the pool is chosen, so the pool's addresses are expected in SPF.
    const checked = (await owner.post(`/sending-domains/${created.id}/check`)).body;
    expect(checked.status, JSON.stringify(checked.dnsRecords)).toBe('verified');
    const scheduled = await owner.post(`/campaigns/${campaign.id}/schedule`, {});
    expect(scheduled.status, JSON.stringify(scheduled.body)).toBe(200);
    await until(async () => (await t.db.campaign.findUniqueOrThrow({ where: { id: campaign.id } })).status === 'sent', 'the campaign to finish');

    const messages = await t.db.campaignMessage.findMany({ where: { campaignId: campaign.id } });
    const counts = new Map<string, number>();
    for (const m of messages) counts.set(m.sendIp ?? 'none', (counts.get(m.sendIp ?? 'none') ?? 0) + 1);
    expect(Object.fromEntries(counts)).toEqual({ [TWO]: 2, [THREE]: 2 });
    // The real envelope senders, looked up the way Postfix does (%u, %d).
    const sent = sink.messages.filter((m) => m.from.endsWith('@bulk.example.com'));
    expect(sent).toHaveLength(4);
    for (const m of sent) {
      const [local = '', dom = ''] = m.from.split('@');
      const row = messages.find((x) => x.email === m.to);
      expect(await senderIp(local, dom), m.to).toBe(row?.sendIp);
    }
  });

  describe('the host bridge', () => {
    it('writes one request file, whose content the host never needs, and shows the status', async () => {
      const lines = (await t.db.$queryRaw<Array<{ line: string }>>`SELECT line FROM host_network_config()`).map((r) => r.line);
      expect(lines).toEqual([`ip|0|${PUBLIC_IP}||1|1|1`, `ip|1|${TWO}|mail2.example.org|1|1|0`, `ip|2|${THREE}|news-out.example.org|1|0|0`]);
      expect((await owner.get('/network/apply')).body.changesWaiting).toBe(true);

      const res = await owner.post('/network/apply');
      expect(res.status, JSON.stringify(res.body)).toBe(202);
      expect(res.body.state).toBe('requested');
      expect(await readdir(requestDir)).toEqual(['network-apply']);
      expect(JSON.parse(await readFile(path.join(requestDir, 'network-apply'), 'utf8'))).toMatchObject({ request: 'network-apply', requestedBy: OWNER.email });
      expect((await owner.post('/network/apply')).status).toBe(409);
      expect((await owner.post('/network/detect')).status).toBe(409);
      expect(await t.db.auditEvent.count({ where: { action: 'network.apply_request' } })).toBe(1);

      // The host picks it up, applies and reports.
      await rm(path.join(requestDir, 'network-apply'));
      await writeFile(
        path.join(hostDir, 'network-status.json'),
        JSON.stringify({
          kind: 'apply',
          state: 'succeeded',
          startedAt: new Date().toISOString(),
          finishedAt: new Date().toISOString(),
          message: 'Applied. Postfix sends from 3 address(es) as set in the admin panel.',
          applied: lines,
          transports: [
            { slot: 0, address: PUBLIC_IP, ok: true, message: 'main address' },
            { slot: 1, address: TWO, ok: true, message: 'sends as mail2.example.org' },
            { slot: 2, address: THREE, ok: false, message: 'The route for this address could not be set up inside the Postfix container.' },
          ],
        }),
      );
      await writeFile(path.join(hostDir, 'network.log'), 'line one\nline two\n');
      const status = (await owner.get('/network/apply')).body;
      expect(status).toMatchObject({ state: 'succeeded', changesWaiting: false, log: ['line one', 'line two'] });
      const ips = (await owner.get('/network')).body.ips;
      expect(ips.find((i: { id: string }) => i.id === twoId)).toMatchObject({ live: true });
      expect(ips.find((i: { id: string }) => i.id === threeId)).toMatchObject({ live: false, liveMessage: expect.stringContaining('route') });

      // A label is not something the host needs; a HELO name is.
      await owner.patch(`/network/ips/${twoId}`, { label: 'Renamed' });
      expect((await owner.get('/network/apply')).body.changesWaiting).toBe(false);
      await owner.patch(`/network/ips/${twoId}`, { heloName: 'out2.example.org' });
      expect((await owner.get('/network/apply')).body.changesWaiting).toBe(true);
    });

    it('says when the host side is missing', async () => {
      await rm(path.join(hostDir, 'ips.json'));
      const res = await owner.post('/network/apply');
      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('host_unavailable');
      await writeFile(path.join(hostDir, 'ips.json'), ipsJson([PUBLIC_IP, TWO, THREE]));
    });

    it('is for the owner only, and Apply only from the admin panel', async () => {
      const created = await owner.post('/admins', { email: 'ada@example.org', name: 'Ada', password: 'org-admin-password-1', roles: [{ role: 'org_admin', organizationId: orgA }] });
      expect(created.status).toBe(201);
      const ada = t.client();
      expect((await ada.login('ada@example.org', 'org-admin-password-1')).status).toBe(200);
      for (const [method, route] of [
        ['GET', '/network'],
        ['GET', `/network/domains/${domain.id}`],
        ['PUT', `/network/organizations/${orgA}`],
        ['POST', '/network/ips'],
        ['POST', '/network/apply'],
      ] as const) {
        expect((await ada.request(method, route, { body: method === 'GET' ? undefined : {} })).status, `${method} ${route}`).toBe(403);
      }
      expect((await t.client().get('/network')).status).toBe(401);
      const token = (await owner.post('/api-tokens', { name: 'script', currentPassword: OWNER.password }, { allowSecrets: true })).body.token;
      const script = t.client();
      script.bearer = token;
      expect((await script.get('/network')).status).toBe(200);
      expect((await script.post('/network/apply')).status).toBe(403);
    });
  });
});
