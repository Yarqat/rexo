import { Injectable, type OnApplicationShutdown, type OnModuleInit } from '@nestjs/common';
import type { Job } from 'bullmq';
import { log } from '../common/logger';
import { EventsService } from '../events/events.service';
import { PrismaService } from '../infra/prisma.service';
import { JobsService } from '../jobs/jobs.service';
import { agentMessage, sleep } from './agent-http';
import { MIGRATION_QUEUE, type MigrationJobData, MigrationService, SECRET_PURPOSE } from './migration.service';

interface AgentJob {
  id: string;
  state: 'running' | 'finished' | 'failed' | 'cancelled';
  detail?: string;
  partial?: boolean;
  sourceMessages?: number | null;
  copiedMessages?: number;
}

type Outcome = 'finished' | 'failed' | 'cancelled';

/**
 * Runs each queued copy through the migration agent and records how it went.
 *
 * The job only asks the agent to start (`POST /sync`, keyed by the run id, so
 * asking twice is harmless) and then watches it, writing progress to the
 * database on every look. That write is also a heartbeat: a run whose row
 * has not changed for a while has lost its job (the API restarted), and the
 * hourly sweep queues it again. Ending a run is a conditional update, so two
 * jobs watching the same run record its end once.
 */
@Injectable()
export class MigrationRunner implements OnModuleInit, OnApplicationShutdown {
  /** How often a running copy is looked at. Tests lower these. */
  static pollMs = 5000;
  /** How long to wait before asking a busy agent again. */
  static busyWaitMs = 30_000;
  /** A run with no heartbeat for this long has lost its job. */
  static staleMs = 10 * 60_000;
  /** How long an unreachable agent is waited for before the run fails. */
  static unreachableGiveUpMs = 30 * 60_000;
  /** Passwords of migrations with no copy for this long are deleted. */
  static idleForgetMs = 30 * 24 * 3600_000;

