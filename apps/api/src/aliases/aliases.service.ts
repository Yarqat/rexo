import { Injectable } from '@nestjs/common';
import type { Alias, Prisma } from '@prisma/client';
import { AuditService, type AuditContext } from '../audit/audit.service';
import type { Actor } from '../auth/actor';
import { badRequest, conflict, notFound, unprocessable, validationFailed } from '../common/errors';
import { normalizeDomainName, normalizeEmailAddress, normalizeLocalPart } from '../common/names';
import { pageOf, paging } from '../common/pagination.dto';
import { PrismaService } from '../infra/prisma.service';
import { type AliasWorld, findAliasLoop } from './alias-loop';
import type { AliasDto, AliasListDto, AliasListQueryDto, CreateAliasDto } from './aliases.dto';

function toDto(row: Alias): AliasDto {
  return {
    id: row.id,
    domainId: row.domainId,
    source: row.source,
    destinations: row.destinations,
    catchAll: row.localPart === '',
    createdAt: row.createdAt,
  };
}

/**
 * Works out the local part from what the caller sent. Returns '' for a
 * catch-all. Throws a field error when the source names another domain.
 */
export function parseAliasSource(
  input: { source?: string; localPart?: string },
  domainName: string,
): { localPart: string; catchAll: boolean } {
  const raw = (input.source ?? input.localPart ?? '').trim().toLowerCase();
  const field = input.source !== undefined ? 'source' : 'localPart';
  if (!raw) throw validationFailed({ source: 'Enter the alias address.' });

  let local = raw;
  const at = raw.lastIndexOf('@');
  if (at !== -1) {
    const domain = normalizeDomainName(raw.slice(at + 1));
    if (!domain.ok || domain.value !== domainName) {
      throw validationFailed({ [field]: `The alias must be an address at ${domainName}.` });
    }
    local = raw.slice(0, at);
  }
  if (local === '' || local === '*') return { localPart: '', catchAll: true };

  const normalised = normalizeLocalPart(local, 'alias');
  if (!normalised.ok) throw validationFailed({ [field]: normalised.message });
  return { localPart: normalised.value, catchAll: false };
}

