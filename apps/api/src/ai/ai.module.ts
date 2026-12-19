import { Module } from '@nestjs/common';
import { AiController } from './ai.controller';
import { AiDraftService } from './ai-draft.service';
import { AiInternalController } from './ai-internal.controller';
import { AiService } from './ai.service';
import { AiUsageService } from './ai-usage.service';

/** AI drafting: provider settings, per-domain training, limits and usage, and webmail's draft route. */
@Module({
  controllers: [AiController, AiInternalController],
  providers: [AiService, AiUsageService, AiDraftService],
})
export class AiModule {}
