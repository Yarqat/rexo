import { Global, Module } from '@nestjs/common';
import { EventsService } from './events.service';

/** Makes EventsService injectable everywhere. Relies on the global CoreModule for the database. */
@Global()
@Module({
  providers: [EventsService],
  exports: [EventsService],
})
export class EventsModule {}
