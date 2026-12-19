import { Inject, Injectable } from '@nestjs/common';
import { type BackupConfig, type BackupRun, Prisma } from '@prisma/client';
import { type AuditContext, AuditService } from '../audit/audit.service';
import type { Actor } from '../auth/actor';
import { randomToken, SecretBox } from '../common/crypto';
import { ApiError, conflict, type FieldErrors, notFound, upstreamUnavailable, validationFailed } from '../common/errors';
import { pageOf, paging } from '../common/pagination.dto';
import { type AppConfig, CONFIG } from '../config/config';
import { EncryptionService } from '../encryption/encryption.service';
import { EventsService } from '../events/events.service';
import { PrismaService } from '../infra/prisma.service';
import { JobsService } from '../jobs/jobs.service';
import { agentMessage, AgentHttp } from '../migration/agent-http';
import type {
  BackupConfigDto,
  BackupOverviewDto,
  BackupRunDto,
  BackupRunListDto,
  BackupRunsQueryDto,
  SavedBackupConfigDto,
  SnapshotListDto,
  UpsertBackupConfigDto,
} from './backups.dto';

export const BACKUP_QUEUE = 'rexo:backups:run';
export const PURPOSE = {
  repository: 'backup-repository',
  s3Secret: 'backup-s3-secret',
  sftpKey: 'backup-sftp-key',
} as const;

export type RunKind = 'backup' | 'check' | 'connect' | 'restore_mailbox';

export interface BackupJobData {
  runId: string;
}

