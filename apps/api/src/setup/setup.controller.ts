import { Body, Controller, Get, Post, Res } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { AuthRateLimit, Public, ReqCtx, type RequestContext } from '../auth/decorators';
import { SessionsService } from '../auth/sessions.service';
import { BootstrapDto, BootstrapResultDto, SetupStatusDto } from './setup.dto';
import { SetupService } from './setup.service';

@ApiTags('setup')
@Controller('setup')
export class SetupController {
  constructor(
    private readonly setup: SetupService,
    private readonly sessions: SessionsService,
  ) {}

  /** Whether the first-run setup still has to be done. */
  @Public()
  @Get('status')
  async status(): Promise<SetupStatusDto> {
    return { needsSetup: await this.setup.needsSetup() };
  }

  /**
   * Create the owner account and first organisation with the one-time setup
   * token. Works once; afterwards it answers 409. Signs the owner in.
   */
  @Public()
  @AuthRateLimit()
  @Post('bootstrap')
  async bootstrap(
    @Body() dto: BootstrapDto,
    @ReqCtx() ctx: RequestContext,
    @Res({ passthrough: true }) res: Response,
  ): Promise<BootstrapResultDto> {
    const { result, session } = await this.setup.bootstrap(dto, ctx);
    this.sessions.setCookies(res, session);
    return result;
  }
}
