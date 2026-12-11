import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import { notFound, validationFailed } from '../common/errors';
import { log } from '../common/logger';
import { type AppConfig, CONFIG } from '../config/config';
import { DeliveryService, normaliseMessageId } from '../delivery/delivery.service';
import { PrismaService } from '../infra/prisma.service';
import { RedisService } from '../infra/redis.service';
import type { MailboxActor } from '../internal/mailbox-actor';
import { JobsService } from '../jobs/jobs.service';
import { type ClientClass, CLIENT_CLASSES, clientClass, networkPrefix } from './clients';
import { countsFor, NO_COUNTS } from './counts';
import {
  DETAIL_MAX_EVENTS,
  MAX_URL_LENGTH,
  type RegisterTrackingDto,
  type RegisterTrackingResultDto,
  SUMMARY_MAX_IDS,
  type TrackingDetailDto,
  type TrackingOptionsDto,
  type TrackingSummaryDto,
} from './tracking.dto';
import { MAX_LINKS, newPublicId, type TokenKind, TrackingKeys } from './tokens';

export const TRACKING_PRUNE_QUEUE = 'rexo:tracking:prune';
const PRUNE_EVERY_MS = 6 * 3600 * 1000;
const DAY_MS = 24 * 3600 * 1000;
/** An open or click this soon after the message was sent or delivered is probably a machine. */
export const AUTOMATIC_WINDOW_MS = 30_000;
/** Events recorded per message per minute; more are answered but not stored. */
const EVENTS_PER_MESSAGE_PER_MINUTE = 60;
/** Events kept per message in total, so one message cannot fill the database. */
const MAX_EVENTS_PER_MESSAGE = 2000;

/** Who fetched a tracking address, as far as the request shows. Read, then dropped. */
export interface Visitor {
  ip: string;
  userAgent: string;
  at?: Date;
}

interface TrackedMessage {
  id: string;
  publicId: string;
  messageId: string;
  mailboxAddress: string;
  trackOpens: boolean;
  trackClicks: boolean;
  createdAt: Date;
}

const TRACKED_SELECT = {
  id: true,
  publicId: true,
  messageId: true,
  mailboxAddress: true,
  trackOpens: true,
  trackClicks: true,
  createdAt: true,
} as const;

/**
 * An absolute http(s) address as the WHATWG parser writes it (ASCII only,
 * safe in a Location header), or null. Only such addresses are ever
 * recorded or redirected to.
 */
export function cleanTrackedUrl(raw: string): string | null {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > MAX_URL_LENGTH) return null;
  // White space and control characters: browsers drop them, and a Location header must not carry them.
  for (const ch of raw) {
    const code = ch.charCodeAt(0);
    if (code <= 0x20 || (code >= 0x7f && code <= 0x9f)) return null;
  }
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if ((url.protocol !== 'http:' && url.protocol !== 'https:') || !url.hostname) return null;
  const href = url.href;
  if (href.length > MAX_URL_LENGTH || !/^[\x21-\x7e]+$/.test(href)) return null;
  return href;
}

@Injectable()
export class TrackingService implements OnModuleInit {
  private readonly keys: TrackingKeys;

  constructor(
    @Inject(CONFIG) private readonly config: AppConfig,
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    private readonly jobs: JobsService,
    private readonly delivery: DeliveryService,
  ) {
    this.keys = new TrackingKeys(config.secretKey);
  }

  /* ------------------------------ Retention ------------------------------ */

  async onModuleInit(): Promise<void> {
    try {
      this.jobs.process(TRACKING_PRUNE_QUEUE, async () => this.prune());
      await this.jobs.queue(TRACKING_PRUNE_QUEUE).upsertJobScheduler('prune', { every: PRUNE_EVERY_MS }, { name: 'prune' });
    } catch (err) {
      log('warn', 'Could not schedule the clean-up of old tracking data.', { err });
    }
  }

  /** Deletes tracking older than the delivery retention period, and that of deleted mailboxes. Idempotent. */
  async prune(now = new Date()): Promise<{ messages: number; events: number }> {
    const { retentionDays } = await this.delivery.settings();
    const cutoff = new Date(now.getTime() - retentionDays * DAY_MS);
    const messages = await this.prisma.trackingMessage.deleteMany({ where: { createdAt: { lt: cutoff } } });
    const events = await this.prisma.trackingEvent.deleteMany({ where: { at: { lt: cutoff } } });
    const orphans = await this.prisma.$executeRaw`
      DELETE FROM "tracking_messages" t WHERE NOT EXISTS (SELECT 1 FROM "mailboxes" m WHERE m."id" = t."mailbox_id")`;
    return { messages: messages.count + orphans, events: events.count };
  }

  /* ------------------------------- Settings ------------------------------- */

  /** What the owner allows server-wide. */
  async options(): Promise<TrackingOptionsDto> {
    const settings = await this.delivery.settings();
    return { opens: settings.readSignalAllowed, clicks: settings.clickTrackingAllowed };
  }

  private url(kind: TokenKind, publicId: string, index = 0): string {
    return `https://${this.config.hostname}/t/${kind === 'open' ? 'o' : 'c'}/${this.keys.sign(kind, publicId, index)}`;
  }

