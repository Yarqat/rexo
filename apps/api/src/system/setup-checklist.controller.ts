import { Body, Controller, Get, HttpCode, Post, Put } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Actor } from '../auth/actor';
import { CurrentActor, ReqCtx, type RequestContext, Roles } from '../auth/decorators';
import { SetupChecklistDto, SetupChecklistHiddenDto } from './setup-checklist.dto';
import { SetupChecklistService } from './setup-checklist.service';

/**
 * "Finish setting up": what is left to do after installation, for the
 * server owner only. Changes from a browser need the CSRF header like every
 * other admin change (AccessGuard).
 */
@ApiTags('system')
@Controller('system/setup-checklist')
export class SetupChecklistController {
  constructor(private readonly checklist: SetupChecklistService) {}

  /**
   * The checklist: the server's name, reverse DNS, firewall, outbound port
   * 25 and certificate, then the first domain, mailbox and test message.
   * Answers at once with the last live results; when they are more than 30
   * seconds old new checks start in the background and `checking` is true.
   */
  @Get()
  @Roles('owner')
  get(@CurrentActor() actor: Actor): Promise<SetupChecklistDto> {
    return this.checklist.get(actor);
  }

  /** Runs the live checks now and answers with their results. At most once every 30 seconds. */
  @Post('recheck')
  @Roles('owner')
  @HttpCode(200)
  recheck(@CurrentActor() actor: Actor): Promise<SetupChecklistDto> {
    return this.checklist.recheck(actor);
  }

  /** Hides the checklist from the dashboard, or shows it again. */
  @Put('hidden')
  @Roles('owner')
  setHidden(@CurrentActor() actor: Actor, @Body() dto: SetupChecklistHiddenDto, @ReqCtx() ctx: RequestContext): Promise<SetupChecklistDto> {
    return this.checklist.setHidden(actor, dto.hidden, ctx);
  }

  /**
   * Records that the owner sent a test message from webmail. Rexo does not
   * send it itself: a message from webmail goes out signed with the
   * domain's DKIM key exactly like real mail, which is what the test is
   * for. A message the trace shows reaching another provider counts too.
   * At most 5 times an hour.
   */
  @Post('test-email')
  @Roles('owner')
  @HttpCode(200)
  recordTestEmail(@CurrentActor() actor: Actor, @ReqCtx() ctx: RequestContext): Promise<SetupChecklistDto> {
    return this.checklist.recordTestEmail(actor, ctx);
  }
}
