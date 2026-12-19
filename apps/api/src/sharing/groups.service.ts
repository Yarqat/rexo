import { Injectable } from '@nestjs/common';
import type { DistributionGroup, Prisma } from '@prisma/client';
import { AuditService, type AuditContext } from '../audit/audit.service';
import type { Actor } from '../auth/actor';
import { badRequest, conflict, notFound, unprocessable, validationFailed } from '../common/errors';
import { normalizeDomainName, normalizeEmailAddress, normalizeLocalPart } from '../common/names';
import { pageOf, paging } from '../common/pagination.dto';
import { EventsService } from '../events/events.service';
import { PrismaService } from '../infra/prisma.service';
import { findGroupLoop } from './group-loop';
import { requireFreeAddress } from './lookup';
import { ModerationService } from './moderation.service';
import type {
  CreateGroupDto,
  GroupDetailDto,
  GroupDto,
  GroupListDto,
  GroupListQueryDto,
  HeldMessageDto,
  UpdateGroupDto,
} from './sharing.dto';

type Db = PrismaService | Prisma.TransactionClient;

type GroupRow = DistributionGroup & { domain: { name: string; organizationId: string }; _count: { members: number } };

interface ResolvedLists {
  memberMailboxIds?: string[];
  memberGroupIds?: string[];
  senders?: string[];
  moderatorIds?: string[];
}

