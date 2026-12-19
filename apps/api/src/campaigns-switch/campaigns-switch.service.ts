import { Inject, Injectable, type OnApplicationBootstrap } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { AuditService, type AuditContext } from '../audit/audit.service';
import type { Actor } from '../auth/actor';
import { conflict, forbidden } from '../common/errors';
import { log } from '../common/logger';
import { type AppConfig, CONFIG } from '../config/config';
import { PrismaService } from '../infra/prisma.service';

/** The row in `settings` that says whether marketing (campaigns) is on. */
export const CAMPAIGNS_SETTING_KEY = 'campaigns';

export const CAMPAIGNS_OFF_MESSAGE = 'Marketing is turned off on this server.';

/** What every campaign route answers while marketing is off. */
export const campaignsOff = () => conflict('campaigns_off', CAMPAIGNS_OFF_MESSAGE);

/** What an account with campaign access only is told when it signs in while marketing is off. */
export const CAMPAIGN_ACCESS_OFF_MESSAGE =
  'Marketing is turned off on this server, so campaign access cannot sign in. Ask the server owner to turn it back on.';

/** How long a read is reused. Turning it on or off in this process takes effect at once. */
const CACHE_MS = 3000;

/**
 * Where the stored value came from:
 * - existing-server: written by the migration that added the switch, on a server that was already set up;
 * - existing-data: first read on a server that already had campaign lists, campaigns or sending domains;
 * - installer: first read, from REXO_CAMPAIGNS (the installer's question);
 * - default: first read with no REXO_CAMPAIGNS (installed before the question existed);
 * - owner: changed in the admin panel.
 */
export type CampaignsSource = 'existing-server' | 'existing-data' | 'installer' | 'default' | 'owner';

export interface CampaignsState {
  enabled: boolean;
  source: CampaignsSource;
  changedAt: string | null;
  changedBy: string | null;
}

const SOURCES: readonly CampaignsSource[] = ['existing-server', 'existing-data', 'installer', 'default', 'owner'];

/** The stored JSON, or null when it is missing or not understood. */
export function parseCampaignsSetting(value: unknown): CampaignsState | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const v = value as Record<string, unknown>;
  if (typeof v.enabled !== 'boolean') return null;
  return {
    enabled: v.enabled,
    source: SOURCES.includes(v.source as CampaignsSource) ? (v.source as CampaignsSource) : 'owner',
    changedAt: typeof v.changedAt === 'string' ? v.changedAt : null,
    changedBy: typeof v.changedBy === 'string' ? v.changedBy : null,
  };
}

/**
 * The value written the first time the switch is read, when no row exists
 * yet. Campaign data already on the server always means on, so nothing that
 * was in use disappears; then the installer's answer; with no answer at all
 * (a server installed before the question) it is on as well. Only a new
 * install whose owner answered No starts with marketing off.
 */
export function initialCampaignsState(hasCampaignData: boolean, atInstall: boolean | null): CampaignsState {
  if (hasCampaignData) return { enabled: true, source: 'existing-data', changedAt: null, changedBy: null };
  if (atInstall !== null) return { enabled: atInstall, source: 'installer', changedAt: null, changedBy: null };
  return { enabled: true, source: 'default', changedAt: null, changedBy: null };
}

/** Holds campaign access and nothing else (only campaign_manager roles). */
export function campaignOnlyRoles(roles: ReadonlyArray<{ role: string }>): boolean {
  return roles.length > 0 && roles.every((r) => r.role === 'campaign_manager');
}

/**
 * Whether the marketing part of Rexo (lists, segments, campaigns, workflows,
 * sending domains, IP pools for campaigns, address checking, reports and
 * campaign access) is turned on for this server.
 *
 * One row in `settings`, changed by the server owner in the admin panel
 * (Server settings). The installer's REXO_CAMPAIGNS only seeds it, once;
 * after that neither the installer nor an update changes it. Turning it off
 * deletes nothing: routes refuse with 409 campaigns_off, background sending
 * stops, and everything is back as it was when it is turned on again.
 */
