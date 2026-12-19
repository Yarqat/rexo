import { Module } from '@nestjs/common';
import { PasswordsService } from '../auth/passwords.service';
import { HostUpdateService } from './host-update.service';
import { NewsService } from './news.service';
import { SystemController } from './system.controller';
import { SystemService } from './system.service';
import { UpdateCheckService } from './update-check.service';

/** Update checks against GitHub, and updates started from the admin panel through the host's run folder. */
@Module({
  controllers: [SystemController],
  providers: [PasswordsService, HostUpdateService, UpdateCheckService, SystemService, NewsService],
  // First-time setup signs the owner up for release news when they ask.
  exports: [NewsService],
})
export class SystemModule {}
