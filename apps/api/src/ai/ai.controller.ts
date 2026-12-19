import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Put, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Actor } from '../auth/actor';
import { ALL_ROLES, CurrentActor, ReqCtx, type RequestContext, Roles } from '../auth/decorators';
import { IdPipe } from '../common/id.pipe';
import { OK, OkDto } from '../common/pagination.dto';
import {
  AiCatalogDto,
  AiDomainDto,
  AiDomainListDto,
  AiDomainListQueryDto,
  AiLimitsDto,
  AiModelListDto,
  AiProviderDto,
  AiProviderListDto,
  AiProviderListQueryDto,
  AiTestResultDto,
  AiUsageDto,
  AiUsageQueryDto,
  CreateAiProviderDto,
  CreateExampleReplyDto,
  CreateSavedAnswerDto,
  ExampleReplyDto,
  ExampleReplyListDto,
  SavedAnswerDto,
  SavedAnswerListDto,
  TestAiProviderDto,
  UpdateAiDomainDto,
  UpdateAiLimitsDto,
  UpdateAiProviderDto,
  UpdateExampleReplyDto,
  UpdateOrgAiLimitsDto,
  UpdateSavedAnswerDto,
} from './ai.dto';
import { AiService } from './ai.service';

/**
 * AI drafting settings for the admin panel: providers and their keys,
 * per-domain switch, model and training, monthly limits and usage. AI is
 * off for every domain until an administrator turns it on.
 */
@ApiTags('ai')
@Controller('ai')
export class AiController {
  constructor(private readonly ai: AiService) {}

  /** The providers Rexo supports, with documented model suggestions. */
  @Roles(...ALL_ROLES)
  @Get('catalog')
  catalog(): AiCatalogDto {
    return this.ai.catalog();
  }

  /** Server-wide providers and those of the caller's organisations. Keys are never returned. */
  @Roles(...ALL_ROLES)
  @Get('providers')
  listProviders(@CurrentActor() actor: Actor, @Query() query: AiProviderListQueryDto): Promise<AiProviderListDto> {
    return this.ai.listProviders(actor, query);
  }

  /** Owner: a server-wide provider (no organizationId) or one for any organisation. Organisation administrator: one for their organisation. */
  @Roles('owner', 'org_admin')
  @Post('providers')
  createProvider(@CurrentActor() actor: Actor, @Body() dto: CreateAiProviderDto, @ReqCtx() ctx: RequestContext): Promise<AiProviderDto> {
    return this.ai.createProvider(actor, dto, ctx);
  }

  @Roles('owner', 'org_admin')
  @Patch('providers/:id')
  updateProvider(
    @CurrentActor() actor: Actor,
    @Param('id', IdPipe) id: string,
    @Body() dto: UpdateAiProviderDto,
    @ReqCtx() ctx: RequestContext,
  ): Promise<AiProviderDto> {
    return this.ai.updateProvider(actor, id, dto, ctx);
  }

  /** Every domain using the provider has AI switched off. */
  @Roles('owner', 'org_admin')
  @Delete('providers/:id')
  @HttpCode(200)
  async deleteProvider(@CurrentActor() actor: Actor, @Param('id', IdPipe) id: string, @ReqCtx() ctx: RequestContext): Promise<OkDto> {
    await this.ai.deleteProvider(actor, id, ctx);
    return OK;
  }

  /** Checks the address and key with the provider. Always 200; read `ok`. */
  @Roles('owner', 'org_admin')
  @Post('providers/:id/test')
  @HttpCode(200)
  testProvider(@CurrentActor() actor: Actor, @Param('id', IdPipe) id: string, @Body() dto: TestAiProviderDto): Promise<AiTestResultDto> {
    return this.ai.testProvider(actor, id, dto.model);
  }

  /** The provider's live model list when it has one, plus the documented suggestions. */
  @Roles('owner', 'org_admin')
  @Get('providers/:id/models')
  models(@CurrentActor() actor: Actor, @Param('id', IdPipe) id: string): Promise<AiModelListDto> {
    return this.ai.models(actor, id);
  }

  @Roles(...ALL_ROLES)
  @Get('domains')
  listDomains(@CurrentActor() actor: Actor, @Query() query: AiDomainListQueryDto): Promise<AiDomainListDto> {
    return this.ai.listDomains(actor, query);
  }

  @Roles(...ALL_ROLES)
  @Get('domains/:id')
  getDomain(@CurrentActor() actor: Actor, @Param('id', IdPipe) id: string): Promise<AiDomainDto> {
    return this.ai.getDomain(actor, id);
  }

