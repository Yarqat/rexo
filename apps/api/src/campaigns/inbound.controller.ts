import { Body, Controller, HttpCode, Inject, Post, Req } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { IsBase64, IsString, MaxLength } from 'class-validator';
import type { RexoRequest } from '../auth/actor';
import { Public } from '../auth/decorators';
import { safeEqual } from '../common/crypto';
import { unauthorized } from '../common/errors';
import { type AppConfig, CONFIG } from '../config/config';
import { type InboundResult, InboundService } from './inbound.service';

export class InboundMailDto {
  /** The address the report was delivered to: bounces+<token>@<subdomain> or fbl@<subdomain>. */
  @IsString()
  @MaxLength(320)
  recipient!: string;

  /** The raw message, base64. Postfix's pipe sends at most the first 60 kB. */
  @IsString()
  @IsBase64()
  @MaxLength(90_000)
  message!: string;
}

/**
 * Where Postfix's rexo-campaign-inbound pipe delivers bounce and complaint
 * reports. Under /api/v1/internal/ so Caddy refuses it from outside, and
 * guarded by the token Postfix and the API already share for the queue agent.
 */
@ApiExcludeController()
@Public()
@Controller('internal/campaigns')
export class InboundController {
  constructor(
    private readonly inbound: InboundService,
    @Inject(CONFIG) private readonly config: AppConfig,
  ) {}

  @Post('inbound')
  @HttpCode(200)
  async receive(@Req() req: RexoRequest, @Body() dto: InboundMailDto): Promise<InboundResult> {
    const header = req.headers.authorization ?? '';
    const token = /^Bearer\s+(\S+)$/i.exec(header)?.[1] ?? '';
    if (!token || !safeEqual(token, this.config.queueAgentToken)) {
      throw unauthorized('This endpoint is only for the mail server.', 'invalid_token');
    }
    return this.inbound.handle(dto.recipient, Buffer.from(dto.message, 'base64').toString('utf8'));
  }
}