// The same rules as the backup agent (deployment/backup/backup-agent.py).
const ENDPOINT_RE = /^(?=.{1,253}(:|$))([A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z]{2,63}(:[0-9]{1,5})?$/;
const HOST_RE = /^(?=.{1,253}$)([A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z]{2,63}$/;
const BUCKET_RE = /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/;
const PREFIX_RE = /^[A-Za-z0-9._-]+(\/[A-Za-z0-9._-]+)*$/;
const REGION_RE = /^[a-z0-9-]{1,40}$/;
const SFTP_USER_RE = /^[A-Za-z_][A-Za-z0-9_.-]{0,31}$/;
const SFTP_PATH_RE = /^\/?[A-Za-z0-9._~-]+(\/[A-Za-z0-9._~-]+)*$/;
// eslint-disable-next-line no-control-regex -- refusing control characters is the point
const CONTROL_RE = /[\x00-\x1f\x7f]/;

/** A daily backup older than this, while scheduled, is worth a warning. */
const STALE_BACKUP_MS = 50 * 3600_000;

@Injectable()
export class BackupsService {
  readonly agent: AgentHttp;
  readonly box: SecretBox;

  constructor(
    @Inject(CONFIG) config: AppConfig,
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly events: EventsService,
    private readonly jobs: JobsService,
    private readonly encryption: EncryptionService,
  ) {
    this.box = new SecretBox(config.secretKey);
    this.agent = new AgentHttp({
      baseUrl: config.backupAgentUrl,
      token: config.backupAgentToken,
      name: 'backup agent',
      unavailable: () =>
        upstreamUnavailable(
          'backups_unavailable',
          'The backup service is not answering. Check that it is running (rexo status shows a "backup" service), then try again.',
        ),
    });
  }

  // --- shapes ----------------------------------------------------------------

  repositoryAddress(c: Pick<BackupConfig, 'storage' | 'endpoint' | 'bucket' | 'prefix' | 'sftpUser' | 'sftpHost' | 'sftpPath'>): string {
    if (c.storage === 'sftp') return `sftp:${c.sftpUser}@${c.sftpHost}:${c.sftpPath}`;
    return `s3:https://${c.endpoint}/${c.bucket}${c.prefix ? `/${c.prefix}` : ''}`;
  }

  configDto(c: BackupConfig): BackupConfigDto {
    return {
      storage: c.storage,
      provider: c.provider,
      endpoint: c.endpoint,
      bucket: c.bucket,
      prefix: c.prefix,
      region: c.region,
      accessKeyId: c.accessKeyId,
      secretAccessKeySet: c.secretAccessKeyEnc !== null,
      secretAccessKeyLast4: c.secretAccessKeyLast4,
      sftpHost: c.sftpHost,
      sftpPort: c.sftpPort,
      sftpUser: c.sftpUser,
      sftpPath: c.sftpPath,
      sshPublicKey: c.sftpPublicKey,
      sftpHostKnown: Boolean(c.sftpKnownHosts?.trim()),
      repositoryAddress: this.repositoryAddress(c),
      scheduleEnabled: c.scheduleEnabled,
      scheduleHour: c.scheduleHour,
      scheduleMinute: c.scheduleMinute,
      keepDaily: c.keepDaily,
      keepWeekly: c.keepWeekly,
      keepMonthly: c.keepMonthly,
      connectedAt: c.connectedAt,
      createdAt: c.createdAt,
      updatedAt: c.updatedAt,
    };
  }

  runDto(r: BackupRun): BackupRunDto {
    return {
      id: r.id,
      kind: r.kind,
      trigger: r.trigger,
      status: r.status,
      requestedBy: r.requestedBy,
      snapshotId: r.snapshotId,
      filesNew: r.filesNew,
      bytesAdded: r.bytesAdded === null ? null : Number(r.bytesAdded),
      totalBytes: r.totalBytes === null ? null : Number(r.totalBytes),
      mailboxId: r.mailboxId,
      mailboxAddress: r.mailboxAddress,
      restoreFolder: r.restoreFolder,
      error: r.error,
      note: r.note,
      startedAt: r.startedAt,
      finishedAt: r.finishedAt,
      createdAt: r.createdAt,
    };
  }

  async config(): Promise<BackupConfig | null> {
    return this.prisma.backupConfig.findUnique({ where: { singleton: true } });
  }

  /** What restic needs, with the secrets opened. Only ever sent to the backup agent. */
  repositorySpec(c: BackupConfig): Record<string, unknown> {
    const password = this.box.open(PURPOSE.repository, c.repositoryPasswordEnc);
    if (c.storage === 'sftp') {
      return {
        type: 'sftp',
        host: c.sftpHost,
        port: c.sftpPort ?? 22,
        user: c.sftpUser,
        path: c.sftpPath,
        privateKey: c.sftpKeyEnc ? this.box.open(PURPOSE.sftpKey, c.sftpKeyEnc) : '',
        knownHosts: c.sftpKnownHosts ?? '',
        password,
      };
    }
    return {
      type: 's3',
      endpoint: c.endpoint,
      bucket: c.bucket,
      prefix: c.prefix,
      region: c.region || 'us-east-1',
      accessKeyId: c.accessKeyId,
      secretAccessKey: c.secretAccessKeyEnc ? this.box.open(PURPOSE.s3Secret, c.secretAccessKeyEnc) : '',
      password,
    };
  }

  /** The next scheduled backup after `now`, or null when the schedule is off. */
  nextRunAt(c: BackupConfig | null, now = new Date()): Date | null {
    if (!c || !c.scheduleEnabled) return null;
    const at = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), c.scheduleHour, c.scheduleMinute));
    if (at.getTime() <= now.getTime()) at.setUTCDate(at.getUTCDate() + 1);
    return at;
  }

  // --- reading ---------------------------------------------------------------

  async overview(): Promise<BackupOverviewDto> {
    const c = await this.config();
    const [lastBackup, lastSuccess, running] = await Promise.all([
      this.prisma.backupRun.findFirst({ where: { kind: 'backup', status: { in: ['succeeded', 'failed'] } }, orderBy: { createdAt: 'desc' } }),
      this.prisma.backupRun.findFirst({ where: { kind: 'backup', status: 'succeeded' }, orderBy: { finishedAt: 'desc' } }),
      this.prisma.backupRun.findFirst({ where: { status: { in: ['queued', 'running'] } }, orderBy: { createdAt: 'asc' } }),
    ]);
    let warning: string | null = null;
    if (c) {
      if (lastBackup?.status === 'failed') {
        warning = `The last backup failed: ${lastBackup.error ?? 'see the history below.'}`;
      } else if (c.scheduleEnabled && Date.now() - (lastSuccess?.finishedAt ?? c.createdAt).getTime() > STALE_BACKUP_MS) {
        warning = 'There has been no successful backup for more than two days. Check the history below.';
      } else if (!c.scheduleEnabled) {
        warning = 'Daily backups are turned off. Backups are only made when you start one.';
      }
    }
    return {
      available: this.agent.configured,
      config: c ? this.configDto(c) : null,
      lastSuccessAt: lastSuccess?.finishedAt ?? null,
      lastBackup: lastBackup ? this.runDto(lastBackup) : null,
      running: running ? this.runDto(running) : null,
      nextRunAt: this.nextRunAt(c),
      warning,
    };
  }

  async runs(query: BackupRunsQueryDto): Promise<BackupRunListDto> {
    const p = paging(query);
    const where: Prisma.BackupRunWhereInput = query.kind ? { kind: query.kind } : {};
    const [rows, total] = await Promise.all([
      this.prisma.backupRun.findMany({ where, orderBy: { createdAt: 'desc' }, skip: p.skip, take: p.take }),
      this.prisma.backupRun.count({ where }),
    ]);
    return pageOf(rows.map((r) => this.runDto(r)), total, p);
  }

  async snapshots(): Promise<SnapshotListDto> {
    const c = await this.requireConfig();
    const reply = await this.agent.call<{ snapshots?: Array<{ id: string; shortId?: string; time?: string; totalBytes?: number }> }>(
      'POST',
      '/snapshots',
      { repository: this.repositorySpec(c) },
      200_000,
    );
    if (reply.status === 502) {
      throw upstreamUnavailable('repository_unavailable', agentMessage(reply.body, 'The backup storage could not be read.'));
    }
    if (reply.status !== 200) throw this.agent.unavailable();
    return {
      items: (reply.body.snapshots ?? []).map((s) => ({
        id: s.id,
        shortId: s.shortId ?? s.id.slice(0, 8),
        time: s.time ?? null,
        totalBytes: typeof s.totalBytes === 'number' ? s.totalBytes : null,
      })),
    };
  }

  private async requireConfig(): Promise<BackupConfig> {
    const c = await this.config();
    if (!c) throw notFound('Remote backup settings');
    return c;
  }

  // --- settings --------------------------------------------------------------

  private problems(dto: UpsertBackupConfigDto, existing: BackupConfig | null): FieldErrors {
    const f: FieldErrors = {};
    if (dto.storage === 's3') {
      if (dto.provider === 'sftp') f.provider = 'Choose the S3-compatible service you use.';
      if (!dto.endpoint || !ENDPOINT_RE.test(dto.endpoint)) f.endpoint = 'Enter the storage address without https://, for example s3.eu-central-1.amazonaws.com.';
      if (!dto.bucket || !BUCKET_RE.test(dto.bucket)) f.bucket = 'Bucket names are 3 to 63 lowercase letters, digits, dots and dashes.';
      if (dto.prefix && (!PREFIX_RE.test(dto.prefix) || dto.prefix.includes('..'))) f.prefix = 'The folder may use letters, digits, . _ - and /, without a / at either end.';
      if (dto.region && !REGION_RE.test(dto.region)) f.region = 'The region uses lowercase letters, digits and dashes, for example eu-central-1.';
      if (!dto.accessKeyId || CONTROL_RE.test(dto.accessKeyId)) f.accessKeyId = 'Enter the access key ID.';
      if (dto.secretAccessKey !== undefined && CONTROL_RE.test(dto.secretAccessKey)) f.secretAccessKey = 'The secret contains characters that are not allowed.';
      if (dto.secretAccessKey === undefined && !existing?.secretAccessKeyEnc) f.secretAccessKey = 'Enter the secret access key.';
    } else {
      if (dto.provider !== 'sftp') f.provider = 'Choose SFTP.';
      if (!dto.sftpHost || !HOST_RE.test(dto.sftpHost)) f.sftpHost = 'Enter the backup server\'s name, for example backup.example.com.';
      if (!dto.sftpUser || !SFTP_USER_RE.test(dto.sftpUser)) f.sftpUser = 'Enter the user name on the backup server.';
      if (!dto.sftpPath || !SFTP_PATH_RE.test(dto.sftpPath) || dto.sftpPath.includes('..')) f.sftpPath = 'Enter the folder for the backups, for example /srv/rexo-backups.';
    }
    if (dto.repositoryPassword !== undefined && CONTROL_RE.test(dto.repositoryPassword)) {
      f.repositoryPassword = 'The password contains characters that are not allowed.';
    }
    return f;
  }

  async save(actor: Actor, dto: UpsertBackupConfigDto, ctx: AuditContext): Promise<SavedBackupConfigDto> {
    const existing = await this.config();
    const problems = this.problems(dto, existing);
    if (Object.keys(problems).length) throw validationFailed(problems);
    if (existing && dto.repositoryPassword !== undefined) {
      throw new ApiError(400, 'validation_failed', 'The repository password can only be given when remote backups are first set up.', {
        repositoryPassword: 'The repository password can only be given when remote backups are first set up.',
      });
    }

    let sshKey: { privateKey: string; publicKey: string } | null = null;
    if (dto.storage === 'sftp' && (dto.regenerateSshKey || !existing?.sftpKeyEnc)) {
      const reply = await this.agent.call<{ privateKey?: string; publicKey?: string }>('POST', '/ssh-key', {});
      if (reply.status !== 200 || !reply.body.privateKey || !reply.body.publicKey) throw this.agent.unavailable();
      sshKey = { privateKey: reply.body.privateKey, publicKey: reply.body.publicKey };
    }
    let newPassword: string | null = null;
    if (!existing && dto.repositoryPassword === undefined) newPassword = randomToken(32);

    const location = existing ? this.repositoryAddress(existing) : null;
    const s3 = dto.storage === 's3';
    const data = {
      storage: dto.storage,
      provider: dto.provider,
      endpoint: s3 ? (dto.endpoint as string).toLowerCase() : null,
      bucket: s3 ? (dto.bucket as string) : null,
      prefix: s3 ? (dto.prefix ?? '') : '',
      region: s3 ? (dto.region || null) : null,
      accessKeyId: s3 ? (dto.accessKeyId as string) : null,
      ...(s3 && dto.secretAccessKey !== undefined
        ? { secretAccessKeyEnc: this.box.seal(PURPOSE.s3Secret, dto.secretAccessKey), secretAccessKeyLast4: dto.secretAccessKey.slice(-4) }
        : {}),
      ...(!s3 ? { secretAccessKeyEnc: null, secretAccessKeyLast4: null } : {}),
      sftpHost: s3 ? null : (dto.sftpHost as string).toLowerCase(),
      sftpPort: s3 ? null : (dto.sftpPort ?? 22),
      sftpUser: s3 ? null : (dto.sftpUser as string),
      sftpPath: s3 ? null : (dto.sftpPath as string),
      ...(sshKey ? { sftpKeyEnc: this.box.seal(PURPOSE.sftpKey, sshKey.privateKey), sftpPublicKey: sshKey.publicKey } : {}),
      ...(s3 ? { sftpKeyEnc: null, sftpPublicKey: null, sftpKnownHosts: null } : {}),
      ...(dto.scheduleEnabled !== undefined ? { scheduleEnabled: dto.scheduleEnabled } : {}),
      ...(dto.scheduleHour !== undefined ? { scheduleHour: dto.scheduleHour } : {}),
      ...(dto.scheduleMinute !== undefined ? { scheduleMinute: dto.scheduleMinute } : {}),
      ...(dto.keepDaily !== undefined ? { keepDaily: dto.keepDaily } : {}),
      ...(dto.keepWeekly !== undefined ? { keepWeekly: dto.keepWeekly } : {}),
      ...(dto.keepMonthly !== undefined ? { keepMonthly: dto.keepMonthly } : {}),
    };
    const saved = await this.prisma.$transaction(async (tx) => {
      const row = existing
        ? await tx.backupConfig.update({ where: { singleton: true }, data })
        : await tx.backupConfig.create({
            data: { ...data, repositoryPasswordEnc: this.box.seal(PURPOSE.repository, newPassword ?? (dto.repositoryPassword as string)) },
          });
      // A new location, or a new key or fingerprint, has not been reached yet.
      const moved = location !== null && location !== this.repositoryAddress(row);
      const fixed =
        moved || sshKey || dto.forgetHostKey
          ? await tx.backupConfig.update({ where: { singleton: true }, data: { connectedAt: null, ...(moved || dto.forgetHostKey ? { sftpKnownHosts: null } : {}) } })
          : row;
      await this.audit.record(
        {
          action: existing ? 'backup.settings_update' : 'backup.settings_create',
          actor,
          targetType: 'backup_config',
          target: this.repositoryAddress(fixed),
          details: {
            storage: fixed.storage,
            provider: fixed.provider,
            changedSecret: dto.secretAccessKey !== undefined,
            newSshKey: Boolean(sshKey),
            importedPassword: dto.repositoryPassword !== undefined,
          },
        },
        ctx,
        tx,
      );
      await this.events.emit('backup.configured', { storage: fixed.storage, provider: fixed.provider, location: this.repositoryAddress(fixed) }, {}, tx);
      return fixed;
    });
    // Reach the storage straight away, creating the repository if it is new.
    await this.queue('connect', 'manual', actor.email);
    return { config: this.configDto(saved), repositoryPassword: newPassword };
  }

  async remove(actor: Actor, ctx: AuditContext): Promise<void> {
    const c = await this.requireConfig();
    await this.prisma.$transaction(async (tx) => {
      await tx.backupConfig.delete({ where: { singleton: true } });
      await this.audit.record({ action: 'backup.settings_delete', actor, targetType: 'backup_config', target: this.repositoryAddress(c) }, ctx, tx);
      await this.events.emit('backup.unconfigured', { location: this.repositoryAddress(c) }, {}, tx);
    });
  }

  // --- runs ------------------------------------------------------------------

  /** Creates a run and queues it. With `slot`, a second call for the same slot does nothing (returns null). */
  async queue(
    kind: RunKind,
    trigger: 'manual' | 'schedule',
    requestedBy: string,
    extra: Partial<Pick<BackupRun, 'mailboxId' | 'mailboxAddress' | 'snapshotId' | 'slot'>> = {},
  ): Promise<BackupRun | null> {
    let run: BackupRun;
    try {
      run = await this.prisma.backupRun.create({ data: { kind, trigger, requestedBy, ...extra } });
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') return null;
      throw err;
    }
    await this.jobs.queue<BackupJobData>(BACKUP_QUEUE).add(kind, { runId: run.id }, { jobId: run.id, attempts: 3 });
    return run;
  }

  async start(actor: Actor, kind: 'backup' | 'check' | 'connect', ctx: AuditContext): Promise<BackupRunDto> {
    await this.requireConfig();
    if (!this.agent.configured) throw this.agent.unavailable();
    const busy = await this.prisma.backupRun.findFirst({ where: { kind, status: { in: ['queued', 'running'] } } });
    if (busy) throw conflict('backup_running', 'This is already queued or running. Wait for it to finish.');
    const run = (await this.queue(kind, 'manual', actor.email)) as BackupRun;
    await this.audit.record({ action: `backup.${kind === 'backup' ? 'start' : kind}`, actor, targetType: 'backup_run', targetId: run.id, target: kind }, ctx);
    return this.runDto(run);
  }

  async restoreMailbox(actor: Actor, snapshotId: string, mailboxId: string, ctx: AuditContext): Promise<BackupRunDto> {
    await this.requireConfig();
    if (!/^[0-9a-f]{8,64}$/.test(snapshotId)) {
      throw validationFailed({ snapshotId: 'Choose a backup from the list.' });
    }
    const mailbox = await this.prisma.mailbox.findUnique({ where: { id: mailboxId }, select: { id: true, address: true, domain: { select: { organizationId: true } } } });
    if (!mailbox) throw notFound('This mailbox');
    await this.encryption.assertNoKeys(mailbox.id, 'restore');
    const run = (await this.queue('restore_mailbox', 'manual', actor.email, { mailboxId: mailbox.id, mailboxAddress: mailbox.address, snapshotId })) as BackupRun;
    await this.audit.record(
      {
        action: 'backup.restore_mailbox',
        actor,
        targetType: 'mailbox',
        targetId: mailbox.id,
        target: mailbox.address,
        organizationId: mailbox.domain.organizationId,
        details: { snapshotId },
      },
      ctx,
    );
    return this.runDto(run);
  }
}