  /**
   * Switch, provider, model and learning from sent mail: owner or the
   * organisation's administrator. Tone and sign-off: also the domain's
   * administrators.
   */
  @Roles(...ALL_ROLES)
  @Patch('domains/:id')
  updateDomain(
    @CurrentActor() actor: Actor,
    @Param('id', IdPipe) id: string,
    @Body() dto: UpdateAiDomainDto,
    @ReqCtx() ctx: RequestContext,
  ): Promise<AiDomainDto> {
    return this.ai.updateDomain(actor, id, dto, ctx);
  }

  @Roles(...ALL_ROLES)
  @Get('domains/:id/saved-answers')
  listSavedAnswers(@CurrentActor() actor: Actor, @Param('id', IdPipe) id: string): Promise<SavedAnswerListDto> {
    return this.ai.listSavedAnswers(actor, id);
  }

  @Roles(...ALL_ROLES)
  @Post('domains/:id/saved-answers')
  createSavedAnswer(
    @CurrentActor() actor: Actor,
    @Param('id', IdPipe) id: string,
    @Body() dto: CreateSavedAnswerDto,
    @ReqCtx() ctx: RequestContext,
  ): Promise<SavedAnswerDto> {
    return this.ai.createSavedAnswer(actor, id, dto, ctx);
  }

  @Roles(...ALL_ROLES)
  @Patch('saved-answers/:id')
  updateSavedAnswer(
    @CurrentActor() actor: Actor,
    @Param('id', IdPipe) id: string,
    @Body() dto: UpdateSavedAnswerDto,
    @ReqCtx() ctx: RequestContext,
  ): Promise<SavedAnswerDto> {
    return this.ai.updateSavedAnswer(actor, id, dto, ctx);
  }

  @Roles(...ALL_ROLES)
  @Delete('saved-answers/:id')
  @HttpCode(200)
  async deleteSavedAnswer(@CurrentActor() actor: Actor, @Param('id', IdPipe) id: string, @ReqCtx() ctx: RequestContext): Promise<OkDto> {
    await this.ai.deleteSavedAnswer(actor, id, ctx);
    return OK;
  }

  @Roles(...ALL_ROLES)
  @Get('domains/:id/examples')
  listExamples(@CurrentActor() actor: Actor, @Param('id', IdPipe) id: string): Promise<ExampleReplyListDto> {
    return this.ai.listExamples(actor, id);
  }

  @Roles(...ALL_ROLES)
  @Post('domains/:id/examples')
  createExample(
    @CurrentActor() actor: Actor,
    @Param('id', IdPipe) id: string,
    @Body() dto: CreateExampleReplyDto,
    @ReqCtx() ctx: RequestContext,
  ): Promise<ExampleReplyDto> {
    return this.ai.createExample(actor, id, dto, ctx);
  }

  @Roles(...ALL_ROLES)
  @Patch('examples/:id')
  updateExample(
    @CurrentActor() actor: Actor,
    @Param('id', IdPipe) id: string,
    @Body() dto: UpdateExampleReplyDto,
    @ReqCtx() ctx: RequestContext,
  ): Promise<ExampleReplyDto> {
    return this.ai.updateExample(actor, id, dto, ctx);
  }

  @Roles(...ALL_ROLES)
  @Delete('examples/:id')
  @HttpCode(200)
  async deleteExample(@CurrentActor() actor: Actor, @Param('id', IdPipe) id: string, @ReqCtx() ctx: RequestContext): Promise<OkDto> {
    await this.ai.deleteExample(actor, id, ctx);
    return OK;
  }

  /** The server default and each organisation's monthly limits. */
  @Roles('owner', 'org_admin')
  @Get('limits')
  limits(@CurrentActor() actor: Actor): Promise<AiLimitsDto> {
    return this.ai.limits(actor);
  }

  @Roles('owner')
  @Put('limits/default')
  setDefaultLimits(@CurrentActor() actor: Actor, @Body() dto: UpdateAiLimitsDto, @ReqCtx() ctx: RequestContext): Promise<AiLimitsDto> {
    return this.ai.setDefaultLimits(actor, dto, ctx);
  }

  @Roles('owner')
  @Put('limits/organizations/:id')
  setOrgLimits(
    @CurrentActor() actor: Actor,
    @Param('id', IdPipe) id: string,
    @Body() dto: UpdateOrgAiLimitsDto,
    @ReqCtx() ctx: RequestContext,
  ): Promise<AiLimitsDto> {
    return this.ai.setOrgLimits(actor, id, dto, ctx);
  }

  /** Requests and token totals per organisation and domain for one month. Never any message content. */
  @Roles(...ALL_ROLES)
  @Get('usage')
  usage(@CurrentActor() actor: Actor, @Query() query: AiUsageQueryDto): Promise<AiUsageDto> {
    return this.ai.usageReport(actor, query);
  }
}
