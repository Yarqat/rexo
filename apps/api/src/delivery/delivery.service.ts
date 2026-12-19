import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { Actor } from '../auth/actor';
import { AuditService, type AuditContext } from '../audit/audit.service';
import { randomToken, sha256 } from '../common/crypto';
import { forbidden, notFound, validationFailed } from '../common/errors';
import { log } from '../common/logger';
import { pageOf, paging } from '../common/pagination.dto';
import { type AppConfig, CONFIG } from '../config/config';
import { EventsService } from '../events/events.service';
import { PrismaService } from '../infra/prisma.service';
import type { MailboxActor } from '../internal/mailbox-actor';
import { JobsService } from '../jobs/jobs.service';
import { countsFor, NO_COUNTS } from '../tracking/counts';
import {
  type DeliveryEventDto,
  type DeliverySettingsDto,
  type DeliverySettingsUpdateDto,
  type IngestEventDto,
  type IngestResultDto,
  MESSAGE_ID_RE,
  type ReceiptDto,
  type RecipientState,
  type TraceListDto,
  type TraceMessageDto,
  type TraceQueryDto,
  type TraceRecipientDto,
  type TraceTrackingDto,
} from './delivery.dto';
import { type DeliveryStatus, explain, isLocalRelay } from './reasons';

export const DELIVERY_SETTINGS_KEY = 'delivery';
export const DEFAULT_DELIVERY_SETTINGS: DeliverySettingsDto = { retentionDays: 30, readSignalAllowed: true, clickTrackingAllowed: true };
export const PRUNE_QUEUE = 'rexo:delivery:prune';
const PRUNE_EVERY_MS = 6 * 3600 * 1000;
/** Postfix gives up on a message after five days; a queue id older than this is a different message. */
const QUEUE_ID_WINDOW_MS = 6 * 24 * 3600 * 1000;
const DAY_MS = 24 * 3600 * 1000;

/** The transparent 1x1 GIF the read signal answers with, whatever the token. */
export const PIXEL_GIF = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');
export const SIGNAL_TOKEN_RE = /^[A-Za-z0-9_-]{20,64}$/;

type Db = PrismaService | Prisma.TransactionClient;

interface EventRow {
  id: string;
  recipient: string;
  origRecipient: string | null;
  status: string;
  dsn: string | null;
  detail: string;
  relay: string | null;
  at: Date;
  createdAt: Date;
}

interface Scope {
  organizationId: string | null;
  domainId: string | null;
}

/** "<abc@example.org>" and "abc@example.org" are the same Message-ID. */
export function normaliseMessageId(value: string | null | undefined): string | null {
  const id = (value ?? '').trim().replace(/^<+|>+$/g, '').trim();
  return id && MESSAGE_ID_RE.test(id) ? id : null;
}

function domainOf(address: string | null | undefined): string | null {
  const at = (address ?? '').lastIndexOf('@');
  if (at < 1) return null;
  const domain = (address ?? '').slice(at + 1).trim().toLowerCase();
  return domain || null;
}

function stateOf(status: string): RecipientState {
  if (status === 'sent') return 'delivered';
  if (status === 'deferred') return 'deferred';
  return 'bounced';
}

function eventDto(row: EventRow): DeliveryEventDto {
  return {
    id: row.id,
    status: row.status,
    at: row.at,
    dsn: row.dsn,
    detail: row.detail,
    relay: row.relay,
    reason: explain(row.status as DeliveryStatus, row.dsn, row.detail, row.relay),
  };
}

/**
 * One entry per recipient, from that recipient's results (oldest first).
 * The latest result decides the state.
 */
export function summariseRecipients(rows: EventRow[]): TraceRecipientDto[] {
  const sorted = [...rows].sort((a, b) => a.at.getTime() - b.at.getTime() || a.createdAt.getTime() - b.createdAt.getTime());
  const byRecipient = new Map<string, EventRow[]>();
  for (const row of sorted) {
    const list = byRecipient.get(row.recipient) ?? [];
    list.push(row);
    byRecipient.set(row.recipient, list);
  }
  const out: TraceRecipientDto[] = [];
  for (const [address, events] of byRecipient) {
    const latest = events[events.length - 1]!;
    out.push({
      address,
      origAddress: events.find((e) => e.origRecipient)?.origRecipient ?? null,
      state: stateOf(latest.status),
      at: latest.at,
      reason: explain(latest.status as DeliveryStatus, latest.dsn, latest.detail, latest.relay),
      local: isLocalRelay(latest.relay),
      events: events.map(eventDto),
    });
  }
  return out.sort((a, b) => a.address.localeCompare(b.address));
}

