import { randomBytes } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type { Mailbox, Prisma } from '@prisma/client';
import { AuditService, type AuditContext } from '../audit/audit.service';
import type { Actor } from '../auth/actor';
import { PasswordsService } from '../auth/passwords.service';
import { notFound, validationFailed } from '../common/errors';
import { normalizeLocalPart } from '../common/names';
import { pageOf, paging } from '../common/pagination.dto';
import { EventsService } from '../events/events.service';
import { PrismaService } from '../infra/prisma.service';
import { MAIL_ROOT, maildirOf } from '../mailboxes/mailboxes.service';
import { UsageService } from '../mailboxes/usage.service';
import { type ChangeBy, GrantsService, memberDto } from './grants.service';
import { type MailboxInOrg, requireFreeAddress } from './lookup';
import type { RightsInput } from './rights';
import type {
  CreateSharedMailboxDto,
  DeletedSharedMailboxDto,
  MemberDto,
  SharedMailboxDetailDto,
  SharedMailboxDto,
  SharedMailboxListDto,
  SharedMailboxListQueryDto,
  UpdateSharedMailboxDto,
} from './sharing.dto';

type Row = Mailbox & { domain: { name: string; organizationId: string }; _count: { grantsGiven: number } };

@Injectable()
export class SharedMailboxesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly events: EventsService,
    private readonly passwords: PasswordsService,
    private readonly usage: UsageService,
    private readonly grants: GrantsService,
  ) {}

  private readonly include = {
    domain: { select: { name: true, organizationId: true } },
    _count: { select: { grantsGiven: true } },
  } as const;

  private async toDto(rows: Row[]): Promise<SharedMailboxDto[]> {
    const snapshot = await this.usage.snapshot();
    return rows.map((row) => ({
      id: row.id,
      domainId: row.domainId,
      organizationId: row.domain.organizationId,
      address: row.address,
      localPart: row.localPart,
      displayName: row.displayName,
      quotaMb: row.quotaMb,
      usedMb: this.usage.usedMb(snapshot, row.address),
      canSend: row.canSend,
      memberCount: row._count.grantsGiven,
      createdAt: row.createdAt,
    }));
  }

  private async detail(row: Row): Promise<SharedMailboxDetailDto> {
    const [dto] = await this.toDto([row]);
    const members = (await this.grants.list(row.id)).map(memberDto);
    return { ...(dto as SharedMailboxDto), members };
  }

  async list(actor: Actor, query: SharedMailboxListQueryDto): Promise<SharedMailboxListDto> {
    const p = paging(query);
    const filters: Prisma.MailboxWhereInput[] = [actor.mailboxWhere(), { shared: true }];
    if (query.domainId) filters.push({ domainId: query.domainId });
    if (query.organizationId) filters.push({ domain: { organizationId: query.organizationId } });
    if (p.q) {
      filters.push({
        OR: [{ address: { contains: p.q.toLowerCase() } }, { displayName: { contains: p.q, mode: 'insensitive' } }],
      });
    }
    const where: Prisma.MailboxWhereInput = { AND: filters };
    const [rows, total] = await Promise.all([
      this.prisma.mailbox.findMany({ where, include: this.include, orderBy: { address: 'asc' }, skip: p.skip, take: p.take }),
      this.prisma.mailbox.count({ where }),
    ]);
    return pageOf(await this.toDto(rows), total, p);
  }

  /** A shared mailbox the caller may manage. Personal mailboxes answer 404 here. */
  async find(actor: Actor, id: string): Promise<Row> {
    const row = await this.prisma.mailbox.findFirst({
      where: { AND: [actor.mailboxWhere(), { id, shared: true }] },
      include: this.include,
    });
    if (!row) throw notFound('This shared mailbox');
    return row;
  }

  async get(actor: Actor, id: string): Promise<SharedMailboxDetailDto> {
    return this.detail(await this.find(actor, id));
  }

  async create(actor: Actor, dto: CreateSharedMailboxDto, ctx: AuditContext): Promise<SharedMailboxDetailDto> {
    const domain = await this.prisma.domain.findFirst({ where: { AND: [actor.domainWhere(), { id: dto.domainId }] } });
    if (!domain) throw notFound('This domain');
    // Same naming rules as an alias: role addresses such as postmaster are
    // fine for a mailbox several people read.
    const local = normalizeLocalPart(dto.localPart, 'alias');
    if (!local.ok) throw validationFailed({ localPart: local.message });
    const address = `${local.value}@${domain.name}`;
    await requireFreeAddress(this.prisma, address);

    // The column cannot be empty, so it holds the hash of a random secret
    // nobody ever sees. The mail view also refuses sign-in for any shared
    // mailbox, so this is a second lock, not the only one.
    const passwordHash = await this.passwords.hashMailboxPassword(randomBytes(32).toString('base64url'));
    const row = await this.prisma.$transaction(async (tx) => {
      const created = await tx.mailbox.create({
        data: {
          domainId: domain.id,
          localPart: local.value,
          address,
          displayName: (dto.displayName ?? '').trim(),
          passwordHash,
          quotaMb: dto.quotaMb ?? domain.defaultQuotaMb,
          shared: true,
        },
        include: this.include,
      });
      await this.audit.record(
        { action: 'shared_mailbox.create', actor, targetType: 'mailbox', targetId: created.id, target: created.address, organizationId: domain.organizationId },
        ctx,
        tx,
      );
      await this.events.emit(
        'shared_mailbox.created',
        { mailboxId: created.id, address: created.address, domainId: domain.id },
        { organizationId: domain.organizationId, domainId: domain.id },
        tx,
      );
      return created;
    });
    return this.detail(row);
  }

  async update(actor: Actor, id: string, dto: UpdateSharedMailboxDto, ctx: AuditContext): Promise<SharedMailboxDetailDto> {
    const existing = await this.find(actor, id);
    const data: Prisma.MailboxUpdateInput = {};
    if (dto.displayName !== undefined) data.displayName = dto.displayName.trim();
    if (dto.quotaMb !== undefined) data.quotaMb = dto.quotaMb;
    if (dto.canSend !== undefined) data.canSend = dto.canSend;
    const row = await this.prisma.$transaction(async (tx) => {
      const updated = await tx.mailbox.update({ where: { id: existing.id }, data, include: this.include });
      await this.audit.record(
        {
          action: 'shared_mailbox.update',
          actor,
          targetType: 'mailbox',
          targetId: existing.id,
          target: existing.address,
          organizationId: existing.domain.organizationId,
          details: { changed: Object.keys(data), ...(dto.canSend !== undefined ? { canSend: dto.canSend } : {}) },
        },
        ctx,
        tx,
      );
      await this.events.emit(
        'shared_mailbox.updated',
        { mailboxId: existing.id, address: existing.address, changed: Object.keys(data), canSend: updated.canSend },
        { organizationId: existing.domain.organizationId, domainId: existing.domainId },
        tx,
      );
      return updated;
    });
    return this.detail(row);
  }

  /** Same rules as deleting a mailbox: the mail stays on disk, aliases that pointed here are tidied. */
  async remove(actor: Actor, id: string, ctx: AuditContext): Promise<DeletedSharedMailboxDto> {
    const existing = await this.find(actor, id);
    const maildir = maildirOf(existing);
    await this.prisma.$transaction(async (tx) => {
      const pointing = await tx.alias.findMany({
        where: { destinations: { has: existing.address }, domain: { organizationId: existing.domain.organizationId } },
      });
      for (const alias of pointing) {
        const rest = alias.destinations.filter((d) => d !== existing.address);
        if (rest.length === 0) await tx.alias.delete({ where: { id: alias.id } });
        else await tx.alias.update({ where: { id: alias.id }, data: { destinations: rest } });
      }
      // Grants and group memberships go with the mailbox (ON DELETE CASCADE).
      await tx.mailbox.delete({ where: { id: existing.id } });
      await this.audit.record(
        {
          action: 'shared_mailbox.delete',
          actor,
          targetType: 'mailbox',
          targetId: existing.id,
          target: existing.address,
          organizationId: existing.domain.organizationId,
          details: { maildir, mailKeptOnDisk: true, members: existing._count.grantsGiven },
        },
        ctx,
        tx,
      );
      await this.events.emit(
        'shared_mailbox.deleted',
        { mailboxId: existing.id, address: existing.address, domainId: existing.domainId },
        { organizationId: existing.domain.organizationId, domainId: existing.domainId },
        tx,
      );
    });
    return {
      ok: true,
      mailKeptOnDisk: true,
      maildir,
      message: `${existing.address} was deleted. Nobody can open it or send as it any more, and it no longer receives mail. Its mail is still on the server at ${MAIL_ROOT}/${maildir} until someone removes that folder.`,
    };
  }

  // --- Members ------------------------------------------------------------

  private owner(row: Row): MailboxInOrg {
    return row;
  }

  async members(actor: Actor, id: string): Promise<MemberDto[]> {
    const row = await this.find(actor, id);
    return (await this.grants.list(row.id)).map(memberDto);
  }

  async addMember(actor: Actor, id: string, address: string, rights: RightsInput, ctx: AuditContext): Promise<MemberDto> {
    const row = await this.find(actor, id);
    const by: ChangeBy = { actor };
    return memberDto(await this.grants.add(this.owner(row), address, rights, by, ctx, 'member'));
  }

  async updateMember(actor: Actor, id: string, memberId: string, rights: RightsInput, ctx: AuditContext): Promise<MemberDto> {
    const row = await this.find(actor, id);
    return memberDto(await this.grants.update(this.owner(row), memberId, rights, { actor }, ctx, 'member'));
  }

  async removeMember(actor: Actor, id: string, memberId: string, ctx: AuditContext): Promise<void> {
    const row = await this.find(actor, id);
    await this.grants.remove(this.owner(row), memberId, { actor }, ctx, 'member');
  }
}
