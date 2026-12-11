import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import { log } from '../common/logger';
import { type AppConfig, CONFIG } from '../config/config';
import { JobsService } from '../jobs/jobs.service';
import { AgentUnavailable } from './agent.client';
import { QuarantineService } from './quarantine.service';
import { RelayService } from './relay.service';
import { ReportsService } from './reports.service';

export const MAIL_OPS_QUEUE = 'rexo:mail-ops:tasks';

/** What runs in the background, and how often. Every task is safe to run again or at the same time. */
export const MAIL_OPS_SCHEDULE = {
  /** Collect DMARC and TLS reports from the Postfix spool. */
  reports: 60_000,
  /** Follow Postfix's hold queue for newly held spam. */
  quarantine: 60_000,
  /** Re-apply the relay maps if Postfix lost them or a domain changed state. */
  relay: 5 * 60_000,
  /** Retention for reports and held mail, the daily summary, the Rspamd map. */
  hourly: 60 * 60_000,
} as const;

export type MailOpsTask = keyof typeof MAIL_OPS_SCHEDULE;

@Injectable()
export class MailOpsTasks implements OnModuleInit {
  constructor(
    private readonly jobs: JobsService,
    private readonly reports: ReportsService,
    private readonly quarantine: QuarantineService,
    private readonly relay: RelayService,
    @Inject(CONFIG) private readonly config: AppConfig,
  ) {}

  onModuleInit(): void {
    // Tests call run() themselves, so nothing fires behind their backs.
    if (this.config.nodeEnv === 'test') return;
    this.jobs.process(MAIL_OPS_QUEUE, (job) => this.run(job.name as MailOpsTask), { concurrency: 1 });
    const queue = this.jobs.queue(MAIL_OPS_QUEUE);
    // Not awaited: start-up must not wait on Redis; BullMQ connects in the background.
    for (const [name, every] of Object.entries(MAIL_OPS_SCHEDULE)) {
      void queue.upsertJobScheduler(name, { every }, { name, data: {}, opts: { attempts: 1 } }).catch((err: unknown) => {
        log('warn', 'Could not schedule a mail-ops task.', { task: name, err });
      });
    }
    // Right away as well, so a restart does not wait for the first tick.
    void this.quarantine.writeMapQuietly();
    void this.relay.sync();
  }

  /** Runs one task. Never throws: problems are logged and the next tick tries again. */
  async run(task: MailOpsTask, now = new Date()): Promise<void> {
    try {
      switch (task) {
        case 'reports':
          await this.reports.pullQuietly();
          break;
        case 'quarantine':
          await this.quarantine.sync();
          break;
        case 'relay':
          await this.relay.sync();
          break;
        case 'hourly':
          await this.quarantine.writeMap();
          await this.reports.expireOld(now);
          await this.quarantine.expireOld(now);
          await this.quarantine.sendDigests(now);
          break;
        default:
          log('warn', 'Unknown mail-ops task.', { task });
      }
    } catch (err) {
      if (!(err instanceof AgentUnavailable)) log('warn', 'A mail-ops task failed.', { task, err });
    }
  }
}
