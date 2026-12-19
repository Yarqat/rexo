import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Put, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Actor } from '../auth/actor';
import { CurrentActor, ReqCtx, type RequestContext, Roles } from '../auth/decorators';
import { IdPipe } from '../common/id.pipe';
import { OK, OkDto } from '../common/pagination.dto';
import { CAMPAIGN_ADMIN_ROLES, CAMPAIGN_ROLES } from './campaigns.controller';
import { PreviewCampaignDto, SubscriberDto, TestSendDto, TestSendResultDto } from './campaigns.dto';
import { TagsService } from './tags.service';
import {
  ActivateWorkflowDto,
  AddPeopleDto,
  AddPeopleResultDto,
  CampaignEventDto,
  CampaignEventResultDto,
  CampaignTagDto,
  CreateWorkflowDto,
  PeopleQueryDto,
  SubscriberTagsDto,
  TagInputDto,
  UpdateWorkflowDto,
  UpdateWorkflowOrgSettingsDto,
  WorkflowDto,
  WorkflowGraphDto,
  WorkflowListQueryDto,
  WorkflowOrgQueryDto,
  WorkflowOrgSettingsDto,
  WorkflowPageDto,
  WorkflowPeopleDto,
  WorkflowPersonDetailDto,
  WorkflowPreviewDto,
  WorkflowReportDto,
  WorkflowSecretDto,
  WorkflowTemplateDto,
} from './workflows.dto';
import { WorkflowsService } from './workflows.service';

/**
 * Workflows: a trigger and a tree of steps (emails, waits, branches,
 * actions). Same roles and organisation scope as campaigns; letting
 * webhook steps reach internal addresses stays with organisation
 * administrators (checked in the service and on the settings routes).
 */
@ApiTags('campaigns')
@Roles(...CAMPAIGN_ROLES)
@Controller('campaign-workflows')
export class WorkflowsController {
  constructor(private readonly workflows: WorkflowsService) {}

  @Get()
  list(@CurrentActor() actor: Actor, @Query() query: WorkflowListQueryDto): Promise<WorkflowPageDto> {
    return this.workflows.list(actor, query);
  }

  /** Starting points: blank, welcome series, re-engage, birthday, onboarding, tag follow-up. */
  @Get('templates')
  templates(): WorkflowTemplateDto[] {
    return this.workflows.templates() as unknown as WorkflowTemplateDto[];
  }

  /** Created off. Optionally from a template. */
  @Post()
  create(@CurrentActor() actor: Actor, @Body() dto: CreateWorkflowDto, @ReqCtx() ctx: RequestContext): Promise<WorkflowDto> {
    return this.workflows.create(actor, dto, ctx);
  }

  @Get(':id')
  get(@CurrentActor() actor: Actor, @Param('id', IdPipe) id: string): Promise<WorkflowDto> {
    return this.workflows.get(actor, id);
  }

  @Patch(':id')
  update(@CurrentActor() actor: Actor, @Param('id', IdPipe) id: string, @Body() dto: UpdateWorkflowDto, @ReqCtx() ctx: RequestContext): Promise<WorkflowDto> {
    return this.workflows.update(actor, id, dto, ctx);
  }

  /** The trigger and every step at once. 409 `workflow_changed` when `version` is not the current one. */
  @Put(':id/graph')
  saveGraph(@CurrentActor() actor: Actor, @Param('id', IdPipe) id: string, @Body() dto: WorkflowGraphDto, @ReqCtx() ctx: RequestContext): Promise<WorkflowDto> {
    return this.workflows.saveGraph(actor, id, dto, ctx);
  }

  @Post(':id/duplicate')
  duplicate(@CurrentActor() actor: Actor, @Param('id', IdPipe) id: string, @ReqCtx() ctx: RequestContext): Promise<WorkflowDto> {
    return this.workflows.duplicate(actor, id, ctx);
  }

