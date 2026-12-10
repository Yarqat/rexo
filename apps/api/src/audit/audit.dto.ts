import { IsISO8601, IsOptional, IsString, Matches, MaxLength } from 'class-validator';
import { ListQueryDto } from '../common/pagination.dto';

export class AuditQueryDto extends ListQueryDto {
  /** Exact action such as `mailbox.create`, or a prefix ending in `*` such as `mailbox.*`. */
  @IsOptional()
  @IsString()
  @MaxLength(80)
  @Matches(/^[a-z0-9_.]+\*?$/, { message: 'Use an action name such as mailbox.create or mailbox.*' })
  action?: string;

  /** Only events at or after this ISO date. */
  @IsOptional()
  @IsISO8601()
  from?: string;

  /** Only events at or before this ISO date. */
  @IsOptional()
  @IsISO8601()
  to?: string;
}

export class AuditEventDto {
  id!: string;
  at!: Date;
  /** Email address of who did it, or "system" / "setup". */
  actor!: string;
  actorId!: string | null;
  action!: string;
  /** What it was done to, e.g. an address or domain name. */
  target!: string;
  targetType!: string | null;
  targetId!: string | null;
  organizationId!: string | null;
  ip!: string | null;
}

export class AuditListDto {
  items!: AuditEventDto[];
  total!: number;
  page!: number;
  pageSize!: number;
}
