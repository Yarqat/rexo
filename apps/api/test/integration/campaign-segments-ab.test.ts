import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CampaignEngine } from '../../src/campaigns/engine.service';
import { PUBLIC_IP, type Client, startApp, type TestApp, verifyDomain } from './harness';
import { headerOf, SmtpSink } from './smtp-sink';

async function until(check: () => boolean | Promise<boolean>, what: string, timeoutMs = 20000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}.`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

const DAY = 86_400_000;

describe('campaign segments and subject-line tests', () => {
  let t: TestApp;
  let sink: SmtpSink;
  let owner: Client;
  let adminB: Client;
  let orgA: string;
  let engine: CampaignEngine;
  let sendingId: string;

  async function newList(name: string): Promise<string> {
    const res = await owner.post('/campaign-lists', { name, sendingDomainId: sendingId, fromName: 'Example News', postalAddress: '1 Example Street, Example Town' });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    return res.body.id;
  }

  async function addSubscriber(list: string, email: string, name = '', fields: Record<string, string> = {}): Promise<string> {
    const res = await owner.post(`/campaign-lists/${list}/subscribers`, { email, name, fields, consentNote: 'Signed up at the shop', consentConfirmed: true });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    return res.body.id;
  }

  async function importRows(list: string, rows: Array<{ email: string; name?: string; fields?: Record<string, string> }>): Promise<void> {
    const created = await owner.post(`/campaign-lists/${list}/imports`, { consentStatement: 'Customers who ticked the newsletter box', consentConfirmed: true });
    expect(created.status).toBe(201);
    expect((await owner.post(`/campaign-imports/${created.body.id}/rows`, { rows })).body.added).toBe(rows.length);
  }

  async function newCampaign(list: string, extra: Record<string, unknown> = {}): Promise<{ status: number; body: any }> {
    return owner.post('/campaigns', {
      name: 'Test campaign',
      listId: list,
      sendingDomainId: sendingId,
      subject: 'Plain subject',
      fromLocalPart: 'news',
      html: '<p>Hi {{ name | there }}, see <a href="https://example.com/offer">our offer</a>.</p>',
      ...extra,
    });
  }

  function subjectsFor(prefix: string): Map<string, string[]> {
    const out = new Map<string, string[]>();
    for (const m of sink.messages) {
      const subject = headerOf(m.data, 'Subject') ?? '';
      if (!subject.startsWith(prefix)) continue;
      out.set(m.to, [...(out.get(m.to) ?? []), subject]);
    }
    return out;
  }

  async function status(id: string): Promise<string> {
    return (await t.db.campaign.findUniqueOrThrow({ where: { id } })).status;
  }

  beforeAll(async () => {
    sink = new SmtpSink();
    await sink.start();
    t = await startApp({ REXO_CAMPAIGNS_SMTP_ADDR: sink.addr, REXO_CAMPAIGNS_ENGINE_TIMER: '0' });
    engine = t.app.get(CampaignEngine);
    owner = await t.bootstrap();
    orgA = (await owner.get('/organizations')).body.items[0].id;
    const orgB = (await owner.post('/organizations', { name: 'Bravo' })).body.id;
    await owner.post('/admins', { email: 'admin@bravo.example.com', name: 'Bravo admin', password: 'bravo-admin-pass-1', roles: [{ role: 'org_admin', organizationId: orgB }] });
    adminB = t.client();
    expect((await adminB.login('admin@bravo.example.com', 'bravo-admin-pass-1')).status).toBe(200);

    const domain = (await owner.post('/domains', { organizationId: orgA, name: 'example.org' })).body;
    await verifyDomain(t, owner, domain);
    const created = (await owner.post('/sending-domains', { parentDomainId: domain.id, name: 'news' })).body;
    t.dns.mxRecords.set('news.example.org', [{ priority: 10, exchange: 'mail.example.org' }]);
    t.dns.txtRecords.set('news.example.org', ['v=spf1 mx ~all']);
    t.dns.txtRecords.set(created.dkimRecord.name, [created.dkimRecord.value]);
    t.dns.txtRecords.set('_dmarc.example.org', ['v=DMARC1; p=none']);
    t.dns.ptrRecords.set(PUBLIC_IP, ['mail.example.org']);
    expect((await owner.post(`/sending-domains/${created.id}/check`)).body.status).toBe('verified');
    sendingId = created.id;
  });

  afterAll(async () => {
    await t.close();
    await sink.stop();
  });

  describe('segments', () => {
    let listId: string;
    let segmentId: string;
    const ids: Record<string, string> = {};

    beforeAll(async () => {
      listId = await newList('Segment list');
      ids.ana = await addSubscriber(listId, 'ana@example.com', 'Ana', { company: 'Acme Ltd', plan: 'pro' });
      ids.ben = await addSubscriber(listId, 'ben@gmail.com', 'Ben', { company: 'Bee Co' });
      await importRows(listId, [{ email: 'cleo@shop.example.net' }, { email: 'dan@example.com', name: 'Dan', fields: { plan: 'free' } }, { email: 'eve@gmail.com', name: 'Eve 100%' }]);
      ids.fay = await addSubscriber(listId, 'fay@example.com', 'Fay');
      // Never counted: suppressed, unsubscribed, checked as bad, or waiting to confirm.
      ids.gus = await addSubscriber(listId, 'gus@example.com', 'Gus');
      ids.hal = await addSubscriber(listId, 'hal@example.com', 'Hal');
      ids.ivy = await addSubscriber(listId, 'ivy@example.com', 'Ivy');
      ids.jon = await addSubscriber(listId, 'jon@example.com', 'Jon');
      expect((await owner.post('/campaign-suppressions', { organizationId: orgA, email: 'gus@example.com' })).status).toBe(201);
      expect((await owner.patch(`/campaign-subscribers/${ids.hal}`, { status: 'unsubscribed' })).status).toBe(200);
      await t.db.campaignSubscriber.update({ where: { id: ids.ivy }, data: { verification: 'bad' } });
      await t.db.campaignSubscriber.update({ where: { id: ids.jon }, data: { status: 'pending' } });

      const now = Date.now();
      await t.db.campaignSubscriber.update({ where: { id: ids.ana }, data: { consentAt: new Date(now - 400 * DAY), verification: 'good' } });
      await t.db.campaignSubscriber.update({ where: { id: ids.ben }, data: { consentAt: new Date('2026-03-15T10:00:00Z'), verification: 'risky' } });
      await t.db.campaignSubscriber.update({ where: { id: ids.fay }, data: { consentSource: 'form' } });
      await t.db.campaignSubscriber.updateMany({ where: { listId, email: 'dan@example.com' }, data: { consentSource: 'api' } });

      // Engagement history: two earlier campaigns with tracking and one without.
      const sd = sendingId;
      const past = async (name: string, track: boolean, daysAgo: number) =>
        t.db.campaign.create({
          data: { organizationId: orgA, listId, sendingDomainId: sd, name, subject: name, fromLocalPart: 'news', status: 'sent', trackClicks: track, trackOpens: track, createdAt: new Date(now - daysAgo * DAY) },
        });
      const old = await past('Old news', true, 60);
      const recent = await past('Recent news', true, 5);
      const untracked = await past('Untracked news', false, 2);
      const msg = (campaignId: string, email: string, daysAgo: number, extra: Record<string, unknown> = {}) =>
        t.db.campaignMessage.create({ data: { campaignId, organizationId: orgA, email, provider: 'other', status: 'sent', sentAt: new Date(now - daysAgo * DAY), ...extra } });
      // Ana clicked recently; Ben opened 50 days ago; Dan got both tracked campaigns and did nothing; Cleo only got the untracked one.
      await msg(old.id, 'ana@example.com', 60);
      await msg(recent.id, 'ana@example.com', 5, { clickedAt: new Date(now - 4 * DAY), clickCount: 1, openedAt: new Date(now - 4 * DAY), openCount: 1 });
      await msg(old.id, 'ben@gmail.com', 60, { openedAt: new Date(now - 50 * DAY), openCount: 1 });
      await msg(recent.id, 'ben@gmail.com', 5);
      await msg(old.id, 'dan@example.com', 60);
      await msg(recent.id, 'dan@example.com', 5);
      await msg(untracked.id, 'cleo@shop.example.net', 2);
      await msg(untracked.id, 'dan@example.com', 2);
      // Gus is suppressed: he clicked, but must still never count.
      await msg(recent.id, 'gus@example.com', 5, { clickedAt: new Date(now - 4 * DAY), clickCount: 1 });
    });

    async function count(match: string, conditions: unknown[]): Promise<number> {
      const res = await owner.post(`/campaign-lists/${listId}/segments/count`, { match, conditions });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect(res.body.total).toBe(6); // ana, ben, cleo, dan, eve, fay
      return res.body.count;
    }

    it('match on the email address and its domain', async () => {
      expect(await count('all', [{ field: 'email', op: 'is', value: 'ANA@example.com' }])).toBe(1);
      expect(await count('all', [{ field: 'email', op: 'is_not', value: 'ana@example.com' }])).toBe(5);
      expect(await count('all', [{ field: 'email', op: 'contains', value: 'e' }])).toBe(6);
      expect(await count('all', [{ field: 'email', op: 'ends_with', value: '@gmail.com' }])).toBe(2);
      expect(await count('all', [{ field: 'domain', op: 'is', value: '@gmail.com' }])).toBe(2);
      expect(await count('all', [{ field: 'domain', op: 'is_not', value: 'gmail.com' }])).toBe(4);
      expect(await count('all', [{ field: 'domain', op: 'contains', value: 'example' }])).toBe(4);
      expect(await count('all', [{ field: 'domain', op: 'ends_with', value: '.net' }])).toBe(1);
    });

    it('match on the name and on imported merge fields', async () => {
      expect(await count('all', [{ field: 'name', op: 'is', value: 'ana' }])).toBe(1);
      expect(await count('all', [{ field: 'name', op: 'is_not', value: 'Ana' }])).toBe(5);
      expect(await count('all', [{ field: 'name', op: 'contains', value: '100%' }])).toBe(1);
      expect(await count('all', [{ field: 'name', op: 'contains', value: '_' }])).toBe(0);
      expect(await count('all', [{ field: 'name', op: 'is_empty' }])).toBe(1);
      expect(await count('all', [{ field: 'name', op: 'is_not_empty' }])).toBe(5);
      expect(await count('all', [{ field: 'field', key: 'company', op: 'is', value: 'acme ltd' }])).toBe(1);
      expect(await count('all', [{ field: 'field', key: 'company', op: 'contains', value: 'co' }])).toBe(1);
      expect(await count('all', [{ field: 'field', key: 'company', op: 'is_not', value: 'Acme Ltd' }])).toBe(5);
      expect(await count('all', [{ field: 'field', key: 'company', op: 'is_empty' }])).toBe(4);
      expect(await count('all', [{ field: 'field', key: 'plan', op: 'is_not_empty' }])).toBe(2);
      expect((await owner.get(`/campaign-lists/${listId}/fields`)).body).toEqual({ fields: ['company', 'plan'] });
    });

    it('match on when and how people joined, and on address checks', async () => {
      expect(await count('all', [{ field: 'joined', op: 'before', value: '2026-03-15' }])).toBe(1); // ana
      expect(await count('all', [{ field: 'joined', op: 'before', value: '2026-03-16' }])).toBe(2); // ana, ben
      expect(await count('all', [{ field: 'joined', op: 'after', value: '2026-03-14' }])).toBe(5);
      expect(await count('all', [{ field: 'joined', op: 'after', value: '2026-03-15' }])).toBe(4);
      expect(await count('all', [{ field: 'joined', op: 'in_last_days', value: '30' }])).toBe(4);
      expect(await count('all', [{ field: 'source', op: 'is', value: 'import' }])).toBe(2); // cleo, eve (dan became api)
      expect(await count('all', [{ field: 'source', op: 'is', value: 'form' }])).toBe(1);
      expect(await count('all', [{ field: 'source', op: 'is', value: 'api' }])).toBe(1);
      expect(await count('all', [{ field: 'source', op: 'is', value: 'manual' }])).toBe(2);
      expect(await count('all', [{ field: 'source', op: 'is_not', value: 'manual' }])).toBe(4);
      expect(await count('all', [{ field: 'check', op: 'is', value: 'good' }])).toBe(1);
      expect(await count('all', [{ field: 'check', op: 'is', value: 'risky' }])).toBe(1);
      expect(await count('all', [{ field: 'check', op: 'is', value: 'unchecked' }])).toBe(4);
      expect(await count('all', [{ field: 'check', op: 'is_not', value: 'unchecked' }])).toBe(2);
      expect(await count('all', [{ field: 'check', op: 'is_not', value: 'risky' }])).toBe(5);
    });

    it('match on engagement only where tracking gave data', async () => {
      expect(await count('all', [{ field: 'clicked', op: 'in_last_days', value: '30' }])).toBe(1); // ana; gus is suppressed
      expect(await count('all', [{ field: 'clicked', op: 'in_last_days', value: '2' }])).toBe(0);
      expect(await count('all', [{ field: 'opened', op: 'in_last_days', value: '30' }])).toBe(1); // ana
      expect(await count('all', [{ field: 'opened', op: 'in_last_days', value: '90' }])).toBe(2); // ana, ben
      // The last 2 tracked campaigns: Dan opened neither; Ben opened one; Cleo had none tracked.
      expect(await count('all', [{ field: 'inactive', op: 'last_campaigns', value: '2' }])).toBe(1);
      expect(await count('all', [{ field: 'inactive', op: 'last_campaigns', value: '1' }])).toBe(2); // dan, ben (the recent one)
      expect(await count('all', [{ field: 'inactive', op: 'last_campaigns', value: '3' }])).toBe(0);
    });

    it('combine conditions with all or any', async () => {
      const conditions = [
        { field: 'domain', op: 'is', value: 'gmail.com' },
        { field: 'source', op: 'is_not', value: 'import' },
      ];
      expect(await count('all', conditions)).toBe(1); // ben
      expect(await count('any', conditions)).toBe(5); // ben, eve, ana, dan, fay
    });

    it('refuse conditions that do not make sense, with a plain message', async () => {
      const bad = await owner.post(`/campaign-lists/${listId}/segments/count`, { match: 'all', conditions: [{ field: 'joined', op: 'before', value: 'last week' }] });
      expect(bad.status).toBe(400);
      expect(bad.body.error.fields.conditions).toBe('Condition 1: Enter a date as YYYY-MM-DD.');
      expect((await owner.post(`/campaign-lists/${listId}/segments/count`, { match: 'all', conditions: [{ field: 'nope', op: 'is' }] })).status).toBe(400);
      expect((await owner.post(`/campaign-lists/${listId}/segments`, { name: 'Empty', match: 'all', conditions: [] })).body.error.fields.conditions).toMatch(/at least one/);
    });

    it('are saved on a list with a live count, and stay inside the organisation', async () => {
      const created = await owner.post(`/campaign-lists/${listId}/segments`, {
        name: 'Gmail people',
        match: 'all',
        conditions: [{ field: 'domain', op: 'is', value: 'gmail.com' }],
      });
      expect(created.status, JSON.stringify(created.body)).toBe(201);
      expect(created.body).toMatchObject({ name: 'Gmail people', match: 'all', count: 2, activeCampaigns: 0, createdBy: 'owner@example.org', listId });
      segmentId = created.body.id;
      const renamed = await owner.patch(`/campaign-segments/${segmentId}`, { name: 'Gmail readers' });
      expect(renamed.body.name).toBe('Gmail readers');
      expect((await owner.get(`/campaign-lists/${listId}/segments`)).body.items.map((s: { name: string }) => s.name)).toEqual(['Gmail readers']);
      expect((await adminB.get(`/campaign-segments/${segmentId}`)).status).toBe(404);
      expect((await adminB.get(`/campaign-lists/${listId}/segments`)).status).toBe(404);
      expect((await adminB.delete(`/campaign-segments/${segmentId}`)).status).toBe(404);
      expect((await adminB.post(`/campaign-lists/${listId}/segments/count`, { match: 'all', conditions: [{ field: 'name', op: 'is_empty' }] })).status).toBe(404);
    });

    it('narrow a campaign’s recipients when sending starts', async () => {
      const otherList = await newList('Other list');
      const wrong = await newCampaign(otherList, { segmentId });
      expect(wrong.status).toBe(400);
      expect(wrong.body.error.fields.segmentId).toMatch(/segment of the campaign’s list/);

      const created = await newCampaign(listId, { segmentId, subject: 'Segment send' });
      expect(created.status, JSON.stringify(created.body)).toBe(201);
      expect(created.body).toMatchObject({ segmentId, segmentName: 'Gmail readers', abTest: null });
      const id = created.body.id;
      expect((await owner.post(`/campaigns/${id}/preview`, {})).body.recipients).toBe(2);
      // Someone joins the segment before sending starts: the snapshot is taken at the start.
      await addSubscriber(listId, 'kim@gmail.com', 'Kim');
      expect((await owner.post(`/campaigns/${id}/schedule`, {})).status).toBe(200);
      await until(async () => (await status(id)) === 'sent', 'the segment campaign to finish');
      expect([...subjectsFor('Segment send').keys()].sort()).toEqual(['ben@gmail.com', 'eve@gmail.com', 'kim@gmail.com']);
      const report = (await owner.get(`/campaigns/${id}/report`)).body;
      expect(report).toMatchObject({ recipients: 3, sent: 3, segmentName: 'Gmail readers', abTest: null });
      expect((await t.db.campaign.findUniqueOrThrow({ where: { id } })).segmentName).toBe('Gmail readers');
    });

    it('cannot be deleted while a scheduled campaign uses it; finished campaigns keep its name', async () => {
      const draft = (await newCampaign(listId, { segmentId, subject: 'Draft with segment' })).body.id;
      const scheduled = (await newCampaign(listId, { segmentId, subject: 'Later' })).body.id;
      expect((await owner.post(`/campaigns/${scheduled}/schedule`, { at: new Date(Date.now() + 3600_000).toISOString() })).status).toBe(200);
      expect((await owner.get(`/campaign-segments/${segmentId}`)).body.activeCampaigns).toBe(1);
      const refused = await owner.delete(`/campaign-segments/${segmentId}`);
      expect(refused.status).toBe(409);
      expect(refused.body.error.code).toBe('segment_in_use');
      expect(refused.body.error.message).toMatch(/used by the campaign "Test campaign", which is scheduled/);
      expect((await owner.post(`/campaigns/${scheduled}/cancel`)).status).toBe(200);
      expect((await owner.delete(`/campaign-segments/${segmentId}`)).status).toBe(200);
      // The sent campaign still names the segment; the draft now goes to everyone.
      const sent = await t.db.campaign.findFirstOrThrow({ where: { listId, subject: 'Segment send' } });
      expect(sent).toMatchObject({ segmentId: null, segmentName: 'Gmail readers' });
      expect((await owner.get(`/campaigns/${sent.id}/report`)).body.segmentName).toBe('Gmail readers');
      expect((await owner.get(`/campaigns/${draft}`)).body).toMatchObject({ segmentId: null, segmentName: null });
      expect((await owner.get(`/campaigns/${scheduled}`)).body.segmentName).toBe('Gmail readers');
    });
  });

  describe('subject-line tests', () => {
    const AB = (extra: Record<string, unknown> = {}) => ({
      variants: [{ subject: 'Variant A subject' }, { subject: 'Variant B subject', fromName: 'Bea at Example' }],
      testPercent: 20,
      waitHours: 4,
      winnerBy: 'clicks',
      ...extra,
    });

    it('need the tracking their winner metric uses, and 2 to 4 different subjects', async () => {
      const list = await newList('Settings list');
      const noClicks = await newCampaign(list, { abTest: AB() });
      expect(noClicks.status).toBe(400);
      expect(noClicks.body.error.fields.abTest).toMatch(/Count link clicks/);
      expect((await newCampaign(list, { abTest: AB({ winnerBy: 'opens' }), trackClicks: true })).body.error.fields.abTest).toMatch(/Estimate opens/);
      expect((await newCampaign(list, { abTest: AB({ testPercent: 60 }), trackClicks: true })).status).toBe(400);
      expect((await newCampaign(list, { abTest: AB({ waitHours: 0 }), trackClicks: true })).status).toBe(400);
      expect((await newCampaign(list, { abTest: AB({ variants: [{ subject: 'Same' }, { subject: 'Same' }] }), trackClicks: true })).body.error.fields.abTest).toMatch(/same as an earlier/);
      const ok = await newCampaign(list, { abTest: AB(), trackClicks: true });
      expect(ok.status).toBe(201);
      expect(ok.body.subject).toBe('Variant A subject');
      expect(ok.body.abTest).toMatchObject({ winnerBy: 'clicks', testPercent: 20, waitHours: 4, phase: '', winner: null, variants: [{ subject: 'Variant A subject', fromName: '' }, { subject: 'Variant B subject', fromName: 'Bea at Example' }] });
      // Turning click counting off under a click test is refused; switching to "I'll choose" then allows it.
      expect((await owner.patch(`/campaigns/${ok.body.id}`, { trackClicks: false })).body.error.fields.abTest).toMatch(/Count link clicks/);
      const manual = await owner.patch(`/campaigns/${ok.body.id}`, { trackClicks: false, abTest: AB({ winnerBy: 'manual' }) });
      expect(manual.status).toBe(200);
      expect(manual.body.abTest.winnerBy).toBe('manual');
      const off = await owner.patch(`/campaigns/${ok.body.id}`, { abTest: null, subject: 'Back to one' });
      expect(off.body).toMatchObject({ abTest: null, subject: 'Back to one' });
    });

    it('send variants to a random test group, then the winner to the rest, once each, across restarts', async () => {
      const list = await newList('Test list');
      await importRows(list, Array.from({ length: 40 }, (_v, i) => ({ email: `ab${i}@example.com`, name: `Reader ${i}` })));
      const created = await newCampaign(list, { abTest: AB(), trackClicks: true });
      const id = created.body.id;
      expect((await owner.post(`/campaigns/${id}/test`, { to: ['me@example.net'] })).body.sent).toEqual(['me@example.net']);
      const tests = sink.to('me@example.net').map((m) => headerOf(m.data, 'Subject'));
      expect(tests).toEqual(['[Test A] Variant A subject', '[Test B] Variant B subject']);

      expect((await owner.post(`/campaigns/${id}/schedule`, {})).status).toBe(200);
      // Starting again (a second process, a retried job) does nothing.
      expect(await engine.start(id)).toBe(false);
      const messages = await t.db.campaignMessage.findMany({ where: { campaignId: id } });
      expect(messages).toHaveLength(40);
      const testGroup = messages.filter((m) => m.inTestGroup);
      expect(testGroup).toHaveLength(8);
      expect(testGroup.filter((m) => m.variant === 0)).toHaveLength(4);
      expect(testGroup.filter((m) => m.variant === 1)).toHaveLength(4);
      expect(messages.filter((m) => !m.inTestGroup).every((m) => m.variant === null)).toBe(true);

      await until(async () => (await t.db.campaign.findUniqueOrThrow({ where: { id } })).abPhase === 'waiting', 'the test group to be sent');
      let row = await t.db.campaign.findUniqueOrThrow({ where: { id } });
      expect(row.status).toBe('sending');
      expect(row.waitingReason).toMatch(/winner is picked at .* UTC/);
      expect(row.abDecideAt!.getTime()).toBeGreaterThan(Date.now() + 3.9 * 3600_000);
      const sentSoFar = subjectsFor('Variant ');
      expect(sentSoFar.size).toBe(8);
      expect(await t.db.campaignMessage.count({ where: { campaignId: id, status: 'held' } })).toBe(32);
      const bMessage = sink.messages.find((m) => headerOf(m.data, 'Subject') === 'Variant B subject')!;
      expect(headerOf(bMessage.data, 'From')).toBe('Bea at Example <news@news.example.org>');
      // Ticks during the wait send nothing.
      await engine.tick(id);
      expect(subjectsFor('Variant ').size).toBe(8);

      // Clicks: two B readers and one A reader.
      const a = testGroup.filter((m) => m.variant === 0);
      const b = testGroup.filter((m) => m.variant === 1);
      for (const m of [b[0]!, b[1]!, a[0]!]) await t.db.campaignMessage.update({ where: { id: m.id }, data: { clickCount: 1, clickedAt: new Date() } });
      // During the wait one held person is suppressed and another unsubscribes.
      const held = messages.filter((m) => !m.inTestGroup);
      expect((await owner.post('/campaign-suppressions', { organizationId: orgA, email: held[0]!.email })).status).toBe(201);
      expect((await owner.patch(`/campaign-subscribers/${held[1]!.subscriberId}`, { status: 'unsubscribed' })).status).toBe(200);

      const report = (await owner.get(`/campaigns/${id}/report`)).body;
      expect(report.abTest).toMatchObject({ phase: 'waiting', winner: null, waiting: 32, canChoose: false, rest: null });
      expect(report.abTest.variants.map((v: { letter: string; sent: number; clicks: number; opens: null }) => [v.letter, v.sent, v.clicks, v.opens])).toEqual([
        ['A', 4, 1, null],
        ['B', 4, 2, null],
      ]);

      // The wait is over, and the server "restarts": several ticks at once.
      await t.db.campaign.update({ where: { id }, data: { abDecideAt: new Date(Date.now() - 1000) } });
      await Promise.all([engine.tick(id), engine.tick(id), engine.tick(id)]);
      await until(async () => (await status(id)) === 'sent', 'the winner to be sent');
      await Promise.all([engine.tick(id), engine.tick(id)]);

      row = await t.db.campaign.findUniqueOrThrow({ where: { id } });
      expect(row).toMatchObject({ abPhase: 'winner', abWinner: 1, abDecidedBy: 'automatic' });
      expect(row.abWinnerReason).toMatch(/^Subject B had the highest share of people who clicked\. A: 1 of 4 clicked \(25%\); B: 2 of 4 clicked \(50%\)\.$/);
      const all = subjectsFor('Variant ');
      // Exactly one message per person: 8 in the test, 30 of the 32 held (two left out).
      expect([...all.values()].every((s) => s.length === 1)).toBe(true);
      expect(all.size).toBe(38);
      expect(all.has(held[0]!.email)).toBe(false);
      expect(all.has(held[1]!.email)).toBe(false);
      for (const m of held.slice(2)) expect(all.get(m.email)).toEqual(['Variant B subject']);
      const skipped = await t.db.campaignMessage.findMany({ where: { campaignId: id, status: 'skipped' } });
      expect(skipped.map((m) => m.email).sort()).toEqual([held[0]!.email, held[1]!.email].sort());
      expect(await t.db.event.count({ where: { type: 'campaign.ab_winner' } })).toBe(1);

      const final = (await owner.get(`/campaigns/${id}/report`)).body;
      expect(final).toMatchObject({ recipients: 40, sent: 38, skipped: 2 });
      expect(final.abTest).toMatchObject({ phase: 'winner', winner: 1, waiting: 0, canChoose: false });
      expect(final.abTest.variants[1]).toMatchObject({ letter: 'B', winner: true, recipients: 4, sent: 4, clicks: 2, fromName: 'Bea at Example' });
      expect(final.abTest.rest).toMatchObject({ recipients: 32, sent: 30, clicks: 0 });
      const recipients = (await owner.get(`/campaigns/${id}/recipients?pageSize=100&status=sent`)).body.items;
      expect(new Set(recipients.map((r: { variant: string }) => r.variant))).toEqual(new Set(['A', 'B']));
    });

    it('wait for the administrator with "I’ll choose", and a pause holds back the winner', async () => {
      const list = await newList('Manual list');
      await importRows(list, Array.from({ length: 10 }, (_v, i) => ({ email: `man${i}@example.com` })));
      const id = (await newCampaign(list, { abTest: AB({ winnerBy: 'manual', variants: [{ subject: 'Manual A' }, { subject: 'Manual B' }, { subject: 'Manual C' }] }) })).body.id;
      // Scheduled campaigns can be tests too.
      expect((await owner.post(`/campaigns/${id}/schedule`, { at: new Date(Date.now() + 3600_000).toISOString() })).status).toBe(200);
      expect((await owner.post(`/campaigns/${id}/ab-winner`, { variant: 0 })).body.error.code).toBe('ab_not_waiting');
      await t.db.campaign.update({ where: { id }, data: { scheduledAt: new Date(Date.now() - 1000) } });
      await engine.sweep();
      await until(async () => (await t.db.campaign.findUniqueOrThrow({ where: { id } })).waitingReason.includes('Choose the winning subject'), 'the wait for a choice');
      expect(subjectsFor('Manual ').size).toBe(3); // 20% of 10 is 2, but each of 3 variants gets one
      const report = (await owner.get(`/campaigns/${id}/report`)).body.abTest;
      // By default Rexo sends the subject that is ahead if nobody has chosen within 24 hours.
      expect(report).toMatchObject({ canChoose: true, waiting: 7, chooseHours: 24, decidedBy: '' });
      expect(new Date(report.decideAt).getTime()).toBeGreaterThan(Date.now() + 23.9 * 3600_000);
      expect(report.ahead).toBe(0);

      expect((await owner.post(`/campaigns/${id}/pause`)).status).toBe(200);
      expect((await owner.post(`/campaigns/${id}/ab-winner`, { variant: 5 })).status).toBe(400);
      expect((await adminB.post(`/campaigns/${id}/ab-winner`, { variant: 2 })).status).toBe(404);
      const chosen = await owner.post(`/campaigns/${id}/ab-winner`, { variant: 2 });
      expect(chosen.status, JSON.stringify(chosen.body)).toBe(200);
      expect(chosen.body.abTest).toMatchObject({ phase: 'winner', winner: 2, winnerReason: 'Chosen by owner@example.org.', decidedBy: 'admin' });
      expect((await owner.post(`/campaigns/${id}/ab-winner`, { variant: 1 })).body.error.code).toBe('ab_not_waiting');
      // Paused: nothing goes out until it is resumed.
      await engine.tick(id);
      expect(subjectsFor('Manual ').size).toBe(3);
      expect((await owner.post(`/campaigns/${id}/resume`)).status).toBe(200);
      await until(async () => (await status(id)) === 'sent', 'the chosen subject to be sent');
      const all = subjectsFor('Manual ');
      expect(all.size).toBe(10);
      expect([...all.values()].filter((s) => s[0] === 'Manual C')).toHaveLength(8);
      expect([...all.values()].every((s) => s.length === 1)).toBe(true);
      expect(await t.db.auditEvent.count({ where: { action: 'campaigns.campaign.ab_winner' } })).toBe(1);
    });

    it('send the subject that is ahead when nobody chose before the deadline, and a pause moves the deadline on', async () => {
      const list = await newList('Deadline list');
      await importRows(list, Array.from({ length: 20 }, (_v, i) => ({ email: `dl${i}@example.com` })));
      const manual = (extra: Record<string, unknown>) => AB({ winnerBy: 'manual', variants: [{ subject: 'Deadline A' }, { subject: 'Deadline B' }], ...extra });
      expect((await newCampaign(list, { abTest: manual({ chooseHours: 0 }) })).status).toBe(400);
      expect((await newCampaign(list, { abTest: manual({ chooseHours: 169 }) })).status).toBe(400);
      const created = await newCampaign(list, { trackClicks: true, abTest: manual({ chooseHours: 2 }) });
      expect(created.status, JSON.stringify(created.body)).toBe(201);
      expect(created.body.abTest).toMatchObject({ winnerBy: 'manual', chooseHours: 2, decideAt: null });
      const id = created.body.id;
      await owner.post(`/campaigns/${id}/schedule`, {});
      await until(async () => (await t.db.campaign.findUniqueOrThrow({ where: { id } })).waitingReason.includes('Rexo sends the subject that is ahead'), 'the wait for a choice');
      let report = (await owner.get(`/campaigns/${id}/report`)).body.abTest;
      const deadline = new Date(report.decideAt).getTime();
      expect(deadline).toBeGreaterThan(Date.now() + 1.9 * 3600_000);
      expect(deadline).toBeLessThan(Date.now() + 2 * 3600_000 + 60_000);
      expect(report).toMatchObject({ canChoose: true, waiting: 16, chooseHours: 2, ahead: 0 });

      // Both A readers' links were only opened by a link scanner; one B reader clicked.
      const testGroup = await t.db.campaignMessage.findMany({ where: { campaignId: id, inTestGroup: true } });
      const click = async (messageId: string, machine: boolean): Promise<void> => {
        await t.db.campaignMessage.update({ where: { id: messageId }, data: { clickCount: 1, clickedAt: new Date() } });
        await t.db.campaignEvent.create({ data: { campaignId: id, messageId, organizationId: orgA, type: 'click', linkIdx: 0, machine, machineReason: machine ? 'scanner' : '' } });
      };
      for (const m of testGroup.filter((x) => x.variant === 0)) await click(m.id, true);
      await click(testGroup.find((x) => x.variant === 1)!.id, false);
      report = (await owner.get(`/campaigns/${id}/report`)).body.abTest;
      // Raw clicks favour A (2 of 2), but likely-human clicks put B ahead (1 of 2).
      expect(report.variants.map((v: { clicks: number }) => v.clicks)).toEqual([2, 1]);
      expect(report.ahead).toBe(1);

      // Paused for an hour: the deadline moves on by an hour.
      expect((await owner.post(`/campaigns/${id}/pause`)).status).toBe(200);
      const paused = await t.db.campaign.findUniqueOrThrow({ where: { id } });
      expect(paused.pausedAt).not.toBeNull();
      await t.db.campaign.update({ where: { id }, data: { pausedAt: new Date(paused.pausedAt!.getTime() - 3600_000) } });
      // While paused, nothing is decided even past the deadline.
      await engine.tick(id, new Date(deadline + 60_000));
      expect((await t.db.campaign.findUniqueOrThrow({ where: { id } })).abPhase).toBe('waiting');
      expect((await owner.post(`/campaigns/${id}/resume`)).status).toBe(200);
      const resumed = await t.db.campaign.findUniqueOrThrow({ where: { id } });
      expect(resumed.pausedAt).toBeNull();
      const moved = resumed.abDecideAt!.getTime() - deadline;
      expect(moved).toBeGreaterThanOrEqual(3600_000);
      expect(moved).toBeLessThan(3600_000 + 30_000);
      // Before the deadline a tick sends nothing more.
      await engine.tick(id);
      expect(subjectsFor('Deadline ').size).toBe(4);

      // The deadline passes with nobody choosing (a tick at that moment; a queued tick may hold the lock for a moment).
      const after = new Date(resumed.abDecideAt!.getTime() + 1000);
      await until(async () => {
        await engine.tick(id, after);
        return (await t.db.campaign.findUniqueOrThrow({ where: { id } })).abPhase === 'winner';
      }, 'the deadline decision');
      await until(async () => (await status(id)) === 'sent', 'the subject that was ahead to be sent');
      const row = await t.db.campaign.findUniqueOrThrow({ where: { id } });
      expect(row).toMatchObject({ abPhase: 'winner', abWinner: 1, abDecidedBy: 'deadline' });
      expect(row.abWinnerReason).toMatch(
        /^Nobody chose a subject before the deadline, so Rexo sent the one that was ahead\. Subject B had the highest share of people who clicked \(link scanners left out\)\. A: 0 of 2 .*; B: 1 of 2 /,
      );
      report = (await owner.get(`/campaigns/${id}/report`)).body.abTest;
      expect(report).toMatchObject({ phase: 'winner', winner: 1, decidedBy: 'deadline', canChoose: false, ahead: null });
      expect((await owner.post(`/campaigns/${id}/ab-winner`, { variant: 0 })).body.error.code).toBe('ab_not_waiting');
      const all = subjectsFor('Deadline ');
      expect(all.size).toBe(20);
      expect([...all.values()].every((s) => s.length === 1)).toBe(true);
      expect([...all.values()].filter((s) => s[0] === 'Deadline B')).toHaveLength(18);
      const event = await t.db.event.findFirstOrThrow({ where: { type: 'campaign.ab_winner', data: { path: ['id'], equals: id } } });
      expect(event.data).toMatchObject({ winner: 'B', automatic: true, deadline: true });
    });

    it('keep waiting when asked, and without clicks or opens pick by bounces and spam reports at the deadline', async () => {
      const list = await newList('Keep waiting list');
      await importRows(list, Array.from({ length: 10 }, (_v, i) => ({ email: `kw${i}@example.com` })));
      const keep = (await newCampaign(list, { abTest: AB({ winnerBy: 'manual', chooseHours: null, variants: [{ subject: 'Keep A' }, { subject: 'Keep B' }] }) })).body;
      expect(keep.abTest).toMatchObject({ chooseHours: null });
      await owner.post(`/campaigns/${keep.id}/schedule`, {});
      await until(async () => (await t.db.campaign.findUniqueOrThrow({ where: { id: keep.id } })).abPhase === 'waiting', 'the test group');
      await until(async () => (await t.db.campaign.findUniqueOrThrow({ where: { id: keep.id } })).waitingReason !== '', 'the waiting reason');
      const kept = await t.db.campaign.findUniqueOrThrow({ where: { id: keep.id } });
      expect(kept.abDecideAt).toBeNull();
      expect(kept.waitingReason).toBe('The test group has been sent. Choose the winning subject in the report below; the rest of the list gets it then.');
      // Days later, still waiting.
      await engine.tick(keep.id, new Date(Date.now() + 30 * DAY));
      expect((await t.db.campaign.findUniqueOrThrow({ where: { id: keep.id } })).abPhase).toBe('waiting');
      expect((await owner.get(`/campaigns/${keep.id}/report`)).body.abTest).toMatchObject({ canChoose: true, decideAt: null, ahead: null });
      await owner.post(`/campaigns/${keep.id}/cancel`);

      const list2 = await newList('No tracking list');
      await importRows(list2, Array.from({ length: 10 }, (_v, i) => ({ email: `nt${i}@example.com` })));
      const plain = (await newCampaign(list2, { abTest: AB({ winnerBy: 'manual', chooseHours: 1, variants: [{ subject: 'Plain A' }, { subject: 'Plain B' }] }) })).body;
      await owner.post(`/campaigns/${plain.id}/schedule`, {});
      await until(async () => (await t.db.campaign.findUniqueOrThrow({ where: { id: plain.id } })).abDecideAt !== null, 'the deadline');
      const bounced = await t.db.campaignMessage.findFirstOrThrow({ where: { campaignId: plain.id, inTestGroup: true, variant: 0 } });
      await t.db.campaignMessage.update({ where: { id: bounced.id }, data: { delivery: 'bounced', bouncedAt: new Date() } });
      expect((await owner.get(`/campaigns/${plain.id}/report`)).body.abTest.ahead).toBe(1);
      const later = new Date(Date.now() + 2 * 3600_000);
      await until(async () => {
        await engine.tick(plain.id, later);
        return (await t.db.campaign.findUniqueOrThrow({ where: { id: plain.id } })).abPhase === 'winner';
      }, 'the deadline decision');
      await until(async () => (await status(plain.id)) === 'sent', 'the plain winner');
      const row = await t.db.campaign.findUniqueOrThrow({ where: { id: plain.id } });
      expect(row).toMatchObject({ abWinner: 1, abDecidedBy: 'deadline' });
      expect(row.abWinnerReason).toMatch(/Clicks and opens are not counted for this campaign; subject B had the fewest bounces and spam reports/);
    });

    it('can split the whole list evenly with no winner, and cancelling drops held messages', async () => {
      const list = await newList('Split list');
      await importRows(list, Array.from({ length: 9 }, (_v, i) => ({ email: `split${i}@example.com` })));
      const id = (await newCampaign(list, { abTest: AB({ winnerBy: 'split', variants: [{ subject: 'Split A' }, { subject: 'Split B' }, { subject: 'Split C' }] }) })).body.id;
      await owner.post(`/campaigns/${id}/schedule`, {});
      await until(async () => (await status(id)) === 'sent', 'the split campaign to finish');
      const all = subjectsFor('Split ');
      expect(all.size).toBe(9);
      const counts = ['Split A', 'Split B', 'Split C'].map((s) => [...all.values()].filter((v) => v[0] === s).length);
      expect(counts).toEqual([3, 3, 3]);
      const report = (await owner.get(`/campaigns/${id}/report`)).body.abTest;
      expect(report).toMatchObject({ phase: 'split', winner: null, rest: null, waiting: 0 });
      expect(report.variants.map((v: { sent: number }) => v.sent)).toEqual([3, 3, 3]);

      const list2 = await newList('Cancel list');
      await importRows(list2, Array.from({ length: 10 }, (_v, i) => ({ email: `cancel${i}@example.com` })));
      const cancelled = (await newCampaign(list2, { abTest: AB({ winnerBy: 'manual', variants: [{ subject: 'Cancel A' }, { subject: 'Cancel B' }] }) })).body.id;
      await owner.post(`/campaigns/${cancelled}/schedule`, {});
      await until(async () => (await t.db.campaign.findUniqueOrThrow({ where: { id: cancelled } })).abPhase === 'waiting', 'the test group');
      expect((await owner.post(`/campaigns/${cancelled}/cancel`)).status).toBe(200);
      expect(await t.db.campaignMessage.count({ where: { campaignId: cancelled, status: 'held' } })).toBe(0);
      expect(await t.db.campaignMessage.count({ where: { campaignId: cancelled, status: 'skipped' } })).toBe(8);
    });

    it('count opens for the winner when asked, and an automatic pause stops the winner send', async () => {
      const list = await newList('Opens list');
      await importRows(list, Array.from({ length: 20 }, (_v, i) => ({ email: `op${i}@example.com` })));
      const id = (await newCampaign(list, { abTest: AB({ winnerBy: 'opens', variants: [{ subject: 'Opens A' }, { subject: 'Opens B' }] }), trackOpens: true })).body.id;
      await owner.post(`/campaigns/${id}/schedule`, {});
      await until(async () => (await t.db.campaign.findUniqueOrThrow({ where: { id } })).abPhase === 'waiting', 'the test group');
      const a = await t.db.campaignMessage.findFirstOrThrow({ where: { campaignId: id, variant: 0, inTestGroup: true } });
      await t.db.campaignMessage.update({ where: { id: a.id }, data: { openCount: 2, openedAt: new Date() } });
      // As if bounce reports had pushed it over the safe level during the wait.
      await t.db.campaign.update({ where: { id }, data: { status: 'paused', pausedReason: 'Paused automatically: too many bounces.', abDecideAt: new Date(Date.now() - 1000) } });
      await engine.tick(id);
      expect((await t.db.campaign.findUniqueOrThrow({ where: { id } })).abPhase).toBe('waiting');
      expect(subjectsFor('Opens ').size).toBe(4);
      await owner.post(`/campaigns/${id}/resume`);
      await until(async () => (await status(id)) === 'sent', 'the opens winner');
      const row = await t.db.campaign.findUniqueOrThrow({ where: { id } });
      expect(row.abWinner).toBe(0);
      expect(row.abWinnerReason).toMatch(/opened \(estimated\)/);
      expect([...subjectsFor('Opens ').values()].filter((s) => s[0] === 'Opens A')).toHaveLength(18);
    });
  });
});
