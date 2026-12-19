import { Body, Controller, Delete, Get, HttpCode, Post, Res } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { OK, OkDto } from '../common/pagination.dto';
import { Actor } from './actor';
import {
  LoginDto,
  MeDto,
  MfaConfirmDto,
  MfaConfirmedDto,
  MfaEnrollDto,
  MfaRemoveDto,
  PasswordResetCheckDto,
  PasswordResetDoneDto,
  PasswordResetDto,
  PasswordResetInfoDto,
  RecoveryCodesDto,
  RecoveryCodesRegenerateDto,
} from './auth.dto';
import { AuthService } from './auth.service';
import { PasswordResetService } from './password-reset.service';
import {
  Authenticated,
  AuthRateLimit,
  CurrentActor,
  OwnAccount,
  Public,
  ReqCtx,
  type RequestContext,
  SessionOnly,
} from './decorators';
import { SessionsService } from './sessions.service';

@ApiTags('auth')
@Controller('auth')
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly sessions: SessionsService,
    private readonly passwordReset: PasswordResetService,
  ) {}

  /**
   * Sign in. Sets the `rexo_session` and `rexo_csrf` cookies.
   * Answers 401 with `mfaRequired: true` when a two-step code is needed.
   */
  @Public()
  @AuthRateLimit()
  @Post('login')
  @HttpCode(200)
  async login(
    @Body() dto: LoginDto,
    @ReqCtx() ctx: RequestContext,
    @Res({ passthrough: true }) res: Response,
  ): Promise<MeDto> {
    const { me, session } = await this.auth.login(dto, ctx);
    this.sessions.setCookies(res, session);
    return me;
  }

  /**
   * Who a password reset link is for, while it still works. Answers 410
   * `reset_link_invalid` for a link that expired, was used or never existed.
   */
  @Public()
  @AuthRateLimit()
  @Post('password-reset/check')
  @HttpCode(200)
  checkPasswordReset(@Body() dto: PasswordResetCheckDto): Promise<PasswordResetInfoDto> {
    return this.passwordReset.check(dto.token);
  }

  /**
   * Choose a new password with a one-time link made by a server owner or
   * organisation administrator. The link stops working, and the account is
   * signed out everywhere. Sign in afterwards as usual.
   */
  @Public()
  @AuthRateLimit()
  @Post('password-reset')
  @HttpCode(200)
  resetPassword(@Body() dto: PasswordResetDto, @ReqCtx() ctx: RequestContext): Promise<PasswordResetDoneDto> {
    return this.passwordReset.reset(dto.token, dto.password, ctx);
  }

  /** End the current session. */
  @Authenticated()
  @OwnAccount()
  @Post('logout')
  @HttpCode(200)
  async logout(
    @CurrentActor() actor: Actor,
    @ReqCtx() ctx: RequestContext,
    @Res({ passthrough: true }) res: Response,
  ): Promise<OkDto> {
    await this.auth.logout(actor, ctx);
    if (actor.via === 'session') this.sessions.clearCookies(res);
    return OK;
  }

  /** The signed-in administrator and their roles. */
  @Authenticated()
  @OwnAccount()
  @Get('me')
  me(@CurrentActor() actor: Actor): Promise<MeDto> {
    return this.auth.me(actor);
  }

  /** Start two-step sign-in setup. Returns the secret to add to an authenticator app. */
  @Authenticated()
  @OwnAccount()
  @SessionOnly()
  @Post('mfa/enroll')
  @HttpCode(200)
  enroll(@CurrentActor() actor: Actor, @ReqCtx() ctx: RequestContext): Promise<MfaEnrollDto> {
    return this.auth.mfaEnroll(actor, ctx);
  }

  /** Finish setup with a code from the app. Returns one-time recovery codes. */
  @Authenticated()
  @OwnAccount()
  @SessionOnly()
  @Post('mfa/confirm')
  @HttpCode(200)
  confirm(
    @CurrentActor() actor: Actor,
    @Body() dto: MfaConfirmDto,
    @ReqCtx() ctx: RequestContext,
  ): Promise<MfaConfirmedDto> {
    return this.auth.mfaConfirm(actor, dto.code, ctx);
  }

  /**
   * Replace the signed-in administrator's recovery codes. Needs
   * `currentPassword` or a current authenticator code in `code`. The new
   * codes are shown once; the old ones stop working.
   */
  @Authenticated()
  @OwnAccount()
  @SessionOnly()
  @AuthRateLimit()
  @Post('mfa/recovery-codes')
  @HttpCode(200)
  regenerateRecoveryCodes(
    @CurrentActor() actor: Actor,
    @Body() dto: RecoveryCodesRegenerateDto,
    @ReqCtx() ctx: RequestContext,
  ): Promise<RecoveryCodesDto> {
    return this.auth.regenerateRecoveryCodes(actor, dto, ctx);
  }

  /**
   * Turn two-step sign-in off for the signed-in administrator. Needs
   * `currentPassword`, or a current authenticator (or recovery) code in `code`.
   */
  @Authenticated()
  @OwnAccount()
  @SessionOnly()
  @AuthRateLimit()
  @Delete('mfa')
  @HttpCode(200)
  async remove(
    @CurrentActor() actor: Actor,
    @Body() dto: MfaRemoveDto,
    @ReqCtx() ctx: RequestContext,
  ): Promise<OkDto> {
    await this.auth.mfaRemove(actor, dto, ctx);
    return OK;
  }
}
