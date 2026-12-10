import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { EventsService } from '../../src/events/events.service';
import { type Client, OWNER, startApp, type TestApp, verifyDomain } from './harness';

interface EventRow {
  type: string;
  organizationId: string | null;
  domainId: string | null;
  data: Record<string, unknown>;
}

describe('events', () => {
  let t: TestApp;
  let owner: Client;
  let orgA: string;

  /** Ids of every event so far; timestamps are too coarse to tell "before" from "after" reliably. */
  const mark = async (): Promise<string[]> => (await t.db.event.findMany({ select: { id: true } })).map((e) => e.id);

  /** Events of these types written after `mark()` returned `seen`, oldest first. */
  const eventsSince = async (seen: string[], ...types: string[]): Promise<EventRow[]> =>
    (await t.db.event.findMany({
      where: { id: { notIn: seen }, ...(types.length ? { type: { in: types } } : {}) },
      orderBy: { createdAt: 'asc' },
      select: { type: true, organizationId: true, domainId: true, data: true },
    })) as EventRow[];

  beforeAll(async () => {
    t = await startApp();
    owner = await t.bootstrap();
    orgA = (await owner.get('/organizations')).body.items[0].id;
  });
  afterAll(async () => {
    await t.close();
  });

  it('records the owner created at setup as a server-wide admin.created', async () => {
    const rows = await eventsSince([], 'admin.created');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ organizationId: null, domainId: null, data: { email: OWNER.email, roles: ['owner'] } });
  });

  it('records a domain being created, verified and deleted, scoped to its organisation', async () => {
    const since = await mark();
    const domain = (await owner.post('/domains', { organizationId: orgA, name: 'events.example.org' })).body;
    await verifyDomain(t, owner, domain);
    // Checking an already verified domain again is not a second event.
    await owner.post(`/domains/${domain.id}/verify`);
    expect((await owner.delete(`/domains/${domain.id}`)).status).toBe(200);

    const rows = await eventsSince(since, 'domain.created', 'domain.verified', 'domain.deleted');
    expect(rows.map((r) => r.type)).toEqual(['domain.created', 'domain.verified', 'domain.deleted']);
    for (const row of rows) {
      expect(row).toMatchObject({ organizationId: orgA, domainId: domain.id });
      expect(row.data).toMatchObject({ domainId: domain.id, name: 'events.example.org' });
    }
    expect(rows[2]?.data).toMatchObject({ reason: 'deleted', mailboxesDeleted: 0 });
  });

  it('records mailboxes being created, suspended and deleted, and not being switched back on', async () => {
    const domain = (await owner.post('/domains', { organizationId: orgA, name: 'mail.example.org' })).body;
    await verifyDomain(t, owner, domain);
    const since = await mark();
    const mailbox = (await owner.post('/mailboxes', { domainId: domain.id, localPart: 'hana', password: 'mailbox-password-123' })).body;
    await owner.patch(`/mailboxes/${mailbox.id}`, { displayName: 'Hana' });
    await owner.patch(`/mailboxes/${mailbox.id}`, { canLogin: false });
    await owner.patch(`/mailboxes/${mailbox.id}`, { canLogin: true });
    await owner.patch(`/mailboxes/${mailbox.id}`, { canSend: false });
    await owner.patch(`/mailboxes/${mailbox.id}`, { canSend: false });
    expect((await owner.delete(`/mailboxes/${mailbox.id}`)).status).toBe(200);

    const rows = await eventsSince(since);
    expect(rows.map((r) => r.type)).toEqual(['mailbox.created', 'mailbox.suspended', 'mailbox.suspended', 'mailbox.deleted']);
    for (const row of rows) {
      expect(row).toMatchObject({ organizationId: orgA, domainId: domain.id });
      expect(row.data).toMatchObject({ mailboxId: mailbox.id, address: 'hana@mail.example.org' });
    }
    expect(rows[1]?.data).toMatchObject({ canLogin: false, canSend: true });
    expect(rows[2]?.data).toMatchObject({ canLogin: true, canSend: false });
  });

  it('records an administrator being added, scoped to the organisation of their roles', async () => {
    const since = await mark();
    const res = await owner.post('/admins', {
      email: 'ada@example.org',
      name: 'Ada Admin',
      password: 'another-good-password-1',
      roles: [{ role: 'org_admin', organizationId: orgA }],
    });
    expect(res.status).toBe(201);
    const rows = await eventsSince(since, 'admin.created');
    expect(rows).toEqual([
      { type: 'admin.created', organizationId: orgA, domainId: null, data: { adminId: res.body.id, email: 'ada@example.org', roles: ['org_admin'] } },
    ]);
  });

  it('writes nothing when the change itself fails', async () => {
    const since = await mark();
    const res = await owner.post('/domains', { organizationId: orgA, name: 'not a domain' });
    expect(res.status).toBe(400);
    expect(await eventsSince(since)).toEqual([]);
  });

  it('refuses malformed types and redacts secret-looking values', async () => {
    const events = t.app.get(EventsService);
    await expect(events.emit('Domain Created', {})).rejects.toThrow(/area\.verb/);
    await expect(events.emit('domain', {})).rejects.toThrow(/area\.verb/);
    const since = await mark();
    await events.emit('test.happened', { note: 'kept', password: 'hunter22', nested: { apiToken: 'abc' } });
    const rows = await eventsSince(since, 'test.happened');
    expect(rows[0]?.data).toEqual({ note: 'kept', password: '[redacted]', nested: { apiToken: '[redacted]' } });
    expect(rows[0]).toMatchObject({ organizationId: null, domainId: null });
  });
});
