import { Transform } from 'class-transformer';
import { IsBoolean, IsIn, IsInt, IsOptional, IsString, IsUUID, Max, MaxLength, Min, MinLength } from 'class-validator';
import { ListQueryDto } from '../common/pagination.dto';

/** 0 means unlimited. The ceiling (1 TB) only catches typing mistakes. */
export const MAX_QUOTA_MB = 1048576;

export class CreateDomainDto {
  /** May be left out when the caller administers exactly one organisation. */
  @IsOptional()
  @IsUUID()
  organizationId?: string;

  /** The domain name, e.g. example.org. Stored in lowercase; Unicode names are stored as punycode. */
  @IsString()
  @MinLength(1)
  @MaxLength(253)
  name!: string;

  /** Default mailbox size in MB for new mailboxes. 0 means unlimited. */
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(MAX_QUOTA_MB)
  defaultQuotaMb?: number;
}

export class UpdateDomainDto {
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(MAX_QUOTA_MB)
  defaultQuotaMb?: number;

  /** Suspending stops sign-in, sending and delivery for the domain. Data is kept. */
  @IsOptional()
  @IsBoolean()
  suspended?: boolean;

  /**
   * Another way to suspend or restore: "suspended" suspends; "verified" or
   * "pending" restores. A domain cannot be marked verified this way.
   */
  @IsOptional()
  @IsIn(['pending', 'verified', 'suspended'])
  status?: 'pending' | 'verified' | 'suspended';

  /** Allow a catch-all alias on this domain. Off by default because catch-alls attract spam. */
  @IsOptional()
  @IsBoolean()
  catchAllEnabled?: boolean;
}

export class DomainListQueryDto extends ListQueryDto {
  @IsOptional()
  @IsUUID()
  organizationId?: string;

  @IsOptional()
  @IsIn(['pending', 'verified', 'suspended'])
  status?: 'pending' | 'verified' | 'suspended';
}

export class DeleteDomainQueryDto {
  /** Also delete the domain's mailboxes and aliases. */
  @IsOptional()
  @Transform(({ value }) => value === true || value === 'true' || value === '1')
  @IsBoolean()
  force?: boolean;
}

export class DomainCountsDto {
  mailboxes!: number;
  aliases!: number;
}

export class DnsRecordHintDto {
  name!: string;
  value!: string;
}

export class DomainDto {
  id!: string;
  organizationId!: string;
  /** Lowercase ASCII name. */
  name!: string;
  /** The name as people read it (differs from `name` only for international domains). */
  displayName!: string;
  status!: 'pending' | 'verified' | 'suspended';
  verificationToken!: string;
  /** The TXT record that proves ownership. */
  verification!: DnsRecordHintDto;
  verifiedAt!: Date | null;
  defaultQuotaMb!: number;
  catchAllEnabled!: boolean;
  /** Selector of the DKIM key the DNS screen asks for. */
  dkimSelector!: string | null;
  createdAt!: Date;
  counts!: DomainCountsDto;
}

export class DomainListDto {
  items!: DomainDto[];
  total!: number;
  page!: number;
  pageSize!: number;
}

export class DomainVerifyResultDto extends DomainDto {
  /** Whether the domain is verified after this check. */
  verified!: boolean;
  /** TXT values found at the verification name. */
  found!: string[];
  /** What happened and what to do next. */
  message!: string;
}

export class DnsRecordDto {
  /** Which check. TLS-RPT always; MTA-STS and MTA-STS host while MTA-STS is on for the domain. */
  type!: 'MX' | 'SPF' | 'DKIM' | 'DMARC' | 'PTR' | 'TLS-RPT' | 'MTA-STS' | 'MTA-STS host';
  /** DNS record type to create: MX, TXT, PTR or CNAME. */
  recordType!: 'MX' | 'TXT' | 'PTR' | 'CNAME';
  name!: string;
  expected!: string;
  found!: string[];
  status!: 'ok' | 'missing' | 'mismatch';
  help!: string;
  /** True when DNS could not be asked, so the status is not certain. */
  lookupFailed!: boolean;
}

export class DnsHealthDto {
  records!: DnsRecordDto[];
  checkedAt!: Date;
}

export class DkimRotationDto {
  /** The new selector. */
  selector!: string;
  /** The TXT record to publish for the new key. */
  record!: DnsRecordHintDto;
  previousSelector!: string | null;
  /** When the previous key is deleted. Keep its DNS record until then. */
  previousExpiresAt!: Date | null;
  message!: string;
}

export class DeletedDomainDto {
  ok!: boolean;
  /** Always true: deleting a domain never deletes mail. */
  mailKeptOnDisk!: boolean;
  /**
   * Folder that holds the domain's mailbox folders, relative to /var/vmail on
   * the server: `<domain id>/`. Mailboxes created before Rexo named folders by
   * id are under `<domain>/` instead; the message names both when that applies.
   */
  maildir!: string;
  /** How many mailboxes were deleted with the domain. */
  mailboxesDeleted!: number;
  /** What happened and what to do about the mail that is left. */
  message!: string;
}