const EVENT_SELECT = {
  id: true,
  recipient: true,
  origRecipient: true,
  status: true,
  dsn: true,
  detail: true,
  relay: true,
  at: true,
  createdAt: true,
} as const;

@Injectable()
export class DeliveryService implements OnModuleInit {
  constructor(
    @Inject(CONFIG) private readonly config: AppConfig,
    private readonly prisma: PrismaService,
    private readonly events: EventsService,
    private readonly audit: AuditService,
    private readonly jobs: JobsService,
  ) {}

  /* ------------------------------ Retention ------------------------------ */

  async onModuleInit(): Promise<void> {
    try {
      this.jobs.process(PRUNE_QUEUE, async () => this.prune());
      await this.jobs.queue(PRUNE_QUEUE).upsertJobScheduler('prune', { every: PRUNE_EVERY_MS }, { name: 'prune' });
    } catch (err) {
      // The API still serves without its clean-up schedule; it is set up again at the next start.
      log('warn', 'Could not schedule the clean-up of old delivery results.', { err });
    }
  }

  /** Deletes delivery results, read receipts and read signals older than the retention period. Idempotent. */
  async prune(now = new Date()): Promise<{ messages: number; receipts: number; signals: number }> {
    const { retentionDays } = await this.settings();
    const cutoff = new Date(now.getTime() - retentionDays * DAY_MS);
    const messages = await this.prisma.deliveryMessage.deleteMany({ where: { lastAt: { lt: cutoff } } });
    const receipts = await this.prisma.deliveryReadReceipt.deleteMany({ where: { createdAt: { lt: cutoff } } });
    const signals = await this.prisma.deliveryReadSignal.deleteMany({ where: { createdAt: { lt: cutoff } } });
    // Rows of mailboxes that have been deleted are of no use to anyone.
    const orphanReceipts = await this.prisma.$executeRaw`
      DELETE FROM "delivery_read_receipts" r WHERE NOT EXISTS (SELECT 1 FROM "mailboxes" m WHERE m."id" = r."mailbox_id")`;
    const orphanSignals = await this.prisma.$executeRaw`
      DELETE FROM "delivery_read_signals" s WHERE NOT EXISTS (SELECT 1 FROM "mailboxes" m WHERE m."id" = s."mailbox_id")`;
    return { messages: messages.count, receipts: receipts.count + orphanReceipts, signals: signals.count + orphanSignals };
  }

  /* ------------------------------- Settings ------------------------------- */

  async settings(): Promise<DeliverySettingsDto> {
    const row = await this.prisma.setting.findUnique({ where: { key: DELIVERY_SETTINGS_KEY } });
    const value = (row?.value ?? {}) as Partial<DeliverySettingsDto>;
    return {
      retentionDays:
        Number.isInteger(value.retentionDays) && (value.retentionDays as number) >= 1 && (value.retentionDays as number) <= 365
          ? (value.retentionDays as number)
          : DEFAULT_DELIVERY_SETTINGS.retentionDays,
      readSignalAllowed: typeof value.readSignalAllowed === 'boolean' ? value.readSignalAllowed : DEFAULT_DELIVERY_SETTINGS.readSignalAllowed,
      clickTrackingAllowed:
        typeof value.clickTrackingAllowed === 'boolean' ? value.clickTrackingAllowed : DEFAULT_DELIVERY_SETTINGS.clickTrackingAllowed,
    };
  }

