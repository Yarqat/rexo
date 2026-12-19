import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import type { Campaign, CampaignList, CampaignSendingDomain, CampaignSubscriber } from '@prisma/client';
import type { Actor } from '../../auth/actor';
import { notFound } from '../../common/errors';
import type { DnsRecordResult } from '../../domains/dns-health.service';
import { PrismaService } from '../../infra/prisma.service';
import { AbTestService } from '../ab-test.service';
import { sendingAllowed, CampaignEngine } from '../engine.service';
import { storedVariants } from '../lib/abtest';
import { byteSize, type Finding, GMAIL_CLIP_BYTES, imagesWithoutAlt, kb, subjectFindings, textLooksEmpty } from '../lib/presend';
import { mergeTags, renderFor, trackableLinks } from '../lib/render';
import { clock, describeLocal, inQuietMinutes, isLocalDateTime, isTimeZone, localDeliveryWindow, utcToLocal } from '../lib/schedule';
import { CampaignMailer } from '../mailer.service';
import { REQUIRED_DNS } from '../sending-domains.service';
import { scoped } from '../scope';
import { CampaignsSupport } from '../support.service';
import { CampaignAudienceService } from './audience.service';
import { EstimateService } from './estimate.service';
import { checkLinks, LINK_CHECK_NETWORK, type LinkCheckNetwork } from './link-check';
import type { CheckItemDto, PresendDto, SpamCheckDto } from './sending.dto';
import { CampaignSettingsService } from './settings.service';
import { checkSpam } from './spam-check';

type Row = Campaign & { list: CampaignList; sendingDomain: CampaignSendingDomain };
type Section = 'recipients' | 'message' | 'sender' | 'schedule' | 'delivery' | 'tracking';

const KNOWN_TAGS = new Set(['email', 'name', 'first_name', 'unsubscribe_url', 'postal_address', 'list_name']);
const UNSUB_TAG_RE = /\{\{\s*unsubscribe_url\s*(\|[^}]*)?\}\}/;

/**
 * The check run before a campaign is sent: everything that would stop it
 * (blocks), what is likely to hurt delivery or look wrong (warnings), and
 * what is simply worth knowing. The spam score comes from the server's own
 * Rspamd; links are checked without reaching private addresses. Neither
 * failing to answer stops anything: they show as "could not check".
 */
