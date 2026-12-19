import { Module } from '@nestjs/common';
import { DeliveryModule } from '../delivery/delivery.module';
import { TrackingInternalController, TrackingPublicController } from './tracking.controller';
import { TrackingService } from './tracking.service';

/**
 * Email tracking: the opt-in open pixel and link-click addresses of messages
 * a mailbox sends, the counts webmail shows that mailbox, and nothing for
 * anyone else. Builds on delivery status (its settings and retention). No
 * events are emitted: tracking stays private to the sender.
 */
@Module({
  imports: [DeliveryModule],
  controllers: [TrackingInternalController, TrackingPublicController],
  providers: [TrackingService],
  exports: [TrackingService],
})
export class TrackingModule {}
