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
  storageUsedMb!: number;
  /** Messages waiting in the mail queue. Null when the caller is not the owner or the queue cannot be reached. */
  queueSize!: number | null;
}