  async updateSettings(actor: Actor, input: DeliverySettingsUpdateDto, ctx: AuditContext): Promise<DeliverySettingsDto> {
    const current = await this.settings();
    const next: DeliverySettingsDto = {
      retentionDays: input.retentionDays ?? current.retentionDays,
      readSignalAllowed: input.readSignalAllowed ?? current.readSignalAllowed,
      clickTrackingAllowed: input.clickTrackingAllowed ?? current.clickTrackingAllowed,
    };
    await this.prisma.$transaction(async (tx) => {
      await tx.setting.upsert({
        where: { key: DELIVERY_SETTINGS_KEY },
        create: { key: DELIVERY_SETTINGS_KEY, value: next as unknown as Prisma.InputJsonValue },
        update: { value: next as unknown as Prisma.InputJsonValue },
      });
      await this.audit.record(
        { action: 'delivery.settings_update', actor, targetType: 'setting', target: 'Delivery status', details: { before: current, after: next } },
        ctx,
        tx,
      );
    });
    return next;
  }

  /* -------------------------------- Ingest -------------------------------- */

  async ingest(events: IngestEventDto[]): Promise<IngestResultDto> {
    const domains = new Map<string, Scope | null>();
    let accepted = 0;
    let duplicates = 0;
    for (const event of events) {
      const result = await this.ingestOne(event, domains);
      accepted += result.accepted;
      duplicates += result.duplicates;
    }
    return { accepted, duplicates };
  }

  private async resolveDomain(name: string | null, cache: Map<string, Scope | null>): Promise<Scope | null> {
    if (!name) return null;
    if (cache.has(name)) return cache.get(name) ?? null;
    const row = await this.prisma.domain.findUnique({ where: { name }, select: { id: true, organizationId: true } });
    const scope = row ? { organizationId: row.organizationId, domainId: row.id } : null;
    cache.set(name, scope);
    return scope;
  }

  /** The sender's organisation; for mail from outside, the (local) recipient's. */
  private async scopeFor(sender: string, login: string | null, recipient: string | null, cache: Map<string, Scope | null>): Promise<Scope> {
    for (const address of [sender, login, recipient]) {
      const scope = await this.resolveDomain(domainOf(address), cache);
      if (scope) return scope;
    }
    return { organizationId: null, domainId: null };
  }

