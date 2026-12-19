import { Inject, Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type { Actor } from '../auth/actor';
import { PasswordsService } from '../auth/passwords.service';
import { type AuditContext, AuditService } from '../audit/audit.service';
import { conflict, tooManyRequests, unprocessable, validationFailed } from '../common/errors';
import { log } from '../common/logger';
import { type AppConfig, CONFIG } from '../config/config';
import { EventsService } from '../events/events.service';
import { PrismaService } from '../infra/prisma.service';
import { HostUpdateService, type OneClickReason } from './host-update.service';
import type { StartUpdateDto, SystemVersionDto, UpdateCheckSettingsDto, UpdateStatusDto } from './system.dto';
import { UpdateCheckService } from './update-check.service';
import { commitIds, installedLabel, updateView } from './versions';

export const UPDATE_REQUEST_KEY = 'system.update_request';
/** "Check now" asks GitHub at most this often. */
export const CHECK_NOW_MIN_MS = 60_000;
/** The host removes the request and writes "running" within moments; until then the old status is not this update's. */
const PICKUP_GRACE_MS = 2 * 60_000;
/** Clock and rounding slack between the request time and the host's start time (whole seconds). */
const START_SLACK_MS = 5_000;

const UNAVAILABLE: Record<Exclude<OneClickReason, null>, string> = {
  not_installed: 'Updates from the admin panel are not set up on this server yet. Run sudo rexo update on the server once to turn them on.',
  no_scheduler:
    "This server has neither systemd nor Alpine's periodic jobs, so updates cannot be started from the admin panel. Run sudo rexo update on the server.",
};

interface LastRequest {
  requestedAt: Date;
  requestedBy: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Update checks, and updates started from the admin panel. */
@Injectable()
export class SystemService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly passwords: PasswordsService,
    private readonly audit: AuditService,
    private readonly events: EventsService,
    private readonly host: HostUpdateService,
    private readonly checks: UpdateCheckService,
    @Inject(CONFIG) private readonly config: AppConfig,
  ) {}

  async version(): Promise<SystemVersionDto> {
    const file = await this.host.versionFile();
    const installed = this.host.installedFrom(file);
    const [cache, automatic, oneClick] = await Promise.all([this.checks.cache(), this.checks.automaticCheck(), this.host.oneClick(file)]);
    const { latestCommit, ...view } = updateView(installed, cache);
    const offOnServer = !this.config.updates.check;
    return {
      installed: installed.version,
      installedCommit: commitIds(installed.commit),
      installedRef: installed.ref,
      installedSigned: installed.signed,
      ...view,
      latestCommit: commitIds(latestCommit),
      checkedAt: cache.checkedAt,
      checkError: cache.error,
      automaticCheck: !offOnServer && automatic,
      checksOffOnServer: offOnServer,
      nextCheckAt: this.checks.nextCheckAt(cache, !offOnServer && automatic),
      oneClickAvailable: oneClick.available,
      oneClickReason: oneClick.reason,
      oneClickMode: oneClick.mode,
    };
  }

  async checkNow(actor: Actor, ctx: AuditContext): Promise<SystemVersionDto> {
    if (!this.config.updates.check) {
      throw conflict('update_check_off', 'Update checks are turned off on this server with REXO_UPDATE_CHECK=off in /opt/rexo/.env.');
    }
    const cache = await this.checks.cache();
    const last = cache.attemptedAt ? Date.parse(cache.attemptedAt) : Number.NaN;
    const wait = Number.isFinite(last) ? CHECK_NOW_MIN_MS - (Date.now() - last) : 0;
    if (wait > 0) {
      throw tooManyRequests(`Rexo asked GitHub less than a minute ago. Try again in ${Math.ceil(wait / 1000)} seconds.`, wait / 1000);
    }
    await this.checks.check();
    await this.audit.recordQuietly({ action: 'system.update_checked', actor, targetType: 'server', target: 'update check' }, ctx);
    return this.version();
  }

  async saveSettings(actor: Actor, dto: UpdateCheckSettingsDto, ctx: AuditContext): Promise<SystemVersionDto> {
    if (!this.config.updates.check) {
      throw conflict('update_check_off', 'Update checks are turned off on this server with REXO_UPDATE_CHECK=off in /opt/rexo/.env, so this cannot be changed here.');
    }
    await this.checks.setAutomaticCheck(dto.automaticCheck);
    await this.audit.record(
      { action: 'system.update_check_changed', actor, targetType: 'server', target: 'update check', details: { automaticCheck: dto.automaticCheck } },
      ctx,
    );
    // Turned back on after a long pause: check now if it is due.
    if (dto.automaticCheck) void this.checks.tick().catch((err) => log('warn', 'Could not run the update check.', { err }));
    return this.version();
  }

  private async lastRequest(): Promise<LastRequest | null> {
    const row = await this.prisma.setting.findUnique({ where: { key: UPDATE_REQUEST_KEY } });
    const value = row?.value;
    if (!isRecord(value) || typeof value.requestedAt !== 'string') return null;
    const requestedAt = new Date(value.requestedAt);
    if (Number.isNaN(requestedAt.getTime())) return null;
    return { requestedAt, requestedBy: typeof value.requestedBy === 'string' ? value.requestedBy : '' };
  }

  async status(): Promise<UpdateStatusDto> {
    const [host, request, file] = await Promise.all([this.host.status(), this.lastRequest(), this.host.versionFile()]);
    let state = host.state;
    // Just after Update now, the status file still describes the previous
    // update until the host starts this one.
    if (request && state !== 'running' && state !== 'requested' && Date.now() - request.requestedAt.getTime() < PICKUP_GRACE_MS) {
      const started = host.startedAt ? Date.parse(host.startedAt) : Number.NaN;
      if (!Number.isFinite(started) || started < request.requestedAt.getTime() - START_SLACK_MS) state = 'requested';
    }
    const waiting = state === 'requested';
    return {
      state,
      from: waiting ? null : host.from,
      to: waiting ? null : host.to,
      startedAt: waiting ? null : host.startedAt,
      finishedAt: waiting ? null : host.finishedAt,
      message: waiting ? 'Waiting for the server to start the update.' : host.message,
      requestedAt: request?.requestedAt ?? null,
      requestedBy: request?.requestedBy ?? null,
      installed: installedLabel(this.host.installedFrom(file)),
      log: waiting ? [] : host.log,
    };
  }

  /**
   * Asks the host to run `rexo update`. The request names no version: the
   * host installs the latest of its own channel, exactly like the command.
   */
  async start(actor: Actor, dto: StartUpdateDto, ctx: AuditContext): Promise<UpdateStatusDto> {
    const admin = await this.prisma.admin.findUnique({ where: { id: actor.adminId }, include: { mailbox: { select: { passwordHash: true } } } });
    if (!(await this.passwords.verifyAccountPassword(admin, dto.currentPassword))) {
      throw validationFailed({ currentPassword: 'This password is not correct.' }, 'The update was not started: the password is not correct.');
    }
    const file = await this.host.versionFile();
    const oneClick = await this.host.oneClick(file);
    if (!oneClick.available) throw unprocessable('updates_unavailable', UNAVAILABLE[oneClick.reason ?? 'not_installed']);
    const current = await this.status();
    if (current.state === 'requested' || current.state === 'running') {
      throw conflict('update_running', 'An update is already running. Wait for it to finish, then try again.');
    }
    const from = installedLabel(this.host.installedFrom(file));
    const now = new Date();
    try {
      await this.host.request(actor.email, now);
    } catch (err) {
      log('error', 'Could not write the update request.', { err });
      throw unprocessable('updates_unavailable', UNAVAILABLE.not_installed);
    }
    const value = { requestedAt: now.toISOString(), requestedBy: actor.email } as Prisma.InputJsonValue;
    await this.prisma.setting.upsert({ where: { key: UPDATE_REQUEST_KEY }, create: { key: UPDATE_REQUEST_KEY, value }, update: { value } });
    await this.audit.record(
      { action: 'system.update_requested', actor, targetType: 'server', target: `update from ${from}`, details: { from } },
      ctx,
    );
    await this.events.emitQuietly('system.update_requested', { from, requestedBy: actor.email });
    return this.status();
  }
}
