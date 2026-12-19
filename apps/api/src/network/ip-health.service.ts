import { Inject, Injectable } from '@nestjs/common';
import type { Prisma, ServerIp } from '@prisma/client';
import { type AppConfig, CONFIG } from '../config/config';
import { DnsLookupError, DnsResolver } from '../domains/dns-resolver';
import { PrismaService } from '../infra/prisma.service';
import { BLOCKLISTS, classifyDnsbl, dnsblQuery, spamhausMeaning, spfCovers, spfWithAddresses } from './lib';
import type { IpBlocklistDto, IpCheckDto, IpHealthDto, IpSpfDomainDto } from './network.dto';

/** At most this many domains are looked up per address and check. */
const MAX_SPF_DOMAINS = 40;

export const EMPTY_HEALTH: IpHealthDto = {
  checkedAt: null,
  ptr: { status: 'unknown', summary: 'Not checked yet.', fix: '' },
  helo: { status: 'unknown', summary: 'Not checked yet.', fix: '' },
  spf: { status: 'unknown', summary: 'Not checked yet.', fix: '' },
  spfDomains: [],
  blocklist: { status: 'unknown', summary: 'Not checked yet.', fix: '' },
  blocklists: [],
};

/** A stored health record, or the empty one when it is missing or from an older shape. */
export function storedHealth(value: Prisma.JsonValue, checkedAt: Date | null): IpHealthDto {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return EMPTY_HEALTH;
  const v = value as Record<string, unknown>;
  if (!v.ptr || !v.helo || !v.spf || !v.blocklist) return EMPTY_HEALTH;
  return { ...(v as unknown as IpHealthDto), checkedAt: checkedAt ? checkedAt.toISOString() : null };
}

const LOOKUP_FAILED: IpCheckDto = { status: 'unknown', summary: 'DNS did not answer in time, so this could not be checked.', fix: 'Check again in a minute.' };

/**
 * multi-ip: the health of one address, from DNS as the rest of the internet
 * sees it. Every lookup goes through the server's own resolver (Unbound,
 * REXO_RESOLVER_ADDR), the same one Rspamd uses for blocklists, so
 * Spamhaus answers it (it refuses public resolvers).
 */
