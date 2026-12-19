import { Injectable } from '@nestjs/common';
import { PrismaService } from '../infra/prisma.service';
import { AbTestService } from './ab-test.service';
import { CampaignActivity, type Visit } from './activity.service';
import { storedVariants } from './lib/abtest';
import { webPage } from './lib/web-version';
import { renderFor } from './lib/render';
import { CampaignsSupport } from './support.service';

export type WebVersion = { kind: 'page'; html: string; personal: boolean } | { kind: 'test' } | { kind: 'missing' };

/**
 * "View in browser": each recipient's own copy of a campaign message at an
 * unguessable (signed) address. Merge fields are filled in for that person
 * and the unsubscribe link works; there is no tracking image and links go
 * straight to where they point. When the person has been deleted, or their
 * address is suppressed, the page is the generic version with no personal
 * details. Each view is counted for the report.
 */
@Injectable()
export class WebVersionService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly support: CampaignsSupport,
    private readonly abTests: AbTestService,
    private readonly activity: CampaignActivity,
  ) {}

  async render(token: string, visit: Visit): Promise<WebVersion> {
    if (token === 'test') return { kind: 'test' };
    const messageId = this.support.tokens.verify('web', token, 1)?.[0];
    if (!messageId) return { kind: 'missing' };
    const message = await this.prisma.campaignMessage.findUnique({
      where: { id: messageId },
      include: { campaign: { include: { list: true } } },
    });
    // Only messages that were sent ever carried the link.
    if (!message || message.status !== 'sent') return { kind: 'missing' };
    const { campaign } = message;
    const [subscriber, suppression] = await Promise.all([
      message.subscriberId ? this.prisma.campaignSubscriber.findUnique({ where: { id: message.subscriberId } }) : null,
      this.prisma.campaignSuppression.findUnique({ where: { organizationId_email: { organizationId: message.organizationId, email: message.email } } }),
    ]);
    const personal = Boolean(subscriber && subscriber.email === message.email && !suppression);
    const { subject } = this.abTests.contentOf(campaign, storedVariants(campaign.abVariants), message.variant);
    const content = renderFor(
      { subject, html: campaign.html, text: '' },
      {
        email: personal && subscriber ? subscriber.email : '',
        name: personal && subscriber ? subscriber.name : '',
        fields: personal && subscriber ? ((subscriber.fields ?? {}) as Record<string, unknown>) : {},
        // The person's own link keeps working even after their record is deleted (the message still says who it was).
        unsubscribeUrl: message.subscriberId ? this.support.unsubscribeUrl(message.subscriberId, campaign.id) : this.support.publicLink('unsubscribe/test'),
        postalAddress: campaign.list.postalAddress,
        listName: campaign.list.name,
        webVersionUrl: this.support.webVersionUrl(message.id),
      },
    );
    await this.activity.webView(message, visit);
    return { kind: 'page', html: webPage(content.subject, content.html), personal };
  }
}
