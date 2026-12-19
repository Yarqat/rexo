import { describe, expect, it } from 'vitest';
import { isCampaignRoute } from '../../src/campaigns-switch/campaigns-switch.guard';
import { campaignOnlyRoles, initialCampaignsState, parseCampaignsSetting } from '../../src/campaigns-switch/campaigns-switch.service';
import { loadConfig } from '../../src/config/config';

const env = {
  REXO_HOSTNAME: 'mail.example.org',
  DATABASE_URL: 'postgresql://rexo_app:secret@postgres:5432/rexo',
  REDIS_URL: 'redis://:secret@redis:6379',
  REXO_SECRET_KEY: '0123456789abcdef'.repeat(4),
  REXO_QUEUE_AGENT_TOKEN: 'queue-token',
};

describe('marketing switch', () => {
  describe('the installer answer (REXO_CAMPAIGNS)', () => {
    it('is 1, 0, or not set', () => {
      expect(loadConfig({ ...env, REXO_CAMPAIGNS: '1' }).campaignsAtInstall).toBe(true);
      expect(loadConfig({ ...env, REXO_CAMPAIGNS: '0' }).campaignsAtInstall).toBe(false);
      expect(loadConfig(env).campaignsAtInstall).toBeNull();
      // docker compose passes an empty value when .env has none.
      expect(loadConfig({ ...env, REXO_CAMPAIGNS: '' }).campaignsAtInstall).toBeNull();
      expect(() => loadConfig({ ...env, REXO_CAMPAIGNS: 'maybe' })).toThrow(/REXO_CAMPAIGNS must be 0 or 1/);
    });
  });

  describe('the first value', () => {
    it('keeps a server with campaign data on, whatever the installer said', () => {
      expect(initialCampaignsState(true, false)).toMatchObject({ enabled: true, source: 'existing-data' });
      expect(initialCampaignsState(true, null)).toMatchObject({ enabled: true, source: 'existing-data' });
    });

    it('follows the installer on a server with no campaign data', () => {
      expect(initialCampaignsState(false, false)).toMatchObject({ enabled: false, source: 'installer' });
      expect(initialCampaignsState(false, true)).toMatchObject({ enabled: true, source: 'installer' });
    });

    it('is on when the installer never asked (a server installed before the question)', () => {
      expect(initialCampaignsState(false, null)).toMatchObject({ enabled: true, source: 'default' });
    });
  });

  describe('the stored value', () => {
    it('reads what the migration and the admin panel write', () => {
      expect(parseCampaignsSetting({ enabled: true, source: 'existing-server' })).toEqual({ enabled: true, source: 'existing-server', changedAt: null, changedBy: null });
      expect(parseCampaignsSetting({ enabled: false, source: 'owner', changedAt: '2026-12-19T10:00:00.000Z', changedBy: 'owner@example.org' })).toEqual({
        enabled: false,
        source: 'owner',
        changedAt: '2026-12-19T10:00:00.000Z',
        changedBy: 'owner@example.org',
      });
    });

    it('ignores a value it does not understand, so the first value is written again', () => {
      for (const value of [null, undefined, 'on', 1, [], {}, { enabled: 'yes' }]) expect(parseCampaignsSetting(value)).toBeNull();
      expect(parseCampaignsSetting({ enabled: true, source: 'somewhere' })?.source).toBe('owner');
    });
  });

  describe('which routes close', () => {
    it('closes every campaign controller path', () => {
      for (const path of ['campaigns', 'campaign-lists', 'campaign-segments', 'campaign-workflows', 'campaign-access', 'campaign-settings', 'campaign-images', 'sending-domains', '/campaigns']) {
        expect(isCampaignRoute(path, false), path).toBe(true);
      }
    });

    it('leaves recipients’ links, delivery reports and the rest of the server alone', () => {
      for (const path of ['public/campaigns', 'internal/campaigns', 'internal/reply-images', 'network', 'system/campaigns', 'domains', 'auth', '', undefined]) {
        expect(isCampaignRoute(path, false), String(path)).toBe(false);
      }
    });

    it('closes a route marked as part of marketing elsewhere (IP pools)', () => {
      expect(isCampaignRoute('network', true)).toBe(true);
    });
  });

  it('knows an account with campaign access only', () => {
    expect(campaignOnlyRoles([{ role: 'campaign_manager' }])).toBe(true);
    expect(campaignOnlyRoles([{ role: 'campaign_manager' }, { role: 'campaign_manager' }])).toBe(true);
    expect(campaignOnlyRoles([{ role: 'campaign_manager' }, { role: 'org_admin' }])).toBe(false);
    expect(campaignOnlyRoles([{ role: 'owner' }])).toBe(false);
    expect(campaignOnlyRoles([])).toBe(false);
  });
});
