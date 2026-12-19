import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';
import { ListQueryDto } from '../common/pagination.dto';
import { OrgListQueryDto } from './campaigns.dto';
import { EVENT_NAME_RE, MAX_STEPS, MAX_VISITS } from './lib/workflow-graph';

const LOCAL_PART_RE = /^[a-z0-9]([a-z0-9._-]{0,62}[a-z0-9])?$/;
const LOCAL_PART_MESSAGE = 'Use lowercase letters, digits, dots, hyphens or underscores, such as news or hello.';
const CLOCK_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

export const WORKFLOW_STATUSES = ['draft', 'active', 'paused'] as const;
export const RUN_STATUSES = ['active', 'finished', 'stopped'] as const;
export const EXIT_REASONS = [
  'ended',
  'goal',
  'moved',
  'unsubscribed',
  'bounced',
  'complained',
  'suppressed',
  'removed',
  'left_segment',
  'turned_off',
  'removed_by_admin',
  'loop_limit',
] as const;
export const TEMPLATE_KEYS = ['blank', 'welcome', 'reengage', 'birthday', 'onboarding', 'tag_followup'] as const;

/** Only between `start` and `end` on the chosen weekdays, on the clock of `timeZone`. */
export class SendingWindowDto {
  @IsString()
  @Matches(CLOCK_RE, { message: 'Use a time such as 09:00.' })
  start!: string;

  @IsString()
  @Matches(CLOCK_RE, { message: 'Use a time such as 17:00.' })
  end!: string;

  /** Weekdays, 0 = Sunday to 6 = Saturday. Empty means every day. */
  @IsArray()
  @ArrayMaxSize(7)
  @ArrayUnique()
  @IsInt({ each: true })
  @Min(0, { each: true })
  @Max(6, { each: true })
  days!: number[];

  /** An IANA time zone such as Europe/London; also becomes the workflow's time zone. */
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  timeZone!: string;
}

export class WorkflowListQueryDto extends OrgListQueryDto {
  @IsOptional()
  @IsIn(WORKFLOW_STATUSES)
  status?: string;
}

/** Settings shared by create and update. */
export class WorkflowSettingsDto {
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(100)
  name?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  description?: string;

  /** null: no sending domain (a workflow without email steps needs none). */
  @IsOptional()
  @IsUUID()
  sendingDomainId?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  fromName?: string;

  @IsOptional()
  @IsString()
  @Matches(LOCAL_PART_RE, { message: LOCAL_PART_MESSAGE })
  fromLocalPart?: string;

  @IsOptional()
  @IsString()
  @MaxLength(320)
  replyTo?: string;

  @IsOptional()
  @IsBoolean()
  trackOpens?: boolean;

  @IsOptional()
  @IsBoolean()
  trackClicks?: boolean;

  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  timeZone?: string;

  /** null removes the window. */
  @IsOptional()
  @ValidateNested()
  @Type(() => SendingWindowDto)
  window?: SendingWindowDto | null;

  /** Someone who left or finished starts again when the trigger happens again. */
  @IsOptional()
  @IsBoolean()
  allowReentry?: boolean;

  /** Visits one person may make to the same step in one round, 1 to 10. */
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(MAX_VISITS)
  maxVisits?: number;

  /** Only people in this segment of the workflow's list start; null for everyone on the list. */
  @IsOptional()
  @IsUUID()
  segmentId?: string | null;

  @IsOptional()
  @IsBoolean()
  exitOnSegmentLeave?: boolean;

  /**
   * Skip an email of this workflow when the person got a campaign, or an
   * email of another workflow, in this many hours (the person still moves
   * on). 0 turns it off, the default, so welcome mail always arrives.
   */
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(2160)
  frequencyCapHours?: number;
}

export class CreateWorkflowDto extends WorkflowSettingsDto {
  @IsOptional()
  @IsUUID()
  organizationId?: string;

  @IsUUID()
  listId!: string;

  @IsOptional()
  @IsIn(TEMPLATE_KEYS)
  template?: string;

  /** Leave out to use the template's trigger (or "joins the list"). */
  @IsOptional()
  @IsObject()
  trigger?: Record<string, unknown>;
}

export class UpdateWorkflowDto extends WorkflowSettingsDto {
  /** Only while off, and only before anyone has been through it. */
  @IsOptional()
  @IsUUID()
  listId?: string;
}

export class WorkflowGraphDto {
  /** The version the edit started from. */
  @IsInt()
  @Min(1)
  version!: number;

  @IsObject()
  trigger!: Record<string, unknown>;

  @IsOptional()
  @IsUUID()
  rootId!: string | null;

  /** Every step (see WorkflowStep); checked as a whole by the service. */
  @IsArray()
  @ArrayMaxSize(MAX_STEPS)
  @IsObject({ each: true })
  steps!: Record<string, unknown>[];
}

export class ActivateWorkflowDto {
  /** "new": only from now on (the default). "everyone": also everyone already on the list (or with the tag). */
  @IsOptional()
  @IsIn(['new', 'everyone'])
  audience?: 'new' | 'everyone';
}

export class PeopleQueryDto extends ListQueryDto {
  @IsOptional()
  @IsIn(RUN_STATUSES)
  status?: string;
}

export class AddPeopleDto {
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(1000)
  @IsUUID('all', { each: true })
  subscriberIds?: string[];

  @IsOptional()
  @IsUUID()
  segmentId?: string;
}

export class WorkflowOrgQueryDto {
  @IsOptional()
  @IsUUID()
  organizationId?: string;
}

