import { Inject, Injectable } from '@nestjs/common';
import type { AdminRoleKind, Prisma } from '@prisma/client';
import { adminScope } from '../admins/admins.service';
import type { Actor } from '../auth/actor';
import { orgFilter } from '../campaigns/scope';
import { tooManyRequests } from '../common/errors';
import { log } from '../common/logger';
import { type AppConfig, CONFIG } from '../config/config';
import { PrismaService } from '../infra/prisma.service';
import { RedisService } from '../infra/redis.service';
import { CampaignsSwitch } from '../campaigns-switch/campaigns-switch.service';
import { capGroups, escapeLike, MAX_RESULTS, MIN_QUERY_LENGTH, normalizeQuery, PER_TYPE, sortByRank } from './rank';
import type { SearchContextDto, SearchHitDto, SearchQueryDto, SearchResultDto, SearchType } from './search.dto';

/** Searches per administrator per minute. Typing sends one per pause, so this is generous. */
export const SEARCHES_PER_MINUTE = 60;

const MAIL_ROLES: AdminRoleKind[] = ['owner', 'org_admin', 'domain_admin'];
const ADMIN_ROLES: AdminRoleKind[] = ['owner', 'org_admin'];
const CAMPAIGN_ROLES: AdminRoleKind[] = ['owner', 'org_admin', 'campaign_manager'];

type Mode = 'prefix' | 'contains';
type Hit = Omit<SearchHitDto, 'organizationName'>;

interface Found {
  hit: Hit;
  /** Texts the query is ranked against; the first is the title. */
  fields: string[];
}

/** The text filter for one pass: the title starts with the query, or any field contains it. */
function textWhere(mode: Mode, q: string, title: string, others: string[] = []): Record<string, unknown> {
  // Prisma passes the text to ILIKE as it is, so % and _ would be wildcards.
  const text = escapeLike(q);
  if (mode === 'prefix') return { [title]: { startsWith: text, mode: 'insensitive' } };
  return { OR: [title, ...others].map((field) => ({ [field]: { contains: text, mode: 'insensitive' } })) };
}

function notIn(ids: string[]): Record<string, unknown> {
  return ids.length ? { id: { notIn: ids } } : {};
}

