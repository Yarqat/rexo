import { createHash, randomBytes } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type { CampaignImage } from '@prisma/client';
import { AuditService } from '../audit/audit.service';
import type { Actor } from '../auth/actor';
import type { RequestContext } from '../auth/decorators';
import type { MailboxActor } from '../internal';
import { ApiError, badRequest } from '../common/errors';
import { pageOf, paging } from '../common/pagination.dto';
import { PrismaService } from '../infra/prisma.service';
import type { OrgListQueryDto } from './campaigns.dto';
import type { CampaignImageDto, CampaignImageListDto, UploadImageQueryDto } from './images.dto';
import { IMAGE_EXTENSIONS, type ImageType, imageSize, MAX_IMAGE_BYTES, sniffImage } from './lib/images';
import { orgFilter, resolveOrganization } from './scope';
import { CampaignsSupport } from './support.service';

const TOKEN_RE = /^([A-Za-z0-9_-]{43})\.(png|jpg|gif|webp)$/;

/** Pictures one mailbox may keep for its designed automatic reply. */
export const MAX_REPLY_IMAGES = 50;

/**
 * created_by of an automatic-reply picture: "reply:" and the mailbox. It
 * tells them apart from campaign pictures (created_by is an administrator's
 * address there, which can be the same as a mailbox's), so neither list
 * shows the other's.
 */
const REPLY_OWNER_PREFIX = 'reply:';
const replyOwner = (mailbox: MailboxActor): string => `${REPLY_OWNER_PREFIX}${mailbox.address}`;

/**
 * Pictures for campaign messages, stored in PostgreSQL (they are small and
 * few, and backups then include them) and served publicly by
 * PublicCampaignsController at an unguessable address.
 */
