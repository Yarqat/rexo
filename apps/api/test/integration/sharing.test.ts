import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Client, QUEUE_AGENT_TOKEN, startApp, type TestApp, verifyDomain } from './harness';

const INTERNAL_TOKEN = 'internal-test-token-0123456789abcdef0123';
const PASSWORD = 'mailbox-password-123';

/** The queue agent's moderation endpoints (GET /held, release, delete), as the Postfix container serves them. */
class FakeHeldQueue {
  server: Server;
  url = '';
  held: Array<Record<string, unknown>> = [];
  calls: string[] = [];

  constructor() {
    this.server = createServer((req, res) => this.handle(req, res));
  }

  private handle(req: IncomingMessage, res: ServerResponse): void {
    const send = (status: number, body: unknown): void => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    if (req.headers.authorization !== `Bearer ${QUEUE_AGENT_TOKEN}`) return send(401, { error: 'unauthorized' });
    const url = req.url ?? '';
    this.calls.push(`${req.method} ${url}`);
    if (req.method === 'GET' && url === '/held') return send(200, this.held);
    const release = /^\/queue\/([A-F0-9]{6,20})\/release$/.exec(url);
    if (req.method === 'POST' && release) {
      const before = this.held.length;
      this.held = this.held.filter((m) => m.queue_id !== release[1]);
      return before === this.held.length ? send(404, { error: 'not found' }) : send(200, { ok: true, id: release[1] });
    }
    const del = /^\/queue\/([A-F0-9]{6,20})$/.exec(url);
    if (req.method === 'DELETE' && del) {
      const before = this.held.length;
      this.held = this.held.filter((m) => m.queue_id !== del[1]);
      return before === this.held.length ? send(404, { error: 'not found' }) : send(200, { ok: true, deleted: 1 });
    }
    if (req.method === 'GET' && url === '/queue') return send(200, []);
    return send(400, { error: 'bad request' });
  }

  async start(): Promise<void> {
    await new Promise<void>((resolve) => this.server.listen(0, '127.0.0.1', resolve));
    this.url = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }

  async stop(): Promise<void> {
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
  }
}

interface Row {
  [key: string]: unknown;
}

/**
 * Shared mailboxes, delegation and groups: the API, and what Postfix and
 * Dovecot see in the views (always read as rexo_mail).
 */
