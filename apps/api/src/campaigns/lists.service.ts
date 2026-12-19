import { Injectable } from '@nestjs/common';
import type { CampaignList, CampaignSendingDomain, CampaignSubscriber, Prisma } from '@prisma/client';
import { AuditService } from '../audit/audit.service';
import type { Actor } from '../auth/actor';
import type { RequestContext } from '../auth/decorators';
import { randomHex } from '../common/crypto';
import { conflict, notFound, validationFailed } from '../common/errors';
import { pageOf, paging } from '../common/pagination.dto';
import { EventsService } from '../events/events.service';
import { PrismaService } from '../infra/prisma.service';
import type {
  CampaignListDto,
  CampaignListListDto,
  CreateImportDto,
  CreateListDto,
  CreateSubscriberDto,
  CreateSuppressionDto,
  ImportDto,
  ImportPreviewDto,
  ImportRowDto,
  ImportRowResultDto,
  ImportRowsResultDto,
  OrgListQueryDto,
  SignupFormDto,
  SubscriberDto,
  SubscriberListDto,
  SubscriberListQueryDto,
  SuppressionDto,
  SuppressionListDto,
  SuppressionListQueryDto,
  UpdateListDto,
  UpdateSubscriberDto,
} from './campaigns.dto';
import { escapeHtml } from './lib/render';
import { normalizeEmail } from './lib/addresses';
import { isTimeZone } from './lib/schedule';
import { orgFilter, resolveOrganization, scoped } from './scope';
import { CampaignsSupport } from './support.service';
import { REMOVABLE_REASONS, SUPPRESSION_LABEL, suppress, suppressionOf } from './suppression';
import { addTags, cleanTagNames, fieldSignals, fieldsOf, recordSignals, setTags, tagsOf } from './tags';

type ListRow = CampaignList & { sendingDomain: CampaignSendingDomain | null };

const FIELD_KEY_RE = /^[a-zA-Z][a-zA-Z0-9_-]{0,39}$/;
const RESERVED_FIELDS = new Set(['email', 'name', 'first_name', 'unsubscribe_url', 'postal_address', 'list_name']);
const MAX_FIELDS = 30;

/** Custom fields: up to 30 text values with simple names. Returns the clean object or a message. */
export function cleanFields(input: unknown): { ok: true; value: Record<string, string> } | { ok: false; message: string } {
  if (input === undefined || input === null) return { ok: true, value: {} };
  if (typeof input !== 'object' || Array.isArray(input)) return { ok: false, message: 'Custom fields must be name and value pairs.' };
  const entries = Object.entries(input as Record<string, unknown>);
  if (entries.length > MAX_FIELDS) return { ok: false, message: `Use at most ${MAX_FIELDS} custom fields.` };
  const out: Record<string, string> = {};
  for (const [key, value] of entries) {
    if (!FIELD_KEY_RE.test(key) || RESERVED_FIELDS.has(key.toLowerCase())) {
      return { ok: false, message: `"${key.slice(0, 40)}" cannot be a field name. Use letters, digits, _ or -, starting with a letter.` };
    }
    if (value === null || value === undefined) continue;
    if (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'boolean') {
      return { ok: false, message: `The field "${key}" must be text.` };
    }
    const text = String(value);
    if (text.length > 500) return { ok: false, message: `The field "${key}" is longer than 500 characters.` };
    out[key] = text;
  }
  return { ok: true, value: out };
}

export function subscriberDto(s: CampaignSubscriber, tags: string[] = []): SubscriberDto {
  return {
    id: s.id,
    listId: s.listId,
    email: s.email,
    name: s.name,
    fields: (s.fields && typeof s.fields === 'object' && !Array.isArray(s.fields) ? s.fields : {}),
    status: s.status,
    consent: { source: s.consentSource, at: s.consentAt, by: s.consentBy, ip: s.consentIp, note: s.consentNote, confirmedAt: s.confirmedAt },
    unsubscribedAt: s.unsubscribedAt,
    softBounces: s.softBounces,
    verification: s.verification,
    verificationDetail: s.verificationDetail,
    verifiedAt: s.verifiedAt,
    createdAt: s.createdAt,
    tags,
    timeZone: s.timeZone,
  };
}

/** A person's time zone as stored: a known IANA zone, or "" (also for anything else). */
export function cleanTimeZone(value: unknown): string {
  return isTimeZone(value) ? value : '';
}

