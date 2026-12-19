import { Module } from '@nestjs/common';
import { DeliveryAgentGuard } from './agent.guard';
import {
  DeliveryIngestController,
  DeliveryInternalController,
  DeliverySignalController,
  DeliveryTraceController,
} from './delivery.controller';
import { DeliveryService } from './delivery.service';

/**
 * Delivery status: results from Postfix's log (sent, delayed, bounced per
 * recipient), read receipts and the opt-in "opened" signal, for webmail's
 * Sent folder and the admin panel's message trace.
 */
@Module({
  controllers: [DeliveryIngestController, DeliveryInternalController, DeliverySignalController, DeliveryTraceController],
  providers: [DeliveryService, DeliveryAgentGuard],
  exports: [DeliveryService],
})
export class DeliveryModule {}
