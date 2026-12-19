import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Patch, Post, Req, Res } from '@nestjs/common';
import { ApiExcludeEndpoint, ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { Actor } from '../../auth/actor';
import { MeDto } from '../../auth/auth.dto';
import { AuthRateLimit, CurrentActor, Public, ReqCtx, type RequestContext, Roles } from '../../auth/decorators';
import { SessionsService } from '../../auth/sessions.service';
import { ApiError } from '../../common/errors';
import { IdPipe } from '../../common/id.pipe';
import { OK, OkDto } from '../../common/pagination.dto';
import { type AppConfig, CONFIG } from '../../config/config';
import { LdapService } from './ldap.service';
import { OidcService } from './oidc.service';
import {
  CreateSsoProviderDto,
  LdapLoginDto,
  PublicSsoDto,
  SsoProviderDto,
  SsoProviderListDto,
  SsoSettingsDto,
  SsoSettingsUpdateDto,
  SsoStartDto,
  SsoTestResultDto,
  UpdateSsoProviderDto,
} from './sso.dto';
import { SsoProvidersService } from './sso-providers.service';
import { SsoError, SsoSignInService } from './sso-sign-in.service';

const BINDING_COOKIE = 'rexo_sso';
const BINDING_PATH = '/api/v1/auth/sso';
const PANEL = '/admin';

/** Single sign-on for administrators, as seen from the sign-in page. */
@ApiTags('auth')
@Controller('auth/sso')
export class SsoAuthController {
  constructor(
    @Inject(CONFIG) private readonly config: AppConfig,
    private readonly providers: SsoProvidersService,
    private readonly oidc: OidcService,
    private readonly ldap: LdapService,
    private readonly signIn: SsoSignInService,
    private readonly sessions: SessionsService,
  ) {}

  /** Providers to offer on the sign-in page, and whether a password still works for most people. */
  @Public()
  @Get()
  info(): Promise<PublicSsoDto> {
    return this.providers.publicInfo();
  }

  /** Start signing in with an OpenID Connect provider. Send the browser to `url`. */
  @Public()
  @AuthRateLimit()
  @Post('oidc/:id/start')
  @HttpCode(200)
  async start(@Param('id', IdPipe) id: string, @Res({ passthrough: true }) res: Response): Promise<SsoStartDto> {
    const provider = await this.providers.find(id).catch(() => null);
    if (!provider || !provider.enabled || provider.kind !== 'oidc') {
      throw new ApiError(404, 'not_found', 'This sign-in provider is not available.');
    }
    const { url, binding } = await this.oidc.start(provider);
    res.cookie(BINDING_COOKIE, binding, {
      httpOnly: true,
      secure: this.config.cookieSecure,
      // Lax: the provider sends the browser back with a top-level GET, which carries Lax cookies.
      sameSite: 'lax',
      path: BINDING_PATH,
      maxAge: 10 * 60 * 1000,
    });
    return { url };
  }

  /** Where the identity provider sends the browser back. Redirects into the panel. */
  @Public()
  @AuthRateLimit()
  @ApiExcludeEndpoint()
  @Get('oidc/callback')
  async callback(@Req() req: Request, @ReqCtx() ctx: RequestContext, @Res() res: Response): Promise<void> {
    // Read by hand: providers add their own parameters (iss, session_state, ...)
    // that the strict query validation would refuse.
    const q = req.query as Record<string, unknown>;
    const str = (v: unknown): string => (typeof v === 'string' ? v : '');
    const cookies = (req.cookies ?? {}) as Record<string, unknown>;
    res.clearCookie(BINDING_COOKIE, { httpOnly: true, secure: this.config.cookieSecure, sameSite: 'lax', path: BINDING_PATH });
    res.setHeader('Cache-Control', 'no-store');
    try {
      if (str(q.error)) throw new SsoError('sso_failed', 'The sign-in provider did not sign you in.');
      const { provider, identity } = await this.oidc.callback(str(q.code), str(q.state), typeof cookies[BINDING_COOKIE] === 'string' ? cookies[BINDING_COOKIE] : undefined);
      const { session } = await this.signIn.complete(provider, identity, ctx);
      this.sessions.setCookies(res, session);
      res.redirect(302, `${PANEL}/`);
    } catch (err) {
      const code = err instanceof SsoError ? err.code : 'sso_failed';
      res.redirect(302, `${PANEL}/login?sso_error=${encodeURIComponent(code)}`);
    }
  }

  /** Sign in with a directory (LDAP) user name and password. Sets the same cookies as `POST /auth/login`. */
  @Public()
  @AuthRateLimit()
  @Post('ldap/:id/login')
  @HttpCode(200)
  async ldapLogin(
    @Param('id', IdPipe) id: string,
    @Body() dto: LdapLoginDto,
    @ReqCtx() ctx: RequestContext,
    @Res({ passthrough: true }) res: Response,
  ): Promise<MeDto> {
    const provider = await this.providers.find(id).catch(() => null);
    if (!provider || !provider.enabled || provider.kind !== 'ldap') {
      throw new ApiError(404, 'not_found', 'This sign-in provider is not available.');
    }
    const identity = await this.ldap.authenticate(provider, dto.username, dto.password);
    const { me, session } = await this.signIn.complete(provider, identity, ctx);
    this.sessions.setCookies(res, session);
    return me;
  }
}

/** Owner-only settings for single sign-on. */
@ApiTags('sso')
@Roles('owner')
@Controller('sso')
export class SsoAdminController {
  constructor(
    private readonly providers: SsoProvidersService,
    private readonly oidc: OidcService,
    private readonly ldap: LdapService,
  ) {}

  @Get('providers')
  list(): Promise<SsoProviderListDto> {
    return this.providers.list();
  }

  /** Secrets (client secret, bind password) are stored encrypted and never returned. */
  @Post('providers')
  create(@CurrentActor() actor: Actor, @Body() dto: CreateSsoProviderDto, @ReqCtx() ctx: RequestContext): Promise<SsoProviderDto> {
    return this.providers.create(actor, dto, ctx);
  }

  @Patch('providers/:id')
  update(
    @CurrentActor() actor: Actor,
    @Param('id', IdPipe) id: string,
    @Body() dto: UpdateSsoProviderDto,
    @ReqCtx() ctx: RequestContext,
  ): Promise<SsoProviderDto> {
    return this.providers.update(actor, id, dto, ctx);
  }

  @Delete('providers/:id')
  @HttpCode(200)
  async remove(@CurrentActor() actor: Actor, @Param('id', IdPipe) id: string, @ReqCtx() ctx: RequestContext): Promise<OkDto> {
    await this.providers.remove(actor, id, ctx);
    return OK;
  }

  /** Checks the provider can be reached with the saved settings. */
  @Post('providers/:id/test')
  @HttpCode(200)
  async test(@Param('id', IdPipe) id: string): Promise<SsoTestResultDto> {
    const provider = await this.providers.find(id);
    return provider.kind === 'oidc' ? this.oidc.test(provider) : this.ldap.test(provider);
  }

  @Get('settings')
  settings(): Promise<SsoSettingsDto> {
    return this.providers.settings();
  }

  @Patch('settings')
  updateSettings(@CurrentActor() actor: Actor, @Body() dto: SsoSettingsUpdateDto, @ReqCtx() ctx: RequestContext): Promise<SsoSettingsDto> {
    return this.providers.updateSettings(actor, dto, ctx);
  }
}
