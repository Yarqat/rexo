import { Global, Module } from '@nestjs/common';
import { JobsService } from './jobs.service';

/** Makes JobsService injectable everywhere. Relies on the global CoreModule for the configuration. */
@Global()
@Module({
  providers: [JobsService],
  exports: [JobsService],
})
export class JobsModule {}
