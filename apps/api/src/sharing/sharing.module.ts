import { Module } from '@nestjs/common';
import { PasswordsService } from '../auth/passwords.service';
import { UsageService } from '../mailboxes/usage.service';
import { DelegationService } from './delegation.service';
import { GrantsService } from './grants.service';
import { GroupsService } from './groups.service';
import { ModerationService } from './moderation.service';
import { SharedMailboxesService } from './shared-mailboxes.service';
import { SharingInternalController } from './sharing-internal.controller';
import { SharingInternalService } from './sharing-internal.service';
import { DelegatesController, GroupsController, SharedMailboxesController } from './sharing.controllers';

/**
 * Shared mailboxes, delegation of personal mailboxes, and groups. The
 * database is the whole interface to the mail services: Postfix and Dovecot
 * read the mail views this feature's migration defines.
 */
@Module({
  controllers: [SharedMailboxesController, DelegatesController, GroupsController, SharingInternalController],
  // PasswordsService and UsageService keep no state worth sharing, so this
  // module has its own instances rather than reaching into AppModule.
  providers: [
    PasswordsService,
    UsageService,
    GrantsService,
    SharedMailboxesService,
    DelegationService,
    ModerationService,
    GroupsService,
    SharingInternalService,
  ],
})
export class SharingModule {}