@Injectable()
export class PresendService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly support: CampaignsSupport,
    private readonly settings: CampaignSettingsService,
    private readonly audience: CampaignAudienceService,
    private readonly estimates: EstimateService,
    private readonly abTests: AbTestService,
    private readonly engine: CampaignEngine,
    private readonly mailer: CampaignMailer,
    @Inject(LINK_CHECK_NETWORK) private readonly network: LinkCheckNetwork,
  ) {}

  async run(actor: Actor, id: string, now = new Date()): Promise<PresendDto> {
    const row = await this.prisma.campaign.findFirst({ where: scoped(actor, { id }), include: { list: true, sendingDomain: true } });
    if (!row) throw notFound('The campaign');
    const items: CheckItemDto[] = [];
    const add = (section: Section, f: Finding | (Omit<Finding, 'level'> & { level: Finding['level'] | 'unknown' })): void => {
      items.push({ section, ...f });
    };
    const org = await this.settings.of(row.organizationId);
    const prepared = this.settings.prepare(row, org);

    // --- recipients
    const counted = await this.audience.count(row, now);
    if (counted.total === 0) {
      add('recipients', { id: 'recipients', level: 'block', title: 'Nobody would receive this campaign', detail: 'No one on the chosen lists and segments is subscribed, unsuppressed and outside the exclusions and the frequency cap.' });
    } else {
      add('recipients', { id: 'recipients', level: 'pass', title: `${counted.total} ${counted.total === 1 ? 'person' : 'people'} would receive it`, detail: 'Each person gets one message, even if they are on several of the lists.' });
    }
    if (counted.excluded > 0) add('recipients', { id: 'excluded', level: 'info', title: `${counted.excluded} left out by your exclusions`, detail: 'They are on a list or in a segment you chose not to send to.' });
    if (counted.capped > 0) {
      add('recipients', { id: 'capped', level: 'info', title: `${counted.capped} left out by the frequency cap`, detail: `They got another campaign in the last ${row.frequencyCapHours} hours.` });
    }

    // --- message
    const variants = row.abEnabled ? storedVariants(row.abVariants) : [];
    const subjects = variants.length > 1 ? variants.map((v) => v.subject) : [row.subject];
    if (!row.subject.trim()) add('message', { id: 'subject', level: 'block', title: 'The subject is empty', detail: 'Add a subject.' });
    for (const [i, s] of subjects.entries()) {
      for (const f of subjectFindings(s, subjects.length > 1 ? `Subject ${String.fromCharCode(65 + i)}` : 'The subject')) add('message', f);
    }
    if (!row.html.trim() && !row.text.trim()) add('message', { id: 'content', level: 'block', title: 'The message is empty', detail: 'Write the message.' });
    if (!row.preheader.trim()) add('message', { id: 'preheader', level: 'info', title: 'No preview text', detail: 'Inboxes then show the first words of the message after the subject. A short preview text usually reads better.' });
    const sample = await this.sampleSubscriber(row);
    const unsubscribeUrl = this.support.publicLink('unsubscribe/check');
    const rendered = renderFor(
      { subject: row.subject, html: prepared.html, text: prepared.text },
      { email: sample.email, name: sample.name, fields: (sample.fields ?? {}) as Record<string, unknown>, unsubscribeUrl, postalAddress: prepared.list.postalAddress, listName: row.list.name },
    );
    const size = byteSize(rendered.html);
    if (size > GMAIL_CLIP_BYTES) {
      add('message', { id: 'size', level: 'warn', title: `The message is ${kb(size)}: Gmail will cut it short`, detail: 'Gmail hides everything after about 102 KB of HTML behind "View entire message", including the unsubscribe link. Shorten it or use fewer blocks.' });
    } else {
      add('message', { id: 'size', level: 'pass', title: `Message size ${kb(size)}`, detail: 'Under the 102 KB at which Gmail cuts messages short.' });
    }
    const noAlt = imagesWithoutAlt(row.html);
    if (noAlt > 0) {
      add('message', { id: 'alt', level: 'warn', title: `${noAlt} ${noAlt === 1 ? 'picture has' : 'pictures have'} no alternative text`, detail: 'Many mail apps block pictures at first, and screen readers read the alternative text aloud. Describe each picture, or mark it as decoration with an empty alt.' });
    }
    if (!UNSUB_TAG_RE.test(row.html)) add('message', { id: 'unsubscribe', level: 'info', title: 'An unsubscribe link is added at the bottom', detail: 'Your message does not place {{ unsubscribe_url }} itself, so Rexo adds the link to the footer. Every message also carries the one-click unsubscribe header.' });
    const unknown = await this.unknownTags(row, prepared.html, prepared.text, row.preheader, ...subjects);
    if (unknown.length > 0) {
      add('message', { id: 'merge_fields', level: 'warn', title: 'Some merge fields have no data', detail: `${unknown.map((t) => `{{ ${t} }}`).join(', ')} will come out empty unless you give a default, like {{ company | your company }}.` });
    }
    if (!row.text.trim()) add('message', { id: 'text', level: 'info', title: 'The plain-text version is made from the HTML', detail: 'You can write your own under Message if you prefer.' });
    if (textLooksEmpty(prepared.text, row.html)) add('message', { id: 'text_short', level: 'warn', title: 'The message has almost no text', detail: 'Messages made mostly of pictures are often treated as spam and say nothing when pictures are blocked. Add some text.' });

    // --- links and spam score (network, in parallel)
    const links = trackableLinks(prepared.html);
    const [linkResults, spam] = await Promise.all([checkLinks(links, this.network), this.spam(row, prepared, sample)]);
    const broken = linkResults.filter((l) => l.status === 'broken' || l.status === 'unreachable');
    if (links.length === 0) add('message', { id: 'links', level: 'pass', title: 'No links to check', detail: '' });
    else if (broken.length > 0) add('message', { id: 'links', level: 'warn', title: `${broken.length} of ${linkResults.length} links may not work`, detail: broken.map((l) => `${l.url}: ${l.detail}`).join(' ') });
    else add('message', { id: 'links', level: 'pass', title: `${linkResults.length} ${linkResults.length === 1 ? 'link works' : 'links work'}`, detail: linkResults.some((l) => l.status === 'blocked') ? 'Links to private or internal addresses were not checked.' : '' });
    if (spam.status !== 'ok') add('message', { id: 'spam', level: 'unknown', title: "Couldn't check the spam score", detail: `${spam.reason} You can still send.` });
    else if (spam.action === 'reject') add('message', { id: 'spam', level: 'block', title: `Spam score ${spam.score}: the server's own filter would refuse it`, detail: 'Look at the reasons below and change the message.' });
    else if (spam.score !== null && spam.required !== null && spam.score >= Math.min(5, spam.required / 2)) {
      add('message', { id: 'spam', level: 'warn', title: `Spam score ${spam.score}: likely to land in spam folders`, detail: 'Lower is better; most newsletters score under 2. See the reasons below.' });
    } else add('message', { id: 'spam', level: 'pass', title: `Spam score ${spam.score}`, detail: 'Low: the content does not look like spam.' });

    // --- sender
    const records = Array.isArray(row.sendingDomain.dnsRecords) ? (row.sendingDomain.dnsRecords as unknown as DnsRecordResult[]) : [];
    const failing = REQUIRED_DNS.filter((type) => records.find((r) => r.type === type)?.status !== 'ok');
    if (!row.sendingDomain.verifiedAt || failing.length > 0) {
      add('sender', { id: 'dns', level: 'block', title: `${row.sendingDomain.name} is not ready to send`, detail: `Check its DNS records (${(failing.length ? failing : REQUIRED_DNS).join(', ')}) on the sending domain's page.` });
    } else if (!(await sendingAllowed(this.prisma, row.sendingDomain.id))) {
      add('sender', { id: 'dns', level: 'block', title: `${row.sendingDomain.name} cannot send now`, detail: 'Its domain or organisation is suspended, or its domain is no longer verified.' });
    } else {
      add('sender', { id: 'dns', level: 'pass', title: `${row.sendingDomain.name} passes its DNS checks`, detail: 'MX, SPF, DKIM, DMARC and reverse DNS are in place.' });
    }
    if (!prepared.list.postalAddress.trim()) {
      add('sender', { id: 'postal', level: 'block', title: 'No postal address', detail: `Add one to the list "${row.list.name}" or as the organisation's default under Campaigns → Settings. Anti-spam laws in many countries require it.` });
    }
    if (!row.fromName.trim()) add('sender', { id: 'from_name', level: 'info', title: 'No sender name', detail: 'People recognise a name more easily than an address.' });
    if (!row.replyTo) add('sender', { id: 'reply_to', level: 'info', title: 'Replies go to the sender address', detail: 'Replies to the sender address are not kept. Set "Replies go to" to an address you read.' });

    // --- schedule, delivery and tracking
    for (const [field, message] of Object.entries(this.settings.conflicts(row))) add(field === 'resend' ? 'tracking' : 'schedule', { id: field, level: 'block', title: 'These settings do not work together', detail: message });
    for (const problem of this.abTests.problems(row)) add('tracking', { id: 'ab_test', level: 'block', title: 'The subject-line test is not ready', detail: problem });
    const zone = isTimeZone(row.timeZone) ? row.timeZone : 'UTC';
    if (row.localDelivery) {
      if (!isLocalDateTime(row.sendAtLocal)) {
        add('schedule', { id: 'local_time', level: 'block', title: 'Choose the date and time', detail: "Delivering in each person's time zone needs the time it should arrive where they live." });
      } else {
        const quiet = org.quietHoursEnabled ? { start: org.quietStart, end: org.quietEnd } : null;
        const chosenMinute = Number(row.sendAtLocal.slice(11, 13)) * 60 + Number(row.sendAtLocal.slice(14, 16));
        const quietChosen = quiet !== null && inQuietMinutes(chosenMinute, quiet);
        const window = localDeliveryWindow(row.sendAtLocal, quiet);
        add('schedule', {
          id: 'local_window',
          level: 'info',
          title: 'Sending is spread over about 26 hours',
          detail: `The first people (furthest east) get it from ${describeLocal(window.first, zone)}, the last up to ${describeLocal(window.last, zone)}. People without a known time zone get it at ${quietChosen && quiet ? clock(quiet.end) : row.sendAtLocal.slice(11)} in ${zone}.`,
        });
        if (window.first.getTime() < now.getTime()) {
          add('schedule', {
            id: 'local_passed',
            level: 'warn',
            title: 'That time has already passed in some places',
            detail: `People where it is already later than the chosen time get it at once${org.quietHoursEnabled ? ', or when quiet hours end where they live' : ''}. Schedule at least a day ahead to reach everyone at the same local time.`,
          });
        }
        if (quietChosen && quiet) {
          add('schedule', {
            id: 'quiet_local',
            level: 'info',
            title: 'The chosen time is inside your quiet hours',
            detail: `Quiet hours apply where each person lives, so everyone gets it when they end: at ${clock(quiet.end)} their time${quiet.start > quiet.end && chosenMinute >= quiet.start ? ' the next day' : ''}.`,
          });
        }
      }
    } else if (isLocalDateTime(row.sendAtLocal) && row.status === 'draft') {
      const at = utcToLocal(now, zone);
      if (row.sendAtLocal < at) add('schedule', { id: 'time_passed', level: 'warn', title: 'The chosen time has passed', detail: 'It would be sent at once. Choose a later time, or send now.' });
    }
    const estimate = await this.estimates.estimate(row, {}, now, counted);
    add('delivery', {
      id: 'limit',
      level: 'info',
      title: `Daily limit for ${row.sendingDomain.name}: ${estimate.todayCap} today${estimate.warmup ? ' (warming up)' : ''}`,
      detail: `${estimate.sentToday} already used today by all campaigns and workflows on this domain.${estimate.warmup ? ' The warm-up raises the limit day by day while bounces and spam reports stay low.' : ''}`,
    });
    add('delivery', { id: 'estimate', level: estimate.finishAt ? 'info' : 'warn', title: 'Estimated finish', detail: estimate.summary });
    if (row.trackClicks || row.trackOpens) {
      add('tracking', { id: 'tracking', level: 'pass', title: `Counting ${[row.trackClicks ? 'clicks' : '', row.trackOpens ? 'opens (an estimate)' : ''].filter(Boolean).join(' and ')}`, detail: '' });
    }
    if (row.utmEnabled) add('tracking', { id: 'utm', level: 'pass', title: 'UTM tags are added to links', detail: row.utmDomains.length ? `Only links to ${row.utmDomains.join(', ')}.` : 'To every web link except unsubscribe and other Rexo links.' });

    const sender = row.fromName ? `${row.fromName} <${row.fromLocalPart}@${row.sendingDomain.name}>` : `${row.fromLocalPart}@${row.sendingDomain.name}`;
    const schedule = row.localDelivery && isLocalDateTime(row.sendAtLocal)
      ? `${row.sendAtLocal.slice(0, 10)} at ${row.sendAtLocal.slice(11)} in each person's time zone (${zone} for people without one)`
      : isLocalDateTime(row.sendAtLocal)
        ? describeLocal(estimate.startAt, zone)
        : 'Now';
    return {
      ready: !items.some((i) => i.level === 'block'),
      items,
      spam,
      links: linkResults,
      summary: {
        recipients: { matched: counted.matched, excluded: counted.excluded, capped: counted.capped },
        total: counted.total,
        sender,
        replyTo: row.replyTo,
        subjects,
        schedule,
        startAt: estimate.startAt,
        finishAt: estimate.finishAt,
        estimate: estimate.summary,
      },
      checkedAt: now,
    };
  }

  /** The first subscribed person on the campaign's list, or a made-up one. */
  private async sampleSubscriber(row: Row): Promise<Pick<CampaignSubscriber, 'id' | 'email' | 'name' | 'fields'> & Partial<CampaignSubscriber>> {
    const first = await this.prisma.campaignSubscriber.findFirst({ where: { listId: row.listId, status: 'subscribed' }, orderBy: { createdAt: 'asc' } });
    return first ?? { id: randomUUID(), email: `someone@${row.sendingDomain.name}`, name: 'Alex Example', fields: {} };
  }

  /** Merge fields no list of the campaign has data for. */
  private async unknownTags(row: Row, ...texts: string[]): Promise<string[]> {
    const lists = [row.listId, ...(await this.prisma.campaignAudience.findMany({ where: { campaignId: row.id, mode: 'include' }, select: { listId: true } })).map((a) => a.listId)];
    const seen = new Set<string>();
    const sample = await this.prisma.campaignSubscriber.findMany({ where: { listId: { in: lists } }, select: { fields: true }, take: 500 });
    for (const s of sample) for (const key of Object.keys((s.fields ?? {}) as object)) seen.add(key.toLowerCase());
    return [...new Set(texts.flatMap((t) => mergeTags(t)))].filter((tag) => !KNOWN_TAGS.has(tag) && !seen.has(tag.replace(/^fields\./, '')));
  }

  private async spam(row: Row, prepared: Row, sample: Pick<CampaignSubscriber, 'id' | 'email' | 'name' | 'fields'>): Promise<SpamCheckDto> {
    const subscriber = { ...sample, listId: row.listId, organizationId: row.organizationId } as CampaignSubscriber;
    const links = row.trackClicks ? trackableLinks(prepared.html) : [];
    const built = this.engine.build(prepared, randomUUID(), subscriber, links);
    const result = await checkSpam(this.support.config.campaigns.spamCheckUrl, this.support.config.rspamdPassword, this.mailer.render(built.message), {
      from: built.from,
      to: subscriber.email,
      helo: this.support.config.hostname,
    });
    if (result.status !== 'ok') return { status: 'unavailable', score: null, required: null, action: null, symbols: [], reason: result.reason };
    return { status: 'ok', score: result.score, required: result.required, action: result.action, symbols: result.symbols, reason: '' };
  }
}
