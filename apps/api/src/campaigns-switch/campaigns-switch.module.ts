import { Global, Module } from '@nestjs/common';
import { CampaignsSwitchController } from './campaigns-switch.controller';
import { CampaignsSwitch } from './campaigns-switch.service';

/**
 * Marketing on or off for the whole server (see CampaignsSwitch). Global:
 * sign-in, search, the campaign engine and the IP pools all ask it.
 * CampaignsGuard is registered as an application guard in AppModule, after
 * AccessGuard.
 */
@Global()
@Module({
  controllers: [CampaignsSwitchController],
  providers: [CampaignsSwitch],
  exports: [CampaignsSwitch],
})
export class CampaignsSwitchModule {}