  @Delete(':id')
  @HttpCode(200)
  async remove(@CurrentActor() actor: Actor, @Param('id', IdPipe) id: string, @ReqCtx() ctx: RequestContext): Promise<OkDto> {
    await this.workflows.remove(actor, id, ctx);
    return OK;
  }

  /** Turns it on. 422 `workflow_not_ready` says what is missing. */
  @Post(':id/activate')
  @HttpCode(200)
  activate(@CurrentActor() actor: Actor, @Param('id', IdPipe) id: string, @Body() dto: ActivateWorkflowDto, @ReqCtx() ctx: RequestContext): Promise<WorkflowDto> {
    return this.workflows.activate(actor, id, dto, ctx);
  }

  @Post(':id/pause')
  @HttpCode(200)
  pause(@CurrentActor() actor: Actor, @Param('id', IdPipe) id: string, @ReqCtx() ctx: RequestContext): Promise<WorkflowDto> {
    return this.workflows.pause(actor, id, ctx);
  }

  @Post(':id/resume')
  @HttpCode(200)
  resume(@CurrentActor() actor: Actor, @Param('id', IdPipe) id: string, @ReqCtx() ctx: RequestContext): Promise<WorkflowDto> {
    return this.workflows.resume(actor, id, ctx);
  }

  /** Turns it off: everyone in it leaves. */
  @Post(':id/deactivate')
  @HttpCode(200)
  deactivate(@CurrentActor() actor: Actor, @Param('id', IdPipe) id: string, @ReqCtx() ctx: RequestContext): Promise<WorkflowDto> {
    return this.workflows.deactivate(actor, id, ctx);
  }

  @Post(':id/steps/:stepId/preview')
  @HttpCode(200)
  preview(@CurrentActor() actor: Actor, @Param('id', IdPipe) id: string, @Param('stepId', IdPipe) stepId: string, @Body() dto: PreviewCampaignDto): Promise<WorkflowPreviewDto> {
    return this.workflows.preview(actor, id, stepId, dto);
  }

  @Post(':id/steps/:stepId/test')
  @HttpCode(200)
  test(
    @CurrentActor() actor: Actor,
    @Param('id', IdPipe) id: string,
    @Param('stepId', IdPipe) stepId: string,
    @Body() dto: TestSendDto,
    @ReqCtx() ctx: RequestContext,
  ): Promise<TestSendResultDto> {
    return this.workflows.testSend(actor, id, stepId, dto, ctx);
  }

  @Get(':id/report')
  report(@CurrentActor() actor: Actor, @Param('id', IdPipe) id: string): Promise<WorkflowReportDto> {
    return this.workflows.report(actor, id);
  }

  @Get(':id/people')
  people(@CurrentActor() actor: Actor, @Param('id', IdPipe) id: string, @Query() query: PeopleQueryDto): Promise<WorkflowPeopleDto> {
    return this.workflows.people(actor, id, query);
  }

  /** Adds subscribers of the workflow's list by hand (it must be on or paused). */
  @Post(':id/people')
  @HttpCode(200)
  addPeople(@CurrentActor() actor: Actor, @Param('id', IdPipe) id: string, @Body() dto: AddPeopleDto, @ReqCtx() ctx: RequestContext): Promise<AddPeopleResultDto> {
    return this.workflows.addPeople(actor, id, dto, ctx);
  }

  /** One person's path through the workflow. */
  @Get(':id/people/:runId')
  person(@CurrentActor() actor: Actor, @Param('id', IdPipe) id: string, @Param('runId', IdPipe) runId: string): Promise<WorkflowPersonDetailDto> {
    return this.workflows.person(actor, id, runId);
  }

  @Delete(':id/people/:runId')
  @HttpCode(200)
  async removePerson(@CurrentActor() actor: Actor, @Param('id', IdPipe) id: string, @Param('runId', IdPipe) runId: string, @ReqCtx() ctx: RequestContext): Promise<OkDto> {
    await this.workflows.removePerson(actor, id, runId, ctx);
    return OK;
  }
}