  /* -------------------------------- Webmail ------------------------------- */

  /**
   * Records what a message about to be sent tracks and returns its tracking
   * addresses. Whatever the owner has switched off is quietly left out.
   * Sending the same Message-ID again keeps its addresses and its history.
   */
  async register(mailbox: MailboxActor, input: RegisterTrackingDto): Promise<RegisterTrackingResultDto> {
    const messageId = normaliseMessageId(input.messageId);
    if (!messageId) throw validationFailed({ messageId: 'This is not a valid Message-ID.' });
    const rawLinks = input.links ?? [];
    const links: string[] = [];
    for (const raw of rawLinks) {
      const clean = cleanTrackedUrl(raw);
      if (!clean) throw validationFailed({ links: 'Every link must be a complete http or https address.' });
      links.push(clean);
    }
    if (links.length > MAX_LINKS) throw validationFailed({ links: `At most ${MAX_LINKS} links can be tracked.` });

    const allowed = await this.options();
    const opens = input.opens && allowed.opens;
    const clicks = input.clicks && allowed.clicks;
    if (!opens && !clicks) return { messageId, openUrl: null, links: [] };

    const row = await this.prisma.$transaction(async (tx) => {
      const saved = await tx.trackingMessage.upsert({
        where: { mailboxId_messageId: { mailboxId: mailbox.mailboxId, messageId } },
        create: {
          publicId: newPublicId(),
          mailboxId: mailbox.mailboxId,
          mailboxAddress: mailbox.address,
          organizationId: mailbox.organizationId,
          domainId: mailbox.domainId,
          messageId,
          trackOpens: opens,
          trackClicks: clicks,
        },
        update: { trackOpens: opens, trackClicks: clicks },
        select: { id: true, publicId: true },
      });
      await tx.trackingLink.deleteMany({ where: { trackingMessageId: saved.id } });
      if (clicks && links.length > 0) {
        await tx.trackingLink.createMany({ data: links.map((url, index) => ({ trackingMessageId: saved.id, index, url })) });
      }
      return saved;
    });
    return {
      messageId,
      openUrl: opens ? this.url('open', row.publicId) : null,
      links: clicks ? links.map((_, index) => this.url('click', row.publicId, index)) : [],
    };
  }

  /** Counts for the mailbox's own tracked messages among these ids; others are left out. */
  async summaries(mailbox: MailboxActor, raw: string): Promise<{ items: TrackingSummaryDto[] }> {
    const parts = raw.split(',');
    if (parts.length > SUMMARY_MAX_IDS) throw validationFailed({ messageIds: `Ask for at most ${SUMMARY_MAX_IDS} messages at once.` });
    const ids = [...new Set(parts.map(normaliseMessageId).filter((id): id is string => id !== null))];
    if (ids.length === 0) return { items: [] };
    const messages = await this.prisma.trackingMessage.findMany({
      where: { mailboxId: mailbox.mailboxId, messageId: { in: ids } },
      select: { id: true, messageId: true },
    });
    const counts = await countsFor(this.prisma, messages.map((m) => m.id));
    const byId = new Map(messages.map((m) => [m.messageId, m.id]));
    const items: TrackingSummaryDto[] = [];
    for (const messageId of ids) {
      const id = byId.get(messageId);
      if (!id) continue;
      const c = counts.get(id) ?? NO_COUNTS;
      items.push({
        messageId,
        opens: c.opens,
        uniqueOpens: c.uniqueOpens,
        clicks: c.clicks,
        ...(c.lastEventAt ? { lastEventAt: c.lastEventAt.toISOString() } : {}),
      });
    }
    return { items };
  }

  /** Everything about one of the mailbox's own tracked messages. Anyone else's is "not found". */
  async detail(mailbox: MailboxActor, rawId: string): Promise<TrackingDetailDto> {
    const messageId = normaliseMessageId(rawId);
    const message = messageId
      ? await this.prisma.trackingMessage.findUnique({
          where: { mailboxId_messageId: { mailboxId: mailbox.mailboxId, messageId } },
          select: { id: true, messageId: true, links: { orderBy: { index: 'asc' }, select: { index: true, url: true } } },
        })
      : null;
    if (!message) throw notFound('Tracking for this message');
    const [counts, perLink, recent] = await Promise.all([
      countsFor(this.prisma, [message.id]),
      this.prisma.trackingEvent.groupBy({
        by: ['linkIndex'],
        where: { trackingMessageId: message.id, kind: 'click' },
        _count: { _all: true },
      }),
      this.prisma.trackingEvent.findMany({
        where: { trackingMessageId: message.id },
        orderBy: [{ at: 'desc' }, { id: 'desc' }],
        take: DETAIL_MAX_EVENTS,
        select: { at: true, kind: true, linkIndex: true, client: true, likelyAutomatic: true },
      }),
    ]);
    const c = counts.get(message.id) ?? NO_COUNTS;
    const clicksByLink = new Map(perLink.map((row) => [row.linkIndex, row._count._all]));
    return {
      messageId: message.messageId,
      opens: c.opens,
      uniqueOpens: c.uniqueOpens,
      clicks: c.clicks,
      ...(c.firstOpenAt ? { firstOpenAt: c.firstOpenAt.toISOString() } : {}),
      ...(c.lastEventAt ? { lastEventAt: c.lastEventAt.toISOString() } : {}),
      links: message.links.map((l) => ({ index: l.index, url: l.url, clicks: clicksByLink.get(l.index) ?? 0 })),
      // Oldest first, so it reads as a timeline.
      events: recent.reverse().map((e) => ({
        at: e.at.toISOString(),
        kind: e.kind === 'click' ? 'click' : 'open',
        ...(e.kind === 'click' && e.linkIndex !== null ? { link: e.linkIndex } : {}),
        client: (CLIENT_CLASSES as readonly string[]).includes(e.client) ? (e.client as ClientClass) : 'unknown',
        likelyAutomatic: e.likelyAutomatic,
      })),
    };
  }

