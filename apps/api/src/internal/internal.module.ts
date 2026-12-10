import { Global, Module } from '@nestjs/common';
import { InternalGuard } from './internal.guard';

/**
 * Makes InternalGuard available to AccessGuard, which runs it for every
 * @InternalController route. Feature modules declare their internal
 * controllers themselves; nothing needs to be imported for that.
 */
@Global()
@Module({
  providers: [InternalGuard],
  exports: [InternalGuard],
})
export class InternalModule {}
