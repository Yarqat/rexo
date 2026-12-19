import { Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsIn, IsOptional, IsString, MaxLength, MinLength, ValidateNested } from 'class-validator';
import { MAX_CONDITIONS, SEGMENT_FIELDS, SEGMENT_MATCH } from './lib/segments';

export class SegmentConditionDto {
  /** email, domain, name, field (a merge field), joined, source, check, clicked, opened, inactive, campaign (activity in one campaign). */
  @IsIn(SEGMENT_FIELDS)
  field!: string;

  /**
   * is, is_not, contains, ends_with (email, domain); is, is_not, contains,
   * is_empty, is_not_empty (name, field); before, after, in_last_days
   * (joined); is, is_not (source, check); in_last_days (clicked, opened);
   * last_campaigns (inactive); sent, opened, not_opened, clicked,
   * not_clicked, bounced (campaign, with the campaign's id as the value).
   */
  @IsString()
  @MaxLength(20)
  op!: string;

  /** The merge field's name, for field "field". */
  @IsOptional()
  @IsString()
  @MaxLength(40)
  key?: string;

  /**
   * Text to compare with; a date as YYYY-MM-DD for before and after; a
   * number of days or campaigns; form, import, manual or api for source;
   * good, risky or unchecked for check.
   */
  @IsOptional()
  @IsString()
  @MaxLength(200)
  value?: string;
}

export class SegmentRuleDto {
  /** all: people must match every condition; any: at least one. */
  @IsIn(SEGMENT_MATCH)
  match!: string;

  @IsArray()
  @ArrayMaxSize(MAX_CONDITIONS)
  @ValidateNested({ each: true })
  @Type(() => SegmentConditionDto)
  conditions!: SegmentConditionDto[];
}

export class CreateSegmentDto extends SegmentRuleDto {
  @IsString()
  @MinLength(1)
  @MaxLength(100)
  name!: string;
}

export class UpdateSegmentDto {
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(100)
  name?: string;

  @IsOptional()
  @IsIn(SEGMENT_MATCH)
  match?: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_CONDITIONS)
  @ValidateNested({ each: true })
  @Type(() => SegmentConditionDto)
  conditions?: SegmentConditionDto[];
}

export class SegmentDto {
  id!: string;
  organizationId!: string;
  listId!: string;
  name!: string;
  match!: string;
  conditions!: SegmentConditionDto[];
  /** People who match now: subscribed, not suppressed, not checked as bad. */
  count!: number;
  /** Scheduled, sending or paused campaigns using it; it cannot be deleted while there are any. */
  activeCampaigns!: number;
  createdBy!: string;
  createdAt!: Date;
  updatedAt!: Date;
}

export class SegmentListDto {
  items!: SegmentDto[];
}

export class SegmentCountDto {
  /** People who match. */
  count!: number;
  /** Everyone on the list a campaign could go to, for comparison. */
  total!: number;
}

export class ListFieldsDto {
  /** Merge field names found on the list's subscribers. */
  fields!: string[];
}
