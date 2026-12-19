import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import type { AiDomainSetting, AiProvider, Prisma } from '@prisma/client';
import { type AuditContext, AuditService } from '../audit/audit.service';
import type { Actor } from '../auth/actor';
import { SecretBox } from '../common/crypto';
import { conflict, forbidden, notFound, validationFailed } from '../common/errors';
import { pageOf, paging } from '../common/pagination.dto';
import { type AppConfig, CONFIG } from '../config/config';
import { EventsService } from '../events/events.service';
import { PrismaService } from '../infra/prisma.service';
import {
  AI_LIMITS,
  type AiCatalogDto,
  type AiDomainDto,
  type AiDomainListDto,
  type AiDomainListQueryDto,
  type AiLimitsDto,
  type AiModelListDto,
  type AiOrgLimitsDto,
  type AiProviderDto,
  type AiProviderListDto,
  type AiProviderListQueryDto,
  type AiTestResultDto,
  type AiUsageDto,
  type AiUsageQueryDto,
  type CreateAiProviderDto,
  type CreateExampleReplyDto,
  type CreateSavedAnswerDto,
  type ExampleReplyDto,
  type ExampleReplyListDto,
  type SavedAnswerDto,
  type SavedAnswerListDto,
  type UpdateAiDomainDto,
  type UpdateAiLimitsDto,
  type UpdateAiProviderDto,
  type UpdateExampleReplyDto,
  type UpdateOrgAiLimitsDto,
  type UpdateSavedAnswerDto,
} from './ai.dto';
import { AiUsageService, DEFAULT_LIMITS_KEY, monthLabel, monthStart } from './ai-usage.service';
import { checkBaseUrl } from './net-guard';
import { catalog, isProviderKind, PROVIDERS, type ProviderKind } from './providers/catalog';
import { AiProviderError } from './providers/errors';
import { createAdapter } from './providers/factory';
import type { AdapterConfig } from './providers/types';

type Db = PrismaService | Prisma.TransactionClient;

const NOTHING: string[] = [];

interface DomainRef {
  id: string;
  name: string;
  organizationId: string;
}

/**
 * Limits as written to the audit log and events. The token figure is named
 * `usageCapPerMonth` because log redaction hides any key containing "token".
 */
function limitDetails(limits: { monthlyRequests: number | null; monthlyTokens: number | null }): Record<string, number | null> {
  return { requestsPerMonth: limits.monthlyRequests, usageCapPerMonth: limits.monthlyTokens };
}

/** SecretBox purpose for one provider's key, so a ciphertext copied to another row cannot be opened there. */
const keyPurpose = (providerId: string): string => `ai-provider-key:${providerId}`;

function last4(key: string): string {
  return key.length >= 8 ? key.slice(-4) : '';
}

/** Organisations a domain administrator works in (their domains' organisations). */
function domainAdminOrgIds(actor: Actor): string[] {
  return [...new Set(actor.roles.filter((r) => r.role === 'domain_admin' && r.organizationId).map((r) => r.organizationId as string))];
}

/**
 * Provider credentials, per-domain settings and training, limits and usage
 * for the admin panel. Every read and write is scoped to what the caller
 * administers, in the database query itself.
 */
@Injectable()
export class AiService {
  private readonly box: SecretBox;

  constructor(
    @Inject(CONFIG) config: AppConfig,
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly events: EventsService,
    private readonly usage: AiUsageService,
  ) {
    this.box = new SecretBox(config.secretKey);
  }

  /* ------------------------------- Helpers ------------------------------- */

  /** Providers the caller can see: server-wide ones, and those of organisations they work in. */
  private providerWhere(actor: Actor): Prisma.AiProviderWhereInput {
    if (actor.isOwner) return {};
    const orgs = [...new Set([...actor.orgIds, ...domainAdminOrgIds(actor)])];
    return { OR: [{ organizationId: null }, { organizationId: { in: orgs.length ? orgs : NOTHING } }] };
  }

  /** Providers the caller may change: any for the owner, their organisations' own for an organisation administrator. */
  private providerManageWhere(actor: Actor): Prisma.AiProviderWhereInput {
    if (actor.isOwner) return {};
    return { organizationId: { in: actor.orgIds.length ? actor.orgIds : NOTHING } };
  }

  private canManageProvider(actor: Actor, provider: Pick<AiProvider, 'organizationId'>): boolean {
    return actor.isOwner || (provider.organizationId !== null && actor.orgIds.includes(provider.organizationId));
  }

  private canManageDomain(actor: Actor, domain: DomainRef): boolean {
    return actor.isOwner || actor.orgIds.includes(domain.organizationId);
  }