function suppressionDto(s: { id: string; organizationId: string; email: string; reason: string; detail: string; createdAt: Date }): SuppressionDto {
  return { ...s, removable: (REMOVABLE_REASONS as readonly string[]).includes(s.reason) };
}

@Injectable()
export class ListsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly events: EventsService,
    private readonly support: CampaignsSupport,
  ) {}

  // --- lists --------------------------------------------------------------------

  private async toDto(row: ListRow): Promise<CampaignListDto> {
    const groups = await this.prisma.campaignSubscriber.groupBy({ by: ['status'], where: { listId: row.id }, _count: { _all: true } });
    const count = (status: string): number => groups.find((g) => g.status === status)?._count._all ?? 0;
    return {
      id: row.id,
      organizationId: row.organizationId,
      name: row.name,
      description: row.description,
      sendingDomainId: row.sendingDomainId,
      sendingDomain: row.sendingDomain?.name ?? null,
      fromName: row.fromName,
      fromLocalPart: row.fromLocalPart,
      postalAddress: row.postalAddress,
      redirectUrl: row.redirectUrl,
      formUrl: this.support.formUrl(row.formKey),
      counts: {
        subscribed: count('subscribed'),
        pending: count('pending'),
        unsubscribed: count('unsubscribed'),
        bounced: count('bounced'),
        complained: count('complained'),
      },
      createdAt: row.createdAt,
    };
  }

  async findList(actor: Actor, id: string): Promise<ListRow> {
    const row = await this.prisma.campaignList.findFirst({ where: scoped(actor, { id }), include: { sendingDomain: true } });
    if (!row) throw notFound('The list');
    return row;
  }

  private async checkSendingDomain(organizationId: string, sendingDomainId: string | null | undefined): Promise<void> {
    if (!sendingDomainId) return;
    const domain = await this.prisma.campaignSendingDomain.findFirst({ where: { id: sendingDomainId, organizationId }, select: { id: true } });
    if (!domain) throw validationFailed({ sendingDomainId: 'Choose a sending domain of this organisation.' });
  }

  async listLists(actor: Actor, query: OrgListQueryDto): Promise<CampaignListListDto> {
    const p = paging(query);
    const where: Prisma.CampaignListWhereInput = {
      ...orgFilter(actor, query.organizationId),
      ...(p.q ? { name: { contains: p.q, mode: 'insensitive' } } : {}),
    };
    const [rows, total] = await Promise.all([
      this.prisma.campaignList.findMany({ where, include: { sendingDomain: true }, orderBy: { createdAt: 'desc' }, skip: p.skip, take: p.take }),
      this.prisma.campaignList.count({ where }),
    ]);
    return pageOf(await Promise.all(rows.map((r) => this.toDto(r))), total, p);
  }

  async getList(actor: Actor, id: string): Promise<CampaignListDto> {
    return this.toDto(await this.findList(actor, id));
  }

  async createList(actor: Actor, dto: CreateListDto, ctx: RequestContext): Promise<CampaignListDto> {
    // A list made for a sending domain belongs to that domain's organisation.
    const viaDomain =
      !dto.organizationId && dto.sendingDomainId
        ? await this.prisma.campaignSendingDomain.findFirst({ where: scoped(actor, { id: dto.sendingDomainId }), select: { organizationId: true } })
        : null;
    const organizationId = viaDomain?.organizationId ?? (await resolveOrganization(this.prisma, actor, dto.organizationId));
    await this.checkSendingDomain(organizationId, dto.sendingDomainId);
    const row = await this.prisma.$transaction(async (tx) => {
      const created = await tx.campaignList.create({
        data: {
          organizationId,
          name: dto.name.trim(),
          description: dto.description?.trim() ?? '',
          sendingDomainId: dto.sendingDomainId ?? null,
          fromName: dto.fromName?.trim() ?? '',
          fromLocalPart: dto.fromLocalPart ?? 'news',
          postalAddress: dto.postalAddress?.trim() ?? '',
          redirectUrl: dto.redirectUrl ?? '',
          formKey: randomHex(16),
        },
        include: { sendingDomain: true },
      });
      await this.audit.record({ action: 'campaigns.list.create', actor, targetType: 'campaign_list', targetId: created.id, target: created.name, organizationId }, ctx, tx);
      await this.events.emit('campaign_list.created', { id: created.id, name: created.name }, { organizationId }, tx);
      return created;
    });
    return this.toDto(row);
  }

  async updateList(actor: Actor, id: string, dto: UpdateListDto, ctx: RequestContext): Promise<CampaignListDto> {
    const row = await this.findList(actor, id);
    await this.checkSendingDomain(row.organizationId, dto.sendingDomainId);
    const updated = await this.prisma.campaignList.update({
      where: { id: row.id },
      data: {
        ...(dto.name !== undefined ? { name: dto.name.trim() } : {}),
        ...(dto.description !== undefined ? { description: dto.description.trim() } : {}),
        ...(dto.sendingDomainId !== undefined ? { sendingDomainId: dto.sendingDomainId } : {}),
        ...(dto.fromName !== undefined ? { fromName: dto.fromName.trim() } : {}),
        ...(dto.fromLocalPart !== undefined ? { fromLocalPart: dto.fromLocalPart } : {}),
        ...(dto.postalAddress !== undefined ? { postalAddress: dto.postalAddress.trim() } : {}),
        ...(dto.redirectUrl !== undefined ? { redirectUrl: dto.redirectUrl } : {}),
      },
      include: { sendingDomain: true },
    });
    await this.audit.record(
      { action: 'campaigns.list.update', actor, targetType: 'campaign_list', targetId: row.id, target: updated.name, organizationId: row.organizationId, details: { ...dto } },
      ctx,
    );
    return this.toDto(updated);
  }

  async removeList(actor: Actor, id: string, ctx: RequestContext): Promise<void> {
    const row = await this.findList(actor, id);
    const campaigns = await this.prisma.campaign.count({ where: { listId: row.id } });
    if (campaigns > 0) {
      throw conflict('list_in_use', 'Campaigns were sent or planned to this list, and their reports need it. Delete those campaigns first.');
    }
    if ((await this.prisma.campaignWorkflow.count({ where: { listId: row.id } })) > 0) {
      throw conflict('list_in_use', 'Workflows use this list. Delete those workflows first.');
    }
    // An extra list or exclusion of a campaign that is about to send or sending.
    const active = await this.prisma.campaignAudience.findFirst({
      where: { listId: row.id, campaign: { status: { in: ['scheduled', 'sending', 'paused'] } } },
      select: { campaign: { select: { name: true, status: true } } },
    });
    if (active) {
      throw conflict('list_in_use', `The campaign "${active.campaign.name}", which is ${active.campaign.status}, sends to or leaves out this list. Cancel it or change it first.`);
    }
    await this.prisma.$transaction(async (tx) => {
      await tx.campaignList.delete({ where: { id: row.id } });
      await this.audit.record({ action: 'campaigns.list.delete', actor, targetType: 'campaign_list', targetId: row.id, target: row.name, organizationId: row.organizationId }, ctx, tx);
      await this.events.emit('campaign_list.deleted', { id: row.id, name: row.name }, { organizationId: row.organizationId }, tx);
    });
  }

  /**
   * The HTML a website can paste to collect sign-ups. It posts straight to
   * this server, needs no script and no cookie, and only ever causes a
   * confirmation message: nobody is subscribed until they click the link in
   * it, so a form submitted by someone else cannot sign a person up.
   */
  async signupForm(actor: Actor, id: string): Promise<SignupFormDto> {
    const row = await this.findList(actor, id);
    const action = this.support.formUrl(row.formKey);
    const html = [
      `<form method="post" action="${escapeHtml(action)}">`,
      `  <label for="rexo-email">Email address</label>`,
      `  <input id="rexo-email" type="email" name="email" required autocomplete="email">`,
      `  <label for="rexo-name">Name (optional)</label>`,
      `  <input id="rexo-name" type="text" name="name" autocomplete="name">`,
      `  <!-- Leave this hidden field empty: it catches automated sign-ups. -->`,
      `  <input type="text" name="website" tabindex="-1" autocomplete="off" style="position:absolute;left:-9999px" aria-hidden="true">`,
      `  <!-- Optional: the visitor's time zone, so campaigns can arrive at the same local time for everyone. -->`,
      `  <!-- Without the script the field stays empty and the campaign's own time zone is used. -->`,
      `  <input type="hidden" name="timezone" value="">`,
      `  <script>try{document.currentScript.previousElementSibling.value=Intl.DateTimeFormat().resolvedOptions().timeZone}catch(e){}</script>`,
      `  <button type="submit">Subscribe to ${escapeHtml(row.name)}</button>`,
      `  <p>We will send you an email to confirm. You can unsubscribe at any time.</p>`,
      `</form>`,
    ].join('\n');
    return { action, html, ready: Boolean(row.sendingDomain?.verifiedAt) };
  }

  // --- subscribers ----------------------------------------------------------------

  async listSubscribers(actor: Actor, listId: string, query: SubscriberListQueryDto): Promise<SubscriberListDto> {
    const list = await this.findList(actor, listId);
    const p = paging(query);
    const where: Prisma.CampaignSubscriberWhereInput = {
      listId: list.id,
      ...(query.status ? { status: query.status } : {}),
      ...(query.verification === 'unchecked' ? { verification: null } : query.verification ? { verification: query.verification } : {}),
      ...(p.q ? { OR: [{ email: { contains: p.q.toLowerCase() } }, { name: { contains: p.q, mode: 'insensitive' } }] } : {}),
    };
    const [rows, total] = await Promise.all([
      this.prisma.campaignSubscriber.findMany({ where, orderBy: { createdAt: 'desc' }, skip: p.skip, take: p.take }),
      this.prisma.campaignSubscriber.count({ where }),
    ]);
    const tags = await tagsOf(this.prisma, rows.map((r) => r.id));
    return pageOf(rows.map((r) => subscriberDto(r, tags.get(r.id))), total, p);
  }

  /** One subscriber as the API shows it, with their tags. */
  async subscriberView(row: CampaignSubscriber): Promise<SubscriberDto> {
    return subscriberDto(row, (await tagsOf(this.prisma, [row.id])).get(row.id));
  }

  async findSubscriber(actor: Actor, id: string): Promise<CampaignSubscriber> {
    const row = await this.prisma.campaignSubscriber.findFirst({ where: scoped(actor, { id }) });
    if (!row) throw notFound('The subscriber');
    return row;
  }

  async getSubscriber(actor: Actor, id: string): Promise<SubscriberDto> {
    return this.subscriberView(await this.findSubscriber(actor, id));
  }

  async addSubscriber(actor: Actor, listId: string, dto: CreateSubscriberDto, ctx: RequestContext): Promise<SubscriberDto> {
    const list = await this.findList(actor, listId);
    const email = normalizeEmail(dto.email);
    if (!email) throw validationFailed({ email: 'Enter a valid email address. Addresses with accents or other non-English letters cannot be used.' });
    const fields = cleanFields(dto.fields);
    if (!fields.ok) throw validationFailed({ fields: fields.message });
    const tagNames = cleanTagNames(dto.tags);
    if (dto.timeZone && !isTimeZone(dto.timeZone)) throw validationFailed({ timeZone: 'Use a time zone name such as Europe/Berlin, or leave it empty.' });
    const suppressed = await suppressionOf(this.prisma, list.organizationId, email);
    if (suppressed) {
      throw conflict(
        'address_suppressed',
        `${email} is on the suppression list (${SUPPRESSION_LABEL[suppressed.reason] ?? suppressed.reason}), so it cannot be added. The person can sign up again through the sign-up form.`,
        { email: 'This address is on the suppression list.' },
      );
    }
    const existing = await this.prisma.campaignSubscriber.findUnique({ where: { listId_email: { listId: list.id, email } } });
    if (existing) throw conflict('subscriber_exists', `${email} is already on this list.`, { email: 'Already on this list.' });
    const row = await this.prisma.$transaction(async (tx) => {
      const created = await tx.campaignSubscriber.create({
        data: {
          organizationId: list.organizationId,
          listId: list.id,
          email,
          name: dto.name?.trim() ?? '',
          fields: fields.value,
          timeZone: dto.timeZone ?? '',
          status: 'subscribed',
          consentSource: actor.via === 'token' ? 'api' : 'manual',
          consentAt: new Date(),
          consentBy: actor.email,
          consentIp: ctx.ip,
          consentNote: dto.consentNote.trim(),
        },
      });
      await this.audit.record(
        { action: 'campaigns.subscriber.create', actor, targetType: 'campaign_subscriber', targetId: created.id, target: email, organizationId: list.organizationId },
        ctx,
        tx,
      );
      await this.events.emit('subscriber.subscribed', { listId: list.id, subscriberId: created.id, source: created.consentSource }, { organizationId: list.organizationId }, tx);
      // Workflows can start on the tags and fields a person arrives with.
      await addTags(tx, [created], tagNames);
      await recordSignals(tx, fieldSignals(created, {}, fields.value));
      return created;
    });
    return this.subscriberView(row);
  }

  async updateSubscriber(actor: Actor, id: string, dto: UpdateSubscriberDto, ctx: RequestContext): Promise<SubscriberDto> {
    const row = await this.findSubscriber(actor, id);
    const fields = dto.fields !== undefined ? cleanFields(dto.fields) : null;
    if (fields && !fields.ok) throw validationFailed({ fields: fields.message });
    const tagNames = dto.tags !== undefined ? cleanTagNames(dto.tags) : null;
    if (dto.timeZone && !isTimeZone(dto.timeZone)) throw validationFailed({ timeZone: 'Use a time zone name such as Europe/Berlin, or leave it empty.' });
    const unsubscribing = dto.status === 'unsubscribed' && ['subscribed', 'pending'].includes(row.status);
    const updated = await this.prisma.$transaction(async (tx) => {
      const result = await tx.campaignSubscriber.update({
        where: { id: row.id },
        data: {
          ...(dto.timeZone !== undefined ? { timeZone: dto.timeZone } : {}),
          ...(dto.name !== undefined ? { name: dto.name.trim() } : {}),
          ...(fields?.ok ? { fields: fields.value } : {}),
          ...(unsubscribing ? { status: 'unsubscribed', unsubscribedAt: new Date() } : {}),
        },
      });
      if (unsubscribing) {
        await suppress(tx, row.organizationId, row.email, 'unsubscribed', `Unsubscribed by ${actor.email}`);
        await this.events.emit('subscriber.unsubscribed', { listId: row.listId, subscriberId: row.id, by: 'administrator' }, { organizationId: row.organizationId }, tx);
      }
      await this.audit.record(
        { action: 'campaigns.subscriber.update', actor, targetType: 'campaign_subscriber', targetId: row.id, target: row.email, organizationId: row.organizationId, details: { ...dto } },
        ctx,
        tx,
      );
      if (fields?.ok) await recordSignals(tx, fieldSignals(row, fieldsOf(row.fields), fields.value));
      if (tagNames) await setTags(tx, row, tagNames);
      return result;
    });
    return this.subscriberView(updated);
  }

  async removeSubscriber(actor: Actor, id: string, ctx: RequestContext): Promise<void> {
    const row = await this.findSubscriber(actor, id);
    await this.prisma.$transaction(async (tx) => {
      await tx.campaignSubscriber.delete({ where: { id: row.id } });
      await this.audit.record(
        { action: 'campaigns.subscriber.delete', actor, targetType: 'campaign_subscriber', targetId: row.id, target: row.email, organizationId: row.organizationId },
        ctx,
        tx,
      );
    });
  }

  // --- imports ------------------------------------------------------------------

  /** What would happen to each row. Nothing is written. */
  private async evaluate(
    list: CampaignList,
    rows: ImportRowDto[],
  ): Promise<Array<ImportRowResultDto & { clean?: { email: string; name: string; fields: Record<string, string>; tags: string[]; timeZone: string } }>> {
    const emails = rows.map((r) => normalizeEmail(r.email)).filter((e): e is string => Boolean(e));
    const [suppressed, existing] = await Promise.all([
      this.prisma.campaignSuppression.findMany({ where: { organizationId: list.organizationId, email: { in: emails } }, select: { email: true, reason: true } }),
      this.prisma.campaignSubscriber.findMany({ where: { listId: list.id, email: { in: emails } }, select: { email: true, status: true } }),
    ]);
    const suppressedBy = new Map(suppressed.map((s) => [s.email, s.reason]));
    const existingBy = new Map(existing.map((s) => [s.email, s.status]));
    const seen = new Set<string>();
    return rows.map((r, index) => {
      const row = index + 1;
      const email = normalizeEmail(r.email);
      const shown = r.email.trim().slice(0, 320);
      if (!email) return { row, email: shown, outcome: 'skip', message: 'Not a valid email address.' };
      if (seen.has(email)) return { row, email, outcome: 'skip', message: 'This address appears earlier in the file.' };
      seen.add(email);
      const reason = suppressedBy.get(email);
      if (reason) {
        return { row, email, outcome: 'skip', message: `On the suppression list (${SUPPRESSION_LABEL[reason] ?? reason}). Imports cannot add it back.` };
      }
      const status = existingBy.get(email);
      if (status) return { row, email, outcome: 'skip', message: `Already on this list (${status}).` };
      const fields = cleanFields(r.fields);
      if (!fields.ok) return { row, email, outcome: 'skip', message: fields.message };
      let tags: string[];
      try {
        tags = cleanTagNames(r.tags);
      } catch {
        return { row, email, outcome: 'skip', message: `The tags are not valid: use up to 50 characters each, separated by commas.` };
      }
      return {
        row,
        email,
        outcome: 'add',
        message: '',
        clean: { email, name: (r.name ?? '').trim().slice(0, 200), fields: fields.value, tags, timeZone: cleanTimeZone(r.timeZone?.trim()) },
      };
    });
  }

  async previewImport(actor: Actor, listId: string, rows: ImportRowDto[]): Promise<ImportPreviewDto> {
    const list = await this.findList(actor, listId);
    const results = (await this.evaluate(list, rows)).map(({ clean: _clean, ...rest }) => rest);
    return { rows: results, add: results.filter((r) => r.outcome === 'add').length, skip: results.filter((r) => r.outcome === 'skip').length };
  }

  async createImport(actor: Actor, listId: string, dto: CreateImportDto, ctx: RequestContext): Promise<ImportDto> {
    const list = await this.findList(actor, listId);
    const row = await this.prisma.$transaction(async (tx) => {
      const created = await tx.campaignImport.create({
        data: {
          organizationId: list.organizationId,
          listId: list.id,
          fileName: dto.fileName?.trim() ?? '',
          consentStatement: dto.consentStatement.trim(),
          confirmedBy: actor.email,
          confirmedById: actor.adminId,
          confirmedIp: ctx.ip,
        },
      });
      await this.audit.record(
        {
          action: 'campaigns.import.create',
          actor,
          targetType: 'campaign_list',
          targetId: list.id,
          target: list.name,
          organizationId: list.organizationId,
          details: { importId: created.id, fileName: created.fileName, consentStatement: created.consentStatement },
        },
        ctx,
        tx,
      );
      return created;
    });
    return this.importDto(row);
  }

  private importDto(row: { id: string; listId: string; fileName: string; consentStatement: string; confirmedBy: string; added: number; skipped: number; createdAt: Date }): ImportDto {
    return {
      id: row.id,
      listId: row.listId,
      fileName: row.fileName,
      consentStatement: row.consentStatement,
      confirmedBy: row.confirmedBy,
      added: row.added,
      skipped: row.skipped,
      createdAt: row.createdAt,
    };
  }

  /** Adds a batch of rows to an import. Rows are checked exactly as in the preview. */
  async addImportRows(actor: Actor, importId: string, rows: ImportRowDto[]): Promise<ImportRowsResultDto> {
    const record = await this.prisma.campaignImport.findFirst({ where: scoped(actor, { id: importId }) });
    if (!record) throw notFound('The import');
    if (Date.now() - record.createdAt.getTime() > 24 * 3600 * 1000) {
      throw conflict('import_expired', 'This import was started more than a day ago. Start a new import and confirm consent again.');
    }
    const list = await this.findList(actor, record.listId);
    const results = await this.evaluate(list, rows);
    const adds = results.filter((r) => r.clean);
    const now = new Date();
    const note = `Imported${record.fileName ? ` from ${record.fileName}` : ''}: ${record.consentStatement}`.slice(0, 500);
    const created = await this.prisma.campaignSubscriber.createMany({
      data: adds.map((r) => ({
        organizationId: list.organizationId,
        listId: list.id,
        email: r.clean?.email as string,
        name: r.clean?.name ?? '',
        fields: r.clean?.fields ?? {},
        timeZone: r.clean?.timeZone ?? '',
        status: 'subscribed',
        consentSource: 'import',
        consentAt: now,
        consentBy: record.confirmedBy,
        consentIp: record.confirmedIp,
        consentNote: note,
      })),
      skipDuplicates: true,
    });
    const skipped = results.length - created.count;
    // The "tags" column: put the tags on the people this batch added.
    const tagged = adds.filter((r) => (r.clean?.tags.length ?? 0) > 0);
    if (tagged.length > 0) {
      const people = await this.prisma.campaignSubscriber.findMany({
        where: { listId: list.id, email: { in: tagged.map((r) => r.clean?.email as string) }, consentSource: 'import', consentAt: now },
        select: { id: true, organizationId: true, email: true },
      });
      const byEmail = new Map(people.map((p) => [p.email, p]));
      const groups = new Map<string, { names: string[]; people: typeof people }>();
      for (const r of tagged) {
        const person = byEmail.get(r.clean?.email as string);
        if (!person) continue;
        const names = r.clean?.tags ?? [];
        const key = names.map((n) => n.toLowerCase()).sort().join(',');
        const group = groups.get(key) ?? { names, people: [] };
        group.people.push(person);
        groups.set(key, group);
      }
      for (const group of groups.values()) await addTags(this.prisma, group.people, group.names);
    }
    await this.prisma.campaignImport.update({ where: { id: record.id }, data: { added: { increment: created.count }, skipped: { increment: skipped } } });
    if (created.count > 0) {
      await this.events.emitQuietly('subscribers.imported', { listId: list.id, importId: record.id, added: created.count }, { organizationId: list.organizationId });
    }
    return { added: created.count, skipped, rows: results.map(({ clean: _clean, ...rest }) => rest) };
  }

  // --- suppression ----------------------------------------------------------------

  async listSuppressions(actor: Actor, query: SuppressionListQueryDto): Promise<SuppressionListDto> {
    const p = paging(query);
    const where: Prisma.CampaignSuppressionWhereInput = {
      ...orgFilter(actor, query.organizationId),
      ...(query.reason ? { reason: query.reason } : {}),
      ...(p.q ? { email: { contains: p.q.toLowerCase() } } : {}),
    };
    const [rows, total] = await Promise.all([
      this.prisma.campaignSuppression.findMany({ where, orderBy: { createdAt: 'desc' }, skip: p.skip, take: p.take }),
      this.prisma.campaignSuppression.count({ where }),
    ]);
    return pageOf(rows.map(suppressionDto), total, p);
  }

  async addSuppression(actor: Actor, dto: CreateSuppressionDto, ctx: RequestContext): Promise<SuppressionDto> {
    const organizationId = await resolveOrganization(this.prisma, actor, dto.organizationId);
    const email = normalizeEmail(dto.email);
    if (!email) throw validationFailed({ email: 'Enter a valid email address.' });
    await suppress(this.prisma, organizationId, email, 'manual', dto.detail?.trim() || `Added by ${actor.email}`);
    await this.audit.record({ action: 'campaigns.suppression.create', actor, targetType: 'campaign_suppression', target: email, organizationId }, ctx);
    const row = await this.prisma.campaignSuppression.findUniqueOrThrow({ where: { organizationId_email: { organizationId, email } } });
    return suppressionDto(row);
  }

  async removeSuppression(actor: Actor, id: string, ctx: RequestContext): Promise<void> {
    const row = await this.prisma.campaignSuppression.findFirst({ where: scoped(actor, { id }) });
    if (!row) throw notFound('The suppressed address');
    if (!(REMOVABLE_REASONS as readonly string[]).includes(row.reason)) {
      throw conflict(
        'suppression_locked',
        row.reason === 'complaint'
          ? 'This person reported your mail as spam. Only they can lift that, by signing up again through the sign-up form and confirming.'
          : 'This person unsubscribed. Only they can lift that, by signing up again through the sign-up form and confirming.',
      );
    }
    await this.prisma.$transaction(async (tx) => {
      await tx.campaignSuppression.delete({ where: { id: row.id } });
      // An address taken off the list for bouncing goes back to receiving mail.
      await tx.campaignSubscriber.updateMany({
        where: { organizationId: row.organizationId, email: row.email, status: 'bounced' },
        data: { status: 'subscribed', softBounces: 0 },
      });
      await this.audit.record(
        { action: 'campaigns.suppression.delete', actor, targetType: 'campaign_suppression', targetId: row.id, target: row.email, organizationId: row.organizationId, details: { reason: row.reason } },
        ctx,
        tx,
      );
    });
  }
}
