import { Get } from '@nestjs/common';
import { InternalController, MailboxUser, type MailboxActor } from '../internal';
import type { InternalMailRulesDto } from './mail-rules.dto';
import { MailRulesService } from './mail-rules.service';

/** For webmail's filter and automatic-reply settings. */
@InternalController('mail-rules')
export class InternalMailRulesController {
  constructor(private readonly mailRules: MailRulesService) {}

  @Get()
  get(@MailboxUser() mailbox: MailboxActor): Promise<InternalMailRulesDto> {
    return this.mailRules.forMailbox(mailbox);
  }
}
