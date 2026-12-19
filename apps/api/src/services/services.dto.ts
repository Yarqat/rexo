import { IsOptional, IsUUID } from 'class-validator';

/** A git commit id, whole and as the first 7 characters GitHub shows. */
export class HealthCommitDto {
  full!: string;
  short!: string;
}

export class HealthDto {
  status!: 'ok' | 'degraded';
  /**
   * The product version, such as 1.0.0. Null when not known: a server
   * installed from a branch before the VERSION file existed, until its next
   * update.
   */
  version!: string | null;
  /** The commit of the installed source, when known. */
  commit!: HealthCommitDto | null;
  /** How the server was installed: from a signed release, or from a branch such as main. */
  channel!: 'release' | 'branch';
}

export class ServiceStatusDto {
  /** postgres, redis, postfix, dovecot, rspamd, clamav, or resolver (the local DNS resolver, when the server has one). */
  name!: string;
  status!: 'up' | 'down';
  /**
   * Like `status`, but tells a service that is switched off on this server
   * (`disabled`, only ever the virus scanner) apart from one that is down.
   */
  state!: 'up' | 'down' | 'disabled';
  /** One sentence saying what was seen. */
  detail!: string;
  checkedAt!: Date;
}

export class StatsOverviewQueryDto {
  /** Count only this organisation. It must be one the caller can see. */
  @IsOptional()
  @IsUUID()
  organizationId?: string;
}

export class StatsOverviewDto {
  /** The organisation the figures were limited to, or null for everything the caller can see. */
  organizationId!: string | null;
  organizations!: number;
  domains!: number;
  mailboxes!: number;
  /**
   * Mail stored across the caller's mailboxes, in MB to one decimal place,
   * as counted by Dovecot. Null when the figures are missing or more than
   * 30 minutes old. Null never means empty.
   */
  storageUsedMb!: number | null;
  /** When Dovecot last counted usage. Null when there are no figures at all. */
  usageUpdatedAt!: Date | null;
  /**
   * Messages waiting in the mail queue of the whole server, never limited to
   * an organisation (the queue is shared). Null when the caller is not the
   * owner or the queue cannot be reached.
   */
  queueSize!: number | null;
}
