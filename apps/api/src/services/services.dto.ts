export class HealthDto {
  status!: 'ok' | 'degraded';
  version!: string;
}

export class ServiceStatusDto {
  /** postgres, redis, postfix, dovecot, rspamd or clamav. */
  name!: string;
  status!: 'up' | 'down';
  /** One sentence saying what was seen. */
  detail!: string;
  checkedAt!: Date;
}

export class StatsOverviewDto {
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
  /** Messages waiting in the mail queue. Null when the caller is not the owner or the queue cannot be reached. */
  queueSize!: number | null;
}