@Injectable()
export class IpHealthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly dns: DnsResolver,
    @Inject(CONFIG) private readonly config: AppConfig,
  ) {}

  heloOf(ip: Pick<ServerIp, 'primary' | 'heloName'>): string {
    return ip.primary ? this.config.hostname : ip.heloName;
  }

  private async ptr(ip: ServerIp, helo: string): Promise<IpCheckDto> {
    try {
      const found = await this.dns.ptr(ip.address);
      if (!helo) {
        return { status: 'warn', summary: found.length ? `Reverse DNS is ${found.join(', ')}.` : 'No reverse DNS is set.', fix: 'Set a HELO name for this address first.' };
      }
      if (found.length === 0) {
        return {
          status: 'warn',
          summary: `${ip.address} has no reverse DNS.`,
          fix: `Ask your server provider to set the reverse DNS (PTR) of ${ip.address} to ${helo}. It is set in the provider's control panel, not in your DNS zone.`,
        };
      }
      if (!found.includes(helo)) {
        return { status: 'warn', summary: `Reverse DNS is ${found.join(', ')}, not ${helo}.`, fix: `Ask your server provider to change the reverse DNS (PTR) of ${ip.address} to ${helo}.` };
      }
      return { status: 'ok', summary: `${ip.address} points back to ${helo}.`, fix: '' };
    } catch (err) {
      if (err instanceof DnsLookupError) return LOOKUP_FAILED;
      throw err;
    }
  }

  private async helo(ip: ServerIp, helo: string): Promise<IpCheckDto> {
    if (!helo) return { status: 'warn', summary: 'No HELO name is set.', fix: 'Edit the address and give it a host name, for example mail2.example.org.' };
    try {
      const found = ip.family === 6 ? await this.dns.aaaa(helo) : await this.dns.a(helo);
      const kind = ip.family === 6 ? 'AAAA' : 'A';
      if (found.length === 0) {
        return { status: 'warn', summary: `${helo} has no ${kind} record.`, fix: `Add an ${kind} record for ${helo} that points to ${ip.address}.` };
      }
      if (!found.includes(ip.address)) {
        return { status: 'warn', summary: `${helo} points to ${found.join(', ')}, not ${ip.address}.`, fix: `Change the ${kind} record of ${helo} to ${ip.address}.` };
      }
      return { status: 'ok', summary: `${helo} points to ${ip.address}.`, fix: '' };
    } catch (err) {
      if (err instanceof DnsLookupError) return LOOKUP_FAILED;
      throw err;
    }
  }

  /**
   * Every domain whose mail leaves from this address, and why: assigned to
   * the domain, to its organisation, through a campaign pool (the sending
   * subdomain of each campaign that uses the pool), or the server default.
   */
  async domainsUsing(ip: ServerIp): Promise<{ domain: string; via: IpSpfDomainDto['via'] }[]> {
    const out = new Map<string, IpSpfDomainDto['via']>();
    const domains = await this.prisma.domain.findMany({
      where: { verifiedAt: { not: null } },
      select: { name: true, sendingIp: true, organization: { select: { sendingIp: true } } },
      orderBy: { name: 'asc' },
    });
    const usable = (x: ServerIp | null) => Boolean(x && x.enabled && x.family === 4 && x.purpose !== 'campaigns');
    for (const d of domains) {
      if (usable(d.sendingIp)) {
        if (d.sendingIp?.id === ip.id) out.set(d.name, 'domain');
      } else if (usable(d.organization.sendingIp)) {
        if (d.organization.sendingIp?.id === ip.id) out.set(d.name, 'organization');
      } else if (ip.isDefault) {
        out.set(d.name, 'default');
      }
    }
    const campaigns = await this.prisma.campaign.findMany({
      where: { ipPool: { members: { some: { ipId: ip.id } } }, status: { in: ['draft', 'scheduled', 'sending', 'paused'] } },
      select: { sendingDomain: { select: { name: true } } },
    });
    for (const c of campaigns) if (!out.has(c.sendingDomain.name)) out.set(c.sendingDomain.name, 'pool');
    return [...out].slice(0, MAX_SPF_DOMAINS).map(([domain, via]) => ({ domain, via }));
  }

  private async spf(ip: ServerIp): Promise<{ check: IpCheckDto; domains: IpSpfDomainDto[] }> {
    if (ip.family !== 4) return { check: { status: 'ok', summary: 'This release sends over IPv4 only, so no SPF entry is needed yet.', fix: '' }, domains: [] };
    const using = await this.domainsUsing(ip);
    if (using.length === 0) return { check: { status: 'ok', summary: 'No domain sends from this address yet.', fix: '' }, domains: [] };
    const rows = await Promise.all(
      using.map(async ({ domain, via }): Promise<IpSpfDomainDto> => {
        try {
          const records = (await this.dns.txt(domain)).filter((t) => /^v=spf1(\s|$)/i.test(t.trim()));
          const found = records.length === 1 ? (records[0] ?? null) : null;
          const ok = found !== null && spfCovers(found, ip.address, ip.primary);
          return { domain, via, status: ok ? 'ok' : 'warn', found: records.length ? records.join(' | ') : null, suggested: spfWithAddresses(found, ip.primary ? [] : [ip.address]) };
        } catch (err) {
          if (!(err instanceof DnsLookupError)) throw err;
          return { domain, via, status: 'unknown', found: null, suggested: spfWithAddresses(null, ip.primary ? [] : [ip.address]) };
        }
      }),
    );
    const missing = rows.filter((r) => r.status === 'warn');
    const unknown = rows.filter((r) => r.status === 'unknown');
    if (missing.length > 0) {
      return {
        check: {
          status: 'warn',
          summary: `${missing.length} of ${rows.length} domain${rows.length === 1 ? '' : 's'} sending from here ${missing.length === 1 ? 'does' : 'do'} not list this address in SPF.`,
          fix: `Publish the SPF record shown for ${missing.map((m) => m.domain).join(', ')}.`,
        },
        domains: rows,
      };
    }
    if (unknown.length > 0) return { check: LOOKUP_FAILED, domains: rows };
    return { check: { status: 'ok', summary: `Every domain sending from here lists it in SPF (${rows.length}).`, fix: '' }, domains: rows };
  }

  private async blocklists(ip: ServerIp): Promise<{ check: IpCheckDto; lists: IpBlocklistDto[] }> {
    const lists = await Promise.all(
      BLOCKLISTS.map(async (list): Promise<IpBlocklistDto> => {
        const name = dnsblQuery(ip.address, list.zone);
        const base = { id: list.id, name: list.name, zone: list.zone, lookupUrl: list.lookupUrl };
        if (!name) return { ...base, verdict: 'unknown', detail: '' };
        try {
          const { verdict, codes } = classifyDnsbl(await this.dns.a(name));
          const detail =
            verdict === 'listed'
              ? codes.map((c) => (list.id === 'spamhaus' ? spamhausMeaning(c) : c)).join(', ')
              : verdict === 'unknown'
                ? 'The list refused the lookup (it answers this server only at low volume, and never through public resolvers).'
                : '';
          return { ...base, verdict, detail };
        } catch (err) {
          if (!(err instanceof DnsLookupError)) throw err;
          return { ...base, verdict: 'unknown', detail: 'The list did not answer in time.' };
        }
      }),
    );
    const listed = lists.filter((l) => l.verdict === 'listed');
    if (listed.length > 0) {
      return {
        check: {
          status: 'warn',
          summary: `Listed on ${listed.map((l) => l.name).join(', ')}.`,
          fix: 'Find out why on the list\'s own page and ask for removal there. Until then, send less from this address or move its domains to another one.',
        },
        lists,
      };
    }
    if (lists.every((l) => l.verdict === 'unknown')) {
      return { check: { status: 'unknown', summary: 'No blocklist answered, so this could not be checked.', fix: 'Check the Services page: blocklist lookups need the local resolver.' }, lists };
    }
    return { check: { status: 'ok', summary: `Not listed on ${lists.filter((l) => l.verdict === 'clean').map((l) => l.name).join(', ')}.`, fix: '' }, lists };
  }

  /** Runs every check and stores the result on the address. */
  async check(ip: ServerIp, now = new Date()): Promise<IpHealthDto> {
    const helo = this.heloOf(ip);
    const [ptr, heloCheck, spf, bl] = await Promise.all([this.ptr(ip, helo), this.helo(ip, helo), this.spf(ip), this.blocklists(ip)]);
    const health: IpHealthDto = { checkedAt: now.toISOString(), ptr, helo: heloCheck, spf: spf.check, spfDomains: spf.domains, blocklist: bl.check, blocklists: bl.lists };
    await this.prisma.serverIp.updateMany({ where: { id: ip.id }, data: { health: health as unknown as Prisma.InputJsonValue, healthCheckedAt: now } });
    return health;
  }
}
