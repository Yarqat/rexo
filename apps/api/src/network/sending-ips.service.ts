import { Inject, Injectable } from '@nestjs/common';
import type { ServerIp } from '@prisma/client';
import { type AppConfig, CONFIG } from '../config/config';
import { PrismaService } from '../infra/prisma.service';
import { RedisService } from '../infra/redis.service';
import { pickFromPool, resolveSendingIp, type SendsFrom } from './lib';

export interface EffectiveIp {
  ip: ServerIp | null;
  from: SendsFrom;
}

/** Extra DNS expectations for a domain that sends from addresses other than the primary one. */
export interface DnsSendingHints {
  /** Addresses that must be named in the domain's SPF record (never the primary: "mx" covers it). */
  extraSendingIps: string[];
  /** The address whose reverse DNS should be checked, and the name it should point to. */
  ptrTarget: { ip: string; host: string } | null;
}

/**
 * multi-ip: which address a domain, organisation or campaign sends from, for
 * the rest of the API (DNS advice on the domain and sending-domain pages,
 * the campaign engine's pick from a pool). With no addresses set up every
 * answer is "nothing special", so a single-address server behaves exactly
 * as before.
 */
@Injectable()
export class SendingIpsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    @Inject(CONFIG) private readonly config: AppConfig,
  ) {}

  private async defaultIp(): Promise<ServerIp | null> {
    return this.prisma.serverIp.findFirst({ where: { isDefault: true } });
  }

  /** The address a domain's own mail leaves from (not campaigns with a pool). */
  async forDomain(domainId: string): Promise<EffectiveIp | null> {
    if ((await this.prisma.serverIp.count()) === 0) return null;
    const domain = await this.prisma.domain.findUnique({
      where: { id: domainId },
      select: { sendingIp: true, organization: { select: { sendingIp: true } } },
    });
    if (!domain) return null;
    const result = resolveSendingIp({ domainIp: domain.sendingIp, organizationIp: domain.organization.sendingIp, defaultIp: await this.defaultIp() });
    return { ip: result.ip as ServerIp | null, from: result.from };
  }

  heloOf(ip: ServerIp): string {
    return ip.primary ? this.config.hostname : ip.heloName;
  }

  private hints(ips: ServerIp[], ptrIp: ServerIp | null): DnsSendingHints {
    const extra = ips.filter((ip) => !ip.primary && ip.family === 4).map((ip) => ip.address);
    return {
      extraSendingIps: [...new Set(extra)],
      ptrTarget: ptrIp && !ptrIp.primary && ptrIp.heloName ? { ip: ptrIp.address, host: ptrIp.heloName } : null,
    };
  }

  /** What the domain's DNS records page must ask for. Null: nothing beyond the usual records. */
  async dnsHintsForDomain(domainId: string): Promise<DnsSendingHints | null> {
    const effective = await this.forDomain(domainId);
    if (!effective?.ip || effective.ip.primary) return null;
    return this.hints([effective.ip], effective.ip);
  }

  /**
   * A campaign sending subdomain: its parent domain's address, plus every
   * address in the pools of its campaigns that have not finished.
   */
  async dnsHintsForSendingDomain(sendingDomainId: string): Promise<DnsSendingHints | null> {
    if ((await this.prisma.serverIp.count()) === 0) return null;
    const row = await this.prisma.campaignSendingDomain.findUnique({ where: { id: sendingDomainId }, select: { parentDomainId: true } });
    if (!row) return null;
    const parent = await this.forDomain(row.parentDomainId);
    const members = await this.prisma.ipPoolMember.findMany({
      where: { pool: { campaigns: { some: { sendingDomainId, status: { in: ['draft', 'scheduled', 'sending', 'paused'] } } } }, ip: { enabled: true, family: 4 } },
      include: { ip: true },
    });
    const ips = [...(parent?.ip ? [parent.ip] : []), ...members.map((m) => m.ip)];
    if (ips.every((ip) => ip.primary)) return null;
    const ptrIp = ips.length === 1 ? (ips[0] ?? null) : null;
    return this.hints(ips, ptrIp);
  }

  /**
   * For one tick of a campaign: a function that names the address each
   * message goes from, or null when the campaign has no pool (Postfix then
   * follows the domain, organisation and server default).
   *
   * The API picks rather than Postfix: Postfix cannot take turns per message
   * by itself, and recording the pick on the message lets bounces and
   * complaints be counted per address. The turn counter lives in Redis so
   * every API process shares it.
   */
  async picker(poolId: string | null): Promise<(() => Promise<string | null>) | null> {
    if (!poolId) return null;
    const pool = await this.prisma.ipPool.findUnique({ where: { id: poolId }, include: { members: { include: { ip: true }, orderBy: { position: 'asc' } } } });
    if (!pool) return null;
    const members = pool.members.map((m) => m.ip);
    const key = `ip-pool:${pool.id}:turn`;
    return async () => {
      let counter = 0;
      if (pool.rotate) {
        try {
          counter = await this.redis.client.incr(key);
        } catch {
          counter = Math.floor(Math.random() * 1_000_000);
        }
      }
      return pickFromPool(members, counter, pool.rotate)?.address ?? null;
    };
  }
}
