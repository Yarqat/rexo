import { Global, Module } from '@nestjs/common';
import { PasswordsService } from '../auth/passwords.service';
import {
  AccountInternalController,
  EncryptionInternalController,
  MailboxEncryptionController,
  OrganizationEncryptionController,
} from './encryption.controllers';
import { EncryptionService } from './encryption.service';

/**
 * Encrypted storage (zero-access encryption at rest with Dovecot's
 * mail_crypt). Global, because mailboxes, app passwords, delegation,
 * migrations and backups all ask it about a mailbox's keys.
 */
@Global()
@Module({
  controllers: [OrganizationEncryptionController, MailboxEncryptionController, EncryptionInternalController, AccountInternalController],
  providers: [PasswordsService, EncryptionService],
  exports: [EncryptionService],
})
export class EncryptionModule {}
