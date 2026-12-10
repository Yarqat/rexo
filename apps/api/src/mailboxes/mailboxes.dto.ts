import { IsBoolean, IsInt, IsOptional, IsString, IsUUID, Max, MaxLength, Min, MinLength } from 'class-validator';
import { ListQueryDto } from '../common/pagination.dto';
import { MAX_QUOTA_MB } from '../domains/domains.dto';

export class CreateMailboxDto {
  @IsUUID()
  domainId!: string;

  /** The part before the @. Stored in lowercase. */
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  localPart!: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  displayName?: string;

  /** At least 10 characters, at most 72. */
  @IsString()
  @MinLength(1)
  @MaxLength(1000)
  password!: string;

  /** Size limit in MB; 0 means unlimited. Defaults to the domain's default. */
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(MAX_QUOTA_MB)
  quotaMb?: number;
}

export class UpdateMailboxDto {
  @IsOptional()
  @IsString()
  @MaxLength(120)
  displayName?: string;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(MAX_QUOTA_MB)
  quotaMb?: number;

  /** False blocks sign-in (webmail, IMAP and sending). Mail is still delivered. */
  @IsOptional()
  @IsBoolean()
  canLogin?: boolean;

  /** False blocks sending only. */
  @IsOptional()
  @IsBoolean()
  canSend?: boolean;
}

export class SetMailboxPasswordDto {
  @IsString()
  @MinLength(1)
  @MaxLength(1000)
  password!: string;
}

export class MailboxListQueryDto extends ListQueryDto {
  @IsOptional()
  @IsUUID()
  domainId?: string;

  @IsOptional()
  @IsUUID()
  organizationId?: string;
}

export class MailboxDto {
  id!: string;
  domainId!: string;
  /** Full lowercase address. */
  address!: string;
  localPart!: string;
  displayName!: string;
  /** 0 means unlimited. */
  quotaMb!: number;
  usedMb!: number;
  /** The mailbox's own switch. Sign-in is also blocked while its domain or organisation is suspended. */
  canLogin!: boolean;
  /** The mailbox's own switch. Sending is also blocked while its domain is unverified or suspended. */
  canSend!: boolean;
  createdAt!: Date;
}

export class MailboxListDto {
  items!: MailboxDto[];
  total!: number;
  page!: number;
  pageSize!: number;
}