  private async findDomain(actor: Actor, id: string): Promise<DomainRef> {
    const domain = await this.prisma.domain.findFirst({
      where: { AND: [actor.domainWhere(), { id }] },
      select: { id: true, name: true, organizationId: true },
    });
    if (!domain) throw notFound('This domain');
    return domain;
  }

  private async findProvider(actor: Actor, id: string, manage: boolean): Promise<AiProvider> {
    const row = await this.prisma.aiProvider.findFirst({
      where: { AND: [manage ? this.providerManageWhere(actor) : this.providerWhere(actor), { id }] },
    });
    if (!row) throw notFound('This provider');
    return row;
  }

  /** The decrypted key, for one call to the provider. Never stored or returned. */
  decryptKey(row: Pick<AiProvider, 'id' | 'apiKeyEnc'>): string | null {
    return row.apiKeyEnc ? this.box.open(keyPurpose(row.id), row.apiKeyEnc) : null;
  }

  /** What an adapter needs for this provider. Organisation-owned providers may only reach public addresses. */
  adapterConfig(row: AiProvider): AdapterConfig {
    if (!isProviderKind(row.kind)) throw new AiProviderError('request_rejected');
    return { kind: row.kind, apiKey: this.decryptKey(row), baseUrl: row.baseUrl, publicOnly: row.organizationId !== null };
  }