export class UpdateWorkflowOrgSettingsDto {
  @IsOptional()
  @IsUUID()
  organizationId?: string;

  @IsBoolean()
  allowInternalWebhooks!: boolean;
}

export class TagInputDto {
  @IsOptional()
  @IsUUID()
  organizationId?: string;

  @IsString()
  @MinLength(1)
  @MaxLength(50)
  name!: string;
}

export class SubscriberTagsDto {
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(50)
  @IsString({ each: true })
  add?: string[];

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(50)
  @IsString({ each: true })
  remove?: string[];
}

export class CampaignEventDto {
  @IsOptional()
  @IsUUID()
  organizationId?: string;

  @IsString()
  @MaxLength(320)
  email!: string;

  @IsString()
  @Matches(EVENT_NAME_RE, { message: 'Use letters, digits, dots, dashes and underscores, up to 64.' })
  name!: string;

  /** Up to 30 properties; values are text, numbers or true/false. */
  @IsOptional()
  @IsObject()
  properties?: Record<string, string | number | boolean>;
}

// --- answers (documented for the OpenAPI description; shapes in lib/workflow-graph.ts) ---

export class PeopleCountsDto {
  active!: number;
  finished!: number;
  stopped!: number;
}

export class StepStatsDto {
  waiting!: number;
  entered!: number;
  sent!: number;
  opened!: number | null;
  clicked!: number | null;
}

export class WorkflowSummaryDto {
  id!: string;
  organizationId!: string;
  name!: string;
  listId!: string;
  listName!: string;
  sendingDomainId!: string | null;
  sendingDomain!: string | null;
  status!: string;
  pausedReason!: string;
  trigger!: Record<string, unknown>;
  triggerLabel!: string;
  stepCount!: number;
  emailCount!: number;
  people!: PeopleCountsDto;
  activatedAt!: Date | null;
  createdAt!: Date;
  updatedAt!: Date;
}

export class WorkflowPageDto {
  items!: WorkflowSummaryDto[];
  total!: number;
  page!: number;
  pageSize!: number;
}

export class WorkflowWindowDto {
  start!: string;
  end!: string;
  days!: number[];
  timeZone!: string;
  /** "Monday to Friday, 09:00 to 17:00 (Europe/London)". */
  description!: string;
}

export class GraphProblemDto {
  /** The step with the problem; null for the trigger and settings. */
  stepId!: string | null;
  message!: string;
}

export class WorkflowDto extends WorkflowSummaryDto {
  description!: string;
  fromName!: string;
  fromLocalPart!: string;
  fromAddress!: string | null;
  replyTo!: string;
  waitingReason!: string;
  trackOpens!: boolean;
  trackClicks!: boolean;
  timeZone!: string;
  window!: WorkflowWindowDto | null;
  allowReentry!: boolean;
  maxVisits!: number;
  segmentId!: string | null;
  segmentName!: string | null;
  exitOnSegmentLeave!: boolean;
  /** Hours: skip an email when the person got other marketing mail this recently; 0 is off. */
  frequencyCapHours!: number;
  audience!: string | null;
  rootId!: string | null;
  steps!: Record<string, unknown>[];
  version!: number;
  problems!: GraphProblemDto[];
  stats!: Record<string, StepStatsDto>;
  createdBy!: string;
}

export class WorkflowTemplateDto {
  key!: string;
  name!: string;
  description!: string;
  trigger!: Record<string, unknown>;
  rootId!: string | null;
  steps!: Record<string, unknown>[];
}

export class WorkflowPreviewDto {
  subject!: string;
  html!: string;
  text!: string;
  unknownTags!: string[];
}

export class StepReportDto {
  stepId!: string;
  type!: string;
  name!: string;
  label!: string;
  deleted!: boolean;
  waiting!: number;
  entered!: number;
  paths!: Record<string, number>;
  email!: Record<string, unknown> | null;
  actions!: Record<string, number> | null;
}

export class ReportPeopleDto extends PeopleCountsDto {
  /** Per reason: ended, goal, moved, unsubscribed, bounced... */
  exitedBy!: Record<string, number>;
}

export class WorkflowReportDto {
  workflowId!: string;
  status!: string;
  people!: ReportPeopleDto;
  steps!: StepReportDto[];
}

export class WorkflowPersonDto {
  id!: string;
  subscriberId!: string | null;
  email!: string;
  status!: string;
  exitReason!: string;
  round!: number;
  stepId!: string | null;
  dueAt!: Date | null;
  enteredAt!: Date;
  endedAt!: Date | null;
  visits!: number;
}

export class WorkflowPeopleDto {
  items!: WorkflowPersonDto[];
  total!: number;
  page!: number;
  pageSize!: number;
}

export class WorkflowVisitDto {
  stepId!: string;
  stepType!: string;
  stepLabel!: string;
  round!: number;
  enteredAt!: Date;
  leftAt!: Date | null;
  outcome!: string;
  detail!: string;
}

export class WorkflowPersonDetailDto extends WorkflowPersonDto {
  context!: Record<string, unknown>;
  activity!: WorkflowVisitDto[];
}

export class AddPeopleResultDto {
  added!: number;
  skipped!: number;
}

export class WorkflowOrgSettingsDto {
  organizationId!: string;
  allowInternalWebhooks!: boolean;
  secretLast4!: string;
}

export class WorkflowSecretDto {
  secret!: string;
}

export class CampaignTagDto {
  id!: string;
  organizationId!: string;
  name!: string;
  subscribers!: number;
  createdAt!: Date;
}

export class CampaignEventResultDto {
  /** Always true. */
  accepted!: boolean;
  subscribers!: number;
}
