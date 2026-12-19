import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import type { MailMigration, Prisma } from '@prisma/client';
import { type AuditContext, AuditService } from '../audit/audit.service';
import type { Actor } from '../auth/actor';
import { SecretBox } from '../common/crypto';
import { ApiError, conflict, forbidden, notFound, upstreamUnavailable, type FieldErrors } from '../common/errors';
import { pageOf, paging } from '../common/pagination.dto';
import { type AppConfig, CONFIG } from '../config/config';
import { EncryptionService } from '../encryption/encryption.service';
import { EventsService } from '../events/events.service';
import { PrismaService } from '../infra/prisma.service';
import type { MailboxActor } from '../internal/mailbox-actor';
import { JobsService } from '../jobs/jobs.service';
import { agentFields, agentMessage, AgentHttp } from './agent-http';
import { parseCsv } from './csv';
import type {
  BulkMigrationDto,
  BulkResultDto,
  BulkRowResultDto,
  CreateMigrationDto,
  MigrationDto,
  MigrationListDto,
  MigrationListQueryDto,
  MigrationSettingsDto,
  MigrationSourceDto,
  MigrationStatus,
  MigrationTestResultDto,
  UpdateMigrationDto,
} from './migration.dto';
import { type FolderMapping, presetFor } from './presets';
import { assertValid, folderRuleProblems, sourceProblems } from './rules';

export const MIGRATION_QUEUE = 'rexo:migration:run';
export const SECRET_PURPOSE = 'migration-source';
/** At most this many lines in one bulk upload. */
export const BULK_MAX_ROWS = 500;

export interface MigrationJobData {
  migrationId: string;
  runId: string;
}

/** Who is asking: an administrator (scoped by role) or a mailbox user from webmail (their own mailbox only). */
export type MigrationScope = { kind: 'admin'; actor: Actor } | { kind: 'mailbox'; mailbox: MailboxActor };

const ACTIVE: MigrationStatus[] = ['queued', 'running'];

type Row = MailMigration & { mailbox: { address: string } };

