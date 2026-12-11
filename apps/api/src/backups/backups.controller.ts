import { Body, Controller, Delete, Get, HttpCode, Post, Put, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Actor } from '../auth/actor';
import { CurrentActor, ReqCtx, type RequestContext, Roles } from '../auth/decorators';
import { OK, OkDto } from '../common/pagination.dto';
import {
  BackupOverviewDto,
  BackupRunDto,
  BackupRunListDto,
  BackupRunsQueryDto,
  RestoreMailboxDto,
  SavedBackupConfigDto,
  SnapshotListDto,
  UpsertBackupConfigDto,
} from './backups.dto';
import { BackupsService } from './backups.service';

/**
 * Encrypted remote backups (restic) of the database, all mail and the DKIM
 * keys. Owner only: a backup holds every organisation's mail.
 */
@ApiTags('backups')
@Roles('owner')
@Controller('backups')
export class BackupsController {
  constructor(private readonly backups: BackupsService) {}

  /** Settings (without secrets), last results, what is running and when the next backup is. */
  @Get()
  overview(): Promise<BackupOverviewDto> {
    return this.backups.overview();
  }

  /**
   * Saves where backups go and when. The first save makes the repository
   * password and returns it once; without it the backups cannot be restored.
   */
  @Put('config')
  save(@CurrentActor() actor: Actor, @Body() dto: UpsertBackupConfigDto, @ReqCtx() ctx: RequestContext): Promise<SavedBackupConfigDto> {
    return this.backups.save(actor, dto, ctx);
  }

  /** Stops remote backups. Nothing is deleted from the storage. */
  @Delete('config')
  @HttpCode(200)
  async remove(@CurrentActor() actor: Actor, @ReqCtx() ctx: RequestContext): Promise<OkDto> {
    await this.backups.remove(actor, ctx);
    return OK;
  }

  @Post('run')
  @HttpCode(200)
  run(@CurrentActor() actor: Actor, @ReqCtx() ctx: RequestContext): Promise<BackupRunDto> {
    return this.backups.start(actor, 'backup', ctx);
  }

  /** Reads back part of the stored data to prove it can be restored. */
  @Post('check')
  @HttpCode(200)
  check(@CurrentActor() actor: Actor, @ReqCtx() ctx: RequestContext): Promise<BackupRunDto> {
    return this.backups.start(actor, 'check', ctx);
  }

  /** Tries the storage again (for example after adding the SSH key on the backup server). */
  @Post('connect')
  @HttpCode(200)
  connect(@CurrentActor() actor: Actor, @ReqCtx() ctx: RequestContext): Promise<BackupRunDto> {
    return this.backups.start(actor, 'connect', ctx);
  }

  @Get('runs')
  runs(@Query() query: BackupRunsQueryDto): Promise<BackupRunListDto> {
    return this.backups.runs(query);
  }

  /** The backups kept in the storage, newest first. */
  @Get('snapshots')
  snapshots(): Promise<SnapshotListDto> {
    return this.backups.snapshots();
  }

  /** Puts one mailbox's mail from a backup into a new folder in that mailbox. Nothing is overwritten. */
  @Post('restore-mailbox')
  @HttpCode(200)
  restoreMailbox(@CurrentActor() actor: Actor, @Body() dto: RestoreMailboxDto, @ReqCtx() ctx: RequestContext): Promise<BackupRunDto> {
    return this.backups.restoreMailbox(actor, dto.snapshotId, dto.mailboxId, ctx);
  }
}