  /** The mailbox's tracked Message-IDs, newest first (for the "Tracked" filter in Sent). */
  async trackedIds(mailbox: MailboxActor, limit = 500): Promise<{ messageIds: string[] }> {
    const rows = await this.prisma.trackingMessage.findMany({
      where: { mailboxId: mailbox.mailboxId },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limit,
      select: { messageId: true },
    });
    return { messageIds: rows.map((r) => r.messageId) };
  }

  /* ----------------------------- Public addresses ----------------------------- */

  /**
   * The open pixel was fetched. Called after the image has been sent, and
   * never throws: whether anything is recorded makes no difference to the
   * answer.
   */
  async recordOpen(token: string, visitor: Visitor): Promise<void> {
    const parsed = this.keys.read('open', token);
    if (!parsed.valid) return;
    const message = await this.prisma.trackingMessage.findUnique({ where: { publicId: parsed.publicId }, select: TRACKED_SELECT });
    if (!message?.trackOpens) return;
    if (!(await this.options()).opens) return;
    await this.record(message, 'open', null, visitor);
  }

  /**
   * The address a click token leads to, or null for any token this server
   * did not issue (or whose message is gone). Always one lookup, so a
   * forged token takes as long as a real one. The click is recorded in the
   * background.
   */
  async resolveClick(token: string, visitor: Visitor | null): Promise<string | null> {
    const parsed = this.keys.read('click', token);
    const link = await this.findLink(parsed.publicId, parsed.index);
    if (!parsed.valid || !link) return null;
    const url = cleanTrackedUrl(link.url);
    if (!url) return null;
    if (visitor) {
      void this.recordClick(link.message, parsed.index, visitor).catch((err: unknown) => {
        log('warn', 'Could not record a link click.', { err });
      });
    }
    return url;
  }

  /** The one lookup behind every click, real or forged. */
  findLink(publicId: string, index: number): Promise<{ url: string; message: TrackedMessage } | null> {
    return this.prisma.trackingLink.findFirst({
      where: { index, message: { publicId } },
      select: { url: true, message: { select: TRACKED_SELECT } },
    });
  }

  private async recordClick(message: TrackedMessage, index: number, visitor: Visitor): Promise<void> {
    if (!message.trackClicks) return;
    if (!(await this.options()).clicks) return;
    await this.record(message, 'click', index, visitor);
  }

  private async underLimit(message: TrackedMessage): Promise<boolean> {
    try {
      const { count } = await this.redis.hit(`trk:m:${message.id}`, 60);
      if (count > EVENTS_PER_MESSAGE_PER_MINUTE) return false;
    } catch {
      // Without Redis the total cap below still holds.
    }
    const total = await this.prisma.trackingEvent.count({ where: { trackingMessageId: message.id } });
    return total < MAX_EVENTS_PER_MESSAGE;
  }

  /** Whether some recipient's copy was delivered shortly before this moment. */
  private async deliveredJustBefore(message: TrackedMessage, at: Date): Promise<boolean> {
    const hit = await this.prisma.deliveryEvent.findFirst({
      where: {
        messageId: message.messageId,
        status: 'sent',
        at: { gte: new Date(at.getTime() - AUTOMATIC_WINDOW_MS), lte: at },
        message: { OR: [{ login: message.mailboxAddress }, { login: null, sender: message.mailboxAddress }] },
      },
      select: { id: true },
    });
    return hit !== null;
  }

  private async record(message: TrackedMessage, kind: 'open' | 'click', linkIndex: number | null, visitor: Visitor): Promise<void> {
    if (!(await this.underLimit(message))) return;
    const at = visitor.at ?? new Date();
    const client = clientClass(visitor.userAgent, visitor.ip);
    const likelyAutomatic =
      client === 'proxy' || at.getTime() - message.createdAt.getTime() < AUTOMATIC_WINDOW_MS || (await this.deliveredJustBefore(message, at));
    await this.prisma.trackingEvent.create({
      data: {
        trackingMessageId: message.id,
        kind,
        linkIndex,
        client,
        likelyAutomatic,
        networkHash: this.keys.networkHash(message.publicId, networkPrefix(visitor.ip)),
        at,
      },
    });
  }
}
