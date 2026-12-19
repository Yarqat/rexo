import { Body, Controller, Get, HttpCode, Post, Put } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Actor } from '../auth/actor';
import { AuthRateLimit, CurrentActor, ReqCtx, type RequestContext, Roles, SessionOnly } from '../auth/decorators';
import { AuditService } from '../audit/audit.service';
import { NewsService } from './news.service';
import { ReleaseNewsDto, StartUpdateDto, SystemVersionDto, UpdateCheckSettingsDto, UpdateStatusDto } from './system.dto';
import { SystemService } from './system.service';

/**
 * The installed version, whether a newer one exists, and updates started
 * from the admin panel. Updating is for the server owner only.
 */
@ApiTags('system')
@Controller('system')
export class SystemController {
  constructor(
    private readonly system: SystemService,
    private readonly newsService: NewsService,
    private readonly audit: AuditService,
  ) {}

  /** The installed version and the newest one, from the last check (every 6 hours). */
  @Get('version')
  @Roles('owner', 'org_admin')
  version(): Promise<SystemVersionDto> {
    return this.system.version();
  }

  /** Asks GitHub now. At most once a minute. */
  @Post('version/check')
  @Roles('owner')
  @HttpCode(200)
  checkNow(@CurrentActor() actor: Actor, @ReqCtx() ctx: RequestContext): Promise<SystemVersionDto> {
    return this.system.checkNow(actor, ctx);
  }

  /** Turns the check every 6 hours on or off. */
  @Put('version/settings')
  @Roles('owner')
  saveSettings(@CurrentActor() actor: Actor, @Body() dto: UpdateCheckSettingsDto, @ReqCtx() ctx: RequestContext): Promise<SystemVersionDto> {
    return this.system.saveSettings(actor, dto, ctx);
  }

  /** Whether this server signed up for security alerts and release news from rexo.email. */
  @Get('news')
  @Roles('owner')
  news(): Promise<ReleaseNewsDto> {
    return this.newsService.state();
  }

  /**
   * Signs the caller's own address up for security alerts and release news.
   * Sends only the address and the Rexo version to rexo.email, once. The
   * answer says whether it went; unsubscribing is through the emails.
   */
  @Post('news')
  @Roles('owner')
  @HttpCode(200)
  async signUpForNews(@CurrentActor() actor: Actor, @ReqCtx() ctx: RequestContext): Promise<ReleaseNewsDto> {
    const state = await this.newsService.signup(actor.email);
    await this.audit.recordQuietly({ action: 'system.release_news_signup', actor, targetType: 'server', target: actor.email, details: { status: state.status } }, ctx);
    return state;
  }

  /** How the last update from the admin panel went, with the last 200 lines of its output. */
  @Get('update/status')
  @Roles('owner')
  status(): Promise<UpdateStatusDto> {
    return this.system.status();
  }

  /**
   * Updates the server to the latest version of its channel, exactly like
   * `sudo rexo update`: database backup first, then rebuild and restart,
   * back to the previous version if the new one does not start. Needs the
   * caller's `currentPassword`, and must be done from the admin panel.
   */
  @Post('update')
  @Roles('owner')
  @SessionOnly()
  @AuthRateLimit()
  @HttpCode(202)
  start(@CurrentActor() actor: Actor, @Body() dto: StartUpdateDto, @ReqCtx() ctx: RequestContext): Promise<UpdateStatusDto> {
    return this.system.start(actor, dto, ctx);
  }
}