  private async ingestOne(e: IngestEventDto, cache: Map<string, Scope | null>): Promise<IngestResultDto> {
    if (await this.prisma.deliveryEvent.findUnique({ where: { dedupeKey: e.key }, select: { id: true } })) {
      return { accepted: 0, duplicates: 1 };
    }
    const now = Date.now();
    let at = e.at ? new Date(e.at) : new Date(now);
    // A clock far ahead would keep a row past its retention; trust our own clock then.
    if (Number.isNaN(at.getTime()) || at.getTime() > now + 3600 * 1000) at = new Date(now);

    const messageId = normaliseMessageId(e.messageId);
    const sender = (e.sender ?? '').trim().toLowerCase();
    const login = (e.login ?? '').trim().toLowerCase() || null;
    const recipient = (e.recipient ?? '').trim().toLowerCase() || null;

    let message = await this.prisma.deliveryMessage.findFirst({
      where: {
        queueId: e.queueId,
        lastAt: { gte: new Date(at.getTime() - QUEUE_ID_WINDOW_MS) },
        ...(messageId ? { OR: [{ messageId }, { messageId: null }] } : {}),
      },
      orderBy: { lastAt: 'desc' },
    });
    if (!message) {
      const scope = await this.scopeFor(sender, login, recipient, cache);
      message = await this.prisma.deliveryMessage.create({
        data: { queueId: e.queueId, messageId, sender, login, ...scope, firstAt: at, lastAt: at },
      });
    } else {
      const patch: Prisma.DeliveryMessageUpdateInput = {};
      if (!message.messageId && messageId) patch.messageId = messageId;
      if (!message.sender && sender) patch.sender = sender;
      if (!message.login && login) patch.login = login;
      if (!message.organizationId && (sender || login)) {
        const scope = await this.scopeFor(sender || message.sender, login ?? message.login, null, cache);
        if (scope.organizationId) Object.assign(patch, scope);
      }
      if (at > message.lastAt) patch.lastAt = at;
      if (at < message.firstAt) patch.firstAt = at;
      if (Object.keys(patch).length > 0) {
        message = await this.prisma.deliveryMessage.update({ where: { id: message.id }, data: patch });
      }
    }

    // "expired" names no recipient: it applies to everyone still waiting.
    let recipients: string[] = recipient ? [recipient] : [];
    if (!recipient) {
      const rows = await this.prisma.deliveryEvent.findMany({
        where: { deliveryMessageId: message.id },
        select: EVENT_SELECT,
      });
      recipients = summariseRecipients(rows)
        .filter((r) => r.state === 'deferred' && r.address)
        .map((r) => r.address);
      if (recipients.length === 0) recipients = [''];
    }

    let accepted = 0;
    let duplicates = 0;
    for (const [index, address] of recipients.entries()) {
      const previous = await this.prisma.deliveryEvent.findFirst({
        where: { deliveryMessageId: message.id, recipient: address },
        orderBy: [{ at: 'desc' }, { createdAt: 'desc' }],
        select: { status: true },
      });
      const detail = (e.detail ?? '').slice(0, 2000);
      const relay = e.relay ?? null;
      const scope = { organizationId: message.organizationId, domainId: message.domainId };
      try {
        await this.prisma.$transaction(async (tx) => {
          await tx.deliveryEvent.create({
            data: {
              deliveryMessageId: message.id,
              queueId: e.queueId,
              messageId: message.messageId,
              sender: message.sender,
              recipient: address,
              origRecipient: (e.origRecipient ?? '').trim().toLowerCase() || null,
              status: e.status,
              dsn: e.dsn ?? null,
              detail,
              relay,
              delaySeconds: e.delay ?? null,
              at,
              ...scope,
              // The first row of an expanded "expired" line keeps the plain key, so a repeat is caught above.
              dedupeKey: index === 0 ? e.key : `${e.key}:${address}`,
            },
          });
          await this.emitFor(e.status, previous?.status ?? null, {
            queueId: e.queueId,
            messageId: message.messageId,
            sender: message.sender,
            recipient: address,
            status: e.status,
            dsn: e.dsn ?? null,
            reason: explain(e.status, e.dsn ?? null, detail, relay),
            at: at.toISOString(),
          }, scope, tx);
        });
        accepted += 1;
      } catch (err) {
        if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
          duplicates += 1;
          continue;
        }
        throw err;
      }
    }
    return { accepted, duplicates };
  }

  /** message.delivered / message.deferred (only when a recipient first becomes delayed) / message.bounced. */
  private async emitFor(status: DeliveryStatus, previous: string | null, data: Record<string, unknown>, scope: Scope, db: Db): Promise<void> {
    if (status === 'sent') return this.events.emit('message.delivered', data, scope, db);
    if (status === 'deferred') {
      if (previous === 'deferred') return;
      return this.events.emit('message.deferred', data, scope, db);
    }
    return this.events.emit('message.bounced', { ...data, expired: status === 'expired' }, scope, db);
  }

  /* -------------------------------- Webmail ------------------------------- */

  /**
   * Delivery state of the mailbox's own sent messages. A message counts as
   * the mailbox's when it signed in to send it, or, for results whose
   * sign-in line was not seen, when it is the envelope sender (Postfix
   * refuses an unauthenticated sender that is one of this server's
   * addresses, so that cannot be forged from outside).
   */
  async statusFor(mailbox: MailboxActor, rawIds: string[]) {
    const ids = [...new Set(rawIds.map(normaliseMessageId).filter((id): id is string => id !== null))];
    if (ids.length === 0) return { items: [] };
    const [messages, receipts, signals, tracked] = await Promise.all([
      this.prisma.deliveryMessage.findMany({
        where: {
          messageId: { in: ids },
          OR: [{ login: mailbox.address }, { login: null, sender: mailbox.address }],
        },
        include: { events: { select: EVENT_SELECT } },
      }),
      this.prisma.deliveryReadReceipt.findMany({ where: { mailboxId: mailbox.mailboxId, messageId: { in: ids } }, orderBy: { at: 'asc' } }),
      this.prisma.deliveryReadSignal.findMany({ where: { mailboxId: mailbox.mailboxId, messageId: { in: ids } } }),
      // tracking: messages sent with open tracking report their opens here too.
      this.prisma.trackingMessage.findMany({
        where: { mailboxId: mailbox.mailboxId, messageId: { in: ids }, trackOpens: true },
        select: { id: true, messageId: true },
      }),
    ]);
    const trackedCounts = await countsFor(this.prisma, tracked.map((t) => t.id));
    const openSignal = (messageId: string) => {
      const row = tracked.find((t) => t.messageId === messageId);
      if (!row) return null;
      const counts = trackedCounts.get(row.id) ?? NO_COUNTS;
      return { firstOpenedAt: counts.firstOpenAt, opens: counts.opens };
    };
    return {
      items: ids.map((messageId) => {
        const rows = messages.filter((m) => m.messageId === messageId).flatMap((m) => m.events);
        const signal = signals.find((s) => s.messageId === messageId);
        return {
          messageId,
          recipients: summariseRecipients(rows).map(({ events, ...r }) => ({
            ...r,
            detail: events[events.length - 1]?.detail ?? '',
            events,
          })),
          receipts: receipts
            .filter((r) => r.messageId === messageId)
            .map((r) => ({ recipient: r.recipient, disposition: r.disposition, at: r.at })),
          readSignal: signal ? { firstOpenedAt: signal.firstOpenedAt, opens: signal.opens } : openSignal(messageId),
        };
      }),
    };
  }

  /** Records read receipts webmail found in the mailbox. The first receipt per recipient wins. */
  async recordReceipts(mailbox: MailboxActor, receipts: ReceiptDto[]): Promise<{ recorded: number }> {
    let recorded = 0;
    const now = Date.now();
    for (const r of receipts) {
      const messageId = normaliseMessageId(r.messageId);
      const recipient = r.recipient.trim().toLowerCase();
      if (!messageId || !recipient) continue;
      let at = new Date(r.at);
      if (Number.isNaN(at.getTime()) || at.getTime() > now) at = new Date(now);
      const result = await this.prisma.deliveryReadReceipt.createMany({
        data: [{ mailboxId: mailbox.mailboxId, messageId, recipient, disposition: r.disposition, at }],
        skipDuplicates: true,
      });
      recorded += result.count;
    }
    return { recorded };
  }

  /** Creates the image address for one message's "opened" signal. */
  async createReadSignal(mailbox: MailboxActor, rawId: string): Promise<{ url: string }> {
    const settings = await this.settings();
    if (!settings.readSignalAllowed) {
      throw forbidden('Your administrator has switched off the "opened" signal on this server.', 'read_signal_disabled');
    }
    const messageId = normaliseMessageId(rawId);
    if (!messageId) throw validationFailed({ messageId: 'This is not a valid Message-ID.' });
    const token = randomToken(24);
    await this.prisma.deliveryReadSignal.upsert({
      where: { mailboxId_messageId: { mailboxId: mailbox.mailboxId, messageId } },
      create: { mailboxId: mailbox.mailboxId, messageId, tokenHash: sha256(token) },
      // Asking again (sending again with the same id) replaces the old address.
      update: { tokenHash: sha256(token), firstOpenedAt: null, lastOpenedAt: null, opens: 0 },
    });
    return { url: `https://${this.config.hostname}/api/v1/delivery/open/${token}.gif` };
  }

  /** Called when the image is fetched. Unknown tokens are ignored without saying so. */
  async recordOpen(token: string): Promise<void> {
    if (!SIGNAL_TOKEN_RE.test(token)) return;
    const tokenHash = sha256(token);
    const now = new Date();
    await this.prisma.deliveryReadSignal.updateMany({ where: { tokenHash }, data: { opens: { increment: 1 }, lastOpenedAt: now } });
    await this.prisma.deliveryReadSignal.updateMany({ where: { tokenHash, firstOpenedAt: null }, data: { firstOpenedAt: now } });
  }

  /* -------------------------------- Admin --------------------------------- */

  /**
   * tracking: open and click counts for trace rows whose sender tracked the
   * message, matched by Message-ID and the mailbox that sent it.
   */
  private async trackingFor(rows: Array<{ id: string; messageId: string | null; login: string | null; sender: string }>): Promise<Map<string, TraceTrackingDto>> {
    const out = new Map<string, TraceTrackingDto>();
    const ids = [...new Set(rows.map((r) => r.messageId).filter((id): id is string => id !== null))];
    if (ids.length === 0) return out;
    const tracked = await this.prisma.trackingMessage.findMany({
      where: { messageId: { in: ids } },
      select: { id: true, messageId: true, mailboxAddress: true },
    });
    if (tracked.length === 0) return out;
    const counts = await countsFor(this.prisma, tracked.map((t) => t.id));
    for (const row of rows) {
      const by = row.login ?? row.sender;
      const match = tracked.find((t) => t.messageId === row.messageId && t.mailboxAddress === by);
      if (!match) continue;
      const c = counts.get(match.id) ?? NO_COUNTS;
      out.set(row.id, { opens: c.opens, uniqueOpens: c.uniqueOpens, clicks: c.clicks });
    }
    return out;
  }

  private scopeWhere(actor: Actor): Prisma.DeliveryMessageWhereInput {
    if (actor.isOwner) return {};
    // An empty list matches nothing: no roles, no rows.
    return { OR: [{ organizationId: { in: actor.orgIds } }, { domainId: { in: actor.domainIds } }] };
  }

  async trace(actor: Actor, query: TraceQueryDto): Promise<TraceListDto> {
    const p = paging(query);
    const filters: Prisma.DeliveryMessageWhereInput[] = [this.scopeWhere(actor)];
    const from = query.from ? new Date(query.from) : null;
    const to = query.to ? new Date(query.to) : null;
    if (from && to && from.getTime() > to.getTime()) {
      throw validationFailed({ from: 'The start date must be before the end date.' });
    }
    if (from) filters.push({ lastAt: { gte: from } });
    if (to) filters.push({ firstAt: { lte: to } });
    if (query.sender) filters.push({ sender: { contains: query.sender.trim().toLowerCase() } });
    if (query.recipient) {
      const needle = query.recipient.trim().toLowerCase();
      filters.push({ events: { some: { OR: [{ recipient: { contains: needle } }, { origRecipient: { contains: needle } }] } } });
    }
    if (query.messageId) {
      const id = normaliseMessageId(query.messageId);
      if (!id) throw validationFailed({ messageId: 'This is not a valid Message-ID.' });
      filters.push({ messageId: id });
    }
    if (query.queueId) filters.push({ queueId: query.queueId.toUpperCase() });
    if (query.organizationId) filters.push({ organizationId: query.organizationId });
    if (p.q) {
      const q = p.q.toLowerCase();
      const asId = normaliseMessageId(p.q);
      filters.push({
        OR: [
          { sender: { contains: q } },
          { queueId: p.q.toUpperCase() },
          ...(asId ? [{ messageId: asId }] : []),
          { events: { some: { recipient: { contains: q } } } },
        ],
      });
    }
    const where: Prisma.DeliveryMessageWhereInput = { AND: filters };
    const [rows, total] = await Promise.all([
      this.prisma.deliveryMessage.findMany({
        where,
        orderBy: [{ lastAt: 'desc' }, { id: 'desc' }],
        skip: p.skip,
        take: p.take,
        include: { events: { select: EVENT_SELECT } },
      }),
      this.prisma.deliveryMessage.count({ where }),
    ]);
    const tracking = await this.trackingFor(rows);
    return pageOf(
      rows.map(({ events, ...m }) => ({
        id: m.id,
        queueId: m.queueId,
        messageId: m.messageId,
        sender: m.sender,
        login: m.login,
        organizationId: m.organizationId,
        domainId: m.domainId,
        firstAt: m.firstAt,
        lastAt: m.lastAt,
        recipients: summariseRecipients(events).map(({ events: _events, ...r }) => r),
        tracking: tracking.get(m.id) ?? null,
      })),
      total,
      p,
    );
  }

  async traceOne(actor: Actor, id: string): Promise<TraceMessageDto> {
    const m = await this.prisma.deliveryMessage.findFirst({
      where: { AND: [{ id }, this.scopeWhere(actor)] },
      include: { events: { select: EVENT_SELECT } },
    });
    if (!m) throw notFound('This message');
    const tracking = await this.trackingFor([m]);
    return {
      id: m.id,
      queueId: m.queueId,
      messageId: m.messageId,
      sender: m.sender,
      login: m.login,
      organizationId: m.organizationId,
      domainId: m.domainId,
      firstAt: m.firstAt,
      lastAt: m.lastAt,
      recipients: summariseRecipients(m.events),
      tracking: tracking.get(m.id) ?? null,
    };
  }
}
