import { Inject, Injectable } from '@nestjs/common';
import { type AuditContext, AuditService } from '../audit/audit.service';
import type { Actor } from '../auth/actor';
import { validationFailed } from '../common/errors';
import { type AppConfig, CONFIG } from '../config/config';
import { DnsLookupError, DnsResolver } from '../domains/dns-resolver';
import { EventsService } from '../events/events.service';
import { PrismaService } from '../infra/prisma.service';
import type { MtaStsDto, MtaStsInputDto } from './mail-ops.dto';
import {
  domainFromPolicyHost,
  MAX_EXTRA_MX,
  MTA_STS_MAX_AGE,
  type MtaStsMode,
  mtaStsPolicyId,
  mtaStsPolicyText,
  mtaStsRecords,
  normalizeMxPattern,
} from './mta-sts';
import { findDomain, findManageableDomain, type ScopedDomain } from './scope';

@Injectable()
export class MtaStsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly events: EventsService,
    private readonly dns: DnsResolver,
    @Inject(CONFIG) private readonly config: AppConfig,
  ) {}

  private toDto(domain: ScopedDomain, row: { mode: string; extraMx: string[]; updatedAt: Date } | null): MtaStsDto {
    const mode = (row?.mode ?? 'off') as MtaStsMode;
    const extraMx = row?.extraMx ?? [];
    const policy = mtaStsPolicyText(mode, this.config.hostname, extraMx);
    const records = mtaStsRecords(domain.name, this.config.hostname, policy);
    return {
      domainId: domain.id,
      mode,
      extraMx,
      policy,
      policyUrl: `https://mta-sts.${domain.name}/.well-known/mta-sts.txt`,
      policyId: policy ? mtaStsPolicyId(policy) : null,
      maxAgeSeconds: mode === 'off' ? null : MTA_STS_MAX_AGE[mode],
      records: {
        txt: { name: records.txt.name, type: 'TXT', value: records.txt.value },
        host: { name: records.host.name, type: 'CNAME', value: records.host.value },
        tlsRpt: { name: records.tlsRpt.name, type: 'TXT', value: records.tlsRpt.value },
      },
      domainVerified: domain.verified,
      updatedAt: row?.updatedAt ?? null,
    };
  }

  async get(actor: Actor, domainId: string): Promise<MtaStsDto> {
    const domain = await findDomain(this.prisma, actor, domainId);
    return this.toDto(domain, await this.prisma.mtaStsPolicy.findUnique({ where: { domainId: domain.id } }));
  }

  async update(actor: Actor, domainId: string, dto: MtaStsInputDto, ctx: AuditContext): Promise<MtaStsDto> {
    const domain = await findManageableDomain(this.prisma, actor, domainId, "this domain's MTA-STS policy");
    const extraMx: string[] = [];
    for (const [i, value] of (dto.extraMx ?? []).entries()) {
      const host = normalizeMxPattern(value);
      if (!host) throw validationFailed({ [`extraMx.${i}`]: 'Enter a host name such as mx2.example.net, or *.example.net.' });
      if (host === this.config.hostname) continue;
      if (!extraMx.includes(host)) extraMx.push(host);
    }
    if (extraMx.length > MAX_EXTRA_MX) throw validationFailed({ extraMx: `List at most ${MAX_EXTRA_MX} other servers.` });
    const previous = await this.prisma.mtaStsPolicy.findUnique({ where: { domainId: domain.id } });
    const row = await this.prisma.$transaction(async (tx) => {
      const saved = await tx.mtaStsPolicy.upsert({
        where: { domainId: domain.id },
        create: { domainId: domain.id, mode: dto.mode, extraMx },
        update: { mode: dto.mode, extraMx },
      });
      await this.audit.record(
        {
          action: 'mta_sts.update',
          actor,
          targetType: 'domain',
          targetId: domain.id,
          target: domain.name,
          organizationId: domain.organizationId,
          details: { mode: dto.mode, previousMode: previous?.mode ?? 'off', extraMx },
        },
        ctx,
        tx,
      );
      await this.events.emit(
        'mta_sts.updated',
        { domainId: domain.id, name: domain.name, mode: dto.mode, previousMode: previous?.mode ?? 'off' },
        { organizationId: domain.organizationId, domainId: domain.id },
        tx,
      );
      return saved;
    });
    return this.toDto(domain, row);
  }

  /** The policy for a domain whose MTA-STS is switched on and whose mail flows, or null. */
  private async servedPolicy(domainName: string): Promise<string | null> {
    const domain = await this.prisma.domain.findFirst({
      where: { name: domainName, verifiedAt: { not: null }, suspended: false, organization: { suspended: false } },
      select: { id: true },
    });
    if (!domain) return null;
    const row = await this.prisma.mtaStsPolicy.findUnique({ where: { domainId: domain.id } });
    if (!row || row.mode === 'off') return null;
    return mtaStsPolicyText(row.mode as MtaStsMode, this.config.hostname, row.extraMx);
  }

  /** The policy file for `Host: mta-sts.<domain>`, or null (404). */
  async policyForHost(host: string | undefined): Promise<string | null> {
    const domain = domainFromPolicyHost(host);
    return domain ? this.servedPolicy(domain) : null;
  }

  /**
   * Caddy's question before it asks Let's Encrypt for a certificate: yes
   * only for mta-sts.<a domain this server serves a policy for>, and only
   * when that name already leads to this server, so a certificate request
   * cannot fail and count against the authority's limits.
   */
  async allowCertificate(host: string): Promise<boolean> {
    const domain = domainFromPolicyHost(host);
    if (!domain || !(await this.servedPolicy(domain))) return false;
    try {
      const [ours, theirs] = await Promise.all([this.serverIps(), this.dns.a(`mta-sts.${domain}`)]);
      return theirs.length > 0 && theirs.some((ip) => ours.includes(ip));
    } catch (err) {
      if (err instanceof DnsLookupError) return false;
      throw err;
    }
  }

  private async serverIps(): Promise<string[]> {
    if (this.config.publicIp) return [this.config.publicIp];
    return this.dns.a(this.config.hostname);
  }
}
