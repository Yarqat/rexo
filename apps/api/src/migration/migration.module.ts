import { Module } from '@nestjs/common';
import { MigrationController } from './migration.controller';
import { MigrationInternalController } from './migration.internal.controller';
import { MigrationRunner } from './migration.runner';
import { MigrationService } from './migration.service';

/** Moving mail in from other providers (IMAP, through the Dovecot container's migration agent). */
@Module({
  controllers: [MigrationController, MigrationInternalController],
  providers: [MigrationService, MigrationRunner],
  exports: [MigrationService],
})
export class MigrationModule {}
