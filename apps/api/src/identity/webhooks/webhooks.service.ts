import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import type { Prisma, WebhookDelivery, WebhookEndpoint } from '@prisma/client';
import { AuditService, type AuditContext } from '../../audit/audit.service';
import type { Actor } from '../../auth/actor';
import { randomToken, SecretBox } from '../../common/crypto';
import { conflict, forbidden, notFound, validationFailed } from '../../common/errors';
import { pageOf, paging } from '../../common/pagination.dto';
import { type AppConfig, CONFIG } from '../../config/config';
import { PrismaService } from '../../infra/prisma.service';
import { BlockedAddressError, checkTarget, WEBHOOK_NETWORK, type WebhookNetworkPolicy } from './address-policy';
import { sendWebhook } from './webhook-sender';
import type {
  CreatedWebhookDto,
  CreateWebhookDto,
  DeliveryDto,
  DeliveryListDto,
  DeliveryListQueryDto,
  UpdateWebhookDto,
  WebhookDto,
  WebhookListDto,
  WebhookListQueryDto,
  WebhookTestResultDto,
} from './webhooks.dto';

export const SECRET_PURPOSE = 'webhook-secret';
export const WEBHOOK_LIMIT_PER_SCOPE = 20;

export function toWebhookDto(row: WebhookEndpoint): WebhookDto {
  return {
    id: row.id,
    organizationId: row.organizationId,
    url: row.url,
    description: row.description,
    eventTypes: row.eventTypes,
    enabled: row.enabled,
    disabledReason: row.disabledReason,
    disabledAt: row.disabledAt,
    consecutiveFailures: row.consecutiveFailures,
    secretLast4: row.secretLast4,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export function toDeliveryDto(row: WebhookDelivery): DeliveryDto {
  return {
    id: row.id,
    eventId: row.eventId,
    eventType: row.eventType,
    status: row.status as DeliveryDto['status'],
    attempts: row.attempts,
    lastStatusCode: row.lastStatusCode,
    lastError: row.lastError,
    nextAttemptAt: row.nextAttemptAt,
    deliveredAt: row.deliveredAt,
    createdAt: row.createdAt,
  };
}

/** Admin-facing management of webhook endpoints. Delivery itself is in WebhooksDispatcher. */
@Injectable()
export class WebhooksService {
  private readonly box: SecretBox;

  constructor(
    @Inject(CONFIG) config: AppConfig,
    @Inject(WEBHOOK_NETWORK) private readonly network: WebhookNetworkPolicy,
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {
    this.box = new SecretBox(config.secretKey);
  }

  openSecret(row: Pick<WebhookEndpoint, 'secretEnc'>): string {
    return this.box.open(SECRET_PURPOSE, row.secretEnc);
  }

  private newSecret(): { secret: string; secretEnc: string; secretLast4: string } {
    const secret = `whsec_${randomToken(32)}`;
    return { secret, secretEnc: this.box.seal(SECRET_PURPOSE, secret), secretLast4: secret.slice(-4) };
  }

  /** Owners see every endpoint; organisation administrators those of their organisations. */
  private scope(actor: Actor): Prisma.WebhookEndpointWhereInput {
    if (actor.isOwner) return {};
    return { organizationId: { in: actor.orgIds.length ? actor.orgIds : ['00000000-0000-0000-0000-000000000000'] } };
  }

  private async find(actor: Actor, id: string): Promise<WebhookEndpoint> {
    const row = await this.prisma.webhookEndpoint.findFirst({ where: { AND: [{ id }, this.scope(actor)] } });
    if (!row) throw notFound('This webhook');
    return row;
  }

  private async checkUrl(url: string): Promise<string> {
    try {
      await checkTarget(url.trim(), this.network);
    } catch (err) {
      if (err instanceof BlockedAddressError) throw validationFailed({ url: err.message }, err.message);
      throw err;
    }
    return url.trim();
  }

  async list(actor: Actor, query: WebhookListQueryDto): Promise<WebhookListDto> {
    const p = paging(query);
    const where: Prisma.WebhookEndpointWhereInput = {
      AND: [
        this.scope(actor),
        query.organizationId ? { organizationId: query.organizationId } : {},
        p.q
          ? { OR: [{ url: { contains: p.q, mode: 'insensitive' } }, { description: { contains: p.q, mode: 'insensitive' } }] }
          : {},
      ],
    };
    const [rows, total] = await Promise.all([
      this.prisma.webhookEndpoint.findMany({ where, orderBy: { createdAt: 'asc' }, skip: p.skip, take: p.take }),
      this.prisma.webhookEndpoint.count({ where }),
    ]);
    return pageOf(rows.map(toWebhookDto), total, p);
  }

  async get(actor: Actor, id: string): Promise<WebhookDto> {
    return toWebhookDto(await this.find(actor, id));
  }

  async create(actor: Actor, dto: CreateWebhookDto, ctx: AuditContext): Promise<CreatedWebhookDto> {
    const organizationId = dto.organizationId ?? null;
    if (organizationId === null) {
      if (!actor.isOwner) {
        throw forbidden('Only the server owner can add a webhook for the whole server. Choose your organisation.', 'owner_only');
      }
    } else {
      const org = await this.prisma.organization.findFirst({ where: { AND: [{ id: organizationId }, actor.orgWhere()] } });
      if (!org || !actor.canManageOrganization(org.id)) throw validationFailed({ organizationId: 'Choose one of your organisations.' });
    }
    const url = await this.checkUrl(dto.url);
    const count = await this.prisma.webhookEndpoint.count({ where: { organizationId } });
    if (count >= WEBHOOK_LIMIT_PER_SCOPE) {
      throw conflict('webhook_limit', `There can be up to ${WEBHOOK_LIMIT_PER_SCOPE} webhooks here. Remove one you no longer use first.`);
    }
    const { secret, secretEnc, secretLast4 } = this.newSecret();
    const row = await this.prisma.$transaction(async (tx) => {
      const created = await tx.webhookEndpoint.create({
        data: {
          organizationId,
          url,
          description: (dto.description ?? '').trim(),
          eventTypes: [...new Set(dto.eventTypes)],
          secretEnc,
          secretLast4,
          createdBy: actor.adminId,
        },
      });
      await this.audit.record(
        { action: 'webhook.create', actor, targetType: 'webhook', targetId: created.id, target: url, organizationId, details: { eventTypes: created.eventTypes } },
        ctx,
        tx,
      );
      return created;
    });
    return { ...toWebhookDto(row), secret };
  }

  async update(actor: Actor, id: string, dto: UpdateWebhookDto, ctx: AuditContext): Promise<WebhookDto> {
    const existing = await this.find(actor, id);
    const data: Prisma.WebhookEndpointUpdateInput = {};
    const changed: string[] = [];
    if (dto.url !== undefined && dto.url.trim() !== existing.url) {
      data.url = await this.checkUrl(dto.url);
      changed.push('url');
    }
    if (dto.description !== undefined) {
      data.description = dto.description.trim();
      changed.push('description');
    }
    if (dto.eventTypes !== undefined) {
      data.eventTypes = [...new Set(dto.eventTypes)];
      changed.push('eventTypes');
    }
    if (dto.enabled !== undefined && dto.enabled !== existing.enabled) {
      data.enabled = dto.enabled;
      changed.push('enabled');
      if (dto.enabled) {
        data.disabledReason = null;
        data.disabledAt = null;
        data.consecutiveFailures = 0;
        data.failingSince = null;
      }
    }
    const row = await this.prisma.$transaction(async (tx) => {
      const updated = await tx.webhookEndpoint.update({ where: { id: existing.id }, data });
      if (dto.enabled === true && !existing.enabled) {
        // Deliveries given up on while it was off wait for a resend; the
        // ones still pending go out again from now.
        await tx.webhookDelivery.updateMany({ where: { endpointId: existing.id, status: 'pending' }, data: { nextAttemptAt: new Date() } });
      }
      if (changed.length) {
        await this.audit.record(
          { action: 'webhook.update', actor, targetType: 'webhook', targetId: existing.id, target: updated.url, organizationId: existing.organizationId, details: { changed } },
          ctx,
          tx,
        );
      }
      return updated;
    });
    return toWebhookDto(row);
  }

  async remove(actor: Actor, id: string, ctx: AuditContext): Promise<void> {
    const existing = await this.find(actor, id);
    await this.prisma.$transaction(async (tx) => {
      await tx.webhookEndpoint.delete({ where: { id: existing.id } });
      await this.audit.record(
        { action: 'webhook.delete', actor, targetType: 'webhook', targetId: existing.id, target: existing.url, organizationId: existing.organizationId },
        ctx,
        tx,
      );
    });
  }

  async rotateSecret(actor: Actor, id: string, ctx: AuditContext): Promise<{ secret: string }> {
    const existing = await this.find(actor, id);
    const { secret, secretEnc, secretLast4 } = this.newSecret();
    await this.prisma.$transaction(async (tx) => {
      await tx.webhookEndpoint.update({ where: { id: existing.id }, data: { secretEnc, secretLast4 } });
      await this.audit.record(
        { action: 'webhook.secret_rotate', actor, targetType: 'webhook', targetId: existing.id, target: existing.url, organizationId: existing.organizationId },
        ctx,
        tx,
      );
    });
    return { secret };
  }

  /** Sends a `webhook.test` ping now and reports what happened. Not recorded as a delivery. */
  async test(actor: Actor, id: string): Promise<WebhookTestResultDto> {
    const row = await this.find(actor, id);
    const eventId = randomUUID();
    const body = JSON.stringify({
      id: eventId,
      type: 'webhook.test',
      createdAt: new Date().toISOString(),
      organizationId: row.organizationId,
      domainId: null,
      data: { webhookId: row.id, message: 'This is a test from Rexo.' },
    });
    return sendWebhook(
      this.network,
      row.url,
      this.openSecret(row),
      { 'X-Rexo-Event': 'webhook.test', 'X-Rexo-Event-Id': eventId, 'X-Rexo-Delivery': randomUUID() },
      body,
    );
  }

  async deliveries(actor: Actor, id: string, query: DeliveryListQueryDto): Promise<DeliveryListDto> {
    const endpoint = await this.find(actor, id);
    const p = paging({ page: query.page, pageSize: query.pageSize });
    const where: Prisma.WebhookDeliveryWhereInput = { endpointId: endpoint.id, ...(query.status ? { status: query.status } : {}) };
    const [rows, total] = await Promise.all([
      this.prisma.webhookDelivery.findMany({ where, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], skip: p.skip, take: p.take }),
      this.prisma.webhookDelivery.count({ where }),
    ]);
    return pageOf(rows.map(toDeliveryDto), total, p);
  }

  async resend(actor: Actor, id: string, deliveryId: string, ctx: AuditContext): Promise<DeliveryDto> {
    const endpoint = await this.find(actor, id);
    if (!endpoint.enabled) {
      throw conflict('webhook_disabled', 'This webhook is turned off. Turn it on first, then resend.');
    }
    const delivery = await this.prisma.webhookDelivery.findFirst({ where: { id: deliveryId, endpointId: endpoint.id } });
    if (!delivery) throw notFound('This delivery');
    const updated = await this.prisma.webhookDelivery.update({
      where: { id: delivery.id },
      data: { status: 'pending', nextAttemptAt: new Date(), deliveredAt: null },
    });
    await this.audit.record(
      {
        action: 'webhook.resend',
        actor,
        targetType: 'webhook',
        targetId: endpoint.id,
        target: endpoint.url,
        organizationId: endpoint.organizationId,
        details: { deliveryId: delivery.id, eventType: delivery.eventType },
      },
      ctx,
    );
    return toDeliveryDto(updated);
  }
}
