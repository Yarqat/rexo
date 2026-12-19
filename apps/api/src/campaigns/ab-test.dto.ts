import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsIn, IsInt, IsOptional, IsString, Max, MaxLength, Min, ValidateIf, ValidateNested } from 'class-validator';
import {
  MAX_CHOOSE_HOURS,
  MAX_TEST_PERCENT,
  MAX_VARIANTS,
  MAX_WAIT_HOURS,
  MIN_CHOOSE_HOURS,
  MIN_TEST_PERCENT,
  MIN_VARIANTS,
  MIN_WAIT_HOURS,
  WINNER_BY,
} from './lib/abtest';

export class AbVariantInputDto {
  @IsString()
  @MaxLength(200)
  subject!: string;

  /** Leave empty to use the campaign's sender name. */
  @IsOptional()
  @IsString()
  @MaxLength(100)
  fromName?: string;
}

/** A subject-line test. Send null to turn testing off. */
export class AbTestInputDto {
  /** 2 to 4 variants; the first is subject A. */
  @IsArray()
  @ArrayMinSize(MIN_VARIANTS)
  @ArrayMaxSize(MAX_VARIANTS)
  @ValidateNested({ each: true })
  @Type(() => AbVariantInputDto)
  variants!: AbVariantInputDto[];

  /** Share of recipients in the test group, 10 to 50. Default 20. Ignored for an even split. */
  @IsOptional()
  @IsInt()
  @Min(MIN_TEST_PERCENT)
  @Max(MAX_TEST_PERCENT)
  testPercent?: number;

  /** Hours to wait after the test group is sent before the winner is picked, 1 to 72. Default 4. */
  @IsOptional()
  @IsInt()
  @Min(MIN_WAIT_HOURS)
  @Max(MAX_WAIT_HOURS)
  waitHours?: number;

  /** clicks (needs click counting), opens (needs open estimates), manual (you choose on the report) or split (everyone split evenly, no winner). */
  @IsIn(WINNER_BY)
  winnerBy!: string;

  /**
   * "I'll choose" only: if nobody has chosen this many hours (1 to 168) after
   * the test group was sent, the subject that is ahead is sent. null keeps
   * waiting for a choice. Default 24.
   */
  @IsOptional()
  @ValidateIf((_o, v) => v !== null)
  @IsInt()
  @Min(MIN_CHOOSE_HOURS)
  @Max(MAX_CHOOSE_HOURS)
  chooseHours?: number | null;
}

export class AbVariantDto {
  subject!: string;
  fromName!: string;
}

export class AbTestDto {
  variants!: AbVariantDto[];
  testPercent!: number;
  waitHours!: number;
  winnerBy!: string;
  /** "" before sending, then testing, waiting, winner (sending the winner to the rest) or split. */
  phase!: string;
  /** "I'll choose": hours to wait for a choice before the subject that is ahead is sent; null keeps waiting. */
  chooseHours!: number | null;
  /** When the winner is picked automatically (for "I'll choose", the deadline for a choice). */
  decideAt!: Date | null;
  /** Index of the winning variant (0 = A). */
  winner!: number | null;
  winnerReason!: string;
  decidedAt!: Date | null;
  /** automatic (by clicks or opens), admin (chosen on the report), deadline (nobody chose in time), or "" before. */
  decidedBy!: string;
}

export class ChooseWinnerDto {
  /** 0 for subject A, 1 for B, and so on. */
  @IsInt()
  @Min(0)
  @Max(MAX_VARIANTS - 1)
  variant!: number;
}

export class AbResultDto {
  recipients!: number;
  sent!: number;
  delivered!: number;
  bounced!: number;
  /** null when opens are not estimated for this campaign. */
  opens!: number | null;
  /** null when clicks are not counted. */
  clicks!: number | null;
  unsubscribed!: number;
  complained!: number;
}

export class AbVariantReportDto extends AbResultDto {
  index!: number;
  letter!: string;
  subject!: string;
  fromName!: string;
  winner!: boolean;
}

export class AbReportDto {
  winnerBy!: string;
  phase!: string;
  testPercent!: number;
  waitHours!: number;
  /** "I'll choose": hours to wait for a choice; null keeps waiting. */
  chooseHours!: number | null;
  /** When the winner is picked automatically; for "I'll choose", when the subject that is ahead is sent unless someone chooses. */
  decideAt!: Date | null;
  winner!: number | null;
  winnerReason!: string;
  decidedAt!: Date | null;
  /** automatic, admin, deadline, or "" before the winner is decided. */
  decidedBy!: string;
  /** While waiting for a choice with a deadline: the subject (0 = A) that would be sent at decideAt, as things stand. */
  ahead!: number | null;
  /** The test group, per variant. */
  variants!: AbVariantReportDto[];
  /** The rest of the list, who got the winner; null until it is picked or for an even split. */
  rest!: AbResultDto | null;
  /** People waiting for the winner. */
  waiting!: number;
  /** True while the campaign waits for an administrator to choose. */
  canChoose!: boolean;
}
