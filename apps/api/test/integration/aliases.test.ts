import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Client, startApp, type TestApp } from './harness';

/**
 * Where an alias may send mail. Until sender rewriting (SRS) exists, an alias
 * may only deliver to mailboxes and aliases in its own organisation: mail
 * forwarded to another server would fail SPF there and hurt this server's
 * reputation.
 */
describe('alias destinations stay inside the organisation', () => {
  let t: TestApp;
  let owner: Client;
  let orgA: string;
  let orgB: string;
  let main: { id: string; name: string };
  let second: { id: string; name: string };
  let other: { id: string; name: string };

  beforeAll(async () => {
    t = await startApp();
    owner = await t.bootstrap();
    orgA = (await owner.get('/organizations')).body.items[0].id;
    orgB = (await owner.post('/organizations', { name: 'Other Org' })).body.id;
    main = (await owner.post('/domains', { organizationId: orgA, name: 'example.org' })).body;
    second = (await owner.post('/domains', { organizationId: orgA, name: 'example.net' })).body;
    other = (await owner.post('/domains', { organizationId: orgB, name: 'example.com' })).body;
    for (const [domainId, localPart] of [[main.id, 'hana'], [second.id, 'omar'], [other.id, 'zoe']] as const) {
      expect((await owner.post('/mailboxes', { domainId, localPart, password: 'a-long-password-1' })).status).toBe(201);
    }
    expect((await owner.post('/aliases', { domainId: other.id, source: 'team', destinations: ['zoe@example.com'] })).status).toBe(201);
  });
  afterAll(async () => {
    await t.close();
  });

  it('accepts mailboxes and aliases of the same organisation, on any of its domains', async () => {
    const res = await owner.post('/aliases', { domainId: main.id, source: 'sales', destinations: ['hana@example.org', 'omar@example.net'] });
    expect(res.status).toBe(201);
    expect(res.body.destinations).toEqual(['hana@example.org', 'omar@example.net']);
    // An alias may point at another alias of the organisation.
    const chained = await owner.post('/aliases', { domainId: second.id, source: 'info', destinations: ['sales@example.org'] });
    expect(chained.status).toBe(201);
  });

  it('refuses an address on another server with 422 and says forwarding there comes in a later release', async () => {
    const res = await owner.post('/aliases', { domainId: main.id, source: 'fwd', destinations: ['Someone@Gmail.com'] });
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('destination_not_local');
    expect(res.body.error.message).toContain('someone@gmail.com');
    expect(res.body.error.message).toMatch(/Forwarding to addresses on other servers arrives in a later release/);
    expect(res.body.error.fields.destinations).toMatch(/someone@gmail\.com .*later release/);
    expect(res.body.error.requestId).toEqual(expect.any(String));
  });

  it('refuses the whole alias when only one destination is outside, and saves and logs nothing', async () => {
    const res = await owner.post('/aliases', { domainId: main.id, source: 'mixed', destinations: ['hana@example.org', 'friend@example.co.uk'] });
    expect(res.status).toBe(422);
    expect(res.body.error.fields.destinations).toContain('friend@example.co.uk');
    expect(await t.db.alias.count({ where: { source: 'mixed@example.org' } })).toBe(0);
    expect(await t.db.auditEvent.count({ where: { action: 'alias.create', target: 'mixed@example.org' } })).toBe(0);
  });

  it('treats a mailbox or alias of another organisation on this server like an outside address', async () => {
    for (const target of ['zoe@example.com', 'team@example.com']) {
      const res = await owner.post('/aliases', { domainId: main.id, source: 'partner', destinations: [target] });
      expect(res.status, target).toBe(422);
      expect(res.body.error.code).toBe('destination_not_local');
    }
    // The same holds the other way round.
    const back = await owner.post('/aliases', { domainId: other.id, source: 'back', destinations: ['hana@example.org'] });
    expect(back.status).toBe(422);
    expect(back.body.error.code).toBe('destination_not_local');
  });

  it('refuses an address on one of the organisation’s own domains that does not exist yet', async () => {
    const res = await owner.post('/aliases', { domainId: main.id, source: 'ghosts', destinations: ['ghost@example.net'] });
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('destination_not_found');
    expect(res.body.error.message).toMatch(/Create the mailbox or alias first/);
    expect(res.body.error.fields.destinations).toContain('ghost@example.net');
  });

  it('lets a catch-all deliver only to a mailbox of the same organisation', async () => {
    await owner.patch(`/domains/${main.id}`, { catchAllEnabled: true });
    const cases: Array<[string, string]> = [
      ['sales@example.org', 'catch_all_needs_mailbox'],
      ['zoe@example.com', 'destination_not_local'],
      ['someone@gmail.com', 'destination_not_local'],
      ['nobody@example.org', 'destination_not_found'],
    ];
    for (const [target, code] of cases) {
      const res = await owner.post('/aliases', { domainId: main.id, source: '*', destinations: [target] });
      expect(res.status, target).toBe(422);
      expect(res.body.error.code, target).toBe(code);
      expect(res.body.error.fields.destinations, target).toBeTruthy();
    }
    const ok = await owner.post('/aliases', { domainId: main.id, source: '*', destinations: ['omar@example.net'] });
    expect(ok.status).toBe(201);
    expect(ok.body).toMatchObject({ source: '@example.org', catchAll: true, destinations: ['omar@example.net'] });
  });

  it('still lists, finds and deletes aliases saved before the rule with outside destinations', async () => {
    const legacy = await t.db.alias.create({
      data: { domainId: main.id, localPart: 'old', source: 'old@example.org', destinations: ['hana@example.org', 'someone@gmail.com'] },
    });
    const listed = await owner.get(`/aliases?domainId=${main.id}&q=someone@gmail.com`);
    expect(listed.status).toBe(200);
    expect(listed.body.items).toEqual([
      expect.objectContaining({ id: legacy.id, source: 'old@example.org', destinations: ['hana@example.org', 'someone@gmail.com'], catchAll: false }),
    ]);
    expect((await owner.delete(`/aliases/${legacy.id}`)).status).toBe(200);
    expect(await t.db.alias.count({ where: { id: legacy.id } })).toBe(0);
  });
});
