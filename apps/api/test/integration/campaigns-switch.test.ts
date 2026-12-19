import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { RequestMethod } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { ModulesContainer } from '@nestjs/core';
import { PrismaClient } from '@prisma/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PUBLIC_KEY } from '../../src/auth/decorators';
import { CAMPAIGNS_FEATURE_KEY, isCampaignRoute } from '../../src/campaigns-switch/campaigns-switch.guard';
import { CampaignsSwitch } from '../../src/campaigns-switch/campaigns-switch.service';
import { CampaignEngine } from '../../src/campaigns/engine.service';
import { CampaignMailer } from '../../src/campaigns/mailer.service';
import { VerificationService } from '../../src/campaigns/verification/verification.service';
import { INTERNAL_KEY } from '../../src/internal/internal.guard';
import { type Client, createDatabase, OWNER, PUBLIC_IP, startApp, type TestApp, verifyDomain } from './harness';
import { decodeQp, headerOf, SmtpSink } from './smtp-sink';

const OFF = { code: 'campaigns_off', message: 'Marketing is turned off on this server.' };

async function until(check: () => boolean | Promise<boolean>, what: string, timeoutMs = 20000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}.`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

interface Route {
  method: string;
  path: string;
  open: boolean;
  campaign: boolean;
}

/** Every route the application serves, and whether it belongs to marketing. */
function allRoutes(t: TestApp): Route[] {
  const routes: Route[] = [];
  const join = (...parts: string[]) => `/${parts.flatMap((p) => p.split('/')).filter(Boolean).join('/')}`;
  for (const mod of t.app.get(ModulesContainer).values()) {
    for (const wrapper of mod.controllers.values()) {
      const type = wrapper.metatype as (new (...args: never[]) => unknown) | null;
      if (!type?.prototype) continue;
      const base = Reflect.getMetadata(PATH_METADATA, type) as string | string[] | undefined;
      const classOpen = Boolean(Reflect.getMetadata(PUBLIC_KEY, type) || Reflect.getMetadata(INTERNAL_KEY, type));
      const classMarked = Boolean(Reflect.getMetadata(CAMPAIGNS_FEATURE_KEY, type));
      for (const name of Object.getOwnPropertyNames(type.prototype)) {
        if (name === 'constructor') continue;
        const handler = (type.prototype as Record<string, unknown>)[name];
        if (typeof handler !== 'function') continue;
        const p = Reflect.getMetadata(PATH_METADATA, handler) as string | string[] | undefined;
        const method = Reflect.getMetadata(METHOD_METADATA, handler) as RequestMethod | undefined;
        if (p === undefined || method === undefined) continue;
        const open = classOpen || Boolean(Reflect.getMetadata(PUBLIC_KEY, handler) || Reflect.getMetadata(INTERNAL_KEY, handler));
        const campaign = isCampaignRoute(base, classMarked || Boolean(Reflect.getMetadata(CAMPAIGNS_FEATURE_KEY, handler)));
        for (const b of [base ?? ''].flat()) {
          for (const q of [p].flat()) routes.push({ method: RequestMethod[method], path: join(b, q), open, campaign });
        }
      }
    }
  }
  return routes;
}

describe('marketing switch on a new install that answered No', () => {
  let t: TestApp;
  let sink: SmtpSink;
  let owner: Client;
  let orgId: string;
  let admin: Client;

  async function setCampaigns(enabled: boolean) {
    const res = await owner.request('PUT', '/system/campaigns', { body: { enabled } });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body;
  }

  beforeAll(async () => {
    sink = new SmtpSink();
    await sink.start();
    t = await startApp({ REXO_CAMPAIGNS: '0', REXO_CAMPAIGNS_SMTP_ADDR: sink.addr, REXO_CAMPAIGNS_ENGINE_TIMER: '0' });
    owner = await t.bootstrap();
    orgId = (await owner.get('/organizations')).body.items[0].id;
    expect(
      (await owner.post('/admins', { email: 'admin@example.org', name: 'Org admin', password: 'org-admin-pass-1', roles: [{ role: 'org_admin', organizationId: orgId }] })).status,
    ).toBe(201);
    admin = t.client();
    expect((await admin.login('admin@example.org', 'org-admin-pass-1')).status).toBe(200);
  });
  afterAll(async () => {
    await t.close();
    await sink.stop();
  });

  it('starts with marketing off, from the installer’s answer', async () => {
    expect((await owner.get('/auth/me')).body.campaignsEnabled).toBe(false);
    expect((await admin.get('/auth/me')).body.campaignsEnabled).toBe(false);
    const setting = await owner.get('/system/campaigns');
    expect(setting.status).toBe(200);
    expect(setting.body).toEqual({
      enabled: false,
      source: 'installer',
      changedAt: null,
      changedBy: null,
      kept: { lists: 0, subscribers: 0, campaigns: 0, workflows: 0, sendingDomains: 0 },
    });
  });

  it('answers 409 campaigns_off on every campaign route, and leaves the rest of the server alone', async () => {
    const routes = allRoutes(t);
    const campaign = routes.filter((r) => r.campaign);
    expect(campaign.length).toBeGreaterThan(100);
    const keys = new Set(campaign.map((r) => `${r.method} ${r.path}`));
    for (const key of ['GET /campaigns', 'POST /campaign-lists', 'GET /campaign-access', 'GET /sending-domains', 'GET /campaign-workflows', 'POST /network/pools', 'PUT /network/campaigns/:id']) {
      expect(keys.has(key), key).toBe(true);
    }
    // Recipients' links and delivery reports are never closed.
    expect(routes.some((r) => r.campaign && (r.path.startsWith('/public/') || r.path.startsWith('/internal/')))).toBe(false);
    expect(campaign.every((r) => !r.open)).toBe(true);

    const wrong: string[] = [];
    for (const route of campaign) {
      const url = route.path.replace(/:[A-Za-z]+/g, '00000000-0000-4000-8000-000000000000').replace(/\*[A-Za-z]*/g, 'x');
      const res = await owner.request(route.method, url, route.method === 'GET' || route.method === 'DELETE' ? {} : { body: {} });
      if (res.status !== 409 || res.body?.error?.code !== OFF.code || res.body?.error?.message !== OFF.message) {
        wrong.push(`${route.method} ${route.path} answered ${res.status} ${JSON.stringify(res.body)}`);
      }
    }
    expect(wrong).toEqual([]);

    // Not signed in is still 401, and a role that may not use the route still 403.
    expect((await t.client().get('/campaign-lists')).status).toBe(401);
    expect((await admin.post('/network/pools', { name: 'x', ipIds: [] })).status).toBe(403);

    expect((await t.client().get('/health')).status).toBe(200);
    expect((await owner.get('/system/campaigns')).status).toBe(200);
    expect((await owner.get('/domains')).status).toBe(200);
    expect((await owner.get('/network')).status).toBe(200);
    expect((await owner.get('/system/version')).status).toBe(200);
  });

  it('is changed by the server owner only, with an audit entry for each change', async () => {
    expect((await admin.get('/system/campaigns')).status).toBe(403);
    expect((await admin.request('PUT', '/system/campaigns', { body: { enabled: true } })).status).toBe(403);
    expect((await owner.request('PUT', '/system/campaigns', { body: { enabled: 'yes' } })).status).toBe(400);
    expect((await owner.request('PUT', '/system/campaigns', { body: { enabled: true, extra: 1 } })).status).toBe(400);

    const on = await setCampaigns(true);
    expect(on).toMatchObject({ enabled: true, source: 'owner', changedBy: OWNER.email });
    expect(new Date(on.changedAt).getTime()).toBeGreaterThan(Date.now() - 60_000);
    expect((await owner.get('/auth/me')).body.campaignsEnabled).toBe(true);
    expect((await owner.get('/campaign-lists')).status).toBe(200);

    // The same value again is not a change.
    await setCampaigns(true);
    const audit = await owner.get('/audit?action=system.campaigns_*');
    expect(audit.body.items.map((e: { action: string }) => e.action)).toEqual(['system.campaigns_turned_on']);
    expect(audit.body.items[0]).toMatchObject({ actor: OWNER.email, targetType: 'server', target: 'marketing' });
  });

  describe('turned off on a server in use', () => {
    let sendingId: string;
    let listId: string;
    let sentId: string;
    let laterId: string;
    let saraAddress: string;
    let sara: Client;
    let runId: string;
    let formAction: string;
    const SARA_PASSWORD = 'sara-mailbox-pass-1';
    const counts = async () => ({
      lists: await t.db.campaignList.count(),
      subscribers: await t.db.campaignSubscriber.count(),
      campaigns: await t.db.campaign.count(),
      messages: await t.db.campaignMessage.count(),
      access: await t.db.adminRole.count({ where: { role: 'campaign_manager' } }),
    });
    let before: Awaited<ReturnType<typeof counts>>;

    beforeAll(async () => {
      // A verified domain with a sending subdomain, a list, two people and a sent campaign.
      const domain = (await owner.post('/domains', { organizationId: orgId, name: 'example.net' })).body;
      await verifyDomain(t, owner, domain);
      const created = await owner.post('/sending-domains', { parentDomainId: domain.id, name: 'news' });
      expect(created.status, JSON.stringify(created.body)).toBe(201);
      sendingId = created.body.id;
      t.dns.mxRecords.set('news.example.net', [{ priority: 10, exchange: 'mail.example.org' }]);
      t.dns.txtRecords.set('news.example.net', ['v=spf1 mx ~all']);
      t.dns.txtRecords.set(created.body.dkimRecord.name, [created.body.dkimRecord.value]);
      t.dns.txtRecords.set('_dmarc.example.net', ['v=DMARC1; p=none']);
      t.dns.ptrRecords.set(PUBLIC_IP, ['mail.example.org']);
      expect((await owner.post(`/sending-domains/${sendingId}/check`)).body.status).toBe('verified');
      listId = (await owner.post('/campaign-lists', { name: 'Newsletter', sendingDomainId: sendingId, fromName: 'Example News', postalAddress: '1 Example Street, Example Town' })).body.id;
      for (const email of ['ana@example.com', 'ben@example.com']) {
        expect((await owner.post(`/campaign-lists/${listId}/subscribers`, { email, consentNote: 'Signed up at the shop', consentConfirmed: true })).status).toBe(201);
      }
      const newCampaign = async (name: string, subject: string) => {
        const res = await owner.post('/campaigns', {
          name,
          listId,
          sendingDomainId: sendingId,
          subject,
          fromLocalPart: 'news',
          trackClicks: true,
          html: '<html><body><p>Hello, see <a href="https://example.com/offer">our offer</a>.</p></body></html>',
        });
        expect(res.status, JSON.stringify(res.body)).toBe(201);
        return res.body.id as string;
      };
      sentId = await newCampaign('Spring news', 'Spring is here');
      expect((await owner.post(`/campaigns/${sentId}/schedule`, {})).status).toBe(200);
      await until(async () => (await t.db.campaign.findUniqueOrThrow({ where: { id: sentId } })).status === 'sent', 'the first campaign to be sent');
      laterId = await newCampaign('Summer news', 'Summer is here');
      formAction = (await owner.get(`/campaign-lists/${listId}/form`)).body.action.replace('https://mail.example.org', t.baseUrl);

      // Campaign access for a mailbox user, signed in.
      const mailbox = (await owner.post('/mailboxes', { domainId: domain.id, localPart: 'sara', displayName: 'Sara Example', password: SARA_PASSWORD })).body;
      saraAddress = mailbox.address;
      expect((await owner.post('/campaign-access', { signIn: 'mailbox', mailboxId: mailbox.id })).status).toBe(201);
      sara = t.client();
      expect((await sara.login(saraAddress, SARA_PASSWORD)).status).toBe(200);

      // An address check waiting to run.
      runId = (await t.db.campaignVerificationRun.create({ data: { organizationId: orgId, listId, provider: 'zerobounce', total: 2, createdBy: OWNER.email } })).id;

      expect((await owner.get('/search?q=Spring')).body.items.some((h: { type: string }) => h.type === 'campaign')).toBe(true);
      before = await counts();
      await setCampaigns(false);
    });

    it('deletes nothing', async () => {
      expect(await counts()).toEqual(before);
      const setting = (await owner.get('/system/campaigns')).body;
      expect(setting).toMatchObject({ enabled: false, source: 'owner', kept: { lists: 1, subscribers: 2, campaigns: 2, workflows: 0, sendingDomains: 1 } });
      const audit = await owner.get('/audit?action=system.campaigns_*');
      expect(audit.body.items.map((e: { action: string }) => e.action)).toEqual(['system.campaigns_turned_off', 'system.campaigns_turned_on']);
    });

    it('closes campaign access: the session ends and signing in is refused', async () => {
      expect((await sara.get('/auth/me')).status).toBe(401);
      const refused = await t.client().login(saraAddress, SARA_PASSWORD);
      expect(refused.status).toBe(403);
      expect(refused.body.error.code).toBe('campaigns_off');
      expect(refused.body.error.message).toMatch(/Marketing is turned off on this server/);
      // A wrong password learns nothing new.
      expect((await t.client().login(saraAddress, 'not-the-password-1')).status).toBe(401);
      // Administrators sign in as before.
      expect((await t.client().login('admin@example.org', 'org-admin-pass-1')).status).toBe(200);
    });

    it('offers nothing from campaigns in search', async () => {
      const found = await owner.get('/search?q=Spring');
      expect(found.status).toBe(200);
      expect(found.body.items.filter((h: { type: string }) => ['campaign', 'campaign_list', 'workflow', 'template', 'sending_domain', 'subscriber', 'person'].includes(h.type))).toEqual([]);
      expect((await owner.get('/search?q=sara')).body.items.some((h: { type: string }) => h.type === 'person')).toBe(false);
    });

    it('keeps unsubscribe links and tracked links in mail already sent working', async () => {
      const ben = sink.messages.find((m) => m.to === 'ben@example.com' && /Subject: Spring/.test(m.data))!;
      const url = /<(https:[^>]+)>/.exec(headerOf(ben.data, 'List-Unsubscribe')!)![1]!.replace('https://mail.example.org', t.baseUrl);
      expect((await fetch(url)).status).toBe(200);
      const res = await fetch(url, { method: 'POST', body: 'List-Unsubscribe=One-Click', headers: { 'Content-Type': 'application/x-www-form-urlencoded' } });
      expect(res.status).toBe(200);
      expect(await res.text()).toContain('You are unsubscribed');
      expect((await t.db.campaignSubscriber.findFirstOrThrow({ where: { listId, email: 'ben@example.com' } })).status).toBe('unsubscribed');

      const ana = sink.messages.find((m) => m.to === 'ana@example.com' && /Subject: Spring/.test(m.data))!;
      const link = /\/api\/v1\/public\/campaigns\/(c\/[0-9a-f]+\/0)/.exec(decodeQp(ana.data))![1]!;
      const click = await fetch(`${t.baseUrl}/api/v1/public/campaigns/${link}`, { redirect: 'manual' });
      expect(click.status).toBe(302);
      expect(click.headers.get('location')).toBe('https://example.com/offer');
    });

    it('takes no sign-ups from forms', async () => {
      const page = await fetch(formAction, { method: 'POST', body: 'email=gil%40example.com', headers: { 'Content-Type': 'application/x-www-form-urlencoded' } });
      expect(page.status).toBe(404);
      expect(await page.text()).toContain('Sign-ups are closed');
      const json = await fetch(formAction, { method: 'POST', body: JSON.stringify({ email: 'gil@example.com' }), headers: { 'Content-Type': 'application/json', Accept: 'application/json' } });
      expect(json.status).toBe(404);
      expect(((await json.json()) as { error: { code: string } }).error.code).toBe('signup_unavailable');
      expect(await t.db.campaignSubscriber.count({ where: { email: 'gil@example.com' } })).toBe(0);
    });

    it('sends nothing: no scheduled start, no batch, no address check', async () => {
      const engine = t.app.get(CampaignEngine);
      const sentBefore = sink.messages.length;
      await t.db.campaign.update({ where: { id: laterId }, data: { status: 'scheduled', scheduledAt: new Date(Date.now() - 60_000) } });
      await engine.sweep();
      await engine.tick(laterId);
      expect((await t.db.campaign.findUniqueOrThrow({ where: { id: laterId } })).status).toBe('scheduled');
      await expect(t.app.get(CampaignMailer).open()).rejects.toMatchObject({ code: 421, message: OFF.message });

      await t.app.get(VerificationService).processRun(runId);
      expect((await t.db.campaignVerificationRun.findUniqueOrThrow({ where: { id: runId } })).status).toBe('queued');

      await new Promise((r) => setTimeout(r, 300));
      expect(sink.messages.length).toBe(sentBefore);
    });

    it('brings everything back as it was when turned on again', async () => {
      await setCampaigns(true);
      expect((await owner.get('/auth/me')).body.campaignsEnabled).toBe(true);
      expect((await owner.get('/campaigns')).body.items.map((c: { name: string }) => c.name).sort()).toEqual(['Spring news', 'Summer news']);
      expect((await t.client().login(saraAddress, SARA_PASSWORD)).status).toBe(200);

      // The campaign that came due while marketing was off starts now; Ben unsubscribed meanwhile.
      await t.app.get(CampaignEngine).sweep();
      await until(async () => (await t.db.campaign.findUniqueOrThrow({ where: { id: laterId } })).status === 'sent', 'the second campaign to be sent');
      expect(sink.messages.filter((m) => /Subject: Summer/.test(m.data)).map((m) => m.to)).toEqual(['ana@example.com']);

      // The waiting address check was picked up again (it then stops: no verification account is connected here).
      await until(async () => (await t.db.campaignVerificationRun.findUniqueOrThrow({ where: { id: runId } })).status === 'failed', 'the address check to run');
    });

    it('seeds on from campaign data, whatever the installer said, when the setting is missing', async () => {
      await t.db.setting.delete({ where: { key: 'campaigns' } });
      const state = await t.app.get(CampaignsSwitch).state(true);
      expect(state).toMatchObject({ enabled: true, source: 'existing-data' });
      expect(t.config.campaignsAtInstall).toBe(false);
    });
  });
});

describe('marketing switch on servers installed before it existed', () => {
  it('is on when the installer never asked (no REXO_CAMPAIGNS)', async () => {
    const t = await startApp();
    try {
      const owner = await t.bootstrap();
      expect((await owner.get('/auth/me')).body.campaignsEnabled).toBe(true);
      expect((await owner.get('/system/campaigns')).body).toMatchObject({ enabled: true, source: 'default' });
      expect((await owner.get('/campaign-lists')).status).toBe(200);
    } finally {
      await t.close();
    }
  });

  it('is written as on by the migration on a server that was already set up, and never changed by it again', async () => {
    const sql = await readFile(path.resolve(__dirname, '../../prisma/migrations/20261219400100_campaigns_switch/migration.sql'), 'utf8');
    const { databaseUrl } = await createDatabase();
    const db = new PrismaClient({ datasources: { db: { url: databaseUrl } } });
    try {
      // A new database: migrations run before first-time setup, so nothing is written.
      expect(await db.setting.findUnique({ where: { key: 'campaigns' } })).toBeNull();
      await db.$executeRawUnsafe(sql);
      expect(await db.setting.findUnique({ where: { key: 'campaigns' } })).toBeNull();

      // The same migration on a server that has an owner.
      await db.$executeRaw`INSERT INTO bootstrap (admin_id) VALUES (gen_random_uuid())`;
      await db.$executeRawUnsafe(sql);
      expect((await db.setting.findUniqueOrThrow({ where: { key: 'campaigns' } })).value).toEqual({ enabled: true, source: 'existing-server' });

      // An owner's choice is never overwritten.
      await db.setting.update({ where: { key: 'campaigns' }, data: { value: { enabled: false, source: 'owner' } } });
      await db.$executeRawUnsafe(sql);
      expect((await db.setting.findUniqueOrThrow({ where: { key: 'campaigns' } })).value).toEqual({ enabled: false, source: 'owner' });
    } finally {
      await db.$disconnect();
    }
  });
});