export function groupDto(row: GroupRow): GroupDto {
  return {
    id: row.id,
    domainId: row.domainId,
    organizationId: row.domain.organizationId,
    address: row.address,
    localPart: row.localPart,
    name: row.name,
    senderPolicy: row.senderPolicy,
    moderated: row.moderated,
    memberCount: row._count.members,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

/** Lowercases and de-duplicates, keeping the order people typed. */
function unique(values: string[]): string[] {
  return [...new Set(values.map((v) => v.trim().toLowerCase()).filter((v) => v !== ''))];
}

/** A full address, or "@domain" for every address at a domain. */
export function normalizeAllowedSender(raw: string): { ok: true; value: string } | { ok: false; message: string } {
  const value = raw.trim().toLowerCase();
  if (value.startsWith('@')) {
    const domain = normalizeDomainName(value.slice(1));
    return domain.ok ? { ok: true, value: `@${domain.value}` } : { ok: false, message: `"${value.slice(0, 80)}" is not a valid domain.` };
  }
  return normalizeEmailAddress(value);
}

@Injectable()
export class GroupsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly events: EventsService,
    private readonly moderation: ModerationService,
  ) {}

  private readonly include = {
    domain: { select: { name: true, organizationId: true } },
    _count: { select: { members: true } },
  } as const;

  /** Groups the caller may see and change: on domains they manage mail for. */
  private scope(actor: Actor): Prisma.DistributionGroupWhereInput {
    return actor.isOwner ? {} : { domain: actor.domainWhere() };
  }

  async list(actor: Actor, query: GroupListQueryDto): Promise<GroupListDto> {
    const p = paging(query);
    const filters: Prisma.DistributionGroupWhereInput[] = [this.scope(actor)];
    if (query.domainId) filters.push({ domainId: query.domainId });
    if (query.organizationId) filters.push({ domain: { organizationId: query.organizationId } });
    if (p.q) filters.push({ OR: [{ address: { contains: p.q.toLowerCase() } }, { name: { contains: p.q, mode: 'insensitive' } }] });
    const where: Prisma.DistributionGroupWhereInput = { AND: filters };
    const [rows, total] = await Promise.all([
      this.prisma.distributionGroup.findMany({ where, include: this.include, orderBy: { address: 'asc' }, skip: p.skip, take: p.take }),
      this.prisma.distributionGroup.count({ where }),
    ]);
    return pageOf(rows.map(groupDto), total, p);
  }

  async find(actor: Actor, id: string): Promise<GroupRow> {
    const row = await this.prisma.distributionGroup.findFirst({ where: { AND: [this.scope(actor), { id }] }, include: this.include });
    if (!row) throw notFound('This group');
    return row;
  }

  async detail(row: GroupRow, db: Db = this.prisma): Promise<GroupDetailDto> {
    const [members, senders, moderators] = await Promise.all([
      db.distributionGroupMember.findMany({
        where: { groupId: row.id },
        include: { memberMailbox: true, memberGroup: true },
      }),
      db.distributionGroupSender.findMany({ where: { groupId: row.id }, orderBy: { address: 'asc' } }),
      db.distributionGroupModerator.findMany({ where: { groupId: row.id }, include: { mailbox: true } }),
    ]);
    return {
      ...groupDto(row),
      members: members
        .map((m) =>
          m.memberMailbox
            ? { kind: 'mailbox' as const, id: m.memberMailbox.id, address: m.memberMailbox.address, name: m.memberMailbox.displayName }
            : { kind: 'group' as const, id: m.memberGroup?.id ?? '', address: m.memberGroup?.address ?? '', name: m.memberGroup?.name ?? '' },
        )
        .sort((a, b) => a.address.localeCompare(b.address)),
      allowedSenders: senders.map((s) => s.address),
      moderators: moderators
        .map((m) => ({ mailboxId: m.mailbox.id, address: m.mailbox.address, displayName: m.mailbox.displayName }))
        .sort((a, b) => a.address.localeCompare(b.address)),
    };
  }

  async get(actor: Actor, id: string): Promise<GroupDetailDto> {
    return this.detail(await this.find(actor, id));
  }

  /**
   * Turns the address lists of a create or update into ids, refusing
   * anything that is not in the group's organisation (or that the caller
   * cannot see). An address in another organisation gets the same answer as
   * one that does not exist.
   */
  private async resolve(
    actor: Actor,
    organizationId: string,
    groupAddress: string,
    input: { members?: string[]; allowedSenders?: string[]; moderators?: string[] },
  ): Promise<ResolvedLists> {
    const out: ResolvedLists = {};
    if (input.members) {
      const addresses = unique(input.members);
      for (const a of addresses) {
        if (!normalizeEmailAddress(a).ok) throw validationFailed({ members: `"${a.slice(0, 80)}" is not a full email address.` });
      }
      if (addresses.includes(groupAddress)) throw validationFailed({ members: 'A group cannot be a member of itself.' });
      const [mailboxes, groups] = await Promise.all([
        this.prisma.mailbox.findMany({
          where: { AND: [actor.mailboxWhere(), { address: { in: addresses }, domain: { organizationId } }] },
          select: { id: true, address: true },
        }),
        this.prisma.distributionGroup.findMany({
          where: { AND: [this.scope(actor), { address: { in: addresses }, domain: { organizationId } }] },
          select: { id: true, address: true },
        }),
      ]);
      const known = new Set([...mailboxes, ...groups].map((r) => r.address));
      const missing = addresses.find((a) => !known.has(a));
      if (missing) {
        throw unprocessable('member_not_found', `${missing} is not a mailbox or group in this organisation. Create it first, then add it.`, {
          members: `${missing} is not a mailbox or group in this organisation.`,
        });
      }
      out.memberMailboxIds = mailboxes.map((m) => m.id);
      out.memberGroupIds = groups.map((g) => g.id);
    }
    if (input.allowedSenders) {
      const values: string[] = [];
      for (const raw of unique(input.allowedSenders)) {
        const parsed = normalizeAllowedSender(raw);
        if (!parsed.ok) throw validationFailed({ allowedSenders: parsed.message });
        if (!values.includes(parsed.value)) values.push(parsed.value);
      }
      out.senders = values;
    }
    if (input.moderators) {
      const addresses = unique(input.moderators);
      const rows = await this.prisma.mailbox.findMany({
        where: { AND: [actor.mailboxWhere(), { address: { in: addresses }, shared: false, domain: { organizationId } }] },
        select: { id: true, address: true },
      });
      const known = new Set(rows.map((r) => r.address));
      const missing = addresses.find((a) => !known.has(a));
      if (missing) {
        throw unprocessable('member_not_found', `${missing} is not a personal mailbox in this organisation. Moderators sign in to release messages, so they must have their own mailbox.`, {
          moderators: `${missing} is not a personal mailbox in this organisation.`,
        });
      }
      out.moderatorIds = rows.map((r) => r.id);
    }
    return out;
  }

  /** Refuses nested groups that would lead back to this group. */
  private async checkLoop(groupId: string, groupAddress: string, nestedIds: string[], organizationId: string): Promise<void> {
    if (nestedIds.length === 0) return;
    const edges = new Map<string, string[]>();
    const rows = await this.prisma.distributionGroupMember.findMany({
      where: { memberGroupId: { not: null }, group: { domain: { organizationId } } },
      select: { groupId: true, memberGroupId: true },
    });
    for (const r of rows) {
      if (r.groupId === groupId || !r.memberGroupId) continue; // this group's own edges are being replaced
      const list = edges.get(r.groupId) ?? [];
      list.push(r.memberGroupId);
      edges.set(r.groupId, list);
    }
    const loop = findGroupLoop(groupId, nestedIds, edges);
    if (!loop) return;
    const names = await this.prisma.distributionGroup.findMany({ where: { id: { in: loop } }, select: { id: true, address: true } });
    const byId = new Map(names.map((n) => [n.id, n.address]));
    const chain = loop.map((id) => (id === groupId ? groupAddress : (byId.get(id) ?? id)));
    throw badRequest('group_loop', `These groups would send mail in a circle: ${chain.join(' → ')}. Remove one of the nested groups so the chain ends at people.`, {
      members: 'One of these groups already contains this group.',
    });
  }

  private requireModerators(moderated: boolean, moderatorCount: number): void {
    if (moderated && moderatorCount === 0) {
      throw validationFailed({ moderators: 'Add at least one moderator, or turn moderation off. Otherwise held messages would wait for nobody.' });
    }
  }

  private async writeLists(tx: Prisma.TransactionClient, groupId: string, lists: ResolvedLists): Promise<void> {
    if (lists.memberMailboxIds && lists.memberGroupIds) {
      await tx.distributionGroupMember.deleteMany({ where: { groupId } });
      await tx.distributionGroupMember.createMany({
        data: [
          ...lists.memberMailboxIds.map((id) => ({ groupId, memberMailboxId: id })),
          ...lists.memberGroupIds.map((id) => ({ groupId, memberGroupId: id })),
        ],
      });
    }
    if (lists.senders) {
      await tx.distributionGroupSender.deleteMany({ where: { groupId } });
      await tx.distributionGroupSender.createMany({ data: lists.senders.map((address) => ({ groupId, address })) });
    }
    if (lists.moderatorIds) {
      await tx.distributionGroupModerator.deleteMany({ where: { groupId } });
      await tx.distributionGroupModerator.createMany({ data: lists.moderatorIds.map((mailboxId) => ({ groupId, mailboxId })) });
    }
  }

  async create(actor: Actor, dto: CreateGroupDto, ctx: AuditContext): Promise<GroupDetailDto> {
    const domain = await this.prisma.domain.findFirst({ where: { AND: [actor.domainWhere(), { id: dto.domainId }] } });
    if (!domain) throw notFound('This domain');
    const local = normalizeLocalPart(dto.localPart, 'alias');
    if (!local.ok) throw validationFailed({ localPart: local.message });
    const address = `${local.value}@${domain.name}`;
    await requireFreeAddress(this.prisma, address);

    const lists = await this.resolve(actor, domain.organizationId, address, {
      members: dto.members ?? [],
      allowedSenders: dto.allowedSenders ?? [],
      moderators: dto.moderators ?? [],
    });
    const moderated = dto.moderated ?? false;
    this.requireModerators(moderated, lists.moderatorIds?.length ?? 0);
    // A new group has no members yet, so it cannot be part of a circle; its
    // nested groups only need to exist.

    const row = await this.prisma.$transaction(async (tx) => {
      const created = await tx.distributionGroup.create({
        data: {
          domainId: domain.id,
          localPart: local.value,
          address,
          name: (dto.name ?? '').trim(),
          senderPolicy: dto.senderPolicy ?? 'organization',
          moderated,
        },
      });
      await this.writeLists(tx, created.id, lists);
      const full = await tx.distributionGroup.findUniqueOrThrow({ where: { id: created.id }, include: this.include });
      await this.audit.record(
        {
          action: 'group.create',
          actor,
          targetType: 'group',
          targetId: created.id,
          target: address,
          organizationId: domain.organizationId,
          details: { senderPolicy: created.senderPolicy, moderated, members: full._count.members },
        },
        ctx,
        tx,
      );
      await this.events.emit(
        'group.created',
        { groupId: created.id, address, senderPolicy: created.senderPolicy, moderated },
        { organizationId: domain.organizationId, domainId: domain.id },
        tx,
      );
      return full;
    });
    return this.detail(row);
  }

  async update(actor: Actor, id: string, dto: UpdateGroupDto, ctx: AuditContext): Promise<GroupDetailDto> {
    const existing = await this.find(actor, id);
    const orgId = existing.domain.organizationId;
    const lists = await this.resolve(actor, orgId, existing.address, dto);
    if (lists.memberGroupIds) await this.checkLoop(existing.id, existing.address, lists.memberGroupIds, orgId);
    const moderated = dto.moderated ?? existing.moderated;
    const moderatorCount = lists.moderatorIds?.length ?? (await this.prisma.distributionGroupModerator.count({ where: { groupId: existing.id } }));
    this.requireModerators(moderated, moderatorCount);

    const data: Prisma.DistributionGroupUpdateInput = {};
    if (dto.name !== undefined) data.name = dto.name.trim();
    if (dto.senderPolicy !== undefined) data.senderPolicy = dto.senderPolicy;
    if (dto.moderated !== undefined) data.moderated = dto.moderated;
    const changed = [
      ...Object.keys(data),
      ...(dto.members ? ['members'] : []),
      ...(dto.allowedSenders ? ['allowedSenders'] : []),
      ...(dto.moderators ? ['moderators'] : []),
    ];

    const row = await this.prisma.$transaction(async (tx) => {
      // Always touched, so updatedAt moves even when only a list changes.
      await tx.distributionGroup.update({ where: { id: existing.id }, data: { ...data, updatedAt: new Date() } });
      await this.writeLists(tx, existing.id, lists);
      const full = await tx.distributionGroup.findUniqueOrThrow({ where: { id: existing.id }, include: this.include });
      await this.audit.record(
        {
          action: 'group.update',
          actor,
          targetType: 'group',
          targetId: existing.id,
          target: existing.address,
          organizationId: orgId,
          details: { changed, senderPolicy: full.senderPolicy, moderated: full.moderated, members: full._count.members },
        },
        ctx,
        tx,
      );
      await this.events.emit(
        'group.updated',
        { groupId: existing.id, address: existing.address, changed, senderPolicy: full.senderPolicy, moderated: full.moderated },
        { organizationId: orgId, domainId: existing.domainId },
        tx,
      );
      return full;
    });
    return this.detail(row);
  }

  async remove(actor: Actor, id: string, ctx: AuditContext): Promise<void> {
    const existing = await this.find(actor, id);
    await this.prisma.$transaction(async (tx) => {
      // Memberships in other groups go with it (ON DELETE CASCADE).
      await tx.distributionGroup.delete({ where: { id: existing.id } });
      await this.audit.record(
        { action: 'group.delete', actor, targetType: 'group', targetId: existing.id, target: existing.address, organizationId: existing.domain.organizationId },
        ctx,
        tx,
      );
      await this.events.emit(
        'group.deleted',
        { groupId: existing.id, address: existing.address },
        { organizationId: existing.domain.organizationId, domainId: existing.domainId },
        tx,
      );
    });
  }

  // --- Moderation ---------------------------------------------------------

  async held(actor: Actor, id: string): Promise<HeldMessageDto[]> {
    const group = await this.find(actor, id);
    return this.moderation.heldFor([group]);
  }

  /** Releases or declines one held message, recording who did it. Used by admins and by moderators in webmail. */
  async decide(
    group: { id: string; address: string; domainId: string; organizationId: string },
    queueId: string,
    decision: 'release' | 'decline',
    by: { actor: Actor } | { mailbox: string },
    ctx: AuditContext,
  ): Promise<void> {
    const entry = await this.moderation.requireHeldFor(group, queueId);
    if (decision === 'release') {
      await this.requireModeratesAll(entry.originalRecipients, group.id, by);
      await this.moderation.release(queueId);
    }
    else await this.moderation.decline(queueId);
    const who = 'actor' in by ? { actor: by.actor } : { actorLabel: by.mailbox };
    await this.audit.record(
      {
        action: decision === 'release' ? 'group.message_release' : 'group.message_decline',
        ...who,
        targetType: 'group',
        targetId: group.id,
        target: group.address,
        organizationId: group.organizationId,
        details: { queueId, sender: entry.sender, subject: entry.subject },
      },
      ctx,
    );
    await this.events.emitQuietly(
      decision === 'release' ? 'group.message_released' : 'group.message_declined',
      { groupId: group.id, address: group.address, queueId, sender: entry.sender },
      { organizationId: group.organizationId, domainId: group.domainId },
    );
  }

  /**
   * Releasing delivers the message to every recipient at once, so a message
   * also held for another moderated group (possibly in another organisation)
   * may only be released by someone who may moderate all of them. Declining
   * stays open to each group's moderators.
   */
  private async requireModeratesAll(recipients: string[], groupId: string, by: { actor: Actor } | { mailbox: string }): Promise<void> {
    const others = await this.prisma.distributionGroup.findMany({
      where: { address: { in: recipients }, moderated: true, id: { not: groupId } },
      select: { id: true },
    });
    if (others.length === 0) return;
    const ids = others.map((g) => g.id);
    const allowed =
      'actor' in by
        ? await this.prisma.distributionGroup.count({ where: { AND: [this.scope(by.actor), { id: { in: ids } }] } })
        : await this.prisma.distributionGroupModerator.count({ where: { groupId: { in: ids }, mailbox: { address: by.mailbox } } });
    if (allowed < ids.length) {
      throw conflict(
        'other_group_moderation',
        'This message was also sent to another moderated group, so only someone who moderates every one of those groups can release it. You can decline it instead.',
      );
    }
  }

  async decideAsAdmin(actor: Actor, id: string, queueId: string, decision: 'release' | 'decline', ctx: AuditContext): Promise<void> {
    const group = await this.find(actor, id);
    await this.decide({ ...group, organizationId: group.domain.organizationId }, queueId, decision, { actor }, ctx);
  }
}
