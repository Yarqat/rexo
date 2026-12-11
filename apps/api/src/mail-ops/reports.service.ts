import { Inject, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { Actor } from '../auth/actor';
import { log } from '../common/logger';
import { type ListQueryDto, pageOf, paging } from '../common/pagination.dto';
import { type AppConfig, CONFIG } from '../config/config';
import { DnsLookupError, DnsResolver } from '../domains/dns-resolver';
import { EventsService } from '../events/events.service';
import { PrismaService } from '../infra/prisma.service';
import { AgentUnavailable, MailOpsAgent } from './agent.client';
import type {
  DmarcReportListDto,
  DmarcSourceDto,
  DmarcSummaryDto,
  TlsFailureDto,
  TlsSummaryDto,
} from './mail-ops.dto';
import { dmarcReportAddress, suggestedDmarcRecord, tlsReportAddress, tlsRptRecord } from './mta-sts';
import { belongsToDomain, type DmarcReportData } from './parse/dmarc';
import { extractDmarcReport, extractTlsReport, ReportRejected } from './parse/report-message';
import type { TlsPolicySummary, TlsReportData } from './parse/tlsrpt';
import { findDomain } from './scope';

/** Reports older than this are deleted. */
export const REPORT_RETENTION_DAYS = 180;
/** Spooled mails handled in one run; the next run (a minute later) takes the rest. */
const PULL_BATCH = 50;

export type PullOutcome = 'stored' | 'duplicate' | 'rejected' | 'unknown_domain';

/**
 * The hosted domain a report mail was delivered to. Postfix's pipe puts a
 * Delivered-To header with the envelope recipient on top of the message
 * (flags=D in master.cf), so the first Delivered-To line is the real
 * recipient whatever the sender wrote further down.
 */
export function recipientDomain(raw: Buffer, kind: 'dmarc' | 'tlsrpt'): string | null {
  const head = raw.subarray(0, 64 * 1024).toString('latin1');
  const end = head.search(/\r?\n\r?\n/);
  const lines = (end === -1 ? head : head.slice(0, end)).replace(/\r?\n[ \t]+/g, ' ').split(/\r?\n/);
  const delivered = lines.find((line) => /^delivered-to:/i.test(line));
  if (!delivered) return null;
  const local = kind === 'dmarc' ? 'dmarc-reports' : 'tls-reports';
  const match = new RegExp(`^delivered-to:\\s*<?${local}(?:\\+[^@\\s>]*)?@([a-z0-9.-]+)>?\\s*$`, 'i').exec(delivered);
  return match?.[1] ? match[1].toLowerCase().replace(/\.$/, '') : null;
}

@Injectable()
export class ReportsService {
  private pulling: Promise<Record<PullOutcome, number>> | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly events: EventsService,
    private readonly agent: MailOpsAgent,
    private readonly dns: DnsResolver,
    @Inject(CONFIG) private readonly config: AppConfig,
  ) {}

  // --- Collecting ------------------------------------------------------------------

  /** Collects what the spool holds. Runs one at a time; a second call waits for the first. */
  pull(): Promise<Record<PullOutcome, number>> {
    if (!this.pulling) {
      this.pulling = this.pullOnce().finally(() => {
        this.pulling = null;
      });
    }
    return this.pulling;
  }

  private async pullOnce(): Promise<Record<PullOutcome, number>> {
    const counts: Record<PullOutcome, number> = { stored: 0, duplicate: 0, rejected: 0, unknown_domain: 0 };
    const spooled = (await this.agent.listReports()).slice(0, PULL_BATCH);
    for (const item of spooled) {
      const raw = await this.agent.fetchReport(item.id);
      if (raw) {
        const outcome = await this.ingest(raw, item.kind === 'tlsrpt' ? 'tlsrpt' : 'dmarc');
        counts[outcome] += 1;
      }
      // Stored, refused or already gone: in every case it is done with. A
      // mail that cannot be read now will not be readable later either.
      await this.agent.deleteReport(item.id);
    }
    return counts;
  }

  /** Reads and stores one report mail. Never throws for a bad report; says what happened. */
  async ingest(raw: Buffer, kind: 'dmarc' | 'tlsrpt', now = new Date()): Promise<PullOutcome> {
    const domainName = recipientDomain(raw, kind);
    const domain = domainName
      ? await this.prisma.domain.findFirst({ where: { name: domainName }, select: { id: true, name: true, organizationId: true } })
      : null;
    if (!domain) {
      log('info', 'A report arrived for a domain this server does not host; it was dropped.', { kind });
      return 'unknown_domain';
    }
    try {
      if (kind === 'dmarc') return await this.storeDmarc(domain, extractDmarcReport(raw, now.getTime()));
      return await this.storeTls(domain, extractTlsReport(raw, now.getTime()));
    } catch (err) {
      if (err instanceof ReportRejected) {
        log('info', 'A report could not be read and was dropped.', { kind, domain: domain.name, reason: err.message });
        return 'rejected';
      }
      throw err;
    }
  }

  private async storeDmarc(domain: { id: string; name: string; organizationId: string }, report: DmarcReportData): Promise<PullOutcome> {
    // A report about someone else's domain is not this tenant's business.
    if (!belongsToDomain(report.policy.domain, domain.name)) {
      log('info', 'A DMARC report about another domain was dropped.', { domain: domain.name });
      return 'rejected';
    }
    const messages = report.records.reduce((sum, r) => sum + r.count, 0);
    const passed = report.records.reduce((sum, r) => sum + (r.dkimAligned || r.spfAligned ? r.count : 0), 0);
    const day = new Date(Date.UTC(report.begin.getUTCFullYear(), report.begin.getUTCMonth(), report.begin.getUTCDate()));
    try {
      await this.prisma.$transaction(async (tx) => {
        const created = await tx.dmarcReport.create({
          data: {
            domainId: domain.id,
            organizationId: domain.organizationId,
            reporterOrg: report.reporterOrg,
            reporterEmail: report.reporterEmail,
            reportId: report.reportId,
            rangeBegin: report.begin,
            rangeEnd: report.end,
            policyDomain: report.policy.domain,
            policyP: report.policy.p,
            policySp: report.policy.sp,
            policyAdkim: report.policy.adkim,
            policyAspf: report.policy.aspf,
            policyPct: report.policy.pct,
            messages: Math.min(messages, 2_000_000_000),
            passed: Math.min(passed, 2_000_000_000),
            failed: Math.min(messages - passed, 2_000_000_000),
          },
        });
        for (let i = 0; i < report.records.length; i += 1000) {
          await tx.dmarcReportRecord.createMany({
            data: report.records.slice(i, i + 1000).map((r) => ({ ...r, reportId: created.id, domainId: domain.id, day })),
          });
        }
        await this.events.emit(
          'dmarc.report_received',
          { domainId: domain.id, reporter: report.reporterOrg, reportId: report.reportId, messages, passed, failed: messages - passed },
          { organizationId: domain.organizationId, domainId: domain.id },
          tx,
        );
      });
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') return 'duplicate';
      throw err;
    }
    return 'stored';
  }

  private async storeTls(domain: { id: string; name: string; organizationId: string }, report: TlsReportData): Promise<PullOutcome> {
    const policies = report.policies.filter((p) => !p.domain || belongsToDomain(p.domain, domain.name));
    if (report.policies.length > 0 && policies.length === 0) {
      log('info', 'A TLS report about another domain was dropped.', { domain: domain.name });
      return 'rejected';
    }
    const success = policies.reduce((sum, p) => sum + p.success, 0);
    const failure = policies.reduce((sum, p) => sum + p.failure, 0);
    try {
      await this.prisma.$transaction(async (tx) => {
        await tx.tlsReport.create({
          data: {
            domainId: domain.id,
            organizationId: domain.organizationId,
            reporterOrg: report.reporterOrg,
            reporterContact: report.reporterContact,
            reportId: report.reportId,
            rangeStart: report.start,
            rangeEnd: report.end,
            success: Math.min(success, 2_000_000_000),
            failure: Math.min(failure, 2_000_000_000),
            policies: policies as unknown as Prisma.InputJsonValue,
          },
        });
        await this.events.emit(
          'tls_report.received',
          { domainId: domain.id, reporter: report.reporterOrg, reportId: report.reportId, success, failure },
          { organizationId: domain.organizationId, domainId: domain.id },
          tx,
        );
      });
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') return 'duplicate';
      throw err;
    }
    return 'stored';
  }

  /** Deletes reports past the retention period. Returns how many reports went. */
  async expireOld(now = new Date()): Promise<number> {
    const cutoff = new Date(now.getTime() - REPORT_RETENTION_DAYS * 86400_000);
    const [dmarc, tls] = await Promise.all([
      this.prisma.dmarcReport.deleteMany({ where: { receivedAt: { lt: cutoff } } }),
      this.prisma.tlsReport.deleteMany({ where: { receivedAt: { lt: cutoff } } }),
    ]);
    return dmarc.count + tls.count;
  }

  // --- Dashboards ---------------------------------------------------------------------

  private async serverIps(): Promise<Set<string>> {
    if (this.config.publicIp) return new Set([this.config.publicIp]);
    try {
      const [v4, v6] = await Promise.all([this.dns.a(this.config.hostname), this.dns.aaaa(this.config.hostname)]);
      return new Set([...v4, ...v6.map((ip) => ip.toLowerCase())]);
    } catch (err) {
      if (err instanceof DnsLookupError) return new Set();
      throw err;
    }
  }

  async dmarcSummary(actor: Actor, domainId: string, days = 30, now = new Date()): Promise<DmarcSummaryDto> {
    const domain = await findDomain(this.prisma, actor, domainId);
    const since = new Date(now.getTime() - days * 86400_000);
    const sinceDay = new Date(Date.UTC(since.getUTCFullYear(), since.getUTCMonth(), since.getUTCDate()));

    const [sourceRows, dailyRows, reporterRows, last, ours] = await Promise.all([
      this.prisma.$queryRaw<
        Array<{ source_ip: string; messages: bigint; passed: bigint; dkim: bigint; spf: bigint; header_from: string[]; reporters: string[] }>
      >`
        SELECT r.source_ip,
               SUM(r.count)::bigint AS messages,
               SUM(CASE WHEN r.dkim_aligned OR r.spf_aligned THEN r.count ELSE 0 END)::bigint AS passed,
               SUM(CASE WHEN r.dkim_aligned THEN r.count ELSE 0 END)::bigint AS dkim,
               SUM(CASE WHEN r.spf_aligned THEN r.count ELSE 0 END)::bigint AS spf,
               (ARRAY_AGG(DISTINCT r.header_from) FILTER (WHERE r.header_from <> ''))[1:5] AS header_from,
               (ARRAY_AGG(DISTINCT d.reporter_org))[1:5] AS reporters
        FROM dmarc_report_records r
        JOIN dmarc_reports d ON d.id = r.report_id
        WHERE r.domain_id = ${domain.id}::uuid AND r.day >= ${sinceDay}::date
        GROUP BY r.source_ip
        ORDER BY messages DESC
        LIMIT 500`,
      this.prisma.$queryRaw<Array<{ day: Date; messages: bigint; passed: bigint }>>`
        SELECT day,
               SUM(count)::bigint AS messages,
               SUM(CASE WHEN dkim_aligned OR spf_aligned THEN count ELSE 0 END)::bigint AS passed
        FROM dmarc_report_records
        WHERE domain_id = ${domain.id}::uuid AND day >= ${sinceDay}::date
        GROUP BY day
        ORDER BY day`,
      this.prisma.$queryRaw<Array<{ org: string; reports: bigint; messages: bigint }>>`
        SELECT reporter_org AS org, COUNT(*)::bigint AS reports, SUM(messages)::bigint AS messages
        FROM dmarc_reports
        WHERE domain_id = ${domain.id}::uuid AND range_begin >= ${sinceDay}
        GROUP BY reporter_org
        ORDER BY messages DESC
        LIMIT 50`,
      this.prisma.dmarcReport.findFirst({ where: { domainId: domain.id }, orderBy: { receivedAt: 'desc' }, select: { receivedAt: true } }),
      this.serverIps(),
    ]);

    const sources: DmarcSourceDto[] = sourceRows.map((row) => {
      const messages = Number(row.messages);
      const passed = Number(row.passed);
      return {
        sourceIp: row.source_ip,
        messages,
        passed,
        failed: messages - passed,
        dkimAligned: Number(row.dkim),
        spfAligned: Number(row.spf),
        thisServer: ours.has(row.source_ip),
        headerFrom: row.header_from ?? [],
        reporters: row.reporters ?? [],
      };
    });
    const totals = sources.reduce(
      (t, s) => ({
        messages: t.messages + s.messages,
        passed: t.passed + s.passed,
        failed: t.failed + s.failed,
        dkimAligned: t.dkimAligned + s.dkimAligned,
        spfAligned: t.spfAligned + s.spfAligned,
      }),
      { messages: 0, passed: 0, failed: 0, dkimAligned: 0, spfAligned: 0 },
    );
    return {
      domainId: domain.id,
      reportAddress: dmarcReportAddress(domain.name),
      suggestedRecord: suggestedDmarcRecord(domain.name),
      days,
      totals,
      sources: sources.slice(0, 100),
      unknownSenders: sources.filter((s) => !s.thisServer && s.passed === 0).slice(0, 100),
      daily: dailyRows.map((row) => ({
        date: row.day.toISOString().slice(0, 10),
        messages: Number(row.messages),
        passed: Number(row.passed),
        failed: Number(row.messages) - Number(row.passed),
      })),
      reporters: reporterRows.map((row) => ({ org: row.org, reports: Number(row.reports), messages: Number(row.messages ?? 0) })),
      lastReportAt: last?.receivedAt ?? null,
    };
  }

  async dmarcReports(actor: Actor, domainId: string, query: ListQueryDto): Promise<DmarcReportListDto> {
    const domain = await findDomain(this.prisma, actor, domainId);
    const p = paging(query);
    const where: Prisma.DmarcReportWhereInput = {
      domainId: domain.id,
      ...(p.q ? { OR: [{ reporterOrg: { contains: p.q, mode: 'insensitive' } }, { reportId: { contains: p.q } }] } : {}),
    };
    const [rows, total] = await Promise.all([
      this.prisma.dmarcReport.findMany({ where, orderBy: { rangeBegin: 'desc' }, skip: p.skip, take: p.take }),
      this.prisma.dmarcReport.count({ where }),
    ]);
    return pageOf(
      rows.map((r) => ({
        id: r.id,
        reporter: r.reporterOrg,
        reporterEmail: r.reporterEmail,
        reportId: r.reportId,
        rangeBegin: r.rangeBegin,
        rangeEnd: r.rangeEnd,
        policyDomain: r.policyDomain,
        policy: r.policyP,
        messages: r.messages,
        passed: r.passed,
        failed: r.failed,
        receivedAt: r.receivedAt,
      })),
      total,
      p,
    );
  }

  async tlsSummary(actor: Actor, domainId: string, days = 30, now = new Date()): Promise<TlsSummaryDto> {
    const domain = await findDomain(this.prisma, actor, domainId);
    const since = new Date(now.getTime() - days * 86400_000);
    const [rows, last] = await Promise.all([
      this.prisma.tlsReport.findMany({
        where: { domainId: domain.id, rangeStart: { gte: since } },
        orderBy: { rangeStart: 'desc' },
        take: 2000,
      }),
      this.prisma.tlsReport.findFirst({ where: { domainId: domain.id }, orderBy: { receivedAt: 'desc' }, select: { receivedAt: true } }),
    ]);
    const failures = new Map<string, TlsFailureDto>();
    let success = 0;
    let failure = 0;
    for (const row of rows) {
      success += row.success;
      failure += row.failure;
      for (const policy of (Array.isArray(row.policies) ? row.policies : []) as unknown as TlsPolicySummary[]) {
        for (const f of Array.isArray(policy?.failures) ? policy.failures : []) {
          const key = `${f.resultType} ${f.receivingMx}`;
          const entry = failures.get(key) ?? { resultType: f.resultType, receivingMx: f.receivingMx, sessions: 0, reporters: [] };
          entry.sessions += Number(f.count) || 0;
          if (!entry.reporters.includes(row.reporterOrg) && entry.reporters.length < 5) entry.reporters.push(row.reporterOrg);
          failures.set(key, entry);
        }
      }
    }
    return {
      domainId: domain.id,
      reportAddress: tlsReportAddress(domain.name),
      suggestedRecord: tlsRptRecord(domain.name),
      days,
      totals: { sessions: success + failure, success, failure },
      failures: [...failures.values()].sort((a, b) => b.sessions - a.sessions).slice(0, 50),
      reports: rows.slice(0, 20).map((r) => ({
        id: r.id,
        reporter: r.reporterOrg,
        reportId: r.reportId,
        rangeStart: r.rangeStart,
        rangeEnd: r.rangeEnd,
        success: r.success,
        failure: r.failure,
        policyTypes: [
          ...new Set(((Array.isArray(r.policies) ? r.policies : []) as unknown as TlsPolicySummary[]).map((p) => p?.type).filter(Boolean)),
        ],
        receivedAt: r.receivedAt,
      })),
      lastReportAt: last?.receivedAt ?? null,
    };
  }

  /** For the job: true when the agent could be asked at all. */
  async pullQuietly(): Promise<void> {
    try {
      const counts = await this.pull();
      if (counts.stored + counts.rejected + counts.duplicate + counts.unknown_domain > 0) {
        log('info', 'Collected DMARC and TLS reports.', counts);
      }
    } catch (err) {
      if (!(err instanceof AgentUnavailable)) log('warn', 'Collecting reports failed.', { err });
    }
  }
}
