import { Injectable } from '@nestjs/common';
import type { CampaignMessage } from '@prisma/client';
import { log } from '../../common/logger';
import { EventsService } from '../../events/events.service';
import { matchesEventType } from '../../identity/webhooks/event-types';
import { PrismaService } from '../../infra/prisma.service';

/** What happened to one campaign message; webhooks receive these as campaign.message.<kind>. */
export type MessageEventKind = 'sent' | 'delivered' | 'opened' | 'clicked' | 'unsubscribed' | 'bounced' | 'complained';

const CACHE_MS = 30_000;

/**
 * Per-message campaign events for webhooks. They go into the events table
 * like every other event, so the webhook dispatcher scopes them to the
 * organisation, signs them and retries them as it does for the rest.
 *
 * A campaign can mean thousands of these an hour, so one is only written
 * when an enabled webhook of the organisation (or a server-wide one) is
 * subscribed to it; the list of subscriptions is cached for 30 seconds.
 * Recording never holds up sending: failures are logged.
 */
@Injectable()
export class CampaignEvents {
  private cache = new Map<string, { at: number; patterns: string[] }>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly events: EventsService,
  ) {}

  private async patterns(organizationId: string): Promise<string[]> {
    const hit = this.cache.get(organizationId);
    if (hit && Date.now() - hit.at < CACHE_MS) return hit.patterns;
    const rows = await this.prisma.webhookEndpoint.findMany({
      where: { enabled: true, OR: [{ organizationId }, { organizationId: null }] },
      select: { eventTypes: true },
    });
    const patterns = rows.flatMap((r) => r.eventTypes);
    this.cache.set(organizationId, { at: Date.now(), patterns });
    return patterns;
  }

  /** Forgets the cached subscriptions (tests, and after a webhook changes). */
  reset(): void {
    this.cache.clear();
  }

  /**
   * Records one event when a webhook wants it. The address and subscriber
   * are looked up when not given, and a click's link address from its
   * index (`linkIdx`), only once it is known someone is subscribed.
   */
  async message(
    kind: MessageEventKind,
    message: Pick<CampaignMessage, 'id' | 'campaignId' | 'organizationId'> & Partial<Pick<CampaignMessage, 'email' | 'subscriberId'>>,
    extra: Record<string, unknown> = {},
  ): Promise<void> {
    const type = `campaign.message.${kind}`;
    try {
      if (!matchesEventType(await this.patterns(message.organizationId), type)) return;
      let { email, subscriberId } = message;
      if (email === undefined || subscriberId === undefined) {
        const row = await this.prisma.campaignMessage.findUnique({ where: { id: message.id }, select: { email: true, subscriberId: true } });
        email = row?.email ?? '';
        subscriberId = row?.subscriberId ?? null;
      }
      const more: Record<string, unknown> = {};
      if (typeof extra.linkIdx === 'number' && extra.url === undefined) {
        const link = await this.prisma.campaignLink.findUnique({ where: { campaignId_idx: { campaignId: message.campaignId, idx: extra.linkIdx } }, select: { url: true } });
        more.url = link?.url ?? null;
      }
      await this.events.emit(
        type,
        { campaignId: message.campaignId, messageId: message.id, email, subscriberId, at: new Date().toISOString(), ...extra, ...more },
        { organizationId: message.organizationId },
      );
    } catch (err) {
      log('error', 'Could not record a campaign message event.', { type, err });
    }
  }
}
