import { Injectable, type OnApplicationShutdown, type OnModuleInit } from '@nestjs/common';
import type { BackupConfig, BackupRun } from '@prisma/client';
import type { Job } from 'bullmq';
import { log } from '../common/logger';
import { EventsService } from '../events/events.service';
import { PrismaService } from '../infra/prisma.service';
import { JobsService } from '../jobs/jobs.service';
import { agentMessage, sleep } from '../migration/agent-http';
import { MigrationService } from '../migration/migration.service';
import { BACKUP_QUEUE, type BackupJobData, BackupsService } from './backups.service';

interface AgentJob {
  id: string;
  state: 'running' | 'succeeded' | 'failed' | 'finished' | 'cancelled';
  detail?: string;
  result?: Record<string, unknown>;
}

const AGENT_KIND: Record<string, string> = { backup: 'backup', check: 'check', connect: 'init', restore_mailbox: 'restore' };

class RunFailed extends Error {}

/**
 * Carries out queued backup runs through the backup agent (and, to put a
 * restored mailbox back, the migration agent in the Dovecot container), and
 * starts the daily backup. One run at a time.
 */
@Injectable()
export class BackupsRunner implements OnModuleInit, OnApplicationShutdown {
  static pollMs = 5000;
  static busyWaitMs = 30_000;
  static unreachableGiveUpMs = 30 * 60_000;
  /** How often the schedule is looked at. */
  static tickMs = 60_000;