  private sweepTimer: NodeJS.Timeout | undefined;
  private stopping = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly jobs: JobsService,
    private readonly events: EventsService,
    private readonly migrations: MigrationService,
  ) {}

  onModuleInit(): void {
    this.jobs.process<MigrationJobData>(MIGRATION_QUEUE, (job) => this.handle(job), { concurrency: 10 });
    const sweep = (): void => {
      void this.sweep().catch((err) => log('warn', 'The migration sweep failed.', { err }));
    };
    this.sweepTimer = setInterval(sweep, 3600_000);
    this.sweepTimer.unref();
    setTimeout(sweep, 30_000).unref();
  }

  onApplicationShutdown(): void {
    this.stopping = true;
    if (this.sweepTimer) clearInterval(this.sweepTimer);
  }

  private async current(migrationId: string, runId: string) {
    const row = await this.prisma.mailMigration.findUnique({ where: { id: migrationId }, include: { mailbox: { select: { address: true } } } });
    if (!row || row.currentRunId !== runId || (row.status !== 'queued' && row.status !== 'running')) return null;
    return row;
  }

  async handle(job: Job<MigrationJobData>): Promise<void> {
    const { migrationId, runId } = job.data;
    let unreachableSince: number | null = null;

    // 1. Ask the agent to start (or find the copy it is already running).
    for (;;) {
      if (this.stopping) throw new Error('The API is stopping; the copy will be picked up again.');
      const row = await this.current(migrationId, runId);
      if (!row) return;
      if (row.cancelRequested) {
        await this.end(migrationId, runId, 'cancelled', 'Stopped on request before the copy began.');
        return;
      }
      if (!row.passwordEnc) {
        await this.end(migrationId, runId, 'failed', 'The old server\'s password is no longer stored. Enter it again, then start the copy.');
        return;
      }
      let password: string;
      try {
        password = this.migrations.box.open(SECRET_PURPOSE, row.passwordEnc);
      } catch {
        await this.end(migrationId, runId, 'failed', 'The stored password could not be read (the server\'s secret key changed). Enter it again.');
        return;
      }
      try {
        const reply = await this.migrations.agent.call<AgentJob>(
          'POST',
          '/sync',
          {
            id: runId,
            user: row.mailbox.address,
            source: this.migrations.agentSource(row, password),
            exclude: row.exclude,
            map: row.folderMap,
          },
          30_000,
        );
        if (reply.status === 200 || reply.status === 202) break;
        if (reply.status === 400) {
          await this.end(migrationId, runId, 'failed', agentMessage(reply.body, 'The migration agent refused the details.'));
          return;
        }
        if (reply.status === 429) {
          // Another copy (for this mailbox, or the agent's limit) is running: wait our turn.
          await this.prisma.mailMigration.updateMany({ where: { id: migrationId, currentRunId: runId }, data: { status: 'queued', lastNote: agentMessage(reply.body, 'Waiting for another copy to finish.') } });
          await sleep(MigrationRunner.busyWaitMs);
          continue;
        }
        throw new Error(`unexpected status ${reply.status}`);
      } catch (err) {
        unreachableSince ??= Date.now();
        if (Date.now() - unreachableSince > MigrationRunner.unreachableGiveUpMs) {
          await this.end(migrationId, runId, 'failed', 'The mail server\'s migration service did not answer for 30 minutes. Check that Dovecot is running (rexo status), then start the copy again.');
          return;
        }
        log('warn', 'Could not start a mail copy yet; trying again.', { migrationId, err });
        await this.prisma.mailMigration.updateMany({ where: { id: migrationId, currentRunId: runId }, data: { status: 'queued' } });
        await sleep(MigrationRunner.busyWaitMs);
      }
    }

    // 2. Watch it until it ends.
    await this.prisma.mailMigration.updateMany({ where: { id: migrationId, currentRunId: runId }, data: { status: 'running', lastNote: null } });
    let cancelSent = false;
    unreachableSince = null;
    for (;;) {
      if (this.stopping) throw new Error('The API is stopping; the copy will be picked up again.');
      await sleep(MigrationRunner.pollMs);
      const row = await this.current(migrationId, runId);
      if (!row) return;
      let reply;
      try {
        reply = await this.migrations.agent.call<AgentJob>('GET', `/jobs/${runId}`);
        unreachableSince = null;
      } catch {
        unreachableSince ??= Date.now();
        if (Date.now() - unreachableSince > MigrationRunner.unreachableGiveUpMs) {
          await this.end(migrationId, runId, 'failed', 'The mail server\'s migration service stopped answering. Start the copy again: it continues where it stopped.');
          return;
        }
        await this.prisma.mailMigration.updateMany({ where: { id: migrationId, currentRunId: runId }, data: { status: 'running' } });
        continue;
      }
      if (reply.status === 404) {
        // The agent restarted and forgot the copy. Asking again resumes it:
        // the copy only fetches what is not in the mailbox yet.
        return this.handle(job);
      }
      const state = reply.body;
      if (row.cancelRequested && !cancelSent && state.state === 'running') {
        cancelSent = true;
        await this.migrations.agent.call('DELETE', `/jobs/${runId}`).catch(() => undefined);
      }
      if (state.state === 'running') {
        await this.prisma.mailMigration.updateMany({
          where: { id: migrationId, currentRunId: runId },
          data: { status: 'running', copiedMessages: state.copiedMessages ?? 0, sourceMessages: state.sourceMessages ?? null },
        });
        continue;
      }
      const outcome: Outcome = state.state === 'finished' ? 'finished' : state.state === 'cancelled' ? 'cancelled' : 'failed';
      await this.end(migrationId, runId, outcome, state.detail ?? '', state.copiedMessages ?? 0, state.sourceMessages ?? null, state.partial === true);
      return;
    }
  }

  /** Records how a run ended. Only the first caller for a run changes anything. */
  async end(
    migrationId: string,
    runId: string,
    outcome: Outcome,
    detail: string,
    copied?: number,
    sourceMessages?: number | null,
    partial = false,
  ): Promise<void> {
    const row = await this.prisma.mailMigration.findUnique({ where: { id: migrationId }, include: { mailbox: { select: { address: true } } } });
    if (!row || row.currentRunId !== runId) return;
    const finishing = outcome === 'finished' && row.finishAfterRun;
    const status = outcome === 'finished' ? (finishing ? 'finished' : 'synced') : outcome;
    const copiedNow = copied ?? row.copiedMessages;
    const changed = await this.prisma.mailMigration.updateMany({
      where: { id: migrationId, currentRunId: runId, status: { in: ['queued', 'running'] } },
      data: {
        status,
        cancelRequested: false,
        lastFinishedAt: new Date(),
        copiedMessages: copiedNow,
        totalCopied: { increment: copiedNow },
        ...(sourceMessages !== undefined && sourceMessages !== null ? { sourceMessages } : {}),
        lastError: outcome === 'failed' ? detail || 'The copy stopped with an error.' : null,
        lastNote: outcome === 'failed' ? null : detail || null,
        ...(finishing ? { passwordEnc: null, credentialsDeletedAt: new Date(), finishAfterRun: false } : {}),
      },
    });
    if (changed.count !== 1) return;
    const scope = { organizationId: row.organizationId, domainId: row.domainId };
    const data = { migrationId, mailbox: row.mailbox.address, run: row.runs, copiedMessages: copiedNow };
    if (outcome === 'finished') {
      await this.events.emitQuietly('migration.completed', { ...data, partial, final: finishing }, scope);
      if (finishing) await this.events.emitQuietly('migration.finished', { migrationId, mailbox: row.mailbox.address, credentialsDeleted: true, reason: 'final_copy' }, scope);
    } else if (outcome === 'failed') {
      await this.events.emitQuietly('migration.failed', { ...data, error: detail }, scope);
    } else {
      await this.events.emitQuietly('migration.cancelled', data, scope);
    }
  }

  /**
   * Hourly: deletes the passwords of migrations nobody has run for 30 days,
   * and queues again any run whose job was lost.
   */
  async sweep(now = new Date()): Promise<{ forgotten: number; resumed: number }> {
    const idleBefore = new Date(now.getTime() - MigrationRunner.idleForgetMs);
    const idle = await this.prisma.mailMigration.findMany({
      where: {
        passwordEnc: { not: null },
        status: { notIn: ['queued', 'running'] },
        OR: [{ lastFinishedAt: { lt: idleBefore } }, { lastFinishedAt: null, createdAt: { lt: idleBefore } }],
      },
      include: { mailbox: { select: { address: true } } },
    });
    for (const row of idle) {
      await this.migrations.forgetCredentials(
        row,
        'idle',
        'No copy ran for 30 days, so the old server\'s password was deleted. Start a new migration to copy more mail.',
      );
    }
    const staleBefore = new Date(now.getTime() - MigrationRunner.staleMs);
    const stale = await this.prisma.mailMigration.findMany({
      where: { status: { in: ['queued', 'running'] }, updatedAt: { lt: staleBefore }, currentRunId: { not: null } },
      select: { id: true, currentRunId: true },
    });
    for (const row of stale) {
      await this.jobs
        .queue<MigrationJobData>(MIGRATION_QUEUE)
        .add('run', { migrationId: row.id, runId: row.currentRunId as string }, { jobId: `${row.currentRunId}-resume-${now.getTime()}`, attempts: 3 });
      await this.prisma.mailMigration.update({ where: { id: row.id }, data: { lastNote: 'The copy was picked up again after the server restarted.' } });
    }
    return { forgotten: idle.length, resumed: stale.length };
  }
}