  private providerDto(actor: Actor, row: AiProvider, domainsUsing: number): AiProviderDto {
    const manage = this.canManageProvider(actor, row);
    const info = isProviderKind(row.kind) ? PROVIDERS[row.kind] : null;
    return {
      id: row.id,
      organizationId: row.organizationId,
      kind: row.kind as ProviderKind,
      name: row.name,
      baseUrl: manage ? row.baseUrl : null,
      keySet: row.apiKeyEnc !== null,
      keyLast4: manage ? row.apiKeyLast4 || null : null,
      selfHosted: info?.selfHosted ?? false,
      canManage: manage,
      domainsUsing,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }

  private async domainsUsing(actor: Actor, providerIds: string[]): Promise<Map<string, number>> {
    if (providerIds.length === 0) return new Map();
    const visible = await this.prisma.domain.findMany({ where: actor.domainWhere(), select: { id: true } });
    const rows = await this.prisma.aiDomainSetting.groupBy({
      by: ['providerId'],
      where: { providerId: { in: providerIds }, domainId: { in: visible.map((d) => d.id) } },
      _count: { _all: true },
    });
    return new Map(rows.map((r) => [r.providerId as string, r._count._all]));
  }

  /* -------------------------------- Catalog ------------------------------- */

  catalog(): AiCatalogDto {
    return {
      items: catalog().map((p) => ({
        kind: p.kind,
        label: p.label,
        needsBaseUrl: p.needsBaseUrl,
        needsKey: p.needsKey,
        listsModels: p.listsModels,
        selfHosted: p.selfHosted,
        suggestions: p.suggestions,
        docsUrl: p.docsUrl,
        baseUrlHelp: p.baseUrlHelp ?? null,
        modelHelp: p.modelHelp ?? null,
      })),
    };
  }

  /* ------------------------------- Providers ------------------------------ */

  async listProviders(actor: Actor, query: AiProviderListQueryDto): Promise<AiProviderListDto> {
    const rows = await this.prisma.aiProvider.findMany({
      where: {
        AND: [
          this.providerWhere(actor),
          // One organisation's view: its own providers and the server-wide ones it can use.
          query.organizationId ? { OR: [{ organizationId: null }, { organizationId: query.organizationId }] } : {},
        ],
      },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    const using = await this.domainsUsing(actor, rows.map((r) => r.id));
    return { items: rows.map((r) => this.providerDto(actor, r, using.get(r.id) ?? 0)) };
  }

  private async resolveProviderOrg(actor: Actor, requested: string | null | undefined): Promise<string | null> {
    if (actor.isOwner) {
      if (!requested) return null;
      const org = await this.prisma.organization.findUnique({ where: { id: requested }, select: { id: true } });
      if (!org) throw validationFailed({ organizationId: 'Choose an organisation that exists.' });
      return org.id;
    }
    if (requested) {
      if (!actor.orgIds.includes(requested)) throw validationFailed({ organizationId: 'Choose one of your organisations.' });
      return requested;
    }
    if (actor.orgIds.length === 1) return actor.orgIds[0] as string;
    throw validationFailed({ organizationId: 'Choose which organisation this provider is for.' });
  }

  private async validateConnection(
    kind: ProviderKind,
    fields: { apiKey: string | null; baseUrl: string | null },
    publicOnly: boolean,
  ): Promise<void> {
    const info = PROVIDERS[kind];
    if (info.needsKey && !fields.apiKey) throw validationFailed({ apiKey: `Enter the API key from ${info.label}.` });
    if (info.needsBaseUrl) {
      if (!fields.baseUrl) throw validationFailed({ baseUrl: 'Enter the address of the server.' });
      const problem = await checkBaseUrl(fields.baseUrl, publicOnly);
      if (problem) throw validationFailed({ baseUrl: problem });
    } else if (fields.baseUrl) {
      throw validationFailed({ baseUrl: `${info.label} has a fixed address. Leave this empty.` });
    }
  }

  async createProvider(actor: Actor, dto: CreateAiProviderDto, ctx: AuditContext): Promise<AiProviderDto> {
    const organizationId = await this.resolveProviderOrg(actor, dto.organizationId);
    const name = dto.name.trim();
    if (!name) throw validationFailed({ name: 'Enter a name for this provider.' });
    const apiKey = dto.apiKey?.trim() || null;
    const baseUrl = dto.baseUrl?.trim() || null;
    await this.validateConnection(dto.kind, { apiKey, baseUrl }, organizationId !== null);

    const id = randomUUID();
    const row = await this.prisma.$transaction(async (tx) => {
      const created = await tx.aiProvider.create({
        data: {
          id,
          organizationId,
          kind: dto.kind,
          name,
          apiKeyEnc: apiKey ? this.box.seal(keyPurpose(id), apiKey) : null,
          apiKeyLast4: apiKey ? last4(apiKey) : null,
          baseUrl,
        },
      });
      await this.audit.record(
        {
          action: 'ai.provider.create',
          actor,
          targetType: 'ai_provider',
          targetId: id,
          target: name,
          organizationId,
          details: { kind: dto.kind, scope: organizationId ? 'organization' : 'server', keyProvided: apiKey !== null },
        },
        ctx,
        tx,
      );
      await this.events.emit('ai.provider_added', { providerId: id, kind: dto.kind, name }, { organizationId }, tx);
      return created;
    });
    return this.providerDto(actor, row, 0);
  }

  async updateProvider(actor: Actor, id: string, dto: UpdateAiProviderDto, ctx: AuditContext): Promise<AiProviderDto> {
    const existing = await this.findProvider(actor, id, true);
    const kind = existing.kind as ProviderKind;
    const data: Prisma.AiProviderUpdateInput = {};
    const changed: string[] = [];
    if (dto.name !== undefined) {
      const name = dto.name.trim();
      if (!name) throw validationFailed({ name: 'Enter a name for this provider.' });
      data.name = name;
      changed.push('name');
    }
    let apiKey = this.decryptKey(existing);
    if (dto.apiKey !== undefined) {
      apiKey = dto.apiKey.trim() || null;
      data.apiKeyEnc = apiKey ? this.box.seal(keyPurpose(id), apiKey) : null;
      data.apiKeyLast4 = apiKey ? last4(apiKey) : null;
      changed.push('key');
    }
    let baseUrl = existing.baseUrl;
    if (dto.baseUrl !== undefined) {
      baseUrl = dto.baseUrl.trim() || null;
      // The stored key only ever goes to the address it was entered for:
      // otherwise whoever may edit the address could send it to a server of
      // their own.
      if (baseUrl !== existing.baseUrl && dto.apiKey === undefined && existing.apiKeyEnc) {
        throw validationFailed({ apiKey: 'Enter the key again when you change the address. The saved key is only sent to the address it was saved for.' });
      }
      data.baseUrl = baseUrl;
      changed.push('address');
    }
    await this.validateConnection(kind, { apiKey, baseUrl }, existing.organizationId !== null);

    const row = await this.prisma.$transaction(async (tx) => {
      const updated = await tx.aiProvider.update({ where: { id }, data });
      await this.audit.record(
        {
          action: 'ai.provider.update',
          actor,
          targetType: 'ai_provider',
          targetId: id,
          target: updated.name,
          organizationId: existing.organizationId,
          details: { changed },
        },
        ctx,
        tx,
      );
      await this.events.emit('ai.provider_changed', { providerId: id, kind, changed }, { organizationId: existing.organizationId }, tx);
      return updated;
    });
    const using = await this.domainsUsing(actor, [id]);
    return this.providerDto(actor, row, using.get(id) ?? 0);
  }

  /** Deleting a provider switches AI off on every domain that used it. */
  async deleteProvider(actor: Actor, id: string, ctx: AuditContext): Promise<void> {
    const existing = await this.findProvider(actor, id, true);
    await this.prisma.$transaction(async (tx) => {
      const affected = await tx.aiDomainSetting.findMany({ where: { providerId: id }, select: { domainId: true, enabled: true } });
      const wereOn = affected.filter((s) => s.enabled).map((s) => s.domainId);
      const domains = await tx.domain.findMany({ where: { id: { in: wereOn } }, select: { id: true, name: true, organizationId: true } });
      for (const domain of domains) {
        await this.events.emit(
          'ai.domain_disabled',
          { domain: domain.name, changed: ['provider'], enabled: false, reason: 'provider_removed' },
          { organizationId: domain.organizationId, domainId: domain.id },
          tx,
        );
      }
      await tx.aiDomainSetting.updateMany({ where: { providerId: id }, data: { enabled: false, providerId: null } });
      await tx.aiProvider.delete({ where: { id } });
      await this.audit.record(
        {
          action: 'ai.provider.delete',
          actor,
          targetType: 'ai_provider',
          targetId: id,
          target: existing.name,
          organizationId: existing.organizationId,
          details: { kind: existing.kind, domainsTurnedOff: affected.length },
        },
        ctx,
        tx,
      );
      await this.events.emit('ai.provider_removed', { providerId: id, kind: existing.kind, domainsTurnedOff: affected.length }, { organizationId: existing.organizationId }, tx);
    });
  }

  async testProvider(actor: Actor, id: string, model: string | undefined): Promise<AiTestResultDto> {
    const row = await this.findProvider(actor, id, true);
    try {
      const adapter = createAdapter(this.adapterConfig(row));
      const result = await adapter.testConnection(model?.trim() || undefined, AbortSignal.timeout(30_000));
      const count = result.models?.length;
      return {
        ok: true,
        code: null,
        message:
          count === undefined
            ? 'Connected. The provider answered a short test request.'
            : `Connected. The provider lists ${count} model${count === 1 ? '' : 's'}.`,
        models: result.models,
      };
    } catch (err) {
      const error = err instanceof AiProviderError ? err : new AiProviderError('provider_down');
      if (error.code === 'model_not_found' && !model && !PROVIDERS[row.kind as ProviderKind]?.listsModels) {
        return { ok: false, code: 'model_needed', message: 'Type a deployment name to test with.', models: null };
      }
      return { ok: false, code: error.code, message: error.message, models: null };
    }
  }

  async models(actor: Actor, id: string): Promise<AiModelListDto> {
    const row = await this.findProvider(actor, id, false);
    const info = PROVIDERS[row.kind as ProviderKind];
    const suggestions = info?.suggestions ?? [];
    if (!info?.listsModels) return { live: false, models: [], suggestions, message: null };
    try {
      const models = (await createAdapter(this.adapterConfig(row)).listModels(AbortSignal.timeout(20_000))) ?? [];
      return { live: true, models, suggestions, message: null };
    } catch (err) {
      const error = err instanceof AiProviderError ? err : new AiProviderError('provider_down');
      return { live: false, models: [], suggestions, message: error.message };
    }
  }

  /* -------------------------------- Domains ------------------------------- */

  private async domainDtos(actor: Actor, domains: DomainRef[]): Promise<AiDomainDto[]> {
    const ids = domains.map((d) => d.id);
    const [settings, answers, examples] = await Promise.all([
      this.prisma.aiDomainSetting.findMany({ where: { domainId: { in: ids } }, include: { provider: true } }),
      this.prisma.aiSavedAnswer.groupBy({ by: ['domainId'], where: { domainId: { in: ids } }, _count: { _all: true } }),
      this.prisma.aiExampleReply.groupBy({ by: ['domainId'], where: { domainId: { in: ids } }, _count: { _all: true } }),
    ]);
    const byDomain = new Map(settings.map((s) => [s.domainId, s]));
    const answerCounts = new Map(answers.map((a) => [a.domainId, a._count._all]));
    const exampleCounts = new Map(examples.map((e) => [e.domainId, e._count._all]));
    return domains.map((domain) => {
      const s = byDomain.get(domain.id);
      const provider = s?.provider ?? null;
      const info = provider && isProviderKind(provider.kind) ? PROVIDERS[provider.kind] : null;
      return {
        domainId: domain.id,
        domainName: domain.name,
        organizationId: domain.organizationId,
        enabled: !!(s?.enabled && provider),
        providerId: provider?.id ?? null,
        provider: provider
          ? { id: provider.id, name: provider.name, kind: provider.kind as ProviderKind, label: info?.label ?? provider.kind, selfHosted: info?.selfHosted ?? false }
          : null,
        model: s?.model ?? '',
        learnFromSent: s?.learnFromSent ?? false,
        learnFromSentCount: s?.learnFromSentCount ?? 10,
        tone: s?.tone ?? '',
        signature: s?.signature ?? '',
        counts: { savedAnswers: answerCounts.get(domain.id) ?? 0, examples: exampleCounts.get(domain.id) ?? 0 },
        canManage: this.canManageDomain(actor, domain),
        updatedAt: s?.updatedAt ?? null,
      };
    });
  }

  async listDomains(actor: Actor, query: AiDomainListQueryDto): Promise<AiDomainListDto> {
    const p = paging(query);
    const where: Prisma.DomainWhereInput = {
      AND: [
        actor.domainWhere(),
        query.organizationId ? { organizationId: query.organizationId } : {},
        p.q ? { name: { contains: p.q.toLowerCase() } } : {},
      ],
    };
    const [rows, total] = await Promise.all([
      this.prisma.domain.findMany({ where, select: { id: true, name: true, organizationId: true }, orderBy: { name: 'asc' }, skip: p.skip, take: p.take }),
      this.prisma.domain.count({ where }),
    ]);
    return pageOf(await this.domainDtos(actor, rows), total, p);
  }

  async getDomain(actor: Actor, domainId: string): Promise<AiDomainDto> {
    const domain = await this.findDomain(actor, domainId);
    return (await this.domainDtos(actor, [domain]))[0] as AiDomainDto;
  }

  async updateDomain(actor: Actor, domainId: string, dto: UpdateAiDomainDto, ctx: AuditContext): Promise<AiDomainDto> {
    const domain = await this.findDomain(actor, domainId);
    const switching =
      dto.enabled !== undefined ||
      dto.providerId !== undefined ||
      dto.model !== undefined ||
      dto.learnFromSent !== undefined ||
      dto.learnFromSentCount !== undefined;
    if (switching && !this.canManageDomain(actor, domain)) {
      throw forbidden(
        "Only the server owner or the organisation's administrator can switch AI drafting on or off, choose its provider and model, or let it learn from sent mail.",
      );
    }
    const current: Pick<AiDomainSetting, 'enabled' | 'providerId' | 'model' | 'learnFromSent' | 'learnFromSentCount' | 'tone' | 'signature'> =
      (await this.prisma.aiDomainSetting.findUnique({ where: { domainId } })) ?? {
        enabled: false,
        providerId: null,
        model: '',
        learnFromSent: false,
        learnFromSentCount: 10,
        tone: '',
        signature: '',
      };
    const next = { ...current };
    const changed: string[] = [];
    const set = <K extends keyof typeof next>(key: K, value: (typeof next)[K] | undefined, label: string): void => {
      if (value === undefined || value === next[key]) return;
      next[key] = value;
      changed.push(label);
    };
    set('enabled', dto.enabled, 'enabled');
    set('providerId', dto.providerId, 'provider');
    set('model', dto.model?.trim(), 'model');
    set('learnFromSent', dto.learnFromSent, 'learnFromSent');
    set('learnFromSentCount', dto.learnFromSentCount, 'learnFromSentCount');
    set('tone', dto.tone?.trim(), 'tone');
    set('signature', dto.signature?.trim(), 'signature');
    if (next.providerId === null) next.enabled = false;

    let provider: AiProvider | null = null;
    if (next.providerId) {
      provider = await this.prisma.aiProvider.findFirst({
        where: { id: next.providerId, OR: [{ organizationId: null }, { organizationId: domain.organizationId }] },
      });
      if (!provider) throw validationFailed({ providerId: 'Choose one of the providers listed for this domain.' });
    }
    if (next.enabled) {
      if (!provider) throw validationFailed({ providerId: 'Choose a provider before turning AI drafting on.' });
      if (!next.model) throw validationFailed({ model: 'Choose or type a model before turning AI drafting on.' });
      const info = PROVIDERS[provider.kind as ProviderKind];
      if (info?.needsKey && !provider.apiKeyEnc) {
        throw validationFailed({ providerId: 'This provider has no API key yet. Add one under Providers first.' });
      }
    }

    const wasOn = current.enabled && current.providerId !== null;
    await this.prisma.$transaction(async (tx) => {
      await tx.aiDomainSetting.upsert({ where: { domainId }, create: { domainId, ...next }, update: next });
      if (changed.length === 0) return;
      await this.audit.record(
        {
          action: 'ai.domain.update',
          actor,
          targetType: 'domain',
          targetId: domainId,
          target: domain.name,
          organizationId: domain.organizationId,
          details: { changed, enabled: next.enabled, providerKind: provider?.kind ?? null, model: next.model, learnFromSent: next.learnFromSent },
        },
        ctx,
        tx,
      );
      const scope = { organizationId: domain.organizationId, domainId };
      const data = { domain: domain.name, changed, enabled: next.enabled, providerKind: provider?.kind ?? null, model: next.model };
      if (next.enabled !== wasOn) await this.events.emit(next.enabled ? 'ai.domain_enabled' : 'ai.domain_disabled', data, scope, tx);
      else await this.events.emit('ai.domain_changed', data, scope, tx);
    });
    return this.getDomain(actor, domainId);
  }

  /* ------------------------------- Training ------------------------------- */

  private async trainingChanged(
    tx: Db,
    actor: Actor,
    domain: DomainRef,
    action: string,
    kind: 'saved_answer' | 'example',
    id: string,
    target: string,
    ctx: AuditContext,
  ): Promise<void> {
    await this.audit.record(
      { action, actor, targetType: `ai_${kind}`, targetId: id, target: `${domain.name}: ${target}`.slice(0, 300), organizationId: domain.organizationId },
      ctx,
      tx,
    );
    await this.events.emit('ai.training_changed', { domain: domain.name, item: kind, itemId: id, change: action.split('.').pop() }, { organizationId: domain.organizationId, domainId: domain.id }, tx);
  }

  private savedAnswerDto(row: { id: string; domainId: string; title: string; body: string; createdAt: Date; updatedAt: Date }): SavedAnswerDto {
    return { id: row.id, domainId: row.domainId, title: row.title, body: row.body, createdAt: row.createdAt, updatedAt: row.updatedAt };
  }

  async listSavedAnswers(actor: Actor, domainId: string): Promise<SavedAnswerListDto> {
    await this.findDomain(actor, domainId);
    const rows = await this.prisma.aiSavedAnswer.findMany({ where: { domainId }, orderBy: [{ title: 'asc' }, { id: 'asc' }] });
    return { items: rows.map((r) => this.savedAnswerDto(r)) };
  }

  async createSavedAnswer(actor: Actor, domainId: string, dto: CreateSavedAnswerDto, ctx: AuditContext): Promise<SavedAnswerDto> {
    const domain = await this.findDomain(actor, domainId);
    const title = dto.title.trim();
    const body = dto.body.trim();
    if (!title) throw validationFailed({ title: 'Enter a title.' });
    if (!body) throw validationFailed({ body: 'Enter the answer.' });
    if ((await this.prisma.aiSavedAnswer.count({ where: { domainId } })) >= AI_LIMITS.savedAnswersPerDomain) {
      throw conflict('too_many_saved_answers', `A domain can have up to ${AI_LIMITS.savedAnswersPerDomain} saved answers. Delete one you no longer use first.`);
    }
    const row = await this.prisma.$transaction(async (tx) => {
      const created = await tx.aiSavedAnswer.create({ data: { domainId, title, body } });
      await this.trainingChanged(tx, actor, domain, 'ai.saved_answer.create', 'saved_answer', created.id, title, ctx);
      return created;
    });
    return this.savedAnswerDto(row);
  }

  private async findSavedAnswer(actor: Actor, id: string): Promise<{ row: SavedAnswerDto; domain: DomainRef }> {
    const row = await this.prisma.aiSavedAnswer.findUnique({ where: { id } });
    const domain = row
      ? await this.prisma.domain.findFirst({ where: { AND: [actor.domainWhere(), { id: row.domainId }] }, select: { id: true, name: true, organizationId: true } })
      : null;
    if (!row || !domain) throw notFound('This saved answer');
    return { row, domain };
  }

  async updateSavedAnswer(actor: Actor, id: string, dto: UpdateSavedAnswerDto, ctx: AuditContext): Promise<SavedAnswerDto> {
    const { domain } = await this.findSavedAnswer(actor, id);
    const data: Prisma.AiSavedAnswerUpdateInput = {};
    if (dto.title !== undefined) {
      if (!dto.title.trim()) throw validationFailed({ title: 'Enter a title.' });
      data.title = dto.title.trim();
    }
    if (dto.body !== undefined) {
      if (!dto.body.trim()) throw validationFailed({ body: 'Enter the answer.' });
      data.body = dto.body.trim();
    }
    const row = await this.prisma.$transaction(async (tx) => {
      const updated = await tx.aiSavedAnswer.update({ where: { id }, data });
      await this.trainingChanged(tx, actor, domain, 'ai.saved_answer.update', 'saved_answer', id, updated.title, ctx);
      return updated;
    });
    return this.savedAnswerDto(row);
  }

  async deleteSavedAnswer(actor: Actor, id: string, ctx: AuditContext): Promise<void> {
    const { row, domain } = await this.findSavedAnswer(actor, id);
    await this.prisma.$transaction(async (tx) => {
      await tx.aiSavedAnswer.delete({ where: { id } });
      await this.trainingChanged(tx, actor, domain, 'ai.saved_answer.delete', 'saved_answer', id, row.title, ctx);
    });
  }

  private exampleDto(row: { id: string; domainId: string; incoming: string; reply: string; createdAt: Date; updatedAt: Date }): ExampleReplyDto {
    return { id: row.id, domainId: row.domainId, incoming: row.incoming, reply: row.reply, createdAt: row.createdAt, updatedAt: row.updatedAt };
  }

  async listExamples(actor: Actor, domainId: string): Promise<ExampleReplyListDto> {
    await this.findDomain(actor, domainId);
    const rows = await this.prisma.aiExampleReply.findMany({ where: { domainId }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] });
    return { items: rows.map((r) => this.exampleDto(r)) };
  }

  async createExample(actor: Actor, domainId: string, dto: CreateExampleReplyDto, ctx: AuditContext): Promise<ExampleReplyDto> {
    const domain = await this.findDomain(actor, domainId);
    const reply = dto.reply.trim();
    if (!reply) throw validationFailed({ reply: 'Enter the example reply.' });
    if ((await this.prisma.aiExampleReply.count({ where: { domainId } })) >= AI_LIMITS.examplesPerDomain) {
      throw conflict('too_many_examples', `A domain can have up to ${AI_LIMITS.examplesPerDomain} example replies. Delete one first.`);
    }
    const row = await this.prisma.$transaction(async (tx) => {
      const created = await tx.aiExampleReply.create({ data: { domainId, incoming: dto.incoming?.trim() ?? '', reply } });
      await this.trainingChanged(tx, actor, domain, 'ai.example.create', 'example', created.id, reply.slice(0, 60), ctx);
      return created;
    });
    return this.exampleDto(row);
  }

  private async findExample(actor: Actor, id: string): Promise<{ row: ExampleReplyDto; domain: DomainRef }> {
    const row = await this.prisma.aiExampleReply.findUnique({ where: { id } });
    const domain = row
      ? await this.prisma.domain.findFirst({ where: { AND: [actor.domainWhere(), { id: row.domainId }] }, select: { id: true, name: true, organizationId: true } })
      : null;
    if (!row || !domain) throw notFound('This example reply');
    return { row, domain };
  }

  async updateExample(actor: Actor, id: string, dto: UpdateExampleReplyDto, ctx: AuditContext): Promise<ExampleReplyDto> {
    const { domain } = await this.findExample(actor, id);
    const data: Prisma.AiExampleReplyUpdateInput = {};
    if (dto.incoming !== undefined) data.incoming = dto.incoming.trim();
    if (dto.reply !== undefined) {
      if (!dto.reply.trim()) throw validationFailed({ reply: 'Enter the example reply.' });
      data.reply = dto.reply.trim();
    }
    const row = await this.prisma.$transaction(async (tx) => {
      const updated = await tx.aiExampleReply.update({ where: { id }, data });
      await this.trainingChanged(tx, actor, domain, 'ai.example.update', 'example', id, updated.reply.slice(0, 60), ctx);
      return updated;
    });
    return this.exampleDto(row);
  }

  async deleteExample(actor: Actor, id: string, ctx: AuditContext): Promise<void> {
    const { row, domain } = await this.findExample(actor, id);
    await this.prisma.$transaction(async (tx) => {
      await tx.aiExampleReply.delete({ where: { id } });
      await this.trainingChanged(tx, actor, domain, 'ai.example.delete', 'example', id, row.reply.slice(0, 60), ctx);
    });
  }

  /* ---------------------------- Limits and usage --------------------------- */

  async limits(actor: Actor): Promise<AiLimitsDto> {
    const defaults = await this.usage.defaultLimits();
    const orgs = await this.prisma.organization.findMany({ where: actor.orgWhere(), select: { id: true, name: true }, orderBy: { name: 'asc' } });
    const own = await this.prisma.aiOrgLimit.findMany({ where: { organizationId: { in: orgs.map((o) => o.id) } } });
    const byOrg = new Map(own.map((o) => [o.organizationId, o]));
    const organizations: AiOrgLimitsDto[] = orgs.map((org) => {
      const row = byOrg.get(org.id);
      return row
        ? {
            organizationId: org.id,
            organizationName: org.name,
            monthlyRequests: row.monthlyRequests,
            monthlyTokens: row.monthlyTokens === null ? null : Number(row.monthlyTokens),
            usesDefault: false,
          }
        : { organizationId: org.id, organizationName: org.name, ...defaults, usesDefault: true };
    });
    return { default: defaults, organizations };
  }

  async setDefaultLimits(actor: Actor, dto: UpdateAiLimitsDto, ctx: AuditContext): Promise<AiLimitsDto> {
    const current = await this.usage.defaultLimits();
    const next = {
      monthlyRequests: dto.monthlyRequests === undefined ? current.monthlyRequests : dto.monthlyRequests,
      monthlyTokens: dto.monthlyTokens === undefined ? current.monthlyTokens : dto.monthlyTokens,
    };
    await this.prisma.$transaction(async (tx) => {
      await tx.setting.upsert({ where: { key: DEFAULT_LIMITS_KEY }, create: { key: DEFAULT_LIMITS_KEY, value: next }, update: { value: next } });
      await this.audit.record({ action: 'ai.limits.update', actor, targetType: 'setting', target: 'Default AI drafting limits', details: limitDetails(next) }, ctx, tx);
      await this.events.emit('ai.limits_changed', { scope: 'default', ...limitDetails(next) }, {}, tx);
    });
    return this.limits(actor);
  }

  async setOrgLimits(actor: Actor, organizationId: string, dto: UpdateOrgAiLimitsDto, ctx: AuditContext): Promise<AiLimitsDto> {
    const org = await this.prisma.organization.findFirst({ where: { AND: [actor.orgWhere(), { id: organizationId }] }, select: { id: true, name: true } });
    if (!org) throw notFound('This organisation');
    await this.prisma.$transaction(async (tx) => {
      let details: Record<string, unknown>;
      if (dto.useDefault) {
        await tx.aiOrgLimit.deleteMany({ where: { organizationId } });
        details = { usesDefault: true };
      } else {
        const existing = await tx.aiOrgLimit.findUnique({ where: { organizationId } });
        const base = existing
          ? { monthlyRequests: existing.monthlyRequests, monthlyTokens: existing.monthlyTokens === null ? null : Number(existing.monthlyTokens) }
          : await this.usage.defaultLimits();
        const next = {
          monthlyRequests: dto.monthlyRequests === undefined ? base.monthlyRequests : dto.monthlyRequests,
          monthlyTokens: dto.monthlyTokens === undefined ? base.monthlyTokens : dto.monthlyTokens,
        };
        const data = { monthlyRequests: next.monthlyRequests, monthlyTokens: next.monthlyTokens === null ? null : BigInt(next.monthlyTokens) };
        await tx.aiOrgLimit.upsert({ where: { organizationId }, create: { organizationId, ...data }, update: data });
        details = limitDetails(next);
      }
      await this.audit.record(
        { action: 'ai.limits.update', actor, targetType: 'organization', targetId: org.id, target: org.name, organizationId: org.id, details },
        ctx,
        tx,
      );
      await this.events.emit('ai.limits_changed', { scope: 'organization', ...details }, { organizationId: org.id }, tx);
    });
    return this.limits(actor);
  }

  async usageReport(actor: Actor, query: AiUsageQueryDto): Promise<AiUsageDto> {
    const month = query.month ? new Date(`${query.month}-01T00:00:00Z`) : monthStart();
    const domainAdminOnly = !actor.isOwner && actor.orgIds.length === 0;
    const orgWhere: Prisma.OrganizationWhereInput = domainAdminOnly
      ? { id: { in: domainAdminOrgIds(actor).length ? domainAdminOrgIds(actor) : NOTHING } }
      : actor.orgWhere();
    const orgs = await this.prisma.organization.findMany({
      where: { AND: [orgWhere, query.organizationId ? { id: query.organizationId } : {}] },
      select: { id: true, name: true },
      orderBy: { name: 'asc' },
    });
    const orgIds = orgs.map((o) => o.id);
    const rows = await this.prisma.aiUsage.findMany({
      where: {
        month,
        organizationId: { in: orgIds.length ? orgIds : NOTHING },
        ...(domainAdminOnly ? { domainId: { in: actor.domainIds.length ? actor.domainIds : NOTHING } } : {}),
      },
      orderBy: [{ domainName: 'asc' }, { id: 'asc' }],
    });
    const defaults = await this.usage.defaultLimits();
    const organizations = await Promise.all(
      orgs.map(async (org) => {
        const domains = rows
          .filter((r) => r.organizationId === org.id)
          .map((r) => ({
            domainId: r.domainId,
            domainName: r.domainName,
            requests: r.requests,
            failedRequests: r.failedRequests,
            inputTokens: Number(r.inputTokens),
            outputTokens: Number(r.outputTokens),
          }));
        const totals = domains.reduce(
          (sum, d) => ({
            requests: sum.requests + d.requests,
            failedRequests: sum.failedRequests + d.failedRequests,
            inputTokens: sum.inputTokens + d.inputTokens,
            outputTokens: sum.outputTokens + d.outputTokens,
          }),
          { requests: 0, failedRequests: 0, inputTokens: 0, outputTokens: 0 },
        );
        const limits = await this.usage.limitsFor(org.id, defaults);
        return {
          organizationId: org.id,
          organizationName: org.name,
          limits: { monthlyRequests: limits.monthlyRequests, monthlyTokens: limits.monthlyTokens },
          totals,
          domains,
        };
      }),
    );
    return { month: monthLabel(month), organizations };
  }
}
