import { Body, Controller, Get, HttpCode, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Actor } from '../auth/actor';
import { ALL_ROLES, CurrentActor, ReqCtx, type RequestContext, Roles } from '../auth/decorators';
import { IdPipe } from '../common/id.pipe';
import { InternalController, type MailboxActor, MailboxUser } from '../internal';
import {
  ChangePasswordDto,
  EncryptionCredentialDto,
  EncryptionPasswordDto,
  MailboxEncryptionDto,
  OrganizationEncryptionDto,
  RecoverDto,
  StartOverDto,
  UpdateMailboxEncryptionDto,
  UpdateOrganizationEncryptionDto,
} from './encryption.dto';
import { EncryptionService } from './encryption.service';

@ApiTags('organizations')
@Roles('owner', 'org_admin')
@Controller('organizations')
export class OrganizationEncryptionController {
  constructor(private readonly encryption: EncryptionService) {}

  /** Encrypted storage for the organisation: the switch and how many mailboxes are encrypted. */
  @Get(':id/encryption')
  get(@CurrentActor() actor: Actor, @Param('id', IdPipe) id: string): Promise<OrganizationEncryptionDto> {
    return this.encryption.getOrganization(actor, id);
  }

  /**
   * Turn encrypted storage on or off. On: each mailbox gets its keys at the
   * person's next webmail sign-in (or when an administrator sets its
   * password). Off: new mail is stored unencrypted again; mail already
   * encrypted stays encrypted and readable by its owner.
   */
  @Patch(':id/encryption')
  update(
    @CurrentActor() actor: Actor,
    @Param('id', IdPipe) id: string,
    @Body() dto: UpdateOrganizationEncryptionDto,
    @ReqCtx() ctx: RequestContext,
  ): Promise<OrganizationEncryptionDto> {
    return this.encryption.updateOrganization(actor, id, dto.encryptedStorage, ctx);
  }
}

@ApiTags('mailboxes')
@Roles(...ALL_ROLES)
@Controller('mailboxes')
export class MailboxEncryptionController {
  constructor(private readonly encryption: EncryptionService) {}

  @Get(':id/encryption')
  get(@CurrentActor() actor: Actor, @Param('id', IdPipe) id: string): Promise<MailboxEncryptionDto> {
    return this.encryption.getMailbox(actor, id);
  }

  /** Follow the organisation's switch, or turn encrypted storage on or off for this mailbox only. */
  @Patch(':id/encryption')
  update(
    @CurrentActor() actor: Actor,
    @Param('id', IdPipe) id: string,
    @Body() dto: UpdateMailboxEncryptionDto,
    @ReqCtx() ctx: RequestContext,
  ): Promise<MailboxEncryptionDto> {
    return this.encryption.setMailboxChoice(actor, id, dto.choice, ctx);
  }
}

/** Webmail (internal API): the signed-in person's own encrypted storage. */
@InternalController('encryption')
export class EncryptionInternalController {
  constructor(private readonly encryption: EncryptionService) {}

  /** `?counts=1` also asks the mail server how many messages are still stored unencrypted. */
  @Get()
  status(@MailboxUser() mailbox: MailboxActor, @Query('counts') counts?: string) {
    return this.encryption.status(mailbox, counts === '1');
  }

  /** Right after sign-in, with the password: makes keys when needed and hands out a recovery key once. */
  @Post('sign-in')
  @HttpCode(200)
  signIn(@MailboxUser() mailbox: MailboxActor, @Body() dto: EncryptionPasswordDto) {
    return this.encryption.onSignIn(mailbox, dto.password);
  }

  @Post('recovery-key')
  @HttpCode(200)
  newRecoveryKey(@MailboxUser() mailbox: MailboxActor, @Body() dto: EncryptionPasswordDto) {
    return this.encryption.newRecoveryKeyFor(mailbox, dto.password);
  }

  @Post('recovery-key/confirm')
  @HttpCode(200)
  confirm(@MailboxUser() mailbox: MailboxActor) {
    return this.encryption.confirmRecoveryKey(mailbox);
  }

  @Post('recover')
  @HttpCode(200)
  recover(@MailboxUser() mailbox: MailboxActor, @Body() dto: RecoverDto) {
    return this.encryption.recover(mailbox, dto.recoveryKey, dto.password, dto.sessionCredential);
  }

  @Post('start-over')
  @HttpCode(200)
  startOver(@MailboxUser() mailbox: MailboxActor, @Body() dto: StartOverDto) {
    return this.encryption.startOver(mailbox, dto.password, dto.confirm, dto.sessionCredential);
  }

  /** Encrypt the mail stored before encryption was on. Needs the password (or the session's own credential). */
  @Post('existing-mail')
  @HttpCode(200)
  encryptExisting(@MailboxUser() mailbox: MailboxActor, @Body() dto: EncryptionCredentialDto) {
    return this.encryption.encryptExisting(mailbox, dto.credential);
  }
}

/** Webmail (internal API): the person changes their own mailbox password. */
@InternalController('account')
export class AccountInternalController {
  constructor(private readonly encryption: EncryptionService) {}

  @Post('password')
  @HttpCode(200)
  changePassword(@MailboxUser() mailbox: MailboxActor, @Body() dto: ChangePasswordDto) {
    return this.encryption.changeOwnPassword(mailbox, dto.currentPassword, dto.newPassword);
  }
}