/** The organisation's workflow settings: reading for campaign roles, changing for administrators. */
@ApiTags('campaigns')
@Controller('campaign-workflow-settings')
export class WorkflowSettingsController {
  constructor(private readonly workflows: WorkflowsService) {}

  @Get()
  @Roles(...CAMPAIGN_ROLES)
  get(@CurrentActor() actor: Actor, @Query() query: WorkflowOrgQueryDto): Promise<WorkflowOrgSettingsDto> {
    return this.workflows.orgSettings(actor, query.organizationId);
  }

  @Put()
  @Roles(...CAMPAIGN_ADMIN_ROLES)
  update(@CurrentActor() actor: Actor, @Body() dto: UpdateWorkflowOrgSettingsDto, @ReqCtx() ctx: RequestContext): Promise<WorkflowOrgSettingsDto> {
    return this.workflows.updateOrgSettings(actor, dto, ctx);
  }

  /** A new signing secret for webhook steps, shown once. */
  @Post('secret')
  @HttpCode(200)
  @Roles(...CAMPAIGN_ADMIN_ROLES)
  rotate(@CurrentActor() actor: Actor, @Body() dto: WorkflowOrgQueryDto, @ReqCtx() ctx: RequestContext): Promise<WorkflowSecretDto> {
    return this.workflows.rotateSecret(actor, dto.organizationId, ctx);
  }
}

/** Tags for subscribers, organisation-wide names. */
@ApiTags('campaigns')
@Roles(...CAMPAIGN_ROLES)
@Controller('campaign-tags')
export class TagsController {
  constructor(private readonly tags: TagsService) {}

  @Get()
  list(@CurrentActor() actor: Actor, @Query() query: WorkflowOrgQueryDto): Promise<CampaignTagDto[]> {
    return this.tags.list(actor, query.organizationId);
  }

  @Post()
  create(@CurrentActor() actor: Actor, @Body() dto: TagInputDto, @ReqCtx() ctx: RequestContext): Promise<CampaignTagDto> {
    return this.tags.create(actor, dto, ctx);
  }

  /** Removes the tag from everyone who has it. */
  @Delete(':id')
  @HttpCode(200)
  async remove(@CurrentActor() actor: Actor, @Param('id', IdPipe) id: string, @ReqCtx() ctx: RequestContext): Promise<OkDto> {
    await this.tags.remove(actor, id, ctx);
    return OK;
  }
}

@ApiTags('campaigns')
@Roles(...CAMPAIGN_ROLES)
@Controller('campaign-subscribers')
export class SubscriberTagsController {
  constructor(private readonly tags: TagsService) {}

  /** Adds and removes tags on one subscriber; new names become tags of the organisation. */
  @Post(':id/tags')
  @HttpCode(200)
  set(@CurrentActor() actor: Actor, @Param('id', IdPipe) id: string, @Body() dto: SubscriberTagsDto, @ReqCtx() ctx: RequestContext): Promise<SubscriberDto> {
    return this.tags.setOnSubscriber(actor, id, dto, ctx);
  }
}

/**
 * Events about people, for workflows that start on an event. Usually
 * posted by a script with an API token of an organisation administrator
 * (accounts limited to campaigns cannot have tokens).
 */
@ApiTags('campaigns')
@Roles(...CAMPAIGN_ROLES)
@Controller('campaign-events')
export class CampaignEventsController {
  constructor(private readonly tags: TagsService) {}

  @Post()
  @HttpCode(202)
  post(@CurrentActor() actor: Actor, @Body() dto: CampaignEventDto): Promise<CampaignEventResultDto> {
    return this.tags.postEvent(actor, dto);
  }
}

export const WORKFLOW_CONTROLLERS = [WorkflowsController, WorkflowSettingsController, TagsController, SubscriberTagsController, CampaignEventsController];
