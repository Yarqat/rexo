import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { SecretBox } from '../common/crypto';
import { type AppConfig, CONFIG } from '../config/config';
import { DkimService } from '../domains/dkim.service';
import { DnsHealthService } from '../domains/dns-health.service';
import { DnsResolver } from '../domains/dns-resolver';
import { PrismaService } from '../infra/prisma.service';
import { CampaignTokens } from './lib/tokens';
import { CampaignsSwitch } from '../campaigns-switch/campaigns-switch.service';

/**
 * What the campaign services share: signed tokens, the secret box for
 * stored provider keys, public link addresses, and the DKIM and DNS services
 * the API already has. Those are provided by the application module itself,
 * so they are looked up once here rather than provided a second time (a
 * second DkimService would write the key files on its own timer).
 */
@Injectable()
export class CampaignsSupport implements OnModuleInit {
  readonly tokens: CampaignTokens;
  readonly box: SecretBox;
  private dkimService: DkimService | null = null;
  private dnsHealthService: DnsHealthService | null = null;
  private resolver: DnsResolver | null = null;

  constructor(
    @Inject(CONFIG) readonly config: AppConfig,
    private readonly moduleRef: ModuleRef,
    private readonly prisma: PrismaService,
  ) {
    this.tokens = new CampaignTokens(config.secretKey);
    this.box = new SecretBox(config.secretKey);
  }

  onModuleInit(): void {
    const dkim = this.moduleRef.get(DkimService, { strict: false });
    this.dkimService = dkim;
    this.dnsHealthService = this.moduleRef.get(DnsHealthService, { strict: false });
    this.resolver = this.moduleRef.get(DnsResolver, { strict: false });
    // Sending subdomains are signed by Rspamd from the same map files as
    // every other domain.
    dkim.registerSource(async () => {
      const rows = await this.prisma.campaignSendingDomain.findMany({
        select: { name: true, dkimKeys: true },
        orderBy: { name: 'asc' },
      });
      return rows.map((r) => ({ name: r.name, keys: r.dkimKeys }));
    });
    void dkim.syncFilesQuietly();
  }

  get dkim(): DkimService {
    if (!this.dkimService) throw new Error('Campaigns are not initialised yet.');
    return this.dkimService;
  }

  get dnsHealth(): DnsHealthService {
    if (!this.dnsHealthService) throw new Error('Campaigns are not initialised yet.');
    return this.dnsHealthService;
  }

  get dns(): DnsResolver {
    if (!this.resolver) throw new Error('Campaigns are not initialised yet.');
    return this.resolver;
  }

  publicLink(path: string): string {
    return `${this.config.campaigns.publicUrl}/api/v1/public/campaigns/${path}`;
  }

  unsubscribeUrl(subscriberId: string, campaignId?: string): string {
    const token = campaignId ? this.tokens.sign('unsubscribe', subscriberId, campaignId) : this.tokens.sign('unsubscribe', subscriberId);
    return this.publicLink(`unsubscribe/${token}`);
  }

  confirmUrl(subscriberId: string): string {
    return this.publicLink(`confirm/${this.tokens.sign('confirm', subscriberId)}`);
  }

  clickUrl(messageId: string, index: number): string {
    return this.publicLink(`c/${this.tokens.sign('click', messageId)}/${index}`);
  }

  openUrl(messageId: string): string {
    return this.publicLink(`o/${this.tokens.sign('open', messageId)}.gif`);
  }

  /** One recipient's own web version of a campaign message; unguessable because it is signed. */
  webVersionUrl(messageId: string): string {
    return this.publicLink(`v/${this.tokens.sign('web', messageId)}`);
  }

  formUrl(formKey: string): string {
    return this.publicLink(`subscribe/${formKey}`);
  }

  // --- marketing on or off for the server (src/campaigns-switch) ---

  private switchService(): CampaignsSwitch {
    return this.moduleRef.get(CampaignsSwitch, { strict: false });
  }

  /** False while the owner has turned marketing off: background sending, workflows, warm-up and address checks then do nothing. */
  campaignsOn(): Promise<boolean> {
    return this.switchService().enabled();
  }

  /** Runs when marketing is turned back on, to pick up work that waited. */
  whenCampaignsTurnedOn(listener: () => unknown): void {
    this.switchService().whenTurnedOn(listener);
  }
}
