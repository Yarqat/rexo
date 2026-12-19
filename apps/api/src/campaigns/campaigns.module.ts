import { type MiddlewareConsumer, Module, type NestModule, RequestMethod } from '@nestjs/common';
import { DeliveryModule } from '../delivery/delivery.module';
import { AbTestService } from './ab-test.service';
import { CampaignActivity } from './activity.service';
import { ANALYTICS_CONTROLLERS } from './analytics.controller';
import { CampaignAnalyticsService } from './analytics.service';
import { CampaignInsightsService } from './insights.service';
import { WebVersionController } from './web-version.controller';
import { WebVersionService } from './web-version.service';
import { CAMPAIGN_CONTROLLERS } from './campaigns.controller';
import { CampaignsService } from './campaigns.service';
import { CampaignEngine } from './engine.service';
import { FormBodyMiddleware } from './form-body.middleware';
import { ImageBodyMiddleware } from './image-body.middleware';
import { CampaignImagesController } from './images.controller';
import { ReplyImagesController } from './reply-images.controller';
import { CampaignImagesService } from './images.service';
import { InboundController } from './inbound.controller';
import { InboundService } from './inbound.service';
import { ListsService } from './lists.service';
import { CampaignMailer } from './mailer.service';
import { PublicCampaignsController } from './public.controller';
import { PublicCampaignsService } from './public.service';
import { SEGMENT_CONTROLLERS } from './segments.controller';
import { SegmentsService } from './segments.service';
import { SendingDomainsService } from './sending-domains.service';
import { CampaignAudienceService } from './sending/audience.service';
import { CampaignEvents } from './sending/campaign-events.service';
import { DeliveryGate } from './sending/delivery-gate.service';
import { EstimateService } from './sending/estimate.service';
import { defaultLinkCheckNetwork, LINK_CHECK_NETWORK } from './sending/link-check';
import { PresendService } from './sending/presend.service';
import { ResendService } from './sending/resend.service';
import { SENDING_CONTROLLERS } from './sending/sending.controller';
import { CampaignSettingsService } from './sending/settings.service';
import { CampaignsSupport } from './support.service';
import { TagsService } from './tags.service';
import { TemplatesService } from './templates.service';
import { VerificationService } from './verification/verification.service';
import { defaultWebhookNetwork, WEBHOOK_NETWORK } from '../identity/webhooks/address-policy';
import { WorkflowStepActions } from './workflows.actions';
import { WORKFLOW_CONTROLLERS } from './workflows.controller';
import { WorkflowEngine } from './workflows.engine';
import { WorkflowFeedback } from './workflows.feedback';
import { WorkflowOutbox } from './workflows.outbox';
import { WorkflowsService } from './workflows.service';
import { MailOpsModule } from '../mail-ops/mail-ops.module';
import { PROVIDER_CONTROLLERS } from './providers/providers.controller';
import { ProviderEventsService } from './providers/provider-events.service';
import { SendingProvidersService } from './providers/providers.service';
import { ProviderRouting } from './providers/routing.service';

/**
 * Campaigns: opted-in bulk mail from sending subdomains. Relies on the
 * global core, jobs and events modules, and looks up the application's own
 * DkimService and DnsHealthService (see CampaignsSupport).
 */
@Module({
  // Campaign activity follows the delivery retention period, like other tracking.
  // Send through: the relay maps (MailOpsModule's RelayService) carry each provider's route.
  imports: [DeliveryModule, MailOpsModule],
  controllers: [
    ...CAMPAIGN_CONTROLLERS,
    ...SEGMENT_CONTROLLERS,
    ...WORKFLOW_CONTROLLERS,
    ...SENDING_CONTROLLERS,
    CampaignImagesController,
    // mail-rules: pictures for designed automatic replies, from webmail.
    ReplyImagesController,
    ...ANALYTICS_CONTROLLERS,
    PublicCampaignsController,
    WebVersionController,
    InboundController,
    // send through an outside provider (src/campaigns/providers)
    ...PROVIDER_CONTROLLERS,
  ],
  providers: [
    SegmentsService,
    AbTestService,
    CampaignImagesService,
    CampaignsSupport,
    CampaignMailer,
    SendingDomainsService,
    ListsService,
    TemplatesService,
    CampaignEngine,
    CampaignsService,
    InboundService,
    PublicCampaignsService,
    VerificationService,
    // campaign workflows and tags
    { provide: WEBHOOK_NETWORK, useValue: defaultWebhookNetwork },
    WorkflowStepActions,
    WorkflowOutbox,
    WorkflowEngine,
    WorkflowFeedback,
    WorkflowsService,
    TagsService,
    // sending settings (src/campaigns/sending)
    CampaignSettingsService,
    CampaignAudienceService,
    DeliveryGate,
    CampaignEvents,
    ResendService,
    EstimateService,
    PresendService,
    { provide: LINK_CHECK_NETWORK, useValue: defaultLinkCheckNetwork },
    // reports and analytics
    CampaignActivity,
    CampaignAnalyticsService,
    CampaignInsightsService,
    WebVersionService,
    // send through an outside provider
    SendingProvidersService,
    ProviderEventsService,
    ProviderRouting,
  ],
})
export class CampaignsModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(FormBodyMiddleware).forRoutes(
      { path: 'public/campaigns/subscribe/*path', method: RequestMethod.POST },
      { path: 'public/campaigns/confirm/*path', method: RequestMethod.POST },
      { path: 'public/campaigns/unsubscribe/*path', method: RequestMethod.POST },
    );
    consumer.apply(ImageBodyMiddleware).forRoutes(
      { path: 'campaign-images', method: RequestMethod.POST },
      { path: 'internal/reply-images', method: RequestMethod.POST },
    );
  }
}
