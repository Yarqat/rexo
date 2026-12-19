import { Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsBoolean, IsIn, IsOptional, IsString, IsUUID, MaxLength, MinLength, ValidateIf } from 'class-validator';

/** One check of an address's health, in plain words. */
export class IpCheckDto {
  /** ok, warn (needs attention), unknown (could not be checked). */
  status!: 'ok' | 'warn' | 'unknown';
  /** What was found, in one sentence. */
  summary!: string;
  /** What to do about it, or "" when nothing is needed. */
  fix!: string;
}

export class IpSpfDomainDto {
  domain!: string;
  /** Why this domain sends from the address: domain, organization, pool or default. */
  via!: 'domain' | 'organization' | 'pool' | 'default';
  status!: 'ok' | 'warn' | 'unknown';
  /** The SPF record found, or null. */
  found!: string | null;
  /** The SPF record to publish so the address may send for the domain. */
  suggested!: string;
}

export class IpBlocklistDto {
  id!: string;
  name!: string;
  zone!: string;
  /** clean, listed, or unknown (the list did not answer, or refused the lookup). */
  verdict!: 'clean' | 'listed' | 'unknown';
  /** The answer codes, with their meaning where known. */
  detail!: string;
  lookupUrl!: string;
}

export class IpHealthDto {
  checkedAt!: string | null;
  /** The reverse DNS (PTR) of the address names its HELO name. */
  ptr!: IpCheckDto;
  /** The HELO name's A (or AAAA) record is this address. */
  helo!: IpCheckDto;
  /** The address is in the SPF record of every domain that sends from it. */
  spf!: IpCheckDto;
  spfDomains!: IpSpfDomainDto[];
  blocklist!: IpCheckDto;
  blocklists!: IpBlocklistDto[];
}

export class ServerIpDto {
  id!: string;
  address!: string;
  family!: 4 | 6;
  label!: string;
  /** The HELO/EHLO name used when sending from this address. */
  heloName!: string;
  enabled!: boolean;
  acceptIncoming!: boolean;
  purpose!: 'general' | 'campaigns' | 'both';
  isDefault!: boolean;
  /** The host's main address. Its HELO name is the server's host name and it cannot be removed. */
  primary!: boolean;
  /** False when the host did not find the address on its network interfaces at the last detection. */
  presentOnHost!: boolean;
  /** Whether Postfix sends from it right now (from the last apply), or null when not known yet. */
  live!: boolean | null;
  /** Why it is not live, from the last apply. */
  liveMessage!: string;
  /** Domains, organisations and pools that use it. */
  usage!: { domains: number; organizations: number; pools: number };
  /** Campaign messages sent from it in the last 24 hours. */
  sentLast24h!: number;
  /** Added in the last 30 days: suggest warming it up. */
  isNew!: boolean;
  health!: IpHealthDto;
  createdAt!: Date;
}

export class DetectedIpDto {
  address!: string;
  family!: 4 | 6;
  interface!: string;
  primary!: boolean;
  /** Already set up as a server address. */
  configured!: boolean;
}

export class IpPoolDto {
  id!: string;
  name!: string;
  rotate!: boolean;
  /** Members in order. */
  ipIds!: string[];
  /** Campaigns that use the pool. */
  campaigns!: number;
}

export class SendsFromDto {
  /** The address chosen here, or null when it follows the next level. */
  ipId!: string | null;
  /** The address mail actually leaves from, after the precedence rules. */
  effectiveAddress!: string | null;
  /** Where that comes from. */
  effectiveFrom!: 'pool' | 'domain' | 'organization' | 'default';
  /** An outbound relay is set for this domain or the whole server: it wins over every address. */
  relay!: string | null;
}

export class AssignmentRowDto {
  id!: string;
  name!: string;
  /** Domains: their organisation. */
  organizationId!: string | null;
  ipId!: string | null;
  effectiveAddress!: string | null;
  effectiveFrom!: 'pool' | 'domain' | 'organization' | 'default';
}

export class CampaignPoolRowDto {
  id!: string;
  name!: string;
  status!: string;
  organizationId!: string;
  poolId!: string | null;
}

export class NetworkApplyDto {
  /** idle (never applied), requested (waiting for the host), running, succeeded, failed. */
  state!: 'idle' | 'requested' | 'running' | 'succeeded' | 'failed';
  kind!: 'apply' | 'detect';
  startedAt!: string | null;
  finishedAt!: string | null;
  message!: string | null;
  /** The settings here differ from what the mail server uses. */
  changesWaiting!: boolean;
  /** The host side exists (installed with this release or later), so Apply can work. */
  available!: boolean;
  /** systemd (at once) or periodic (within 15 minutes). */
  mode!: 'systemd' | 'periodic' | null;
  log!: string[];
}

export class NetworkOverviewDto {
  hostname!: string;
  ips!: ServerIpDto[];
  detected!: DetectedIpDto[];
  detectedAt!: string | null;
  pools!: IpPoolDto[];
  organizations!: AssignmentRowDto[];
  domains!: AssignmentRowDto[];
  campaigns!: CampaignPoolRowDto[];
  apply!: NetworkApplyDto;
  /** A server-wide outbound relay is set: addresses are not used for mail that leaves through it. */
  serverRelay!: string | null;
}

export class CreateIpDto {
  @IsString()
  @MaxLength(64)
  address!: string;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  label?: string;

  @IsOptional()
  @IsString()
  @MaxLength(253)
  heloName?: string;

  @IsOptional()
  @IsIn(['general', 'campaigns', 'both'])
  purpose?: 'general' | 'campaigns' | 'both';

  @IsOptional()
  @IsBoolean()
  enabled?: boolean;

  @IsOptional()
  @IsBoolean()
  acceptIncoming?: boolean;
}

export class UpdateIpDto {
  @IsOptional()
  @IsString()
  @MaxLength(80)
  label?: string;

  @IsOptional()
  @IsString()
  @MaxLength(253)
  heloName?: string;

  @IsOptional()
  @IsIn(['general', 'campaigns', 'both'])
  purpose?: 'general' | 'campaigns' | 'both';

  @IsOptional()
  @IsBoolean()
  enabled?: boolean;

  @IsOptional()
  @IsBoolean()
  acceptIncoming?: boolean;
}

export class SavePoolDto {
  @IsString()
  @MinLength(1)
  @MaxLength(60)
  name!: string;

  @IsOptional()
  @IsBoolean()
  rotate?: boolean;

  /** Members in order; at least one. */
  @IsArray()
  @ArrayMaxSize(31)
  @IsUUID('all', { each: true })
  @Type(() => String)
  ipIds!: string[];
}

export class AssignIpDto {
  /** The address to send from, or null to follow the next level. */
  @ValidateIf((_o, v) => v !== null)
  @IsUUID('all')
  ipId!: string | null;
}

export class AssignPoolDto {
  /** The pool to send from, or null to use the domain's, organisation's or server's address. */
  @ValidateIf((_o, v) => v !== null)
  @IsUUID('all')
  poolId!: string | null;
}

export class CampaignPoolDto {
  poolId!: string | null;
  pools!: { id: string; name: string }[];
  effectiveAddress!: string | null;
  effectiveFrom!: 'pool' | 'domain' | 'organization' | 'default';
}

export class IpOptionsDto {
  /** Addresses that organisations and domains may send from (enabled, IPv4, general or both). */
  ips!: { id: string; address: string; label: string; isDefault: boolean }[];
}
