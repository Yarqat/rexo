import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsEmail,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import { ListQueryDto } from '../common/pagination.dto';

// --- Outbound relay -------------------------------------------------------------

export class RelayInputDto {
  /** Host name (or IPv4 address) of the relay, e.g. smtp.example.net. */
  @IsString()
  @MinLength(1)
  @MaxLength(253)
  host!: string;

  /** 587 for STARTTLS, 465 for TLS from the first byte; some relays also use 25 or 2525. */
  @IsInt()
  @Min(1)
  @Max(65535)
  port!: number;

  /** `starttls`: plain connection upgraded with STARTTLS (required). `tls`: TLS from the first byte. */
  @IsIn(['starttls', 'tls'])
  tlsMode!: 'starttls' | 'tls';

  /** User name for the relay. Leave out to keep the stored one. */
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(256)
  @Matches(/^[\x21-\x39\x3b-\x7e]+$/, { message: 'Use letters, digits and symbols only, without spaces or colons.' })
  username?: string;

  /** Password or API key for the relay. Leave out to keep the stored one. Never returned. */
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(512)
  @Matches(/^[\x21-\x7e]([\x20-\x7e]*[\x21-\x7e])?$/, {
    message: 'Use printable characters only, without spaces at the start or end.',
  })
  password?: string;

  /** Remove the stored user name and password (for relays that need no sign-in). */
  @IsOptional()
  @IsBoolean()
  clearCredentials?: boolean;

  /** Switch the relay off without forgetting it. Default true. */
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;
}

export class RelayTestInputDto {
  /** Where to send the test message. */
  @IsEmail({ require_tld: true })
  @MaxLength(254)
  to!: string;

  /** Sender for the test message; defaults to postmaster@ the domain (or this server's host name). */
  @IsOptional()
  @IsEmail({ require_tld: true })
  @MaxLength(254)
  from?: string;
}

export class RelayLastTestDto {
  at!: Date;
  ok!: boolean;
  message!: string;
}

export class RelayDto {
  id!: string;
  /** `server` for the server-wide relay, `domain` for one domain's. */
  scope!: 'server' | 'domain';
  domainId!: string | null;
  domainName!: string | null;
  host!: string;
  port!: number;
  tlsMode!: 'starttls' | 'tls';
  username!: string | null;
  /** True when a password is stored. The password itself is never returned. */
  passwordSet!: boolean;
  /** Last 4 characters of the stored password, so it can be recognised. */
  passwordHint!: string | null;
  enabled!: boolean;
  lastTest!: RelayLastTestDto | null;
  updatedAt!: Date;
}

export class RelaySyncDto {
  /** True when Postfix is using exactly the relay settings stored here. */
  applied!: boolean;
  checkedAt!: Date | null;
  /** Why the settings could not be applied, when they could not. */
  message!: string | null;
}

export class RelayOverviewDto {
  server!: RelayDto | null;
  domains!: RelayDto[];
  sync!: RelaySyncDto;
}

export class RelayServerHintDto {
  host!: string;
  port!: number;
}

export class DomainRelayDto {
  relay!: RelayDto | null;
  /** The server-wide relay this domain uses when it has none of its own (null when there is none). */
  server!: RelayServerHintDto | null;
}

export class RelayTestResultDto {
  ok!: boolean;
  /** Where it stopped: connect, tls, auth, send, or done when everything worked. */
  stage!: 'connect' | 'tls' | 'auth' | 'send' | 'done';
  message!: string;
  testedAt!: Date;
}

// --- MTA-STS --------------------------------------------------------------------

export class MtaStsInputDto {
  /** off, testing (report problems only), enforce, or none (tell senders to forget the policy before switching off). */
  @IsIn(['off', 'testing', 'enforce', 'none'])
  mode!: 'off' | 'testing' | 'enforce' | 'none';

  /** Other servers that receive mail for this domain (host names or *.example.net patterns). */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(10)
  @IsString({ each: true })
  @MaxLength(253, { each: true })
  extraMx?: string[];
}

export class DnsRecordSuggestionDto {
  name!: string;
  type!: string;
  value!: string;
}

export class MtaStsRecordsDto {
  txt!: DnsRecordSuggestionDto;
  host!: DnsRecordSuggestionDto;
  tlsRpt!: DnsRecordSuggestionDto;
}

export class MtaStsDto {
  domainId!: string;
  mode!: 'off' | 'testing' | 'enforce' | 'none';
  extraMx!: string[];
  /** The policy file as served, or null while MTA-STS is off. */
  policy!: string | null;
  policyUrl!: string;
  policyId!: string | null;
  maxAgeSeconds!: number | null;
  records!: MtaStsRecordsDto;
  /** False until the domain is verified; the policy is only served for verified domains. */
  domainVerified!: boolean;
  updatedAt!: Date | null;
}

// --- Reports --------------------------------------------------------------------

export class ReportDaysQueryDto {
  /** How many days back to look: 7, 30 or 90. Default 30. */
  @IsOptional()
  @Type(() => Number)
  @IsIn([7, 30, 90])
  days?: number;
}

export class DmarcTotalsDto {
  messages!: number;
  /** Passed DMARC: DKIM or SPF aligned with the From domain. */
  passed!: number;
  failed!: number;
  dkimAligned!: number;
  spfAligned!: number;
}

