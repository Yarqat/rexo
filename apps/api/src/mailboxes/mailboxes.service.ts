import { Injectable } from '@nestjs/common';
import type { Mailbox, Prisma } from '@prisma/client';
import { AuditService, type AuditContext } from '../audit/audit.service';
import type { Actor } from '../auth/actor';
import { PasswordsService } from '../auth/passwords.service';
import { conflict, notFound, validationFailed } from '../common/errors';
import { normalizeLocalPart } from '../common/names';
import { pageOf, paging } from '../common/pagination.dto';
import { PrismaService } from '../infra/prisma.service';
import type {
  CreateMailboxDto,
  MailboxDto,
  MailboxListDto,
  MailboxListQueryDto,
  UpdateMailboxDto,
} from './mailboxes.dto';

const MB = 1048576n;

/** The only way a Mailbox row leaves the API: the password hash is never copied. */
export function toMailboxDto(row: Mailbox): MailboxDto {
  return {
    id: row.id,
    domainId: row.domainId,
    address: row.address,
    localPart: row.localPart,
    displayName: row.displayName,
    quotaMb: row.quotaMb,
    usedMb: Number((row.usedBytes + MB - 1n) / MB),
    canLogin: row.canLogin,
    canSend: row.canSend,
    createdAt: row.createdAt,
  };
}

type MailboxWithOrg = Mailbox & { domain: { name: string; organizationId: string } };

