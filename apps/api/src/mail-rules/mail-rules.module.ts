import { Module } from '@nestjs/common';
import { InternalMailRulesController } from './internal-mail-rules.controller';
import { MailRulesController } from './mail-rules.controller';
import { MailRulesService } from './mail-rules.service';

/** Forwarding switch per organisation, and what webmail needs for filters and automatic replies. */
@Module({
  controllers: [MailRulesController, InternalMailRulesController],
  providers: [MailRulesService],
})
export class MailRulesModule {}