export class DmarcSourceDto {
  sourceIp!: string;
  messages!: number;
  passed!: number;
  failed!: number;
  dkimAligned!: number;
  spfAligned!: number;
  /** True when the address is this server's own. */
  thisServer!: boolean;
  /** From domains seen from this address (up to 5). */
  headerFrom!: string[];
  /** Who reported it (up to 5). */
  reporters!: string[];
}

export class DmarcDayDto {
  /** YYYY-MM-DD (UTC). */
  date!: string;
  messages!: number;
  passed!: number;
  failed!: number;
}

export class DmarcReporterDto {
  org!: string;
  reports!: number;
  messages!: number;
}

export class DmarcSummaryDto {
  domainId!: string;
  /** The address to put in rua= of the DMARC record. */
  reportAddress!: string;
  suggestedRecord!: string;
  days!: number;
  totals!: DmarcTotalsDto;
  /** Every sending address, most messages first (up to 100). */
  sources!: DmarcSourceDto[];
  /** Addresses that are not this server and fail both DKIM and SPF alignment. */
  unknownSenders!: DmarcSourceDto[];
  daily!: DmarcDayDto[];
  reporters!: DmarcReporterDto[];
  lastReportAt!: Date | null;
}

export class DmarcReportItemDto {
  id!: string;
  reporter!: string;
  reporterEmail!: string;
  reportId!: string;
  rangeBegin!: Date;
  rangeEnd!: Date;
  policyDomain!: string;
  policy!: string;
  messages!: number;
  passed!: number;
  failed!: number;
  receivedAt!: Date;
}

export class DmarcReportListDto {
  items!: DmarcReportItemDto[];
  total!: number;
  page!: number;
  pageSize!: number;
}

export class TlsFailureDto {
  resultType!: string;
  sessions!: number;
  receivingMx!: string;
  reporters!: string[];
}

export class TlsReportItemDto {
  id!: string;
  reporter!: string;
  reportId!: string;
  rangeStart!: Date;
  rangeEnd!: Date;
  success!: number;
  failure!: number;
  policyTypes!: string[];
  receivedAt!: Date;
}

export class TlsTotalsDto {
  sessions!: number;
  success!: number;
  failure!: number;
}

export class TlsSummaryDto {
  domainId!: string;
  reportAddress!: string;
  suggestedRecord!: string;
  days!: number;
  totals!: TlsTotalsDto;
  failures!: TlsFailureDto[];
  /** The 20 most recent reports. */
  reports!: TlsReportItemDto[];
  lastReportAt!: Date | null;
}

// --- Quarantine -----------------------------------------------------------------

export class QuarantinePolicyInputDto {
  /** refuse: spam is refused while the sender is connected (default). hold: kept for review instead. */
  @IsIn(['refuse', 'hold'])
  mode!: 'refuse' | 'hold';

  /** Recipients may release their own held mail from the daily summary. */
  @IsBoolean()
  userRelease!: boolean;

  /** Send each recipient a daily summary of mail held for them. */
  @IsBoolean()
  digest!: boolean;

  /** Days held mail is kept before it is deleted (1 to 30). */
  @IsInt()
  @Min(1)
  @Max(30)
  retentionDays!: number;
}

export class QuarantinePolicyDto {
  domainId!: string;
  mode!: 'refuse' | 'hold';
  userRelease!: boolean;
  digest!: boolean;
  retentionDays!: number;
  updatedAt!: Date | null;
}

export class QuarantineListQueryDto extends ListQueryDto {
  @IsOptional()
  @IsUUID()
  domainId?: string;

  @IsOptional()
  @IsUUID()
  organizationId?: string;

  /** held (default), released, deleted or expired. */
  @IsOptional()
  @IsIn(['held', 'released', 'deleted', 'expired'])
  status?: 'held' | 'released' | 'deleted' | 'expired';
}

export class QuarantineItemDto {
  id!: string;
  domainId!: string;
  domainName!: string;
  organizationId!: string;
  sender!: string;
  recipients!: string[];
  subject!: string;
  /** Rspamd's spam score when it was held. */
  score!: number | null;
  size!: number;
  receivedAt!: Date;
  status!: 'held' | 'released' | 'deleted' | 'expired' | 'gone';
  decidedAt!: Date | null;
  decidedBy!: string | null;
  /** When it will be deleted if nobody acts (held messages only). */
  expiresAt!: Date | null;
}

export class QuarantineListDto {
  items!: QuarantineItemDto[];
  total!: number;
  page!: number;
  pageSize!: number;
}

export class QuarantineHeaderDto {
  name!: string;
  value!: string;
}

export class QuarantineDetailDto extends QuarantineItemDto {
  /** A few headers that help decide (From, To, Subject, Date, Reply-To, the spam result). */
  headers!: QuarantineHeaderDto[];
  /** Up to 2000 characters of the message text, as plain text. Empty when it is no longer held. */
  preview!: string;
}

export class QuarantineLinkDto {
  subject!: string;
  sender!: string;
  recipient!: string;
  receivedAt!: Date;
  status!: 'held' | 'released' | 'deleted' | 'expired' | 'gone';
  /** Whether this recipient may release the message themselves. */
  canRelease!: boolean;
  expiresAt!: Date | null;
}

export class QuarantineLinkResultDto {
  ok!: boolean;
  status!: 'held' | 'released' | 'deleted' | 'expired' | 'gone';
  message!: string;
}

// --- MTA-STS public endpoints ------------------------------------------------------

export class MtaStsAllowQueryDto {
  /** The host name Caddy wants a certificate for. */
  @IsString()
  @MaxLength(253)
  domain!: string;
}