@Injectable()
export class MailboxesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly passwords: PasswordsService,
  ) {}

  async list(actor: Actor, query: MailboxListQueryDto): Promise<MailboxListDto> {
    const p = paging(query);
    const filters: Prisma.MailboxWhereInput[] = [actor.mailboxWhere()];
    if (query.domainId) filters.push({ domainId: query.domainId });
    if (query.organizationId) filters.push({ domain: { organizationId: query.organizationId } });
    if (p.q) {
      filters.push({
        OR: [{ address: { contains: p.q.toLowerCase() } }, { displayName: { contains: p.q, mode: 'insensitive' } }],
      });
    }
    const where: Prisma.MailboxWhereInput = { AND: filters };
    const [rows, total] = await Promise.all([
      this.prisma.mailbox.findMany({ where, orderBy: { address: 'asc' }, skip: p.skip, take: p.take }),
      this.prisma.mailbox.count({ where }),
    ]);
    return pageOf(rows.map(toMailboxDto), total, p);
  }

  private async find(actor: Actor, id: string): Promise<MailboxWithOrg> {
    const row = await this.prisma.mailbox.findFirst({
      where: { AND: [actor.mailboxWhere(), { id }] },
      include: { domain: { select: { name: true, organizationId: true } } },
    });
    if (!row) throw notFound('This mailbox');
    return row;
  }

  async get(actor: Actor, id: string): Promise<MailboxDto> {
    return toMailboxDto(await this.find(actor, id));
  }

  async create(actor: Actor, dto: CreateMailboxDto, ctx: AuditContext): Promise<MailboxDto> {
    const domain = await this.prisma.domain.findFirst({
      where: { AND: [actor.domainWhere(), { id: dto.domainId }] },
    });
    if (!domain) throw notFound('This domain');

    const local = normalizeLocalPart(dto.localPart, 'mailbox');
    if (!local.ok) throw validationFailed({ localPart: local.message });
    this.passwords.checkPolicy(dto.password, 'mailbox');

    const address = `${local.value}@${domain.name}`;
    const [mailboxTaken, aliasTaken] = await Promise.all([
      this.prisma.mailbox.count({ where: { address } }),
      this.prisma.alias.count({ where: { source: address } }),
    ]);
    if (mailboxTaken > 0) {
      throw conflict('address_taken', `${address} already exists.`, { localPart: 'This address is already a mailbox.' });
    }
    if (aliasTaken > 0) {
      throw conflict('address_taken', `${address} is already an alias. Delete the alias first if it should become a mailbox.`, {
        localPart: 'This address is already an alias.',
      });
    }

    const passwordHash = await this.passwords.hashMailboxPassword(dto.password);
    const row = await this.prisma.$transaction(async (tx) => {
      const created = await tx.mailbox.create({
        data: {
          domainId: domain.id,
          localPart: local.value,
          address,
          displayName: (dto.displayName ?? '').trim(),
          passwordHash,
          quotaMb: dto.quotaMb ?? domain.defaultQuotaMb,
        },
      });
      await this.audit.record(
        { action: 'mailbox.create', actor, targetType: 'mailbox', targetId: created.id, target: created.address, organizationId: domain.organizationId },
        ctx,
        tx,
      );
      return created;
    });
    return toMailboxDto(row);
  }

  async update(actor: Actor, id: string, dto: UpdateMailboxDto, ctx: AuditContext): Promise<MailboxDto> {
    const existing = await this.find(actor, id);
    const data: Prisma.MailboxUpdateInput = {};
    if (dto.displayName !== undefined) data.displayName = dto.displayName.trim();
    if (dto.quotaMb !== undefined) data.quotaMb = dto.quotaMb;
    if (dto.canLogin !== undefined) data.canLogin = dto.canLogin;
    if (dto.canSend !== undefined) data.canSend = dto.canSend;

    const row = await this.prisma.$transaction(async (tx) => {
      const updated = await tx.mailbox.update({ where: { id: existing.id }, data });
      await this.audit.record(
        {
          action: 'mailbox.update',
          actor,
          targetType: 'mailbox',
          targetId: updated.id,
          target: updated.address,
          organizationId: existing.domain.organizationId,
          details: {
            changed: Object.keys(data),
            ...(dto.canLogin !== undefined ? { canLogin: dto.canLogin } : {}),
            ...(dto.canSend !== undefined ? { canSend: dto.canSend } : {}),
          },
        },
        ctx,
        tx,
      );
      return updated;
    });
    return toMailboxDto(row);
  }

  async setPassword(actor: Actor, id: string, password: string, ctx: AuditContext): Promise<void> {
    const existing = await this.find(actor, id);
    this.passwords.checkPolicy(password, 'mailbox');
    const passwordHash = await this.passwords.hashMailboxPassword(password);
    await this.prisma.$transaction(async (tx) => {
      await tx.mailbox.update({ where: { id: existing.id }, data: { passwordHash } });
      await this.audit.record(
        { action: 'mailbox.password_reset', actor, targetType: 'mailbox', targetId: existing.id, target: existing.address, organizationId: existing.domain.organizationId },
        ctx,
        tx,
      );
    });
  }

  async remove(actor: Actor, id: string, ctx: AuditContext): Promise<void> {
    const existing = await this.find(actor, id);
    await this.prisma.$transaction(async (tx) => {
      // Aliases that forwarded here would otherwise bounce. Drop this address
      // from them, and drop aliases that would be left with nowhere to go.
      // Only this organisation's aliases: one tenant's action must never
      // edit another tenant's data.
      const pointing = await tx.alias.findMany({
        where: { destinations: { has: existing.address }, domain: { organizationId: existing.domain.organizationId } },
      });
      let aliasesRemoved = 0;
      for (const alias of pointing) {
        const rest = alias.destinations.filter((d) => d !== existing.address);
        if (rest.length === 0) {
          await tx.alias.delete({ where: { id: alias.id } });
          aliasesRemoved += 1;
        } else {
          await tx.alias.update({ where: { id: alias.id }, data: { destinations: rest } });
        }
      }
      await tx.mailbox.delete({ where: { id: existing.id } });
      await this.audit.record(
        {
          action: 'mailbox.delete',
          actor,
          targetType: 'mailbox',
          targetId: existing.id,
          target: existing.address,
          organizationId: existing.domain.organizationId,
          details: { aliasesUpdated: pointing.length - aliasesRemoved, aliasesRemoved },
        },
        ctx,
        tx,
      );
    });
  }
}