describe('sharing', () => {
  let t: TestApp;
  let agent: FakeHeldQueue;
  let owner: Client;
  let adminB: Client;
  let orgA: string;
  let orgB: string;
  let domainA: { id: string; name: string; verificationToken: string };
  let domainA2: { id: string; name: string; verificationToken: string };
  let domainB: { id: string; name: string; verificationToken: string };
  const ids: Record<string, string> = {};

  const mail = <T extends Row>(sql: string): Promise<T[]> => t.mailDb.$queryRawUnsafe<T[]>(sql);
  const senders = async (filter: string): Promise<string[]> =>
    (await mail<{ sender: string; login: string }>(`SELECT sender, login FROM mail_sender_logins WHERE ${filter} ORDER BY sender, login`)).map(
      (r) => `${r.sender} as ${r.login}`,
    );
  const acl = async (): Promise<string[]> =>
    (await mail<{ owner: string; grantee: string; rights: string }>(`SELECT owner, grantee, rights FROM mail_acl ORDER BY owner, grantee`)).map(
      (r) => `${r.owner} ${r.grantee} ${r.rights}`,
    );
  const internal = (address: string) => {
    const c = t.client();
    const headers = { 'X-Rexo-Internal-Token': INTERNAL_TOKEN, 'X-Rexo-Mailbox': address };
    return {
      get: (route: string) => c.get(`/internal/sharing${route}`, { headers }),
      post: (route: string, body?: unknown) => c.post(`/internal/sharing${route}`, body, { headers }),
      patch: (route: string, body?: unknown) => c.patch(`/internal/sharing${route}`, body, { headers }),
      delete: (route: string) => c.delete(`/internal/sharing${route}`, { headers }),
    };
  };
  /** What the Postfix policy service decides, using the same query it runs. */
  const decide = async (recipient: string, sender: string, login = ''): Promise<string> => {
    const domain = sender.includes('@') ? `@${sender.slice(sender.lastIndexOf('@') + 1)}` : '';
    const rows = await t.mailDb.$queryRaw<Array<{ policy: string; moderated: boolean; allowed: boolean; moderator: boolean }>>`
      SELECT p.policy, p.moderated,
        EXISTS (SELECT 1 FROM mail_group_senders s WHERE s.address = p.address AND s.sender IN (${sender}, ${domain})) AS allowed,
        EXISTS (SELECT 1 FROM mail_group_moderators m WHERE m.address = p.address AND m.login = ${login}) AS moderator
      FROM mail_group_policies p WHERE p.address = ${recipient}`;
    const row = rows[0];
    if (!row) return 'DUNNO';
    if (row.policy !== 'anyone' && !row.allowed && !row.moderator) return 'REJECT';
    if (row.moderated && !row.moderator) return 'HOLD';
    return 'DUNNO';
  };

  beforeAll(async () => {
    agent = new FakeHeldQueue();
    await agent.start();
    t = await startApp({ REXO_INTERNAL_TOKEN: INTERNAL_TOKEN, REXO_QUEUE_AGENT_URL: agent.url });
    owner = await t.bootstrap();
    orgA = (await owner.get('/organizations')).body.items[0].id;
    orgB = (await owner.post('/organizations', { name: 'Second Org' })).body.id;
    domainA = (await owner.post('/domains', { organizationId: orgA, name: 'example.org' })).body;
    domainA2 = (await owner.post('/domains', { organizationId: orgA, name: 'branch.example.org' })).body;
    domainB = (await owner.post('/domains', { organizationId: orgB, name: 'example.com' })).body;
    for (const d of [domainA, domainA2, domainB]) await verifyDomain(t, owner, d);
    for (const [key, domain, local] of [
      ['hana', domainA, 'hana'],
      ['ivan', domainA, 'ivan'],
      ['jo', domainA2, 'jo'],
      ['omar', domainB, 'omar'],
    ] as const) {
      const res = await owner.post('/mailboxes', { domainId: domain.id, localPart: local, password: PASSWORD, displayName: `${local} Example` });
      expect(res.status, JSON.stringify(res.body)).toBe(201);
      ids[key] = res.body.id;
    }
    const created = await owner.post('/admins', {
      email: 'admin@example.com',
      name: 'Second admin',
      password: 'tenant-admin-pass-1',
      roles: [{ role: 'org_admin', organizationId: orgB }],
    });
    expect(created.status).toBe(201);
    adminB = t.client();
    expect((await adminB.login('admin@example.com', 'tenant-admin-pass-1')).status).toBe(200);
  });
  afterAll(async () => {
    await t?.close();
    await agent?.stop();
  });

  describe('shared mailboxes', () => {
    it('creates a mailbox nobody can sign in to, which still receives mail', async () => {
      const res = await owner.post('/shared-mailboxes', { domainId: domainA.id, localPart: 'Support', displayName: 'Support team' });
      expect(res.status, JSON.stringify(res.body)).toBe(201);
      expect(res.body).toMatchObject({
        address: 'support@example.org',
        organizationId: orgA,
        displayName: 'Support team',
        canSend: true,
        memberCount: 0,
        members: [],
      });
      ids.support = res.body.id;

      const rows = await mail<{ email: string; can_login: boolean; can_send: boolean; maildir: string }>(
        `SELECT email, can_login, can_send, maildir FROM mail_mailboxes WHERE email = 'support@example.org'`,
      );
      expect(rows).toEqual([{ email: 'support@example.org', can_login: false, can_send: false, maildir: `${domainA.id}/${ids.support}/` }]);
      expect(await senders(`login = 'support@example.org'`)).toEqual([]);
    });

    it('keeps shared mailboxes out of the ordinary mailbox endpoints', async () => {
      const list = await owner.get('/mailboxes?pageSize=100');
      expect(list.body.items.map((m: { address: string }) => m.address)).not.toContain('support@example.org');
      expect((await owner.get(`/mailboxes/${ids.support}`)).status).toBe(404);
      expect((await owner.post(`/mailboxes/${ids.support}/password`, { password: 'some-password-123' })).status).toBe(404);
      const shared = await owner.get('/shared-mailboxes');
      expect(shared.body.items.map((m: { address: string }) => m.address)).toEqual(['support@example.org']);
      expect((await owner.get(`/shared-mailboxes/${ids.hana}`)).status).toBe(404);
    });

    it('refuses an address that is already a mailbox, alias or group', async () => {
      const taken = await owner.post('/shared-mailboxes', { domainId: domainA.id, localPart: 'hana' });
      expect(taken.status).toBe(409);
      expect(taken.body.error.code).toBe('address_taken');
      const again = await owner.post('/mailboxes', { domainId: domainA.id, localPart: 'support', password: PASSWORD });
      expect(again.status).toBe(409);
    });

    it('validates rights when adding members', async () => {
      const none = await owner.post(`/shared-mailboxes/${ids.support}/members`, { address: 'hana@example.org' });
      expect(none.status).toBe(400);
      expect(none.body.error.fields.read).toBeTruthy();
      const writeOnly = await owner.post(`/shared-mailboxes/${ids.support}/members`, { address: 'hana@example.org', write: true });
      expect(writeOnly.status).toBe(400);
      expect(writeOnly.body.error.fields.write).toBeTruthy();
      const self = await owner.post(`/shared-mailboxes/${ids.support}/members`, { address: 'support@example.org', read: true });
      expect(self.status).toBe(422);
    });

    it('turns members into Dovecot ACL rows, the shared-mailbox list and Postfix sender rows', async () => {
      const hana = await owner.post(`/shared-mailboxes/${ids.support}/members`, { address: 'HANA@example.org', read: true, write: true, sendAs: true });
      expect(hana.status, JSON.stringify(hana.body)).toBe(201);
      expect(hana.body).toMatchObject({ mailboxId: ids.hana, address: 'hana@example.org', rights: { read: true, write: true, sendAs: true, sendOnBehalf: false } });
      // A member in another domain of the same organisation is fine.
      const jo = await owner.post(`/shared-mailboxes/${ids.support}/members`, { address: 'jo@branch.example.org', read: true });
      expect(jo.status).toBe(201);
      const ivan = await owner.post(`/shared-mailboxes/${ids.support}/members`, { address: 'ivan@example.org', sendOnBehalf: true });
      expect(ivan.status).toBe(201);

      const dup = await owner.post(`/shared-mailboxes/${ids.support}/members`, { address: 'hana@example.org', read: true });
      expect(dup.status).toBe(409);
      expect(dup.body.error.code).toBe('already_member');

      expect(await acl()).toEqual(['support@example.org hana@example.org lrwstipekx', 'support@example.org jo@branch.example.org lrws']);
      const boxes = await mail<{ from_user: string; to_user: string; dummy: string }>(`SELECT from_user, to_user, dummy FROM mail_shared_boxes ORDER BY to_user`);
      expect(boxes).toEqual([
        { from_user: 'support@example.org', to_user: 'hana@example.org', dummy: '1' },
        { from_user: 'support@example.org', to_user: 'jo@branch.example.org', dummy: '1' },
      ]);
      expect(await mail(`SELECT * FROM mail_shared_anyone`)).toEqual([]);
      expect(await senders(`sender = 'support@example.org'`)).toEqual(['support@example.org as hana@example.org', 'support@example.org as ivan@example.org']);

      const detail = await owner.get(`/shared-mailboxes/${ids.support}`);
      expect(detail.body.memberCount).toBe(3);
      expect(detail.body.members.map((m: { address: string }) => m.address)).toEqual(['hana@example.org', 'ivan@example.org', 'jo@branch.example.org']);
    });

    it('applies changed and removed rights at once', async () => {
      const lower = await owner.patch(`/shared-mailboxes/${ids.support}/members/${ids.hana}`, { write: false, sendAs: false, sendOnBehalf: true });
      expect(lower.status).toBe(200);
      expect(lower.body.rights).toEqual({ read: true, write: false, sendAs: false, sendOnBehalf: true });
      expect(await acl()).toContain('support@example.org hana@example.org lrws');
      const empty = await owner.patch(`/shared-mailboxes/${ids.support}/members/${ids.jo}`, { read: false });
      expect(empty.status).toBe(400);

      expect((await owner.delete(`/shared-mailboxes/${ids.support}/members/${ids.jo}`)).status).toBe(200);
      expect(await acl()).toEqual(['support@example.org hana@example.org lrws']);
      expect((await owner.delete(`/shared-mailboxes/${ids.support}/members/${ids.jo}`)).status).toBe(404);
    });

    it('drops a suspended member and a shared mailbox whose sending is off from the mail views', async () => {
      expect((await owner.patch(`/mailboxes/${ids.hana}`, { canLogin: false })).status).toBe(200);
      expect(await acl()).toEqual([]);
      expect(await senders(`sender = 'support@example.org'`)).toEqual(['support@example.org as ivan@example.org']);
      expect((await owner.patch(`/mailboxes/${ids.hana}`, { canLogin: true })).status).toBe(200);

      expect((await owner.patch(`/shared-mailboxes/${ids.support}`, { canSend: false })).status).toBe(200);
      expect(await senders(`sender = 'support@example.org'`)).toEqual([]);
      // Reading is not sending: access to the mail stays.
      expect(await acl()).toEqual(['support@example.org hana@example.org lrws']);
      const back = await owner.patch(`/shared-mailboxes/${ids.support}`, { canSend: true, displayName: 'Support', quotaMb: 500 });
      expect(back.body).toMatchObject({ canSend: true, displayName: 'Support', quotaMb: 500 });
    });

    it('refuses members from another organisation, and hides the mailbox from other tenants', async () => {
      const outsider = await owner.post(`/shared-mailboxes/${ids.support}/members`, { address: 'omar@example.com', read: true });
      expect(outsider.status).toBe(422);
      expect(outsider.body.error.code).toBe('mailbox_not_found');
      // The same answer as an address that does not exist anywhere.
      const nobody = await owner.post(`/shared-mailboxes/${ids.support}/members`, { address: 'nobody@example.org', read: true });
      expect(nobody.status).toBe(422);

      expect((await adminB.get('/shared-mailboxes')).body.items).toEqual([]);
      expect((await adminB.get(`/shared-mailboxes/${ids.support}`)).status).toBe(404);
      expect((await adminB.patch(`/shared-mailboxes/${ids.support}`, { displayName: 'x' })).status).toBe(404);
      expect((await adminB.get(`/shared-mailboxes/${ids.support}/members`)).status).toBe(404);
      expect((await adminB.post(`/shared-mailboxes/${ids.support}/members`, { address: 'omar@example.com', read: true })).status).toBe(404);
      expect((await adminB.delete(`/shared-mailboxes/${ids.support}/members/${ids.hana}`)).status).toBe(404);
      expect((await adminB.delete(`/shared-mailboxes/${ids.support}`)).status).toBe(404);
      expect((await adminB.post('/shared-mailboxes', { domainId: domainA.id, localPart: 'sneaky' })).status).toBe(404);

      // Org B's own shared mailbox cannot take org A's people.
      const own = await adminB.post('/shared-mailboxes', { domainId: domainB.id, localPart: 'billing' });
      expect(own.status).toBe(201);
      ids.billing = own.body.id;
      expect((await adminB.post(`/shared-mailboxes/${ids.billing}/members`, { address: 'hana@example.org', read: true })).status).toBe(422);
      expect((await adminB.post(`/shared-mailboxes/${ids.billing}/members`, { address: 'omar@example.com', read: true })).status).toBe(201);
    });

    it('audits changes and emits events', async () => {
      const actions = (await t.db.auditEvent.findMany({ where: { action: { startsWith: 'shared_mailbox.' } } })).map((a) => a.action);
      expect(actions).toEqual(expect.arrayContaining(['shared_mailbox.create', 'shared_mailbox.update', 'shared_mailbox.member_add', 'shared_mailbox.member_update', 'shared_mailbox.member_remove']));
      const events = (await t.db.event.findMany({ where: { type: { startsWith: 'shared_mailbox.' } } })).map((e) => e.type);
      expect(events).toEqual(expect.arrayContaining(['shared_mailbox.created', 'shared_mailbox.updated', 'shared_mailbox.member_added', 'shared_mailbox.member_updated', 'shared_mailbox.member_removed']));
      const added = await t.db.event.findFirst({ where: { type: 'shared_mailbox.member_added' } });
      expect(added?.organizationId).toBe(orgA);
    });
  });

  describe('delegation', () => {
    it('lets a person delegate their own mailbox from webmail', async () => {
      const hana = internal('hana@example.org');
      const res = await hana.post('/delegates', { address: 'ivan@example.org', read: true, sendOnBehalf: true });
      expect(res.status, JSON.stringify(res.body)).toBe(201);
      expect(res.body).toMatchObject({ mailboxId: ids.ivan, address: 'ivan@example.org', read: true, sendOnBehalf: true });
      expect(await acl()).toContain('hana@example.org ivan@example.org lrws');
      expect(await senders(`sender = 'hana@example.org'`)).toEqual(['hana@example.org as hana@example.org', 'hana@example.org as ivan@example.org']);
      expect((await hana.get('/delegates')).body.items.map((d: { address: string }) => d.address)).toEqual(['ivan@example.org']);

      const audit = await t.db.auditEvent.findFirst({ where: { action: 'delegation.grant' } });
      expect(audit?.actor).toBe('hana@example.org');
      expect(await t.db.event.count({ where: { type: 'delegation.granted' } })).toBe(1);
    });

    it('refuses delegation to oneself, to a shared mailbox and outside the organisation', async () => {
      const hana = internal('hana@example.org');
      expect((await hana.post('/delegates', { address: 'hana@example.org', read: true })).status).toBe(400);
      const shared = await hana.post('/delegates', { address: 'support@example.org', read: true });
      expect(shared.status).toBe(422);
      const outside = await hana.post('/delegates', { address: 'omar@example.com', read: true });
      expect(outside.status).toBe(422);
      expect(outside.body.error.code).toBe('mailbox_not_found');
      expect((await hana.post('/delegates', { address: 'ivan@example.org', read: true })).status).toBe(409);
      // Rights that only shared mailboxes have are not accepted here.
      expect((await hana.post('/delegates', { address: 'jo@branch.example.org', read: true, sendAs: true })).status).toBe(400);
    });

    it('shows the delegate which mailboxes they can open and send from', async () => {
      const ivan = internal('ivan@example.org');
      const identities = await ivan.get('/identities');
      expect(identities.status).toBe(200);
      expect(identities.body.items).toEqual([
        { address: 'ivan@example.org', displayName: 'ivan Example', kind: 'own' },
        { address: 'hana@example.org', displayName: 'hana Example', kind: 'on_behalf' },
        { address: 'support@example.org', displayName: 'Support', kind: 'on_behalf' },
      ]);
      const boxes = await ivan.get('/mailboxes');
      expect(boxes.body.items).toEqual([
        { address: 'hana@example.org', displayName: 'hana Example', shared: false, rights: { read: true, write: false, sendAs: false, sendOnBehalf: true } },
      ]);

      const hanaIds = await internal('hana@example.org').get('/identities');
      expect(hanaIds.body.items).toEqual([
        { address: 'hana@example.org', displayName: 'hana Example', kind: 'own' },
        { address: 'support@example.org', displayName: 'Support', kind: 'on_behalf' },
      ]);
      expect((await internal('hana@example.org').get('/mailboxes')).body.items).toEqual([
        { address: 'support@example.org', displayName: 'Support', shared: true, rights: { read: true, write: false, sendAs: false, sendOnBehalf: true } },
      ]);
    });

    it('lets the owner change and remove a delegate, and only their own', async () => {
      const hana = internal('hana@example.org');
      const changed = await hana.patch(`/delegates/${ids.ivan}`, { read: false });
      expect(changed.body).toMatchObject({ read: false, sendOnBehalf: true });
      expect(await acl()).not.toContain('hana@example.org ivan@example.org lrws');
      // Ivan cannot touch Hana's delegates: his own list is empty.
      expect((await internal('ivan@example.org').delete(`/delegates/${ids.ivan}`)).status).toBe(404);
      expect((await internal('omar@example.com').get('/delegates')).body.items).toEqual([]);
      expect((await hana.delete(`/delegates/${ids.ivan}`)).status).toBe(200);
      expect(await senders(`sender = 'hana@example.org'`)).toEqual(['hana@example.org as hana@example.org']);
    });

    it('lets an administrator manage delegates, within their organisation', async () => {
      const res = await owner.post(`/mailboxes/${ids.ivan}/delegates`, { address: 'jo@branch.example.org', read: true });
      expect(res.status).toBe(201);
      expect((await owner.get(`/mailboxes/${ids.ivan}/delegates`)).body.items).toHaveLength(1);
      expect((await owner.patch(`/mailboxes/${ids.ivan}/delegates/${ids.jo}`, { sendOnBehalf: true })).body.sendOnBehalf).toBe(true);
      expect((await adminB.get(`/mailboxes/${ids.ivan}/delegates`)).status).toBe(404);
      expect((await adminB.post(`/mailboxes/${ids.omar}/delegates`, { address: 'ivan@example.org', read: true })).status).toBe(422);
      expect((await adminB.delete(`/mailboxes/${ids.ivan}/delegates/${ids.jo}`)).status).toBe(404);
      // A shared mailbox is not delegated: its access is managed as members.
      expect((await owner.get(`/mailboxes/${ids.support}/delegates`)).status).toBe(404);
      expect((await owner.delete(`/mailboxes/${ids.ivan}/delegates/${ids.jo}`)).status).toBe(200);
    });
  });

  describe('groups', () => {
    it('creates a group that delivers to its members through mail_aliases', async () => {
      const res = await owner.post('/groups', {
        domainId: domainA.id,
        localPart: 'team',
        name: 'Everyone',
        members: ['hana@example.org', 'IVAN@example.org', 'support@example.org'],
      });
      expect(res.status, JSON.stringify(res.body)).toBe(201);
      expect(res.body).toMatchObject({ address: 'team@example.org', senderPolicy: 'organization', moderated: false, memberCount: 3, allowedSenders: [], moderators: [] });
      ids.team = res.body.id;
      const rows = await mail<{ destination: string }>(`SELECT destination FROM mail_aliases WHERE source = 'team@example.org' ORDER BY destination`);
      expect(rows.map((r) => r.destination)).toEqual(['hana@example.org', 'ivan@example.org', 'support@example.org']);
      expect(await mail(`SELECT address, policy, moderated FROM mail_group_policies`)).toEqual([{ address: 'team@example.org', policy: 'organization', moderated: false }]);
    });

    it('refuses group addresses that are taken, and keeps others from taking a group address', async () => {
      expect((await owner.post('/groups', { domainId: domainA.id, localPart: 'hana' })).status).toBe(409);
      expect((await owner.post('/mailboxes', { domainId: domainA.id, localPart: 'team', password: PASSWORD })).status).toBe(409);
      expect((await owner.post('/aliases', { domainId: domainA.id, localPart: 'team', destinations: ['hana@example.org'] })).status).toBe(409);
      expect((await owner.post('/shared-mailboxes', { domainId: domainA.id, localPart: 'team' })).status).toBe(409);
    });

    it('nests groups and refuses circles', async () => {
      const sub = await owner.post('/groups', { domainId: domainA2.id, localPart: 'branch', members: ['jo@branch.example.org'] });
      expect(sub.status).toBe(201);
      ids.branch = sub.body.id;
      const nest = await owner.patch(`/groups/${ids.team}`, { members: ['hana@example.org', 'branch@branch.example.org'] });
      expect(nest.status, JSON.stringify(nest.body)).toBe(200);
      expect(nest.body.members).toEqual([
        { kind: 'group', id: ids.branch, address: 'branch@branch.example.org', name: '' },
        { kind: 'mailbox', id: ids.hana, address: 'hana@example.org', name: 'hana Example' },
      ]);
      const loop = await owner.patch(`/groups/${ids.branch}`, { members: ['jo@branch.example.org', 'team@example.org'] });
      expect(loop.status).toBe(400);
      expect(loop.body.error.code).toBe('group_loop');
      expect(loop.body.error.message).toContain('branch@branch.example.org → team@example.org → branch@branch.example.org');
      const self = await owner.patch(`/groups/${ids.team}`, { members: ['team@example.org'] });
      expect(self.status).toBe(400);
      const rows = await mail<{ source: string; destination: string }>(
        `SELECT source, destination FROM mail_aliases WHERE source IN ('team@example.org', 'branch@branch.example.org') ORDER BY source, destination`,
      );
      expect(rows.map((r) => `${r.source} -> ${r.destination}`)).toEqual([
        'branch@branch.example.org -> jo@branch.example.org',
        'team@example.org -> branch@branch.example.org',
        'team@example.org -> hana@example.org',
      ]);
    });

    it('refuses members, moderators and groups from another organisation', async () => {
      const outsider = await owner.patch(`/groups/${ids.team}`, { members: ['omar@example.com'] });
      expect(outsider.status).toBe(422);
      expect(outsider.body.error.code).toBe('member_not_found');
      const mod = await owner.patch(`/groups/${ids.team}`, { moderators: ['omar@example.com'] });
      expect(mod.status).toBe(422);
      const sharedMod = await owner.patch(`/groups/${ids.team}`, { moderators: ['support@example.org'] });
      expect(sharedMod.status).toBe(422);
      expect((await adminB.get(`/groups/${ids.team}`)).status).toBe(404);
      expect((await adminB.get('/groups')).body.items).toEqual([]);
      expect((await adminB.patch(`/groups/${ids.team}`, { name: 'x' })).status).toBe(404);
      expect((await adminB.delete(`/groups/${ids.team}`)).status).toBe(404);
      expect((await adminB.get(`/groups/${ids.team}/held`)).status).toBe(404);
      expect((await adminB.post('/groups', { domainId: domainA.id, localPart: 'x' })).status).toBe(404);
      const bGroup = await adminB.post('/groups', { domainId: domainB.id, localPart: 'all', members: ['omar@example.com'] });
      expect(bGroup.status).toBe(201);
      ids.bGroup = bGroup.body.id;
      expect((await owner.patch(`/groups/${ids.team}`, { members: ['all@example.com'] })).status).toBe(422);
    });

    it('enforces who may send, as the Postfix policy service sees it', async () => {
      // organization: any address a mailbox in the organisation can send from.
      expect(await decide('team@example.org', 'jo@branch.example.org')).toBe('DUNNO');
      expect(await decide('team@example.org', 'support@example.org')).toBe('DUNNO'); // members with send rights send as it
      expect(await decide('team@example.org', 'omar@example.com')).toBe('REJECT');
      expect(await decide('team@example.org', 'stranger@example.net')).toBe('REJECT');
      expect(await decide('team@example.org', '')).toBe('REJECT');
      expect(await decide('hana@example.org', 'stranger@example.net')).toBe('DUNNO'); // not a group

      // members: members' own addresses, including nested groups' members.
      expect((await owner.patch(`/groups/${ids.team}`, { senderPolicy: 'members' })).status).toBe(200);
      expect(await decide('team@example.org', 'hana@example.org')).toBe('DUNNO');
      expect(await decide('team@example.org', 'jo@branch.example.org')).toBe('DUNNO');
      expect(await decide('team@example.org', 'ivan@example.org')).toBe('REJECT');

      // list: only the listed senders, with whole domains.
      const listed = await owner.patch(`/groups/${ids.team}`, { senderPolicy: 'list', allowedSenders: ['Partner@Example.net', '@example.com', 'partner@example.net'] });
      expect(listed.status).toBe(200);
      expect(listed.body.allowedSenders).toEqual(['@example.com', 'partner@example.net']);
      expect(await decide('team@example.org', 'partner@example.net')).toBe('DUNNO');
      expect(await decide('team@example.org', 'omar@example.com')).toBe('DUNNO');
      expect(await decide('team@example.org', 'hana@example.org')).toBe('REJECT');
      expect((await owner.patch(`/groups/${ids.team}`, { allowedSenders: ['not an address'] })).status).toBe(400);

      // anyone: the internet too.
      expect((await owner.patch(`/groups/${ids.team}`, { senderPolicy: 'anyone' })).status).toBe(200);
      expect(await decide('team@example.org', 'stranger@example.net')).toBe('DUNNO');
    });

    it('holds messages for moderation, except from moderators', async () => {
      const noMods = await owner.patch(`/groups/${ids.team}`, { moderated: true });
      expect(noMods.status).toBe(400);
      expect(noMods.body.error.fields.moderators).toBeTruthy();
      const res = await owner.patch(`/groups/${ids.team}`, { moderated: true, moderators: ['ivan@example.org'] });
      expect(res.status).toBe(200);
      expect(res.body.moderators).toEqual([{ mailboxId: ids.ivan, address: 'ivan@example.org', displayName: 'ivan Example' }]);
      expect(await decide('team@example.org', 'stranger@example.net')).toBe('HOLD');
      expect(await decide('team@example.org', 'ivan@example.org', 'ivan@example.org')).toBe('DUNNO');
      // The moderator is whoever signed in, not the sender address: ivan may
      // send as support@, but so may others, and mail that did not sign in
      // (port 25, Dovecot's filters) is never from a moderator.
      expect(await decide('team@example.org', 'support@example.org', 'ivan@example.org')).toBe('DUNNO');
      expect(await decide('team@example.org', 'support@example.org', 'hana@example.org')).toBe('HOLD');
      expect(await decide('team@example.org', 'ivan@example.org')).toBe('HOLD');
      // Moderators may send even when the policy would refuse them.
      expect((await owner.patch(`/groups/${ids.team}`, { senderPolicy: 'list', allowedSenders: [] })).status).toBe(200);
      expect(await decide('team@example.org', 'ivan@example.org', 'ivan@example.org')).toBe('DUNNO');
      expect(await decide('team@example.org', 'stranger@example.net')).toBe('REJECT');
      expect((await owner.patch(`/groups/${ids.team}`, { senderPolicy: 'anyone' })).status).toBe(200);
    });

    it('lists, releases and declines held messages for the right group only', async () => {
      const now = Math.floor(Date.now() / 1000);
      agent.held = [
        { queue_id: 'AB12CD34', arrival_time: now - 60, message_size: 2048, sender: 'stranger@example.net', from: 'Stranger <stranger@example.net>', subject: 'Hello team', original_recipients: ['Team+urgent@example.org'] },
        { queue_id: 'EF56AB78', arrival_time: now - 30, message_size: 1024, sender: 'x@example.net', from: 'x@example.net', subject: 'For B', original_recipients: ['all@example.com'] },
        { queue_id: 'BEEF0001', arrival_time: now - 10, message_size: 10, sender: 'y@example.net', from: '', subject: 'Not a group', original_recipients: ['hana@example.org'] },
      ];
      const held = await owner.get(`/groups/${ids.team}/held`);
      expect(held.status).toBe(200);
      expect(held.body.items).toEqual([
        expect.objectContaining({ id: 'AB12CD34', groupId: ids.team, groupAddress: 'team@example.org', sender: 'stranger@example.net', subject: 'Hello team', size: 2048 }),
      ]);
      // Another organisation's held message cannot be released through this group.
      expect((await owner.post(`/groups/${ids.team}/held/EF56AB78/release`)).status).toBe(404);
      expect((await owner.post(`/groups/${ids.team}/held/not-an-id/release`)).status).toBe(404);
      expect(agent.calls.filter((c) => c.startsWith('POST'))).toEqual([]);

      // The moderator sees it in webmail and releases it.
      const ivan = internal('ivan@example.org');
      const queue = await ivan.get('/moderation');
      expect(queue.body.groups).toEqual([{ id: ids.team, address: 'team@example.org', name: 'Everyone' }]);
      expect(queue.body.items.map((i: { id: string }) => i.id)).toEqual(['AB12CD34']);
      expect((await internal('hana@example.org').get('/moderation')).body).toEqual({ groups: [], items: [] });
      expect((await internal('hana@example.org').post(`/moderation/${ids.team}/AB12CD34/release`)).status).toBe(404);
      expect((await ivan.post(`/moderation/${ids.team}/AB12CD34/release`)).status).toBe(200);
      expect(agent.calls).toContain('POST /queue/AB12CD34/release');
      expect((await ivan.post(`/moderation/${ids.team}/AB12CD34/release`)).status).toBe(404);

      // An administrator of the other organisation declines theirs.
      expect((await adminB.delete(`/groups/${ids.bGroup}/held/EF56AB78`)).status).toBe(200);
      expect(agent.calls).toContain('DELETE /queue/EF56AB78');
      expect(agent.held.map((m) => m.queue_id)).toEqual(['BEEF0001']);

      const released = await t.db.auditEvent.findFirst({ where: { action: 'group.message_release' } });
      expect(released).toMatchObject({ actor: 'ivan@example.org', organizationId: orgA });
      expect(await t.db.event.count({ where: { type: { in: ['group.message_released', 'group.message_declined'] } } })).toBe(2);
    });

    it('releases a message also held for another moderated group only for someone who moderates both', async () => {
      // Organisation B's moderated group.
      const bGroup = await adminB.patch(`/groups/${ids.bGroup}`, { moderated: true, moderators: ['omar@example.com'] });
      expect(bGroup.status, JSON.stringify(bGroup.body)).toBe(200);
      agent.held = [
        { queue_id: 'CAFE0001', arrival_time: Math.floor(Date.now() / 1000), message_size: 10, sender: 'x@example.net', from: '', subject: 'Both', original_recipients: ['team@example.org', 'all@example.com'] },
      ];
      agent.calls = [];
      const ivan = internal('ivan@example.org');
      const refused = await ivan.post(`/moderation/${ids.team}/CAFE0001/release`);
      expect(refused.status).toBe(409);
      expect(refused.body.error.code).toBe('other_group_moderation');
      // Nothing about the other group is given away.
      expect(JSON.stringify(refused.body)).not.toContain('example.com');
      expect((await owner.post(`/groups/${ids.team}/held/CAFE0001/release`)).status).toBe(200);
      expect(agent.calls).toEqual(['GET /held', 'GET /held', 'POST /queue/CAFE0001/release']);
      // Declining stays possible for each group's moderators.
      agent.held = [
        { queue_id: 'CAFE0002', arrival_time: Math.floor(Date.now() / 1000), message_size: 10, sender: 'x@example.net', from: '', subject: 'Both', original_recipients: ['team@example.org', 'all@example.com'] },
      ];
      expect((await adminB.post(`/groups/${ids.bGroup}/held/CAFE0002/release`)).status).toBe(409);
      expect((await ivan.delete(`/moderation/${ids.team}/CAFE0002`)).status).toBe(200);
      expect((await adminB.patch(`/groups/${ids.bGroup}`, { moderated: false })).status).toBe(200);
    });

    it('keeps aliases in one organisation from routing around another organisation\'s group rules', async () => {
      expect((await adminB.patch(`/organizations/${orgB}/mail-settings`, { allowExternalForwarding: true })).status).toBe(200);
      const alias = await adminB.post('/aliases', { domainId: domainB.id, localPart: 'sneaky', destinations: ['team@example.org'] });
      expect(alias.status, JSON.stringify(alias.body)).toBe(201);
      const rows = async () => (await mail<{ destination: string }>(`SELECT destination FROM mail_aliases WHERE source = 'sneaky@example.com'`)).map((r) => r.destination);
      // team@example.org accepts mail from anyone and is not moderated: forwarded as usual.
      expect((await owner.patch(`/groups/${ids.team}`, { senderPolicy: 'anyone', moderated: false })).status).toBe(200);
      expect(await rows()).toEqual(['team@example.org']);
      // With sender rules or moderation, the alias stops delivering there.
      expect((await owner.patch(`/groups/${ids.team}`, { senderPolicy: 'organization' })).status).toBe(200);
      expect(await rows()).toEqual([]);
      expect((await owner.patch(`/groups/${ids.team}`, { senderPolicy: 'anyone', moderated: true, moderators: ['ivan@example.org'] })).status).toBe(200);
      expect(await rows()).toEqual([]);
      expect((await adminB.delete(`/aliases/${alias.body.id}`)).status).toBe(200);
      expect((await owner.patch(`/groups/${ids.team}`, { moderated: false })).status).toBe(200);
    });

    it('says plainly when the mail queue cannot be reached', async () => {
      await agent.stop();
      try {
        const res = await owner.get(`/groups/${ids.team}/held`);
        expect(res.status).toBe(502);
        expect(res.body.error.code).toBe('queue_unavailable');
      } finally {
        await new Promise<void>((resolve) => agent.server.listen(Number(new URL(agent.url).port), '127.0.0.1', resolve));
      }
    });

    it('cleans up the mail views when groups and mailboxes are deleted', async () => {
      expect((await owner.delete(`/groups/${ids.branch}`)).status).toBe(200);
      expect((await owner.get(`/groups/${ids.team}`)).body.members.map((m: { address: string }) => m.address)).toEqual(['hana@example.org']);
      expect((await owner.delete(`/groups/${ids.team}`)).status).toBe(200);
      expect(await mail(`SELECT * FROM mail_aliases WHERE source = 'team@example.org'`)).toEqual([]);
      expect(await mail(`SELECT * FROM mail_group_policies WHERE address = 'team@example.org'`)).toEqual([]);

      const removed = await owner.delete(`/shared-mailboxes/${ids.support}`);
      expect(removed.status).toBe(200);
      expect(removed.body).toMatchObject({ ok: true, mailKeptOnDisk: true, maildir: `${domainA.id}/${ids.support}/` });
      expect(await t.db.mailboxGrant.count({ where: { mailboxId: ids.support } })).toBe(0);
      expect(await acl()).toEqual(['billing@example.com omar@example.com lrws']);
      const events = (await t.db.event.findMany({ where: { type: { in: ['group.created', 'group.updated', 'group.deleted', 'shared_mailbox.deleted'] } } })).map((e) => e.type);
      expect(new Set(events)).toEqual(new Set(['group.created', 'group.updated', 'group.deleted', 'shared_mailbox.deleted']));
    });
  });
});
