import { Body, Controller, Delete, Get, HttpCode, Param, Post, Res } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { AuditService } from '../../audit/audit.service';
import { Actor } from '../../auth/actor';
import { MeDto } from '../../auth/auth.dto';
import {
  Authenticated,
  AuthRateLimit,
  CurrentActor,
  OwnAccount,
  Public,
  ReqCtx,
  type RequestContext,
  SessionOnly,
} from '../../auth/decorators';
import { SessionsService } from '../../auth/sessions.service';
import { IdPipe } from '../../common/id.pipe';
import { OK, OkDto } from '../../common/pagination.dto';
import { PrismaService } from '../../infra/prisma.service';
import { InternalController, type MailboxActor, MailboxUser } from '../../internal';
import { AdminPasskeysService } from './admin-passkeys.service';
import {
  PasskeyAnswerDto,
  PasskeyListDto,
  PasskeyLoginDto,
  PasskeyOptionsDto,
  RegisteredPasskeyDto,
  RegisterPasskeyDto,
  RemovePasskeyDto,
} from './passkeys.dto';
import { invalidPasskey, type PasskeyDto, WebauthnService } from './webauthn.service';

@ApiTags('auth')
@Controller('auth')
export class AdminPasskeysController {
  constructor(
    private readonly passkeys: AdminPasskeysService,
    private readonly sessions: SessionsService,
  ) {}

  /** The signed-in administrator's passkeys. */
  @Authenticated()
  @OwnAccount()
  @Get('passkeys')
  list(@CurrentActor() actor: Actor): Promise<PasskeyListDto> {
    return this.passkeys.list(actor);
  }

  /** Start adding a passkey. Pass the answer to the browser's `navigator.credentials.create` (e.g. `startRegistration`). */
  @Authenticated()
  @OwnAccount()
  @SessionOnly()
  @Post('passkeys/registration-options')
  @HttpCode(200)
  async registrationOptions(@CurrentActor() actor: Actor): Promise<Record<string, unknown>> {
    return (await this.passkeys.registrationOptions(actor)) as unknown as Record<string, unknown>;
  }

  /**
   * Finish adding a passkey. When it is the account's first second step,
   * the answer carries recovery codes, shown this once. Other sessions are signed out.
   */
  @Authenticated()
  @OwnAccount()
  @SessionOnly()
  @AuthRateLimit()
  @Post('passkeys')
  register(
    @CurrentActor() actor: Actor,
    @Body() dto: RegisterPasskeyDto,
    @ReqCtx() ctx: RequestContext,
  ): Promise<RegisteredPasskeyDto> {
    return this.passkeys.register(actor, dto.name, dto.response, ctx);
  }

  /** Remove a passkey. Needs `currentPassword`, or a current authenticator (or recovery) code in `code`. */
  @Authenticated()
  @OwnAccount()
  @SessionOnly()
  @AuthRateLimit()
  @Delete('passkeys/:id')
  @HttpCode(200)
  async remove(
    @CurrentActor() actor: Actor,
    @Param('id', IdPipe) id: string,
    @Body() dto: RemovePasskeyDto,
    @ReqCtx() ctx: RequestContext,
  ): Promise<OkDto> {
    await this.passkeys.remove(actor, id, dto, ctx);
    return OK;
  }

  /** Start signing in with a passkey alone (no email or password). */
  @Public()
  @AuthRateLimit()
  @Post('passkey/options')
  @HttpCode(200)
  options(): Promise<PasskeyOptionsDto> {
    return this.passkeys.passwordlessOptions();
  }

  /** Finish signing in with a passkey alone. Sets the same cookies as `POST /auth/login`. */
  @Public()
  @AuthRateLimit()
  @Post('passkey/login')
  @HttpCode(200)
  async login(
    @Body() dto: PasskeyLoginDto,
    @ReqCtx() ctx: RequestContext,
    @Res({ passthrough: true }) res: Response,
  ): Promise<MeDto> {
    const { me, session } = await this.passkeys.passwordlessLogin(dto.challengeId, dto.response, ctx);
    this.sessions.setCookies(res, session);
    return me;
  }
}

/**
 * Webmail's passkeys (internal API). For mailboxes a passkey is only ever a
 * second step after the password: webmail needs the password to open the
 * mailbox over IMAP, and keeping it out of the API means a stolen passkey
 * session can never mint mailbox access on its own.
 */
@InternalController('identity/passkeys')
export class MailboxPasskeysInternalController {
  constructor(
    private readonly webauthn: WebauthnService,
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  private record(mailbox: MailboxActor, action: string, name: string): Promise<void> {
    return this.audit.record({
      action,
      actorLabel: mailbox.address,
      targetType: 'mailbox',
      targetId: mailbox.mailboxId,
      target: mailbox.address,
      organizationId: mailbox.organizationId,
      details: { name },
    });
  }

  @Get()
  async list(@MailboxUser() mailbox: MailboxActor): Promise<{ items: PasskeyDto[] }> {
    return { items: await this.webauthn.list({ kind: 'mailbox', id: mailbox.mailboxId }) };
  }

  @Post('registration-options')
  @HttpCode(200)
  async registrationOptions(@MailboxUser() mailbox: MailboxActor): Promise<Record<string, unknown>> {
    const row = await this.prisma.mailbox.findUnique({ where: { id: mailbox.mailboxId }, select: { displayName: true } });
    const options = await this.webauthn.registrationOptions(
      { kind: 'mailbox', id: mailbox.mailboxId },
      mailbox.address,
      row?.displayName || mailbox.address,
    );
    return options as unknown as Record<string, unknown>;
  }

  @Post()
  async register(@MailboxUser() mailbox: MailboxActor, @Body() dto: RegisterPasskeyDto): Promise<PasskeyDto> {
    const passkey = await this.webauthn.register({ kind: 'mailbox', id: mailbox.mailboxId }, dto.name, dto.response);
    await this.record(mailbox, 'mailbox.passkey_added', passkey.name);
    return passkey;
  }

  @Delete(':id')
  @HttpCode(200)
  async remove(@MailboxUser() mailbox: MailboxActor, @Param('id', IdPipe) id: string): Promise<OkDto> {
    const removed = await this.webauthn.remove({ kind: 'mailbox', id: mailbox.mailboxId }, id);
    await this.record(mailbox, 'mailbox.passkey_removed', removed.name);
    return OK;
  }

  @Post('authentication-options')
  @HttpCode(200)
  async authenticationOptions(@MailboxUser() mailbox: MailboxActor): Promise<{ required: boolean; options?: Record<string, unknown> }> {
    const options = await this.webauthn.authenticationOptions({ kind: 'mailbox', id: mailbox.mailboxId });
    return options ? { required: true, options: options as unknown as Record<string, unknown> } : { required: false };
  }

  @Post('verify')
  @HttpCode(200)
  async verify(@MailboxUser() mailbox: MailboxActor, @Body() dto: PasskeyAnswerDto): Promise<OkDto> {
    if (!(await this.webauthn.verifyForOwner({ kind: 'mailbox', id: mailbox.mailboxId }, dto.response))) throw invalidPasskey();
    return OK;
  }
}