@Injectable()
export class MigrationService {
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
      baseUrl: config.migrationAgentUrl,
      token: config.migrationAgentToken,
      name: 'migration agent',
      unavailable: () =>
        upstreamUnavailable(
          'migration_unavailable',
          'Moving mail in is not available right now: the mail server\'s migration service is not answering. Check that the Dovecot service is running (rexo status), then try again.',
        ),
    });
  }

  // --- scope -----------------------------------------------------------------

  private where(scope: MigrationScope): Prisma.MailMigrationWhereInput {
    if (scope.kind === 'mailbox') return { mailboxId: scope.mailbox.mailboxId };
    return scope.actor.isOwner ? {} : { mailbox: scope.actor.mailboxWhere() };
  }

  private async load(scope: MigrationScope, id: string): Promise<Row> {
    const row = await this.prisma.mailMigration.findFirst({
      where: { AND: [{ id }, this.where(scope)] },
      include: { mailbox: { select: { address: true } } },
    });
    if (!row) throw notFound('This migration');
    return row;
  }

  private actorLabel(scope: MigrationScope): { actor?: Actor; actorLabel?: string } {
    return scope.kind === 'admin' ? { actor: scope.actor } : { actorLabel: `mailbox:${scope.mailbox.address}` };
  }

  toDto(row: Row): MigrationDto {
    return {
      id: row.id,
      organizationId: row.organizationId,
      domainId: row.domainId,
      mailboxId: row.mailboxId,
      mailboxAddress: row.mailbox.address,
      provider: row.provider,
      host: row.host,
      port: row.port,
      tls: row.tls,
      username: row.username,
      passwordSet: row.passwordEnc !== null,
      listPrefix: row.listPrefix,
      exclude: row.exclude,
      folderMap: (Array.isArray(row.folderMap) ? row.folderMap : []) as unknown as FolderMapping[],
      status: row.status as MigrationStatus,
      cancelRequested: row.cancelRequested,
      finishAfterRun: row.finishAfterRun,
      runs: row.runs,
      sourceMessages: row.sourceMessages,
      copiedMessages: row.copiedMessages,
      totalCopied: row.totalCopied,
      lastStartedAt: row.lastStartedAt,
      lastFinishedAt: row.lastFinishedAt,
      lastError: row.lastError,
      lastNote: row.lastNote,
      selfService: row.selfService,
      createdBy: row.createdBy,
      credentialsDeletedAt: row.credentialsDeletedAt,
      createdAt: row.createdAt,
    };
  }

  // --- reading ---------------------------------------------------------------

  async list(scope: MigrationScope, query: MigrationListQueryDto): Promise<MigrationListDto> {
    const p = paging(query);
    const filters: Prisma.MailMigrationWhereInput[] = [this.where(scope)];
    if (query.mailboxId) filters.push({ mailboxId: query.mailboxId });
    if (query.organizationId) filters.push({ organizationId: query.organizationId });
    if (query.status) filters.push({ status: query.status });
    if (p.q) {
      filters.push({
        OR: [
          { mailbox: { address: { contains: p.q.toLowerCase() } } },
          { username: { contains: p.q, mode: 'insensitive' } },
          { host: { contains: p.q.toLowerCase() } },
        ],
      });
    }
    const where = { AND: filters };
    const [rows, total] = await Promise.all([
      this.prisma.mailMigration.findMany({
        where,
        include: { mailbox: { select: { address: true } } },
        orderBy: { createdAt: 'desc' },
        skip: p.skip,
        take: p.take,
      }),
      this.prisma.mailMigration.count({ where }),
    ]);
    return pageOf(rows.map((r) => this.toDto(r)), total, p);
  }

  async get(scope: MigrationScope, id: string): Promise<MigrationDto> {
    return this.toDto(await this.load(scope, id));
  }

  // --- creating --------------------------------------------------------------

  private async mailboxFor(scope: MigrationScope, mailboxId: string) {
    const mailbox = await this.prisma.mailbox.findFirst({
      where: scope.kind === 'admin' ? { AND: [{ id: mailboxId }, scope.actor.mailboxWhere()] } : { id: scope.mailbox.mailboxId },
      select: { id: true, address: true, domainId: true, domain: { select: { organizationId: true } } },
    });
    if (!mailbox) throw notFound('This mailbox');
    return mailbox;
  }

  /** Normalised folder rules: the preset's when none are given. */
  private rules(provider: string, exclude?: string[], folderMap?: FolderMapping[]): { exclude: string[]; folderMap: FolderMapping[] } {
    const preset = presetFor(provider);
    const rules = {
      exclude: exclude ?? preset.exclude,
      folderMap: (folderMap ?? preset.folderMap).map((m) => ({ from: m.from, to: m.to })),
    };
    assertValid(folderRuleProblems(rules.exclude, rules.folderMap));
    return rules;
  }

  private cleanSource(source: MigrationSourceDto): MigrationSourceDto {
    const clean = { ...source, host: source.host.trim().toLowerCase(), username: source.username.trim(), listPrefix: source.listPrefix?.trim() ?? '' };
    assertValid(sourceProblems(clean));
    return clean;
  }

  async create(scope: MigrationScope, dto: CreateMigrationDto, ctx: AuditContext): Promise<MigrationDto> {
    const mailbox = await this.mailboxFor(scope, dto.mailboxId);
    await this.encryption.assertNoKeys(mailbox.id, 'migration');
    const source = this.cleanSource(dto.source);
    const rules = this.rules(source.provider, dto.exclude, dto.folderMap);
    await this.refuseDuplicate(mailbox.id);
    const row = await this.prisma.$transaction(async (tx) => {
      const created = await tx.mailMigration.create({
        data: {
          organizationId: mailbox.domain.organizationId,
          domainId: mailbox.domainId,
          mailboxId: mailbox.id,
          createdByAdminId: scope.kind === 'admin' ? scope.actor.adminId : null,
          createdBy: scope.kind === 'admin' ? scope.actor.email : mailbox.address,
          selfService: scope.kind === 'mailbox',
          provider: source.provider,
          host: source.host,
          port: source.port,
          tls: source.tls,
          username: source.username,
          passwordEnc: this.box.seal(SECRET_PURPOSE, source.password),
          listPrefix: source.listPrefix ?? '',
          exclude: rules.exclude,
          folderMap: rules.folderMap as unknown as Prisma.InputJsonValue,
        },
        include: { mailbox: { select: { address: true } } },
      });
      await this.audit.record(
        {
          action: 'migration.create',
          ...this.actorLabel(scope),
          targetType: 'migration',
          targetId: created.id,
          target: mailbox.address,
          organizationId: created.organizationId,
          details: { from: `${source.username} at ${source.host}`, selfService: scope.kind === 'mailbox' },
        },
        ctx,
        tx,
      );
      await this.events.emit(
        'migration.created',
        { migrationId: created.id, mailbox: mailbox.address, host: source.host, selfService: scope.kind === 'mailbox' },
        { organizationId: created.organizationId, domainId: created.domainId },
        tx,
      );
      return created;
    });
    if (dto.startNow === false) return this.toDto(row);
    return this.toDto(await this.startRun(row, false));
  }

  /** One unfinished migration per mailbox at a time: two copies into one mailbox would fight. */
  private async refuseDuplicate(mailboxId: string): Promise<void> {
    const open = await this.prisma.mailMigration.findFirst({
      where: { mailboxId, status: { not: 'finished' } },
      select: { id: true },
    });
    if (open) {
      throw conflict(
        'migration_exists',
        'This mailbox already has a migration that is not finished. Run that one again, or finish or delete it first.',
      );
    }
  }

  async test(scope: MigrationScope, mailboxId: string, source: MigrationSourceDto): Promise<MigrationTestResultDto> {
    const mailbox = await this.mailboxFor(scope, mailboxId);
    const clean = this.cleanSource(source);
    const reply = await this.agent.call<{ ok?: boolean; message?: string; folders?: Array<{ name: string; messages: number }> }>(
      'POST',
      '/test',
      { user: mailbox.address, source: this.agentSource(clean, clean.password) },
      120_000,
    );
    if (reply.status === 400) throw this.agentRefusal(reply.body);
    if (reply.status !== 200) throw this.agent.unavailable();
    return {
      ok: reply.body.ok === true,
      message: reply.body.ok ? null : (reply.body.message ?? 'The old server could not be reached.'),
      folders: (reply.body.folders ?? []).filter((f) => typeof f?.name === 'string').map((f) => ({ name: f.name, messages: Number(f.messages) || 0 })),
    };
  }

  agentSource(row: { host: string; port: number; tls: string; username: string; listPrefix?: string | null }, password: string) {
    return {
      host: row.host,
      port: row.port,
      tls: row.tls,
      username: row.username,
      password,
      ...(row.listPrefix ? { listPrefix: row.listPrefix } : {}),
    };
  }

  /** The agent's own checks (it also refuses private addresses) as a validation error on the API's field names. */
  agentRefusal(body: unknown): ApiError {
    const fields: FieldErrors | undefined = agentFields(body, (f) => f.replace(/^map\./, 'folderMap.'));
    return new ApiError(400, 'validation_failed', agentMessage(body, 'Some of the details are not valid.'), fields);
  }

  // --- running ---------------------------------------------------------------

  /** Queues a copy. The job runs it through the agent (see MigrationRunner). */
  async startRun(row: Row, final: boolean): Promise<Row> {
    const runId = randomUUID();
    const updated = await this.prisma.mailMigration.update({
      where: { id: row.id },
      data: {
        status: 'queued',
        currentRunId: runId,
        runs: { increment: 1 },
        cancelRequested: false,
        finishAfterRun: final,
        lastError: null,
        lastNote: null,
        copiedMessages: 0,
        lastStartedAt: new Date(),
        lastFinishedAt: null,
      },
      include: { mailbox: { select: { address: true } } },
    });
    await this.jobs.queue<MigrationJobData>(MIGRATION_QUEUE).add('run', { migrationId: row.id, runId }, { jobId: runId, attempts: 3 });
    await this.events.emit(
      'migration.started',
      { migrationId: row.id, mailbox: row.mailbox.address, run: updated.runs, final },
      { organizationId: row.organizationId, domainId: row.domainId },
    );
    return updated;
  }

  async run(scope: MigrationScope, id: string, final: boolean, ctx: AuditContext): Promise<MigrationDto> {
    const row = await this.load(scope, id);
    if (ACTIVE.includes(row.status as MigrationStatus)) {
      throw conflict('migration_running', 'A copy is already running for this mailbox. Wait for it to finish, or stop it first.');
    }
    if (row.status === 'finished' || !row.passwordEnc) {
      throw conflict(
        'migration_finished',
        'This migration is finished and the old server\'s password has been deleted. Start a new migration to copy more mail.',
      );
    }
    await this.encryption.assertNoKeys(row.mailboxId, 'migration');
    await this.audit.record(
      { action: 'migration.run', ...this.actorLabel(scope), targetType: 'migration', targetId: row.id, target: row.mailbox.address, organizationId: row.organizationId, details: { final } },
      ctx,
    );
    return this.toDto(await this.startRun(row, final));
  }

  async update(scope: MigrationScope, id: string, dto: UpdateMigrationDto, ctx: AuditContext): Promise<MigrationDto> {
    const row = await this.load(scope, id);
    if (row.status === 'finished') {
      throw conflict('migration_finished', 'This migration is finished. Start a new one instead.');
    }
    if (ACTIVE.includes(row.status as MigrationStatus)) {
      throw conflict('migration_running', 'Stop the copy that is running before changing the migration.');
    }
    const rules = this.rules(row.provider, dto.exclude ?? row.exclude, dto.folderMap ?? (row.folderMap as unknown as FolderMapping[]));
    const username = dto.username?.trim();
    if (username !== undefined || dto.password !== undefined) {
      assertValid(sourceProblems({ host: row.host, port: row.port, tls: row.tls, username: username ?? row.username, password: dto.password }));
    }
    const updated = await this.prisma.mailMigration.update({
      where: { id: row.id },
      data: {
        ...(username !== undefined ? { username } : {}),
        ...(dto.password !== undefined ? { passwordEnc: this.box.seal(SECRET_PURPOSE, dto.password) } : {}),
        exclude: rules.exclude,
        folderMap: rules.folderMap as unknown as Prisma.InputJsonValue,
      },
      include: { mailbox: { select: { address: true } } },
    });
    await this.audit.record(
      {
        action: 'migration.update',
        ...this.actorLabel(scope),
        targetType: 'migration',
        targetId: row.id,
        target: row.mailbox.address,
        organizationId: row.organizationId,
        details: { changedPassword: dto.password !== undefined, changedUsername: username !== undefined },
      },
      ctx,
    );
    return this.toDto(updated);
  }

  async cancel(scope: MigrationScope, id: string, ctx: AuditContext): Promise<MigrationDto> {
    const row = await this.load(scope, id);
    if (!ACTIVE.includes(row.status as MigrationStatus)) {
      throw conflict('migration_not_running', 'No copy is running for this migration.');
    }
    const updated = await this.prisma.mailMigration.update({
      where: { id: row.id },
      data: { cancelRequested: true },
      include: { mailbox: { select: { address: true } } },
    });
    // Stop it at the agent straight away; the job notices and records it.
    if (row.currentRunId) await this.agent.call('DELETE', `/jobs/${row.currentRunId}`).catch(() => undefined);
    await this.audit.record(
      { action: 'migration.cancel', ...this.actorLabel(scope), targetType: 'migration', targetId: row.id, target: row.mailbox.address, organizationId: row.organizationId },
      ctx,
    );
    return this.toDto(updated);
  }

  /** Marks the migration done and deletes the old server's password. */
  async finish(scope: MigrationScope, id: string, ctx: AuditContext): Promise<MigrationDto> {
    const row = await this.load(scope, id);
    if (ACTIVE.includes(row.status as MigrationStatus)) {
      throw conflict(
        'migration_running',
        'A copy is still running. Wait for it to finish (or stop it), then finish the migration. To finish automatically, start a final copy instead.',
      );
    }
    const updated = await this.forgetCredentials(row, 'finished');
    await this.audit.record(
      { action: 'migration.finish', ...this.actorLabel(scope), targetType: 'migration', targetId: row.id, target: row.mailbox.address, organizationId: row.organizationId },
      ctx,
    );
    return this.toDto(updated);
  }

  async forgetCredentials(row: Row, reason: 'finished' | 'idle', note?: string): Promise<Row> {
    const updated = await this.prisma.mailMigration.update({
      where: { id: row.id },
      data: { status: 'finished', passwordEnc: null, credentialsDeletedAt: new Date(), finishAfterRun: false, ...(note ? { lastNote: note } : {}) },
      include: { mailbox: { select: { address: true } } },
    });
    await this.events.emit(
      'migration.finished',
      { migrationId: row.id, mailbox: row.mailbox.address, credentialsDeleted: true, reason },
      { organizationId: row.organizationId, domainId: row.domainId },
    );
    return updated;
  }

  async remove(scope: MigrationScope, id: string, ctx: AuditContext): Promise<void> {
    const row = await this.load(scope, id);
    if (ACTIVE.includes(row.status as MigrationStatus) && row.currentRunId) {
      await this.agent.call('DELETE', `/jobs/${row.currentRunId}`).catch(() => undefined);
    }
    await this.prisma.$transaction(async (tx) => {
      await tx.mailMigration.delete({ where: { id: row.id } });
      await this.audit.record(
        { action: 'migration.delete', ...this.actorLabel(scope), targetType: 'migration', targetId: row.id, target: row.mailbox.address, organizationId: row.organizationId },
        ctx,
        tx,
      );
      await this.events.emit(
        'migration.deleted',
        { migrationId: row.id, mailbox: row.mailbox.address },
        { organizationId: row.organizationId, domainId: row.domainId },
        tx,
      );
    });
  }

  // --- bulk ------------------------------------------------------------------

  async bulk(actor: Actor, dto: BulkMigrationDto, ctx: AuditContext): Promise<BulkResultDto> {
    let parsed;
    try {
      parsed = parseCsv(dto.csv);
    } catch (err) {
      throw new ApiError(400, 'validation_failed', (err as Error).message, { csv: (err as Error).message });
    }
    if (parsed.length > 0 && /mailbox|rexo/i.test(parsed[0]?.cells[0] ?? '') && !(parsed[0]?.cells[0] ?? '').includes('@')) {
      parsed = parsed.slice(1);
    }
    if (parsed.length === 0) throw new ApiError(400, 'validation_failed', 'The file has no lines to import.', { csv: 'The file has no lines to import.' });
    if (parsed.length > BULK_MAX_ROWS) {
      throw new ApiError(400, 'validation_failed', `Upload at most ${BULK_MAX_ROWS} lines at a time.`, { csv: `Upload at most ${BULK_MAX_ROWS} lines at a time.` });
    }
    const preset = presetFor(dto.provider);
    const rules = this.rules(dto.provider, dto.exclude, dto.folderMap);
    const seen = new Set<string>();
    const rows: BulkRowResultDto[] = [];
    const ready: Array<{ result: BulkRowResultDto; create: CreateMigrationDto }> = [];

    for (const { line, cells } of parsed) {
      const [address = '', username = '', password = '', host = '', port = '', tls = ''] = cells;
      const result: BulkRowResultDto = { line, mailbox: address.toLowerCase(), username, ok: false, error: null, migrationId: null };
      rows.push(result);
      const fail = (error: string): void => {
        result.error = error;
      };
      if (!address || !username || !password) {
        fail('Each line needs the Rexo mailbox, the old user name and the password.');
        continue;
      }
      if (seen.has(result.mailbox)) {
        fail('This mailbox appears more than once in the file.');
        continue;
      }
      seen.add(result.mailbox);
      const mailbox = await this.prisma.mailbox.findFirst({
        where: { AND: [{ address: result.mailbox }, actor.mailboxWhere()] },
        select: { id: true },
      });
      if (!mailbox) {
        fail('There is no mailbox with this address that you manage.');
        continue;
      }
      const portNumber = port ? Number(port) : (dto.port ?? preset.port);
      const source: MigrationSourceDto = {
        provider: dto.provider,
        host: (host || dto.host || preset.host).toLowerCase(),
        port: portNumber,
        tls: ((tls || dto.tls || preset.tls) as 'imaps' | 'starttls'),
        username,
        password,
        listPrefix: dto.listPrefix ?? '',
      };
      if (!Number.isInteger(portNumber)) {
        fail('The port must be a whole number.');
        continue;
      }
      if (source.tls !== 'imaps' && source.tls !== 'starttls') {
        fail('The encryption must be imaps or starttls.');
        continue;
      }
      const problems = sourceProblems(source);
      if (Object.keys(problems).length > 0) {
        fail(Object.values(problems)[0] ?? 'This line is not valid.');
        continue;
      }
      const open = await this.prisma.mailMigration.findFirst({ where: { mailboxId: mailbox.id, status: { not: 'finished' } }, select: { id: true } });
      if (open) {
        fail('This mailbox already has a migration that is not finished.');
        continue;
      }
      if (await this.encryption.mailboxHasKeys(mailbox.id)) {
        fail('This mailbox uses encrypted storage. Move mail in before turning encrypted storage on.');
        continue;
      }
      result.ok = true;
      ready.push({ result, create: { mailboxId: mailbox.id, source, exclude: rules.exclude, folderMap: rules.folderMap, startNow: dto.startNow ?? true } });
    }

    let created = 0;
    // All or nothing: a file with any bad line creates nothing, so it can be fixed and sent again.
    if (!dto.dryRun && rows.every((r) => r.ok)) {
      for (const item of ready) {
        const migration = await this.create({ kind: 'admin', actor }, item.create, ctx);
        item.result.migrationId = migration.id;
        created += 1;
      }
      await this.audit.record({ action: 'migration.bulk', actor, targetType: 'migration', target: `${created} mailboxes`, details: { created } }, ctx);
    }
    return { dryRun: dto.dryRun === true || !rows.every((r) => r.ok), created, rows };
  }

  // --- self-service settings ---------------------------------------------------

  async settings(actor: Actor): Promise<MigrationSettingsDto[]> {
    const orgs = await this.prisma.organization.findMany({
      where: actor.orgWhere(),
      select: { id: true, name: true, migrationSettings: { select: { allowSelfService: true } } },
      orderBy: { name: 'asc' },
    });
    return orgs.map((o) => ({ organizationId: o.id, organizationName: o.name, allowSelfService: o.migrationSettings?.allowSelfService ?? false }));
  }

  async updateSettings(actor: Actor, organizationId: string, allowSelfService: boolean, ctx: AuditContext): Promise<MigrationSettingsDto> {
    const org = await this.prisma.organization.findFirst({ where: { AND: [{ id: organizationId }, actor.orgWhere()] }, select: { id: true, name: true } });
    if (!org) throw notFound('This organisation');
    if (!actor.canManageOrganization(org.id)) throw forbidden();
    await this.prisma.migrationSettings.upsert({
      where: { organizationId: org.id },
      create: { organizationId: org.id, allowSelfService },
      update: { allowSelfService },
    });
    await this.audit.record(
      { action: 'migration.settings', actor, targetType: 'organization', targetId: org.id, target: org.name, organizationId: org.id, details: { allowSelfService } },
      ctx,
    );
    return { organizationId: org.id, organizationName: org.name, allowSelfService };
  }

  async selfServiceAllowed(organizationId: string): Promise<boolean> {
    const row = await this.prisma.migrationSettings.findUnique({ where: { organizationId }, select: { allowSelfService: true } });
    return row?.allowSelfService ?? false;
  }
}
