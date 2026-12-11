import { type MiddlewareConsumer, Module, type NestModule, RequestMethod } from '@nestjs/common';
import { CAMPAIGN_CONTROLLERS } from './campaigns.controller';
import { CampaignsService } from './campaigns.service';
import { CampaignEngine } from './engine.service';
import { FormBodyMiddleware } from './form-body.middleware';
import { InboundController } from './inbound.controller';
import { InboundService } from './inbound.service';
import { ListsService } from './lists.service';
import { CampaignMailer } from './mailer.service';
import { PublicCampaignsController } from './public.controller';
import { PublicCampaignsService } from './public.service';
import { SendingDomainsService } from './sending-domains.service';
import { CampaignsSupport } from './support.service';
import { TemplatesService } from './templates.service';
import { VerificationService } from './verification/verification.service';

/**
 * Campaigns: opted-in bulk mail from sending subdomains. Relies on the
 * global core, jobs and events modules, and looks up the application's own
 * DkimService and DnsHealthService (see CampaignsSupport).
 */
@Module({
  controllers: [...CAMPAIGN_CONTROLLERS, PublicCampaignsController, InboundController],
  providers: [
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
  ],
})
export class CampaignsModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(FormBodyMiddleware).forRoutes(
      { path: 'public/campaigns/subscribe/*path', method: RequestMethod.POST },
      { path: 'public/campaigns/confirm/*path', method: RequestMethod.POST },
      { path: 'public/campaigns/unsubscribe/*path', method: RequestMethod.POST },
    );
  }
}