@Injectable()
export class CampaignsSwitch implements OnApplicationBootstrap {
  private cached: { state: CampaignsState; at: number } | null = null;
  private readonly turnedOn: Array<() => unknown> = [];

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    @Inject(CONFIG) private readonly config: AppConfig,
  ) {}

  /** Seeds the setting at start, so the first page load does not have to. */
  async onApplicationBootstrap(): Promise<void> {
    try {
      await this.state(true);
    } catch (err) {
      log('warn', 'Could not read whether marketing is on; it is read again on the next request.', { err });
    }
  }

  async enabled(): Promise<boolean> {
    return (await this.state()).enabled;
  }

  /** Throws 409 campaigns_off while marketing is off. */
  async assertEnabled(): Promise<void> {
    if (!(await this.enabled())) throw campaignsOff();
  }

  /** Refuses a sign-in (or a session) of an account that has campaign access only, while marketing is off. */
  async allowsSignIn(roles: ReadonlyArray<{ role: string }>): Promise<boolean> {
    if (!campaignOnlyRoles(roles)) return true;
    return this.enabled();
  }

  async assertSignInAllowed(roles: ReadonlyArray<{ role: string }>): Promise<void> {
    if (!(await this.allowsSignIn(roles))) throw forbidden(CAMPAIGN_ACCESS_OFF_MESSAGE, 'campaigns_off');
  }

  /** Runs when the owner turns marketing back on (work that was waiting is picked up again). */
  whenTurnedOn(listener: () => unknown): void {
    this.turnedOn.push(listener);
  }

  async state(fresh = false): Promise<CampaignsState> {
    if (!fresh && this.cached && Date.now() - this.cached.at < CACHE_MS) return this.cached.state;
    const row = await this.prisma.setting.findUnique({ where: { key: CAMPAIGNS_SETTING_KEY } });
    const state = parseCampaignsSetting(row?.value) ?? (await this.seed());
    this.cached = { state, at: Date.now() };
    return state;
  }

  /** Writes the first value. Two callers at once: the first write wins and both return it. */
  private async seed(): Promise<CampaignsState> {
    const [lists, campaigns, domains] = await Promise.all([
      this.prisma.campaignList.count(),
      this.prisma.campaign.count(),
      this.prisma.campaignSendingDomain.count(),
    ]);
    const initial = initialCampaignsState(lists + campaigns + domains > 0, this.config.campaignsAtInstall);
    await this.prisma.setting.createMany({
      data: [{ key: CAMPAIGNS_SETTING_KEY, value: initial as unknown as Prisma.InputJsonValue }],
      skipDuplicates: true,
    });
    const row = await this.prisma.setting.findUnique({ where: { key: CAMPAIGNS_SETTING_KEY } });
    const stored = parseCampaignsSetting(row?.value) ?? initial;
    log('info', `Marketing is ${stored.enabled ? 'on' : 'off'} on this server (${stored.source}).`);
    return stored;
  }

  /** Owner only (see the controller). Writes an audit entry when the value changes. */
  async set(actor: Actor, enabled: boolean, ctx: AuditContext): Promise<CampaignsState> {
    const before = await this.state(true);
    if (before.enabled === enabled) return before;
    const state: CampaignsState = { enabled, source: 'owner', changedAt: new Date().toISOString(), changedBy: actor.email };
    const value = state as unknown as Prisma.InputJsonValue;
    // The change and its audit entry are written together, or neither is.
    await this.prisma.$transaction(async (tx) => {
      await tx.setting.upsert({ where: { key: CAMPAIGNS_SETTING_KEY }, create: { key: CAMPAIGNS_SETTING_KEY, value }, update: { value } });
      await this.audit.record(
        {
          action: enabled ? 'system.campaigns_turned_on' : 'system.campaigns_turned_off',
          actor,
          targetType: 'server',
          target: 'marketing',
          details: { enabled },
        },
        ctx,
        tx,
      );
    });
    this.cached = { state, at: Date.now() };
    if (enabled) {
      for (const listener of this.turnedOn) {
        await Promise.resolve()
          .then(listener)
          .catch((err: unknown) => log('warn', 'Some waiting marketing work could not be picked up again; it is picked up on its next run.', { err }));
      }
    }
    return state;
  }
}