  private timer: NodeJS.Timeout | undefined;
  private stopping = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly jobs: JobsService,
    private readonly events: EventsService,
    private readonly backups: BackupsService,
    private readonly migrations: MigrationService,
  ) {}

  onModuleInit(): void {
    this.jobs.process<BackupJobData>(BACKUP_QUEUE, (job) => this.handle(job), { concurrency: 1 });
    this.timer = setInterval(() => {
      void this.tick().catch((err) => log('warn', 'Could not check the backup schedule.', { err }));
    }, BackupsRunner.tickMs);
    this.timer.unref();
  }

  onApplicationShutdown(): void {
    this.stopping = true;
    if (this.timer) clearInterval(this.timer);
  }

  /** Starts today's scheduled backup once its time has come. The slot keeps it to once a day, across restarts and API copies. */
  async tick(now = new Date()): Promise<BackupRun | null> {
    if (!this.backups.agent.configured) return null;
    const c = await this.backups.config();
    if (!c || !c.scheduleEnabled) return null;
    const due = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), c.scheduleHour, c.scheduleMinute));
    if (now.getTime() < due.getTime()) return null;
    return this.backups.queue('backup', 'schedule', 'schedule', { slot: `backup:${due.toISOString().slice(0, 10)}` });
  }

  async handle(job: Job<BackupJobData>): Promise<void> {
    const run = await this.prisma.backupRun.findUnique({ where: { id: job.data.runId } });
    if (!run || (run.status !== 'queued' && run.status !== 'running')) return;
    const c = await this.backups.config();
    if (!c) {
      await this.end(run, 'failed', 'Remote backups are not set up any more.');
      return;
    }
    await this.prisma.backupRun.update({ where: { id: run.id }, data: { status: 'running', startedAt: run.startedAt ?? new Date() } });
    try {
      const body: Record<string, unknown> = { id: run.id, kind: AGENT_KIND[run.kind], repository: this.backups.repositorySpec(c) };
      if (run.kind === 'backup') body.retention = { daily: c.keepDaily, weekly: c.keepWeekly, monthly: c.keepMonthly };
      if (run.kind === 'restore_mailbox') {
        const mailbox = await this.prisma.mailbox.findUnique({ where: { id: run.mailboxId ?? '' }, select: { id: true, domainId: true, legacyMaildir: true } });
        if (!mailbox) throw new RunFailed('The mailbox no longer exists.');
        body.snapshot = run.snapshotId;
        body.maildir = mailbox.legacyMaildir ?? `${mailbox.domainId}/${mailbox.id}/`;
      }
      const result = await this.runAtBackupAgent(run, body);
      await this.remember(c, result);
      if (run.kind === 'restore_mailbox') {
        await this.importRestored(run);
        return;
      }
      const note = typeof result.detail === 'string' ? result.detail : '';
      const r = result.result ?? {};
      await this.end(run, 'succeeded', note, {
        snapshotId: typeof r.snapshotId === 'string' ? r.snapshotId : null,
        filesNew: typeof r.filesNew === 'number' ? r.filesNew : null,
        bytesAdded: typeof r.bytesAdded === 'number' ? BigInt(Math.round(r.bytesAdded)) : null,
        totalBytes: typeof r.totalBytes === 'number' ? BigInt(Math.round(r.totalBytes)) : null,
      });
    } catch (err) {
      if (err instanceof RunFailed) {
        await this.end(run, 'failed', err.message);
        return;
      }
      throw err;
    }
  }

  /** Starts the job at the backup agent (keyed by the run id) and waits for it. */
  private async runAtBackupAgent(run: BackupRun, body: Record<string, unknown>): Promise<AgentJob> {
    let unreachableSince: number | null = null;
    for (;;) {
      if (this.stopping) throw new Error('The API is stopping; the run will be picked up again.');
      let reply;
      try {
        reply = await this.backups.agent.call<AgentJob>('POST', '/jobs', body, 30_000);
      } catch {
        unreachableSince ??= Date.now();
        if (Date.now() - unreachableSince > BackupsRunner.unreachableGiveUpMs) throw new RunFailed('The backup service did not answer for 30 minutes. Check that it is running (rexo status).');
        await sleep(BackupsRunner.busyWaitMs);
        continue;
      }
      if (reply.status === 400) throw new RunFailed(agentMessage(reply.body, 'The backup service refused the settings.'));
      if (reply.status === 429) {
        await sleep(BackupsRunner.busyWaitMs);
        continue;
      }
      if (reply.status !== 200 && reply.status !== 202) throw new RunFailed(agentMessage(reply.body, `The backup service answered with status ${reply.status}.`));
      break;
    }
    return this.waitFor(run.id, () => this.backups.agent.call<AgentJob>('GET', `/jobs/${run.id}`), 'backup service');
  }

  private async waitFor(runId: string, look: () => Promise<{ status: number; body: AgentJob }>, what: string): Promise<AgentJob> {
    let unreachableSince: number | null = null;
    for (;;) {
      if (this.stopping) throw new Error('The API is stopping; the run will be picked up again.');
      await sleep(BackupsRunner.pollMs);
      let reply;
      try {
        reply = await look();
        unreachableSince = null;
      } catch {
        unreachableSince ??= Date.now();
        if (Date.now() - unreachableSince > BackupsRunner.unreachableGiveUpMs) throw new RunFailed(`The ${what} stopped answering.`);
        continue;
      }
      if (reply.status === 404) throw new RunFailed(`The ${what} restarted while this was running. Start it again.`);
      // A heartbeat for anyone looking at the history.
      await this.prisma.backupRun.updateMany({ where: { id: runId, status: 'running' }, data: { status: 'running' } });
      if (reply.body.state === 'running') continue;
      if (reply.body.state === 'succeeded' || reply.body.state === 'finished') return reply.body;
      throw new RunFailed(reply.body.detail || `The ${what} reported a failure.`);
    }
  }

  /** Saves what the agent learned: the storage was reached, and an SFTP server's fingerprint. */
  private async remember(c: BackupConfig, job: AgentJob): Promise<void> {
    const known = typeof job.result?.knownHosts === 'string' ? job.result.knownHosts : null;
    await this.prisma.backupConfig.updateMany({
      where: { singleton: true },
      data: { connectedAt: new Date(), ...(c.storage === 'sftp' && known && !c.sftpKnownHosts ? { sftpKnownHosts: known } : {}) },
    });
  }

  /** Imports the restored mailbox into a new folder next to the live mail, then removes the restored copy. */
  private async importRestored(run: BackupRun): Promise<void> {
    const folder = `Restored ${new Date().toISOString().slice(0, 10)} ${run.id.slice(0, 4)}`;
    try {
      const start = await this.migrations.agent.call<AgentJob>(
        'POST',
        '/import',
        { id: run.id, user: run.mailboxAddress, path: run.id, folder },
        30_000,
      );
      if (start.status !== 200 && start.status !== 202) {
        throw new RunFailed(agentMessage(start.body, 'The mail server could not import the restored mail.'));
      }
      await this.waitFor(run.id, () => this.migrations.agent.call<AgentJob>('GET', `/jobs/${run.id}`), 'mail server');
      await this.end(run, 'succeeded', `The mail from that backup is in the folder "${folder}". Nothing else in the mailbox was changed.`, { restoreFolder: folder });
    } finally {
      await this.backups.agent.call('DELETE', `/restore/${run.id}`).catch(() => undefined);
    }
  }

  private async end(run: BackupRun, status: 'succeeded' | 'failed', message: string, data: Partial<BackupRun> = {}): Promise<void> {
    const changed = await this.prisma.backupRun.updateMany({
      where: { id: run.id, status: { in: ['queued', 'running'] } },
      data: {
        status,
        finishedAt: new Date(),
        ...(status === 'failed' ? { error: message || 'It failed.' } : { note: message || null }),
        ...data,
      },
    });
    if (changed.count !== 1) return;
    if (status === 'failed') {
      await this.events.emitQuietly('backup.failed', { runId: run.id, kind: run.kind, trigger: run.trigger, error: message });
      log('warn', 'A backup run failed.', { runId: run.id, kind: run.kind, error: message });
    } else if (run.kind === 'backup') {
      await this.events.emitQuietly('backup.completed', { runId: run.id, trigger: run.trigger, snapshotId: data.snapshotId ?? null });
    } else if (run.kind === 'check') {
      await this.events.emitQuietly('backup.checked', { runId: run.id });
    } else if (run.kind === 'restore_mailbox') {
      await this.events.emitQuietly('backup.restored', { runId: run.id, mailbox: run.mailboxAddress, folder: data.restoreFolder ?? null });
    } else {
      await this.events.emitQuietly('backup.connected', { runId: run.id });
    }
  }
}