@Injectable()
export class AliasesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  async list(actor: Actor, query: AliasListQueryDto): Promise<AliasListDto> {
    const p = paging(query);
    const filters: Prisma.AliasWhereInput[] = [actor.aliasWhere()];
    if (query.domainId) filters.push({ domainId: query.domainId });
    if (query.organizationId) filters.push({ domain: { organizationId: query.organizationId } });
    if (p.q) {
      const q = p.q.toLowerCase();
      filters.push({ OR: [{ source: { contains: q } }, { destinations: { has: q } }] });
    }
    const where: Prisma.AliasWhereInput = { AND: filters };
    const [rows, total] = await Promise.all([
      this.prisma.alias.findMany({ where, orderBy: { source: 'asc' }, skip: p.skip, take: p.take }),
      this.prisma.alias.count({ where }),
    ]);
    return pageOf(rows.map(toDto), total, p);
  }

  private world(): AliasWorld {
    return {
      aliasDestinations: async (address) =>
        (await this.prisma.alias.findUnique({ where: { source: address }, select: { destinations: true } }))
          ?.destinations ?? null,
      mailboxExists: async (address) => (await this.prisma.mailbox.count({ where: { address } })) > 0,
      catchAllDestinations: async (domain) =>
        (
          await this.prisma.alias.findFirst({
            where: { source: `@${domain}`, domain: { catchAllEnabled: true } },
            select: { destinations: true },
          })
        )?.destinations ?? null,
    };
  }

  /**
   * Every destination must be a mailbox or an alias in the alias's own
   * organisation; a catch-all may only deliver to a mailbox there.
   *
   * Forwarding to other servers waits for sender rewriting (SRS): without it
   * the receiving server sees mail from someone else's domain arriving from
   * this server's address, SPF fails, and this server's reputation suffers.
   * Addresses in another organisation on this server get the same answer as
   * outside addresses, so a tenant cannot learn which domains are hosted here.
   *
   * Aliases saved before this rule keep working and stay listed; only new
   * ones are checked.
   */
  private async requireLocalDestinations(destinations: string[], organizationId: string, catchAll: boolean): Promise<void> {
    const [mailboxes, aliases] = await Promise.all([
      this.prisma.mailbox.findMany({
        where: { address: { in: destinations }, domain: { organizationId } },
        select: { address: true },
      }),
      this.prisma.alias.findMany({
        where: { source: { in: destinations }, localPart: { not: '' }, domain: { organizationId } },
        select: { source: true },
      }),
    ]);
    const mailboxSet = new Set(mailboxes.map((m) => m.address));
    const aliasSet = new Set(aliases.map((a) => a.source));

    for (const address of destinations) {
      if (mailboxSet.has(address)) continue;
      if (aliasSet.has(address)) {
        if (!catchAll) continue;
        throw unprocessable(
          'catch_all_needs_mailbox',
          `A catch-all can only deliver to a mailbox in this organisation, and ${address} is an alias. Point the catch-all at one of the mailboxes that alias forwards to.`,
          { destinations: `${address} is an alias. A catch-all can only deliver to a mailbox.` },
        );
      }

      const domainName = address.slice(address.lastIndexOf('@') + 1);
      const ownDomain = (await this.prisma.domain.count({ where: { name: domainName, organizationId } })) > 0;
      if (ownDomain) {
        const what = catchAll ? 'mailbox' : 'mailbox or alias';
        throw unprocessable(
          'destination_not_found',
          `${address} does not exist. Create the ${what} first, then point the ${catchAll ? 'catch-all' : 'alias'} at it.`,
          { destinations: `${address} is not a ${what} yet.` },
        );
      }
      throw unprocessable(
        'destination_not_local',
        `Rexo.email cannot forward to ${address} yet. Forwarding to addresses on other servers arrives in a later release. Until then, an alias can only deliver to mailboxes and aliases in this organisation.`,
        { destinations: `${address} is not a mailbox or alias in this organisation. Forwarding to addresses on other servers arrives in a later release.` },
      );
    }
  }

  async create(actor: Actor, dto: CreateAliasDto, ctx: AuditContext): Promise<AliasDto> {
    const domain = await this.prisma.domain.findFirst({
      where: { AND: [actor.domainWhere(), { id: dto.domainId }] },
    });
    if (!domain) throw notFound('This domain');
    if (dto.source !== undefined && dto.localPart !== undefined) {
      throw validationFailed({ source: 'Send either source or localPart, not both.' });
    }

    const parsed = parseAliasSource(dto, domain.name);
    if (parsed.catchAll && !domain.catchAllEnabled) {
      throw badRequest(
        'catch_all_disabled',
        `Catch-all addresses are turned off for ${domain.name}. A catch-all accepts mail for every address that does not exist, which attracts a lot of spam. If you still want one, turn on catch-all in the domain's settings first.`,
        { source: 'Catch-all is turned off for this domain.' },
      );
    }
    const source = `${parsed.localPart}@${domain.name}`;

    const destinations: string[] = [];
    for (const raw of dto.destinations) {
      const address = normalizeEmailAddress(raw);
      if (!address.ok) throw validationFailed({ destinations: address.message });
      if (!destinations.includes(address.value)) destinations.push(address.value);
    }
    if (destinations.includes(source)) {
      throw validationFailed({ destinations: 'An alias cannot forward to itself.' });
    }

    const [aliasTaken, mailboxTaken, groupTaken] = await Promise.all([
      this.prisma.alias.count({ where: { source } }),
      parsed.catchAll ? Promise.resolve(0) : this.prisma.mailbox.count({ where: { address: source } }),
      parsed.catchAll ? Promise.resolve(0) : this.prisma.distributionGroup.count({ where: { address: source } }),
    ]);
    if (aliasTaken > 0) {
      throw conflict(
        'address_taken',
        parsed.catchAll ? `${domain.name} already has a catch-all.` : `${source} is already an alias.`,
        { source: 'This alias already exists.' },
      );
    }
    if (mailboxTaken > 0) {
      throw conflict('address_taken', `${source} is already a mailbox, so it cannot also be an alias.`, {
        source: 'This address is already a mailbox.',
      });
    }
    if (groupTaken > 0) {
      throw conflict('address_taken', `${source} is already a group, so it cannot also be an alias.`, {
        source: 'This address is already a group.',
      });
    }

    await this.requireLocalDestinations(destinations, domain.organizationId, parsed.catchAll);

    const loop = await findAliasLoop(source, destinations, this.world());
    if (loop) {
      throw badRequest(
        'alias_loop',
        `This alias would send mail in a circle: ${loop.join(' → ')}. Change the destinations so the chain ends at a real mailbox.`,
        { destinations: 'These destinations lead back to the alias itself.' },
      );
    }

    const row = await this.prisma.$transaction(async (tx) => {
      const created = await tx.alias.create({
        data: { domainId: domain.id, localPart: parsed.localPart, source, destinations },
      });
      await this.audit.record(
        {
          action: 'alias.create',
          actor,
          targetType: 'alias',
          targetId: created.id,
          target: created.source,
          organizationId: domain.organizationId,
          details: { destinations, catchAll: parsed.catchAll },
        },
        ctx,
        tx,
      );
      return created;
    });
    return toDto(row);
  }

  async remove(actor: Actor, id: string, ctx: AuditContext): Promise<void> {
    const existing = await this.prisma.alias.findFirst({
      where: { AND: [actor.aliasWhere(), { id }] },
      include: { domain: { select: { organizationId: true } } },
    });
    if (!existing) throw notFound('This alias');
    await this.prisma.$transaction(async (tx) => {
      await tx.alias.delete({ where: { id: existing.id } });
      await this.audit.record(
        { action: 'alias.delete', actor, targetType: 'alias', targetId: existing.id, target: existing.source, organizationId: existing.domain.organizationId },
        ctx,
        tx,
      );
    });
  }
}
