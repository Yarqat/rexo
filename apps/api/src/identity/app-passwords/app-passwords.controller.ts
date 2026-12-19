import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Actor } from '../../auth/actor';
import { ALL_ROLES, CurrentActor, ReqCtx, type RequestContext, Roles } from '../../auth/decorators';
import { IdPipe } from '../../common/id.pipe';
import { OK, OkDto } from '../../common/pagination.dto';
import { InternalController, type MailboxActor, MailboxUser } from '../../internal';
import {
  AdminAppPasswordListDto,
  CreateAppPasswordDto,
  MailboxPasswordDto,
  OrganizationIdentityDto,
  OrganizationIdentityUpdateDto,
} from './app-passwords.dto';
import { AppPasswordsService } from './app-passwords.service';

@ApiTags('mailboxes')
@Roles(...ALL_ROLES)
@Controller('mailboxes')
export class MailboxAppPasswordsController {
  constructor(private readonly appPasswords: AppPasswordsService) {}

  /** App passwords of a mailbox (and webmail sign-ins while app passwords are required). Values are never shown. */
  @Get(':id/app-passwords')
  list(@CurrentActor() actor: Actor, @Param('id', IdPipe) id: string): Promise<AdminAppPasswordListDto> {
    return this.appPasswords.listForAdmin(actor, id);
  }

  /** Revoke one app password. Mail apps using it are refused from the next sign-in. */
  @Delete(':id/app-passwords/:appPasswordId')
  @HttpCode(200)
  async remove(
    @CurrentActor() actor: Actor,
    @Param('id', IdPipe) id: string,
    @Param('appPasswordId', IdPipe) appPasswordId: string,
    @ReqCtx() ctx: RequestContext,
  ): Promise<OkDto> {
    await this.appPasswords.removeForAdmin(actor, id, appPasswordId, ctx);
    return OK;
  }
}

@ApiTags('organizations')
@Roles('owner', 'org_admin')
@Controller('organizations')
export class OrganizationIdentityController {
  constructor(private readonly appPasswords: AppPasswordsService) {}

  /** Sign-in rules of an organisation. */
  @Get(':id/identity')
  get(@CurrentActor() actor: Actor, @Param('id', IdPipe) id: string): Promise<OrganizationIdentityDto> {
    return this.appPasswords.getOrganizationSettings(actor, id);
  }

  /** Turn "require app passwords for mail apps" on or off. */
  @Patch(':id/identity')
  update(
    @CurrentActor() actor: Actor,
    @Param('id', IdPipe) id: string,
    @Body() dto: OrganizationIdentityUpdateDto,
    @ReqCtx() ctx: RequestContext,
  ): Promise<OrganizationIdentityDto> {
    return this.appPasswords.updateOrganizationSettings(actor, id, dto.requireAppPasswords, ctx);
  }
}

/** Webmail's settings screen and sign-in (internal API). */
@InternalController('identity')
export class AppPasswordsInternalController {
  constructor(private readonly appPasswords: AppPasswordsService) {}

  @Get('app-passwords')
  list(@MailboxUser() mailbox: MailboxActor) {
    return this.appPasswords.listForMailbox(mailbox);
  }

  @Post('app-passwords')
  create(@MailboxUser() mailbox: MailboxActor, @Body() dto: CreateAppPasswordDto) {
    return this.appPasswords.createForMailbox(mailbox, dto.name, dto.credential);
  }

  @Delete('app-passwords/:id')
  @HttpCode(200)
  async remove(@MailboxUser() mailbox: MailboxActor, @Param('id', IdPipe) id: string): Promise<OkDto> {
    await this.appPasswords.removeForMailbox(mailbox, id);
    return OK;
  }

  @Post('password-check')
  @HttpCode(200)
  check(@MailboxUser() mailbox: MailboxActor, @Body() dto: MailboxPasswordDto) {
    return this.appPasswords.checkPassword(mailbox, dto.password);
  }

  @Post('webmail-credentials')
  createCredential(@MailboxUser() mailbox: MailboxActor, @Body() dto: MailboxPasswordDto) {
    return this.appPasswords.createWebmailCredential(mailbox, dto.password);
  }

  @Delete('webmail-credentials/:id')
  @HttpCode(200)
  async removeCredential(@MailboxUser() mailbox: MailboxActor, @Param('id', IdPipe) id: string): Promise<OkDto> {
    await this.appPasswords.removeWebmailCredential(mailbox, id);
    return OK;
  }
}
