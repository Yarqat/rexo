import { Module } from '@nestjs/common';
import { MigrationModule } from '../migration/migration.module';
import { BackupsController } from './backups.controller';
import { BackupsRunner } from './backups.runner';
import { BackupsService } from './backups.service';

/** Encrypted remote backups with restic, through the backup service's agent. */
@Module({
  // The migration agent in the Dovecot container imports restored mailboxes.
  imports: [MigrationModule],
  controllers: [BackupsController],
  providers: [BackupsService, BackupsRunner],
})
export class BackupsModule {}