/** "sending_list" becomes "Sending list". */
function label(value: string): string {
  const text = value.replace(/_/g, ' ');
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function destinationsText(destinations: string[]): string {
  if (destinations.length === 0) return '';
  const shown = destinations.slice(0, 2).join(', ');
  const more = destinations.length - 2;
  return more > 0 ? `Delivers to ${shown} and ${more} more` : `Delivers to ${shown}`;
}

/**
 * One search across everything the caller administers. Every query is built
 * from the same scope helpers the lists use (Actor's domainWhere and
 * mailboxWhere, the campaigns' orgFilter, the administrators' scope), so a
 * search can never show what the matching list would not.
 */
@Injectable()
export class SearchService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    @Inject(CONFIG) private readonly config: AppConfig,
    private readonly campaignsSwitch: CampaignsSwitch,
  ) {}

  context(): SearchContextDto {
    return { hostname: this.config.hostname };
  }

  /** At most SEARCHES_PER_MINUTE per administrator. Lets the search through if Redis does not answer. */
  async throttle(actor: Actor): Promise<void> {
    let result: { count: number; ttl: number };
    try {
      result = await this.redis.hit(`rl:search:${actor.adminId}`, 60);
    } catch (err) {
      log('warn', 'Search rate limit skipped because Redis did not answer.', { err });
      return;
    }
    if (result.count > SEARCHES_PER_MINUTE) {
      throw tooManyRequests('Too many searches in a minute. Wait a moment and try again.', result.ttl);
    }
  }

  async search(actor: Actor, dto: SearchQueryDto): Promise<SearchResultDto> {
    const q = normalizeQuery(dto.q);
    if (q.length < MIN_QUERY_LENGTH) return { query: q, items: [] };
    const limit = dto.limit ?? MAX_RESULTS;
    const per = Math.min(PER_TYPE, limit);

    const searches: Array<[SearchType, () => Promise<Found[]>]> = [];
    if (actor.hasAnyRole(MAIL_ROLES)) {
      searches.push(
        ['domain', () => this.domains(actor, q, per)],
        ['mailbox', () => this.mailboxes(actor, q, per, false)],
        ['shared_mailbox', () => this.mailboxes(actor, q, per, true)],
        ['alias', () => this.aliases(actor, q, per)],
        ['group', () => this.groups(actor, q, per)],
      );
    }
    if (actor.isOwner) searches.push(['organization', () => this.organizations(actor, q, per)]);
    if (actor.hasAnyRole(ADMIN_ROLES)) searches.push(['admin', () => this.admins(actor, q, per)]);
    // While marketing is off nothing from campaigns is offered (campaign people included).
    const campaignsOn = await this.campaignsSwitch.enabled();
    if (campaignsOn && actor.hasAnyRole(CAMPAIGN_ROLES)) {
      searches.push(
        ['campaign', () => this.campaigns(actor, q, per)],
        ['campaign_list', () => this.lists(actor, q, per)],
        ['workflow', () => this.workflows(actor, q, per)],
        ['template', () => this.templates(actor, q, per)],
        ['sending_domain', () => this.sendingDomains(actor, q, per)],
        ['subscriber', () => this.subscribers(actor, q, per)],
      );
    }

    const groups = await Promise.all(
      searches.map(async ([, run]) => {
        const found = await run();
        return sortByRank(found, q, (f) => f.fields)
          .slice(0, per)
          .map((f) => f.hit);
      }),
    );
    // Administrators come back as one search but two kinds; keep the kinds apart.
    const split = groups.flatMap((group, index) =>
      searches[index]?.[0] === 'admin'
        ? [group.filter((h) => h.type === 'admin'), campaignsOn ? group.filter((h) => h.type === 'person') : []]
        : [group],
    );
    const kept = capGroups(split, limit).flat();
    return { query: q, items: await this.withOrganizationNames(kept) };
  }

  /** Prefix matches on the title first, then anything containing the query, up to `take`. */
  private async twoPass<R extends { id: string }>(take: number, find: (mode: Mode, exclude: string[], take: number) => Promise<R[]>): Promise<R[]> {
    const first = await find('prefix', [], take);
    if (first.length >= take) return first;
    return [...first, ...(await find('contains', first.map((r) => r.id), take - first.length))];
  }

  /** Organisation names in one query. Every id here came from a row the caller may see. */
  private async withOrganizationNames(hits: Hit[]): Promise<SearchHitDto[]> {
    const ids = [...new Set(hits.map((h) => h.organizationId).filter((id): id is string => Boolean(id)))];
    const orgs = ids.length ? await this.prisma.organization.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } }) : [];
    const names = new Map(orgs.map((o) => [o.id, o.name]));
    return hits.map((h) => ({ ...h, organizationName: h.organizationId ? (names.get(h.organizationId) ?? null) : null }));
  }

  /* Mail */

  private async domains(actor: Actor, q: string, take: number): Promise<Found[]> {
    const rows = await this.twoPass(take, (mode, exclude, n) =>
      this.prisma.domain.findMany({
        where: { AND: [actor.domainWhere(), textWhere(mode, q, 'name') as Prisma.DomainWhereInput, notIn(exclude)] },
        orderBy: { name: 'asc' },
        take: n,
      }),
    );
    return rows.map((d) => ({
      fields: [d.name],
      hit: {
        type: 'domain',
        id: d.id,
        title: d.name,
        subtitle: '',
        status: d.suspended ? 'Suspended' : d.verifiedAt ? null : 'Not verified',
        organizationId: d.organizationId,
        parentId: null,
      },
    }));
  }

  private async mailboxes(actor: Actor, q: string, take: number, shared: boolean): Promise<Found[]> {
    const rows = await this.twoPass(take, (mode, exclude, n) =>
      this.prisma.mailbox.findMany({
        where: {
          AND: [actor.mailboxWhere(), { shared }, textWhere(mode, q, 'address', ['displayName']) as Prisma.MailboxWhereInput, notIn(exclude)],
        },
        select: { id: true, address: true, displayName: true, canLogin: true, canSend: true, domain: { select: { organizationId: true } } },
        orderBy: { address: 'asc' },
        take: n,
      }),
    );
    return rows.map((m) => ({
      fields: [m.address, m.displayName],
      hit: {
        type: shared ? 'shared_mailbox' : 'mailbox',
        id: m.id,
        title: m.address,
        subtitle: m.displayName,
        status: shared ? null : !m.canLogin ? 'Blocked' : !m.canSend ? 'Cannot send' : null,
        organizationId: m.domain.organizationId,
        parentId: null,
      },
    }));
  }

  private async aliases(actor: Actor, q: string, take: number): Promise<Found[]> {
    const rows = await this.twoPass(take, (mode, exclude, n) =>
      this.prisma.alias.findMany({
        where: { AND: [actor.aliasWhere(), textWhere(mode, q, 'source') as Prisma.AliasWhereInput, notIn(exclude)] },
        select: { id: true, source: true, localPart: true, destinations: true, domain: { select: { organizationId: true } } },
        orderBy: { source: 'asc' },
        take: n,
      }),
    );
    return rows.map((a) => ({
      fields: [a.source],
      hit: {
        type: 'alias',
        id: a.id,
        title: a.source,
        subtitle: destinationsText(a.destinations),
        status: a.localPart === '' ? 'Catch-all' : null,
        organizationId: a.domain.organizationId,
        parentId: null,
      },
    }));
  }

  private async groups(actor: Actor, q: string, take: number): Promise<Found[]> {
    // Same scope as GroupsService: groups on the domains the caller may see.
    const scope: Prisma.DistributionGroupWhereInput = actor.isOwner ? {} : { domain: actor.domainWhere() };
    const rows = await this.twoPass(take, (mode, exclude, n) =>
      this.prisma.distributionGroup.findMany({
        where: { AND: [scope, textWhere(mode, q, 'address', ['name']) as Prisma.DistributionGroupWhereInput, notIn(exclude)] },
        select: { id: true, address: true, name: true, moderated: true, domain: { select: { organizationId: true } } },
        orderBy: { address: 'asc' },
        take: n,
      }),
    );
    return rows.map((g) => ({
      fields: [g.address, g.name],
      hit: {
        type: 'group',
        id: g.id,
        title: g.address,
        subtitle: g.name,
        status: g.moderated ? 'Moderated' : null,
        organizationId: g.domain.organizationId,
        parentId: null,
      },
    }));
  }

  /* Server and access */

  private async organizations(actor: Actor, q: string, take: number): Promise<Found[]> {
    const rows = await this.twoPass(take, (mode, exclude, n) =>
      this.prisma.organization.findMany({
        where: { AND: [actor.orgWhere(), textWhere(mode, q, 'name', ['slug']) as Prisma.OrganizationWhereInput, notIn(exclude)] },
        orderBy: { name: 'asc' },
        take: n,
      }),
    );
    return rows.map((o) => ({
      fields: [o.name, o.slug],
      hit: {
        type: 'organization',
        id: o.id,
        title: o.name,
        subtitle: o.slug,
        status: o.suspended ? 'Suspended' : null,
        organizationId: o.id,
        parentId: null,
      },
    }));
  }

  private async admins(actor: Actor, q: string, take: number): Promise<Found[]> {
    const rows = await this.twoPass(take, (mode, exclude, n) =>
      this.prisma.admin.findMany({
        where: { AND: [adminScope(actor), textWhere(mode, q, 'email', ['name']) as Prisma.AdminWhereInput, notIn(exclude)] },
        select: { id: true, email: true, name: true, disabled: true, roles: { select: { role: true, organizationId: true } } },
        orderBy: { email: 'asc' },
        take: n,
      }),
    );
    return rows.map((a) => {
      const orgs = [...new Set(a.roles.map((r) => r.organizationId).filter((id): id is string => Boolean(id)))];
      const campaignOnly = a.roles.length > 0 && a.roles.every((r) => r.role === 'campaign_manager');
      return {
        fields: [a.email, a.name],
        hit: {
          type: campaignOnly ? 'person' : 'admin',
          id: a.id,
          title: a.email,
          subtitle: a.name,
          status: a.disabled ? 'Disabled' : null,
          organizationId: orgs.length === 1 ? (orgs[0] ?? null) : null,
          parentId: null,
        },
      } satisfies Found;
    });
  }

  /* Campaigns: the same organisation filter as the campaign lists. */

  private async campaigns(actor: Actor, q: string, take: number): Promise<Found[]> {
    const rows = await this.twoPass(take, (mode, exclude, n) =>
      this.prisma.campaign.findMany({
        where: { AND: [orgFilter(actor), textWhere(mode, q, 'name', ['subject']) as Prisma.CampaignWhereInput, notIn(exclude)] },
        select: { id: true, name: true, subject: true, status: true, organizationId: true },
        orderBy: { name: 'asc' },
        take: n,
      }),
    );
    return rows.map((c) => ({
      fields: [c.name, c.subject],
      hit: { type: 'campaign', id: c.id, title: c.name, subtitle: c.subject, status: label(c.status), organizationId: c.organizationId, parentId: null },
    }));
  }

  private async lists(actor: Actor, q: string, take: number): Promise<Found[]> {
    const rows = await this.twoPass(take, (mode, exclude, n) =>
      this.prisma.campaignList.findMany({
        where: { AND: [orgFilter(actor), textWhere(mode, q, 'name') as Prisma.CampaignListWhereInput, notIn(exclude)] },
        select: { id: true, name: true, description: true, organizationId: true },
        orderBy: { name: 'asc' },
        take: n,
      }),
    );
    return rows.map((l) => ({
      fields: [l.name],
      hit: { type: 'campaign_list', id: l.id, title: l.name, subtitle: l.description, status: null, organizationId: l.organizationId, parentId: null },
    }));
  }

  private async workflows(actor: Actor, q: string, take: number): Promise<Found[]> {
    const rows = await this.twoPass(take, (mode, exclude, n) =>
      this.prisma.campaignWorkflow.findMany({
        where: { AND: [orgFilter(actor), textWhere(mode, q, 'name') as Prisma.CampaignWorkflowWhereInput, notIn(exclude)] },
        select: { id: true, name: true, description: true, status: true, organizationId: true },
        orderBy: { name: 'asc' },
        take: n,
      }),
    );
    return rows.map((w) => ({
      fields: [w.name],
      hit: { type: 'workflow', id: w.id, title: w.name, subtitle: w.description, status: label(w.status), organizationId: w.organizationId, parentId: null },
    }));
  }

  private async templates(actor: Actor, q: string, take: number): Promise<Found[]> {
    const rows = await this.twoPass(take, (mode, exclude, n) =>
      this.prisma.campaignTemplate.findMany({
        where: { AND: [orgFilter(actor), textWhere(mode, q, 'name', ['subject']) as Prisma.CampaignTemplateWhereInput, notIn(exclude)] },
        select: { id: true, name: true, subject: true, organizationId: true },
        orderBy: { name: 'asc' },
        take: n,
      }),
    );
    return rows.map((t) => ({
      fields: [t.name, t.subject],
      hit: { type: 'template', id: t.id, title: t.name, subtitle: t.subject, status: null, organizationId: t.organizationId, parentId: null },
    }));
  }

  private async sendingDomains(actor: Actor, q: string, take: number): Promise<Found[]> {
    const rows = await this.twoPass(take, (mode, exclude, n) =>
      this.prisma.campaignSendingDomain.findMany({
        where: { AND: [orgFilter(actor), textWhere(mode, q, 'name') as Prisma.CampaignSendingDomainWhereInput, notIn(exclude)] },
        select: { id: true, name: true, verifiedAt: true, organizationId: true },
        orderBy: { name: 'asc' },
        take: n,
      }),
    );
    return rows.map((s) => ({
      fields: [s.name],
      hit: {
        type: 'sending_domain',
        id: s.id,
        title: s.name,
        subtitle: '',
        status: s.verifiedAt ? null : 'Not verified',
        organizationId: s.organizationId,
        parentId: null,
      },
    }));
  }

  private async subscribers(actor: Actor, q: string, take: number): Promise<Found[]> {
    const rows = await this.twoPass(take, (mode, exclude, n) =>
      this.prisma.campaignSubscriber.findMany({
        where: { AND: [orgFilter(actor), textWhere(mode, q, 'email', ['name']) as Prisma.CampaignSubscriberWhereInput, notIn(exclude)] },
        select: { id: true, email: true, name: true, status: true, organizationId: true, listId: true, list: { select: { name: true } } },
        orderBy: { email: 'asc' },
        take: n,
      }),
    );
    return rows.map((s) => ({
      fields: [s.email, s.name],
      hit: {
        type: 'subscriber',
        id: s.id,
        title: s.email,
        subtitle: [s.name, `List: ${s.list.name}`].filter(Boolean).join(' · '),
        status: label(s.status),
        organizationId: s.organizationId,
        parentId: s.listId,
      },
    }));
  }
}