@Injectable()
export class CampaignImagesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly support: CampaignsSupport,
  ) {}

  private toDto(row: Omit<CampaignImage, 'bytes'>): CampaignImageDto {
    const ext = IMAGE_EXTENSIONS[row.contentType as ImageType] ?? 'png';
    return {
      id: row.id,
      organizationId: row.organizationId,
      url: this.support.publicLink(`i/${row.token}.${ext}`),
      contentType: row.contentType,
      size: row.size,
      width: row.width,
      height: row.height,
      fileName: row.fileName,
      createdAt: row.createdAt,
    };
  }

  async upload(actor: Actor, query: UploadImageQueryDto, body: unknown, ctx: RequestContext): Promise<CampaignImageDto> {
    const bytes = Buffer.isBuffer(body) ? body : null;
    if (!bytes || bytes.length === 0) {
      throw badRequest('image_missing', 'Send the picture itself as the request body, with its type as the Content-Type (for example image/png).');
    }
    if (bytes.length > MAX_IMAGE_BYTES) throw new ApiError(413, 'image_too_large', 'Images can be at most 2 MB. Make it smaller and try again.');
    const type = sniffImage(bytes);
    if (!type) throw new ApiError(415, 'image_type_not_allowed', 'Use a PNG, JPEG, GIF or WebP picture.');
    const organizationId = await resolveOrganization(this.prisma, actor, query.organizationId);
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    const select = { id: true, organizationId: true, token: true, contentType: true, size: true, width: true, height: true, sha256: true, fileName: true, createdBy: true, createdAt: true };
    const existing = await this.prisma.campaignImage.findFirst({ where: { organizationId, sha256, NOT: { createdBy: { startsWith: REPLY_OWNER_PREFIX } } }, select });
    if (existing) return this.toDto(existing);
    const size = imageSize(bytes, type);
    const fileName = [...(query.fileName ?? '')]
      .filter((c) => c.charCodeAt(0) >= 32 && c.charCodeAt(0) !== 127)
      .join('')
      .trim()
      .slice(0, 200);
    const row = await this.prisma.campaignImage.create({
      data: {
        organizationId,
        token: randomBytes(32).toString('base64url'),
        contentType: type,
        bytes: new Uint8Array(bytes),
        size: bytes.length,
        width: size?.width ?? null,
        height: size?.height ?? null,
        sha256,
        fileName,
        createdBy: actor.email,
      },
      select,
    });
    await this.audit.record(
      { action: 'campaigns.image.upload', actor, targetType: 'campaign_image', targetId: row.id, target: fileName || row.token, organizationId, details: { size: row.size, contentType: type } },
      ctx,
    );
    return this.toDto(row);
  }

  /**
   * A picture for a mailbox's designed automatic reply, uploaded from
   * webmail. Stored and served exactly like campaign pictures (the reply
   * goes to people outside, who must be able to load it), in the mailbox's
   * organisation and marked as made by the mailbox, so webmail lists only the
   * mailbox's own pictures.
   */
  async uploadForMailbox(mailbox: MailboxActor, body: unknown, rawFileName: string | undefined, ctx: RequestContext): Promise<CampaignImageDto> {
    const bytes = Buffer.isBuffer(body) ? body : null;
    if (!bytes || bytes.length === 0) {
      throw badRequest('image_missing', 'Send the picture itself as the request body, with its type as the Content-Type (for example image/png).');
    }
    if (bytes.length > MAX_IMAGE_BYTES) throw new ApiError(413, 'image_too_large', 'Images can be at most 2 MB. Make it smaller and try again.');
    const type = sniffImage(bytes);
    if (!type) throw new ApiError(415, 'image_type_not_allowed', 'Use a PNG, JPEG, GIF or WebP picture.');
    const organizationId = mailbox.organizationId;
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    const select = { id: true, organizationId: true, token: true, contentType: true, size: true, width: true, height: true, sha256: true, fileName: true, createdBy: true, createdAt: true };
    const existing = await this.prisma.campaignImage.findFirst({ where: { organizationId, sha256, createdBy: replyOwner(mailbox) }, select });
    if (existing) return this.toDto(existing);
    const count = await this.prisma.campaignImage.count({ where: { organizationId, createdBy: replyOwner(mailbox) } });
    if (count >= MAX_REPLY_IMAGES) {
      throw new ApiError(409, 'too_many_images', `A mailbox can keep up to ${MAX_REPLY_IMAGES} pictures for its automatic reply. Use one you uploaded before.`);
    }
    const size = imageSize(bytes, type);
    const fileName = [...(rawFileName ?? '')]
      .filter((c) => c.charCodeAt(0) >= 32 && c.charCodeAt(0) !== 127)
      .join('')
      .trim()
      .slice(0, 200);
    const row = await this.prisma.campaignImage.create({
      data: {
        organizationId,
        token: randomBytes(32).toString('base64url'),
        contentType: type,
        bytes: new Uint8Array(bytes),
        size: bytes.length,
        width: size?.width ?? null,
        height: size?.height ?? null,
        sha256,
        fileName,
        createdBy: replyOwner(mailbox),
      },
      select,
    });
    await this.audit.record(
      {
        action: 'mail_rules.reply_image.upload',
        actorLabel: mailbox.address,
        targetType: 'campaign_image',
        targetId: row.id,
        target: fileName || row.token,
        organizationId,
        details: { size: row.size, contentType: type, mailboxId: mailbox.mailboxId },
      },
      ctx,
    );
    return this.toDto(row);
  }

  /** The mailbox's own automatic-reply pictures, newest first. */
  async listForMailbox(mailbox: MailboxActor): Promise<CampaignImageDto[]> {
    const rows = await this.prisma.campaignImage.findMany({
      where: { organizationId: mailbox.organizationId, createdBy: replyOwner(mailbox) },
      orderBy: { createdAt: 'desc' },
      take: MAX_REPLY_IMAGES,
      select: { id: true, organizationId: true, token: true, contentType: true, size: true, width: true, height: true, sha256: true, fileName: true, createdBy: true, createdAt: true },
    });
    return rows.map((r) => this.toDto(r));
  }

  /** The organisation's pictures, newest first, so a message can reuse one. */
  async list(actor: Actor, query: OrgListQueryDto): Promise<CampaignImageListDto> {
    const p = paging(query);
    const where = {
      ...orgFilter(actor, query.organizationId),
      // Automatic-reply pictures belong to mailboxes, not to the campaign library.
      NOT: { createdBy: { startsWith: REPLY_OWNER_PREFIX } },
      ...(p.q ? { fileName: { contains: p.q, mode: 'insensitive' as const } } : {}),
    };
    const [rows, total] = await Promise.all([
      this.prisma.campaignImage.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: p.skip,
        take: p.take,
        select: { id: true, organizationId: true, token: true, contentType: true, size: true, width: true, height: true, sha256: true, fileName: true, createdBy: true, createdAt: true },
      }),
      this.prisma.campaignImage.count({ where }),
    ]);
    return pageOf(
      rows.map((r) => this.toDto(r)),
      total,
      p,
    );
  }

  /** For the public address `<token>.<ext>`; null when there is no such picture. */
  async serve(file: string): Promise<{ contentType: string; bytes: Buffer } | null> {
    const match = TOKEN_RE.exec(file);
    if (!match) return null;
    const row = await this.prisma.campaignImage.findUnique({ where: { token: match[1] }, select: { contentType: true, bytes: true } });
    if (!row || IMAGE_EXTENSIONS[row.contentType as ImageType] !== match[2]) return null;
    return { contentType: row.contentType, bytes: Buffer.from(row.bytes) };
  }
}
