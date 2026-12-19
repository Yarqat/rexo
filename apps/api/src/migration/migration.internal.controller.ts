import { Body, Delete, Get, HttpCode, Param, Patch, Post } from '@nestjs/common';
import { forbidden } from '../common/errors';
import { IdPipe } from '../common/id.pipe';
import { OK, OkDto } from '../common/pagination.dto';
import { InternalController, MailboxUser, type MailboxActor } from '../internal';
import {
  InternalCreateMigrationDto,
  InternalTestMigrationDto,
  InternalUpdateMigrationDto,
  MigrationDto,
  MigrationTestResultDto,
} from './migration.dto';
import { MigrationService, type MigrationScope } from './migration.service';
import { PROVIDER_PRESETS, type ProviderPreset } from './presets';

export interface InternalMigrationsDto {
  /** Whether this mailbox's organisation lets its users move their own mail in. */
  allowed: boolean;
  providers: ProviderPreset[];
  /** This mailbox's migrations, newest first. */
  items: MigrationDto[];
}

/**
 * Webmail's self-service "move my mail here", for the signed-in mailbox only
 * and only when its organisation allows it (Migrations settings in the
 * admin panel). Folder rules are always the provider's defaults.
 */
@InternalController('migrations')
export class MigrationInternalController {
  constructor(private readonly migrations: MigrationService) {}

  private async scope(mailbox: MailboxActor): Promise<MigrationScope> {
    if (!(await this.migrations.selfServiceAllowed(mailbox.organizationId))) {
      throw forbidden(
        'Moving mail in from webmail is turned off for your organisation. Ask your administrator to turn it on, or to move your mail for you.',
        'self_service_off',
      );
    }
    return { kind: 'mailbox', mailbox };
  }

  private ctx(_mailbox: MailboxActor) {
    return { requestId: null, ip: null };
  }

  @Get()
  async list(@MailboxUser() mailbox: MailboxActor): Promise<InternalMigrationsDto> {
    const allowed = await this.migrations.selfServiceAllowed(mailbox.organizationId);
    const items = allowed ? (await this.migrations.list({ kind: 'mailbox', mailbox }, { pageSize: 20 })).items : [];
    return { allowed, providers: allowed ? PROVIDER_PRESETS : [], items };
  }

  @Post('test')
  @HttpCode(200)
  async test(@MailboxUser() mailbox: MailboxActor, @Body() dto: InternalTestMigrationDto): Promise<MigrationTestResultDto> {
    return this.migrations.test(await this.scope(mailbox), mailbox.mailboxId, dto.source);
  }

  @Post()
  async create(@MailboxUser() mailbox: MailboxActor, @Body() dto: InternalCreateMigrationDto): Promise<MigrationDto> {
    return this.migrations.create(await this.scope(mailbox), { mailboxId: mailbox.mailboxId, source: dto.source, startNow: dto.startNow }, this.ctx(mailbox));
  }

  @Patch(':id')
  async update(@MailboxUser() mailbox: MailboxActor, @Param('id', IdPipe) id: string, @Body() dto: InternalUpdateMigrationDto): Promise<MigrationDto> {
    return this.migrations.update(await this.scope(mailbox), id, { password: dto.password }, this.ctx(mailbox));
  }

  @Post(':id/run')
  @HttpCode(200)
  async run(@MailboxUser() mailbox: MailboxActor, @Param('id', IdPipe) id: string): Promise<MigrationDto> {
    return this.migrations.run(await this.scope(mailbox), id, false, this.ctx(mailbox));
  }

  @Post(':id/cancel')
  @HttpCode(200)
  async cancel(@MailboxUser() mailbox: MailboxActor, @Param('id', IdPipe) id: string): Promise<MigrationDto> {
    return this.migrations.cancel(await this.scope(mailbox), id, this.ctx(mailbox));
  }

  @Post(':id/finish')
  @HttpCode(200)
  async finish(@MailboxUser() mailbox: MailboxActor, @Param('id', IdPipe) id: string): Promise<MigrationDto> {
    return this.migrations.finish(await this.scope(mailbox), id, this.ctx(mailbox));
  }

  @Delete(':id')
  @HttpCode(200)
  async remove(@MailboxUser() mailbox: MailboxActor, @Param('id', IdPipe) id: string): Promise<OkDto> {
    await this.migrations.remove(await this.scope(mailbox), id, this.ctx(mailbox));
    return OK;
  }
}
