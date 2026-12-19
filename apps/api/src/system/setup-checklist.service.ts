import { open } from 'node:fs/promises';
import { isIP } from 'node:net';
import path from 'node:path';
import { domainToUnicode } from 'node:url';
import { Inject, Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type { Actor } from '../auth/actor';
import { type AuditContext, AuditService } from '../audit/audit.service';
import { tooManyRequests } from '../common/errors';
import { log } from '../common/logger';
import { type AppConfig, CONFIG } from '../config/config';
import { DnsLookupError, DnsResolver } from '../domains/dns-resolver';
import type { DnsRecordResult } from '../domains/dns-health.service';
import { DomainsService } from '../domains/domains.service';
import { PrismaService } from '../infra/prisma.service';
import { RedisService } from '../infra/redis.service';
import { INSTALL_REPORT_FILE, MAX_REPORT_BYTES, parseInstallReport, type ReportRead } from './install-report';
import {
  certificateItem,
  type DnsAnswer,
  firewallItem,
  hostnameItem,
  type LiveResults,
  noteItem,
  port25Item,
  reportChecks,
  reverseDnsItem,
  type ServerFacts,
} from './setup-checklist';
import type { SetupChecklistDto, SetupDomainDto, SetupItemDto, SetupMailboxDto, SetupTestEmailDto } from './setup-checklist.dto';
import { SetupProbes } from './setup-probes';

export const SETUP_LIVE_KEY = 'system.setup_checklist.live';
export const SETUP_STATE_KEY = 'system.setup_checklist';
/** Live checks run at most this often; in between, the last results are shown. */
export const RECHECK_MIN_MS = 30_000;
/** "I sent a test email" may be recorded this many times an hour. */
export const TEST_EMAIL_PER_HOUR = 5;
/** How many verified domains have their DNS records checked again with the live checks. */
const DOMAINS_RECHECKED = 3;
const LIVE_ITEMS: ReadonlySet<SetupItemDto['id']> = new Set(['hostname', 'reverse_dns', 'port25_out', 'certificate']);

interface ChecklistState {
  hiddenAt: string | null;
  hiddenBy: string | null;
  testEmailAt: string | null;
  testEmailBy: string | null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function str(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

/** Reads at most `max` bytes. Null when the file is not there; throws for anything else. */
async function readSmallFile(file: string, max: number): Promise<{ text: string; tooLarge: boolean } | null> {
  let handle;
  try {
    handle = await open(file, 'r');
    const { size } = await handle.stat();
    if (size > max) return { text: '', tooLarge: true };
    const buffer = Buffer.alloc(size);
    await handle.read(buffer, 0, size, 0);
    return { text: buffer.toString('utf8'), tooLarge: false };
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return null;
    throw err;
  } finally {
    await handle?.close().catch(() => undefined);
  }
}

/** The cached live results, or null when they are missing or not in the shape this version writes. */
export function parseLive(value: unknown): LiveResults | null {
  if (!isRecord(value) || typeof value.checkedAt !== 'string' || Number.isNaN(Date.parse(value.checkedAt))) return null;
  const answer = (v: unknown): v is DnsAnswer => isRecord(v) && Array.isArray(v.found) && v.found.every((x) => typeof x === 'string') && typeof v.failed === 'boolean';
  const ptr = (v: unknown) => v === null || (answer(v) && isRecord(v) && typeof v.ip === 'string');
  if (!answer(value.a) || !answer(value.aaaa) || !ptr(value.ptr4) || !ptr(value.ptr6)) return null;
  if (!isRecord(value.smtp) || typeof value.smtp.ok !== 'boolean' || typeof value.smtp.target !== 'string') return null;
  if (!isRecord(value.tls) || typeof value.tls.ok !== 'boolean') return null;
  return value as unknown as LiveResults;
}

/**
 * The "Finish setting up" checklist: what the installer found (its report in
 * the run folder), what the API can check itself right now, and how far the
 * owner has got with domains, mailboxes and a first test message.
 */
@Injectable()
export class SetupChecklistService {
  /** The live checks running now in this process, so two requests never start two runs. */
  private running: Promise<LiveResults> | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    private readonly audit: AuditService,
    private readonly dns: DnsResolver,
    private readonly domains: DomainsService,
    private readonly probes: SetupProbes,
    @Inject(CONFIG) private readonly config: AppConfig,
  ) {}

  /** install-report.json from the installer's run folder (mounted read-only at REXO_HOST_DIR). */
  async readReport(): Promise<ReportRead> {
    try {
      const file = await readSmallFile(path.join(this.config.updates.hostDir, INSTALL_REPORT_FILE), MAX_REPORT_BYTES);
      if (!file) return { state: 'missing' };
      if (file.tooLarge) return { state: 'invalid', problem: 'The install report is too large to read.' };
      const read = parseInstallReport(file.text);
      // A report written for another host name (copied from another server, or from before a rename) is not about this one.
      if (read.state === 'ok' && read.report.hostname && read.report.hostname !== this.config.hostname) {
        return { state: 'invalid', problem: `The install report is for ${read.report.hostname}, not ${this.config.hostname}. Run sudo rexo update to write a new one.` };
      }
      return read;
    } catch (err) {
      log('warn', 'Could not read the install report.', { err });
      return { state: 'invalid', problem: 'The install report could not be read.' };
    }
  }

  private serverFacts(read: ReportRead): ServerFacts {
    const report = read.state === 'ok' ? read.report : null;
    const fromEnv = this.config.publicIp;
    return {
      hostname: this.config.hostname,
      ipv4: report?.ipv4 ?? (isIP(fromEnv) === 4 ? fromEnv : null),
      ipv6: report?.ipv6 ?? (isIP(fromEnv) === 6 ? fromEnv.toLowerCase() : null),
    };
  }

  private async state(): Promise<ChecklistState> {
    const row = await this.prisma.setting.findUnique({ where: { key: SETUP_STATE_KEY } });
    const v = isRecord(row?.value) ? row.value : {};
    return { hiddenAt: str(v.hiddenAt), hiddenBy: str(v.hiddenBy), testEmailAt: str(v.testEmailAt), testEmailBy: str(v.testEmailBy) };
  }

  private async saveState(next: ChecklistState): Promise<void> {
    const value = next as unknown as Prisma.InputJsonValue;
    await this.prisma.setting.upsert({ where: { key: SETUP_STATE_KEY }, create: { key: SETUP_STATE_KEY, value }, update: { value } });
  }

  private async cachedLive(): Promise<LiveResults | null> {
    const row = await this.prisma.setting.findUnique({ where: { key: SETUP_LIVE_KEY } });
    return parseLive(row?.value);
  }

  private async lookup(run: () => Promise<string[]>): Promise<DnsAnswer> {
    try {
      return { found: (await run()).map((v) => v.toLowerCase()), failed: false };
    } catch (err) {
      if (err instanceof DnsLookupError) return { found: [], failed: true };
      throw err;
    }
  }

  /** Runs every live check once and stores the results. */
  private async runLive(actor: Actor): Promise<LiveResults> {
    const read = await this.readReport();
    const server = this.serverFacts(read);
    const host = this.config.hostname;
    const { smtpProbeAddr, tlsAddr, probeTimeoutMs } = this.config.setupChecklist;
    const [a, aaaa, smtp, tls] = await Promise.all([
      this.lookup(() => this.dns.a(host)),
      this.lookup(() => this.dns.aaaa(host)),
      this.probes.smtpGreeting(smtpProbeAddr, probeTimeoutMs),
      this.probes.certificate(tlsAddr, host, probeTimeoutMs),
    ]);
    // Without a known address, check the reverse DNS of what the name points to, like the domain DNS check does.
    const ip4 = server.ipv4 ?? a.found[0] ?? null;
    const [ptr4, ptr6] = await Promise.all([
      ip4 ? this.lookup(() => this.dns.ptr(ip4)).then((r) => ({ ...r, ip: ip4 })) : Promise.resolve(null),
      server.ipv6 ? this.lookup(() => this.dns.ptr(server.ipv6 as string)).then((r) => ({ ...r, ip: server.ipv6 as string })) : Promise.resolve(null),
    ]);
    const live: LiveResults = { checkedAt: new Date().toISOString(), a, aaaa, ptr4, ptr6, smtp: { ...smtp, target: smtpProbeAddr }, tls };
    const value = live as unknown as Prisma.InputJsonValue;
    await this.prisma.setting.upsert({ where: { key: SETUP_LIVE_KEY }, create: { key: SETUP_LIVE_KEY, value }, update: { value } });

    // The domain items read the stored DNS checks; refresh them with the same logic as the domain's DNS page.
    const verified = await this.prisma.domain.findMany({
      where: { verifiedAt: { not: null }, suspended: false },
      orderBy: { createdAt: 'asc' },
      take: DOMAINS_RECHECKED,
      select: { id: true },
    });
    for (const domain of verified) {
      await this.domains.dns(actor, domain.id).catch((err: unknown) => log('warn', 'Could not check a domain for the setup checklist.', { err }));
    }
    return live;
  }

  private startLive(actor: Actor): Promise<LiveResults> {
    if (!this.running) {
      this.running = this.runLive(actor).finally(() => {
        this.running = null;
      });
    }
    return this.running;
  }

  /**
   * The checklist. Answers at once: when the live results are older than
   * 30 seconds a new run starts in the background and `checking` says so;
   * ask again in a moment for the new results.
   */
  async get(actor: Actor): Promise<SetupChecklistDto> {
    const cached = await this.cachedLive();
    const stale = !cached || Date.now() - Date.parse(cached.checkedAt) >= RECHECK_MIN_MS;
    if (stale && !this.running) {
      void this.startLive(actor).catch((err: unknown) => log('warn', 'The setup checklist live checks failed.', { err }));
    }
    return this.build(cached, this.running !== null);
  }

  /** Runs the live checks now and waits for them. At most once every 30 seconds. */
  async recheck(actor: Actor): Promise<SetupChecklistDto> {
    if (!this.running) {
      const cached = await this.cachedLive();
      const wait = cached ? RECHECK_MIN_MS - (Date.now() - Date.parse(cached.checkedAt)) : 0;
      if (wait > 0) {
        throw tooManyRequests(`The checks ran less than 30 seconds ago. Try again in ${Math.ceil(wait / 1000)} seconds.`, wait / 1000);
      }
    }
    const live = await this.startLive(actor);
    return this.build(live, false);
  }

  async setHidden(actor: Actor, hidden: boolean, ctx: AuditContext): Promise<SetupChecklistDto> {
    const current = await this.state();
    await this.saveState({ ...current, hiddenAt: hidden ? new Date().toISOString() : null, hiddenBy: hidden ? actor.email : null });
    await this.audit.recordQuietly(
      { action: hidden ? 'system.setup_checklist_hidden' : 'system.setup_checklist_shown', actor, targetType: 'server', target: 'setup checklist' },
      ctx,
    );
    return this.build(await this.cachedLive(), this.running !== null);
  }

  /** The owner says they sent a test message from webmail. At most 5 times an hour. */
  async recordTestEmail(actor: Actor, ctx: AuditContext): Promise<SetupChecklistDto> {
    let count = 0;
    let ttl = 3600;
    try {
      ({ count, ttl } = await this.redis.hit('rl:setup-test-email', 3600));
    } catch (err) {
      log('warn', 'Rate limit check skipped because Redis did not answer.', { err });
    }
    if (count > TEST_EMAIL_PER_HOUR) {
      throw tooManyRequests(`A test message can be recorded ${TEST_EMAIL_PER_HOUR} times an hour. Try again in ${Math.ceil(ttl / 60)} minutes.`, ttl);
    }
    const current = await this.state();
    await this.saveState({ ...current, testEmailAt: new Date().toISOString(), testEmailBy: actor.email });
    await this.audit.recordQuietly({ action: 'system.setup_test_email_recorded', actor, targetType: 'server', target: 'setup checklist' }, ctx);
    return this.build(await this.cachedLive(), this.running !== null);
  }

  // --- building the answer -------------------------------------------------

  private async domainProgress(): Promise<SetupDomainDto | null> {
    const rows = await this.prisma.domain.findMany({
      orderBy: { createdAt: 'asc' },
      take: 20,
      select: { id: true, name: true, verifiedAt: true, suspended: true, dnsChecks: { select: { records: true, checkedAt: true } } },
    });
    if (rows.length === 0) return null;
    const views = rows.map((row) => {
      const check = row.dnsChecks[0] ?? null;
      const records = Array.isArray(check?.records) ? (check.records as unknown as DnsRecordResult[]) : null;
      // Reverse DNS is the server's, with an item of its own.
      const own = records?.filter((r) => isRecord(r) && r.type !== 'PTR') ?? null;
      const failing = own ? own.filter((r) => r.status !== 'ok' || r.lookupFailed).map((r) => String(r.type)) : [];
      const verified = row.verifiedAt !== null;
      return {
        id: row.id,
        name: row.name,
        displayName: domainToDisplay(row.name),
        verified,
        dnsOk: own && own.length > 0 ? failing.length === 0 : null,
        failing,
        dnsCheckedAt: check?.checkedAt ?? null,
        suspended: row.suspended,
      };
    });
    const pick =
      views.find((v) => v.verified && v.dnsOk && !v.suspended) ??
      views.find((v) => v.verified && !v.suspended) ??
      views.find((v) => !v.suspended) ??
      views[0];
    if (!pick) return null;
    const { suspended: _suspended, ...dto } = pick;
    return dto;
  }

  private async mailboxProgress(domainId: string | null): Promise<SetupMailboxDto | null> {
    const onDomain = domainId
      ? await this.prisma.mailbox.findFirst({ where: { domainId, shared: false }, orderBy: { createdAt: 'asc' }, select: { id: true, address: true } })
      : null;
    return onDomain ?? (await this.prisma.mailbox.findFirst({ where: { shared: false }, orderBy: { createdAt: 'asc' }, select: { id: true, address: true } }));
  }

  /** The latest message a signed-in mailbox sent to another provider, from the message trace. */
  private async testEmailProgress(state: ChecklistState): Promise<SetupTestEmailDto> {
    const hosted = await this.prisma.domain.findMany({ select: { name: true }, take: 500 });
    const where: Prisma.DeliveryEventWhereInput = {
      recipient: { not: '' },
      message: { login: { not: null } },
      NOT: hosted.map((d) => ({ recipient: { endsWith: `@${d.name}` } })),
    };
    const [sent, latest] = await Promise.all([
      this.prisma.deliveryEvent.findFirst({ where: { ...where, status: 'sent' }, orderBy: { at: 'desc' }, include: { message: { select: { sender: true } } } }),
      this.prisma.deliveryEvent.findFirst({ where, orderBy: { at: 'desc' }, include: { message: { select: { sender: true } } } }),
    ]);
    const event = sent ?? latest;
    if (event) {
      return { source: 'trace', at: event.at, from: event.message.sender || event.sender, to: event.recipient, status: event.status, detail: event.detail.slice(0, 300) || null };
    }
    if (state.testEmailAt) return { source: 'owner', at: new Date(state.testEmailAt), from: null, to: null, status: null, detail: null };
    return { source: null, at: null, from: null, to: null, status: null, detail: null };
  }

  private async build(live: LiveResults | null, checking: boolean): Promise<SetupChecklistDto> {
    const read = await this.readReport();
    const report = read.state === 'ok' ? read.report : null;
    const checks = reportChecks(report);
    const server = this.serverFacts(read);
    const state = await this.state();
    const domain = await this.domainProgress();
    const [mailbox, testEmail] = await Promise.all([this.mailboxProgress(domain?.id ?? null), this.testEmailProgress(state)]);

    const hostname = hostnameItem(server, live, checks);
    const serverItems: SetupItemDto[] = [
      hostname,
      reverseDnsItem(server, live, checks),
      firewallItem(checks, report !== null),
      port25Item(live, checks),
      certificateItem(server, live, hostname.status === 'ok'),
    ].map((i) => ({ ...i, checking: checking && LIVE_ITEMS.has(i.id) && i.source !== 'live' }));

    const items = [...serverItems, domainItem(domain), mailboxItem(mailbox), testEmailItem(testEmail, mailbox)];
    const checkedAt = live ? new Date(live.checkedAt) : null;
    return {
      hostname: server.hostname,
      ipv4: server.ipv4,
      ipv6: server.ipv6,
      report: {
        state: read.state,
        problem: read.state === 'invalid' ? read.problem : null,
        generatedAt: report?.generatedAt ?? null,
        rexoVersion: report?.rexoVersion ?? null,
      },
      items,
      notes: [noteItem('time_sync', checks, report !== null), noteItem('memory', checks, report !== null)],
      done: items.filter((i) => i.status === 'ok').length,
      total: items.length,
      checkedAt,
      checking,
      recheckAfter: checkedAt ? new Date(checkedAt.getTime() + RECHECK_MIN_MS) : null,
      hidden: state.hiddenAt !== null,
      hiddenAt: state.hiddenAt ? new Date(state.hiddenAt) : null,
      domain,
      mailbox,
      testEmail,
    };
  }
}

function domainToDisplay(name: string): string {
  return domainToUnicode(name) || name;
}

function base(id: SetupItemDto['id'], status: SetupItemDto['status'], title: string, detail: string, extra: Partial<SetupItemDto> = {}): SetupItemDto {
  return { id, status, title, detail, fix: null, facts: [], records: [], ports: [], commands: [], source: 'server', checking: false, ...extra };
}

export function domainItem(domain: SetupDomainDto | null): SetupItemDto {
  const title = 'Add your first domain';
  if (!domain) return base('domain', 'todo', title, 'Mail needs a domain of your own, such as example.org.', { fix: 'Add it on the Domains page.' });
  if (!domain.verified) {
    return base('domain', 'warn', title, `${domain.displayName} is added but not verified yet, so it cannot receive or send mail.`, {
      fix: `Open ${domain.displayName} and publish the TXT record it shows.`,
    });
  }
  if (domain.dnsOk === null) {
    return base('domain', 'unknown', title, `${domain.displayName} is added. Its DNS records have not been checked yet.`, { fix: `Open the DNS records of ${domain.displayName} to check them.` });
  }
  if (!domain.dnsOk) {
    return base('domain', 'warn', title, `${domain.displayName} is added, but ${domain.failing.join(', ')} ${domain.failing.length === 1 ? 'is' : 'are'} not right yet. Mail may not arrive, or may be marked as spam.`, {
      fix: `Open the DNS records of ${domain.displayName} and add what each one shows.`,
    });
  }
  return base('domain', 'ok', title, `${domain.displayName} is added and its DNS records are right.`);
}

export function mailboxItem(mailbox: SetupMailboxDto | null): SetupItemDto {
  const title = 'Create your first mailbox';
  if (!mailbox) return base('mailbox', 'todo', title, 'A mailbox is an address with its own password and storage. Start with your own.', { fix: 'Create one on the Mailboxes page.' });
  return base('mailbox', 'ok', title, `${mailbox.address} is ready. Sign in to webmail with it to read and send mail.`);
}

export function testEmailItem(test: SetupTestEmailDto, mailbox: SetupMailboxDto | null): SetupItemDto {
  const title = 'Send a test email';
  const howTo = `${mailbox ? `Sign in to webmail as ${mailbox.address}` : 'Once you have a mailbox, sign in to webmail'} and send a short message to an address at another provider, such as Gmail. In Gmail, open the message, choose Show original and check that SPF, DKIM and DMARC say PASS.`;
  if (test.source === 'trace') {
    const when = test.at ? test.at.toISOString().slice(0, 16).replace('T', ' ') : '';
    if (test.status === 'sent') {
      return base('test_email', 'ok', title, `${test.from} sent a message to ${test.to} and the other server accepted it (${when} UTC).`, {
        fix: 'In Gmail, open the message, choose Show original and check that SPF, DKIM and DMARC say PASS.',
      });
    }
    return base('test_email', 'warn', title, `The last message to another provider, from ${test.from} to ${test.to}, was ${test.status}${test.detail ? `: ${test.detail}` : '.'}`, {
      fix: `Check the message trace for the reason, fix it, then send another test. ${howTo}`,
    });
  }
  if (test.source === 'owner') {
    return base('test_email', 'ok', title, 'You noted that you sent a test message. The message trace does not show it yet.', { fix: null });
  }
  return base('test_email', 'todo', title, 'Send one message to another provider to see that mail leaves this server and is trusted.', { fix: howTo });
}
