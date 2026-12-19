import { Inject, Injectable } from '@nestjs/common';
import type { ServerIp } from '@prisma/client';
import { type AuditContext, AuditService } from '../audit/audit.service';
import type { Actor } from '../auth/actor';
import { conflict, notFound, tooManyRequests, validationFailed } from '../common/errors';
import { log } from '../common/logger';
import { type AppConfig, CONFIG } from '../config/config';
import { PrismaService } from '../infra/prisma.service';
import { RedisService } from '../infra/redis.service';
import { HostNetworkService } from './host-network.service';
import { IpHealthService, storedHealth } from './ip-health.service';
import { canonicalIp, changesWaiting, isPublicIp, isSingleAddress, MAX_SLOT, resolveSendingIp, validHeloName, type IpPurpose } from './lib';
import type {
  AssignmentRowDto,
  CampaignPoolDto,
  CreateIpDto,
  DetectedIpDto,
  IpHealthDto,
  IpOptionsDto,
  IpPoolDto,
  NetworkApplyDto,
  NetworkOverviewDto,
  SavePoolDto,
  SendsFromDto,
  ServerIpDto,
  UpdateIpDto,
} from './network.dto';

/** Health older than this is refreshed in the background when the page is opened. */
const HEALTH_MAX_AGE_MS = 6 * 60 * 60 * 1000;
const NEW_IP_DAYS = 30;
const ACTIVE_CAMPAIGN = ['draft', 'scheduled', 'sending', 'paused'];

type IpRow = ServerIp;

function sendsGeneral(ip: Pick<IpRow, 'enabled' | 'family' | 'purpose'>): boolean {
  return ip.enabled && ip.family === 4 && (ip.purpose === 'general' || ip.purpose === 'both');
}

function sendsCampaigns(ip: Pick<IpRow, 'enabled' | 'family' | 'purpose'>): boolean {
  return ip.enabled && ip.family === 4 && (ip.purpose === 'campaigns' || ip.purpose === 'both');
}

function describe(ip: IpRow): string {
  return ip.label ? `${ip.address} (${ip.label})` : ip.address;
}

/**
 * multi-ip: the server's addresses, which one each organisation, domain and
 * campaign sends from, and applying it all on the host. Owner only: an
 * address's reputation is shared by everyone who sends from it.
 */
@Injectable()
export class NetworkService {
  private refreshing = new Set<string>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly redis: RedisService,
    private readonly host: HostNetworkService,
    private readonly health: IpHealthService,
    @Inject(CONFIG) private readonly config: AppConfig,
  ) {}

  // --- reading -----------------------------------------------------------------

  /**
   * The primary address is the one a single-address install sends from: the
   * host's default outgoing address from run/ips.json, or REXO_PUBLIC_IP. It
   * is added the first time the page is opened, as the server default, so
   * the list always starts from how the server sends today.
   */
  private async ensurePrimary(): Promise<void> {
    if (await this.prisma.serverIp.findFirst({ where: { primary: true }, select: { id: true } })) return;
    const file = await this.host.ipsFile();
    const ip = canonicalIp(file?.primary ?? this.config.publicIp ?? '');
    if (!ip || ip.family !== 4) return;
    const taken = await this.prisma.serverIp.findUnique({ where: { address: ip.address } });
    try {
      if (taken) {
        // Added by hand before the host said it is the primary: make it so.
        await this.prisma.$transaction([
          this.prisma.serverIp.updateMany({ where: { isDefault: true }, data: { isDefault: false } }),
          this.prisma.serverIp.update({ where: { id: taken.id }, data: { primary: true, slot: 0, heloName: '', enabled: true, acceptIncoming: true, isDefault: true, purpose: 'both' } }),
        ]);
      } else {
        await this.prisma.serverIp.create({
          data: { address: ip.address, family: 4, label: '', primary: true, slot: 0, isDefault: (await this.prisma.serverIp.count({ where: { isDefault: true } })) === 0, purpose: 'both' },
        });
      }
    } catch (err) {
      // Two requests at once: the other one added it.
      if ((err as { code?: string }).code !== 'P2002') throw err;
    }
  }

  private async desiredLines(): Promise<string[]> {
    const rows = await this.prisma.$queryRaw<Array<{ line: string }>>`SELECT line FROM host_network_config()`;
    return rows.map((r) => r.line);
  }

  async applyStatus(now = Date.now()): Promise<NetworkApplyDto> {
    const [file, bridge, applyPending, detectPending, desired, lines] = await Promise.all([
      this.host.statusFile(),
      this.host.bridge(),
      this.host.pending('apply'),
      this.host.pending('detect'),
      this.desiredLines(),
      this.host.log(),
    ]);
    const applied = file?.applied ?? [];
    const neverApplied = !file || (file.kind === 'detect' && applied.length === 0);
    const waiting = neverApplied ? !isSingleAddress(desired) : changesWaiting(desired, applied);
    const base: NetworkApplyDto = {
      state: 'idle',
      kind: file?.kind ?? 'apply',
      startedAt: file?.startedAt ?? null,
      finishedAt: file?.finishedAt ?? null,
      message: file?.message ?? null,
      changesWaiting: waiting,
      available: bridge.available,
      mode: bridge.mode,
      log: lines,
    };
    if (file?.state === 'running') {
      if (this.host.isStale(file, now)) {
        return { ...base, state: 'failed', message: 'Applying stopped reporting more than 30 minutes ago. Run sudo rexo ips on the server to see where it is.' };
      }
      return { ...base, state: 'running' };
    }
    if (applyPending || detectPending) return { ...base, state: 'requested', kind: applyPending ? 'apply' : 'detect' };
    return file ? { ...base, state: file.state } : base;
  }

  private async toDtos(ips: IpRow[]): Promise<ServerIpDto[]> {
    const [file, status, sent, counts] = await Promise.all([
      this.host.ipsFile(),
      this.host.statusFile(),
      this.prisma.campaignMessage.groupBy({ by: ['sendIp'], where: { sendIp: { not: null }, sentAt: { gte: new Date(Date.now() - 24 * 3600_000) } }, _count: { _all: true } }),
      Promise.all(
        ips.map(async (ip) => ({
          id: ip.id,
          domains: await this.prisma.domain.count({ where: { sendingIpId: ip.id } }),
          organizations: await this.prisma.organization.count({ where: { sendingIpId: ip.id } }),
          pools: await this.prisma.ipPoolMember.count({ where: { ipId: ip.id } }),
        })),
      ),
    ]);
    const onHost = new Set(file?.addresses.map((a) => a.address) ?? []);
    return ips.map((ip): ServerIpDto => {
      const transport = status?.state === 'succeeded' || status?.state === 'failed' ? status.transports.find((t) => t.slot === ip.slot && t.address === ip.address) : undefined;
      const usage = counts.find((c) => c.id === ip.id) ?? { domains: 0, organizations: 0, pools: 0 };
      return {
        id: ip.id,
        address: ip.address,
        family: ip.family === 6 ? 6 : 4,
        label: ip.label,
        heloName: this.health.heloOf(ip),
        enabled: ip.enabled,
        acceptIncoming: ip.acceptIncoming,
        purpose: ip.purpose as IpPurpose,
        isDefault: ip.isDefault,
        primary: ip.primary,
        presentOnHost: file ? onHost.has(ip.address) : true,
        live: ip.family !== 4 || !ip.enabled ? false : ip.primary ? true : transport ? transport.ok : null,
        liveMessage: ip.family !== 4 ? 'Sending over IPv6 is not available yet.' : !ip.enabled ? 'Turned off.' : (transport?.message ?? ''),
        usage: { domains: usage.domains, organizations: usage.organizations, pools: usage.pools },
        sentLast24h: sent.find((s) => s.sendIp === ip.address)?._count._all ?? 0,
        isNew: !ip.primary && Date.now() - ip.createdAt.getTime() < NEW_IP_DAYS * 24 * 3600_000,
        health: storedHealth(ip.health, ip.healthCheckedAt),
        createdAt: ip.createdAt,
      };
    });
  }

  /** Refreshes old health results without making the page wait. */
  private refreshStale(ips: IpRow[]): void {
    for (const ip of ips) {
      const age = ip.healthCheckedAt ? Date.now() - ip.healthCheckedAt.getTime() : Infinity;
      if (age < HEALTH_MAX_AGE_MS || this.refreshing.has(ip.id)) continue;
      this.refreshing.add(ip.id);
      void this.health
        .check(ip)
        .catch((err: unknown) => log('warn', 'Could not check the health of a server address.', { address: ip.address, err }))
        .finally(() => this.refreshing.delete(ip.id));
    }
  }

  private async poolDtos(): Promise<IpPoolDto[]> {
    const pools = await this.prisma.ipPool.findMany({
      orderBy: { name: 'asc' },
      include: { members: { orderBy: { position: 'asc' } }, _count: { select: { campaigns: true } } },
    });
    return pools.map((p) => ({ id: p.id, name: p.name, rotate: p.rotate, ipIds: p.members.map((m) => m.ipId), campaigns: p._count.campaigns }));
  }

  async overview(): Promise<NetworkOverviewDto> {
    await this.ensurePrimary();
    const ips = await this.prisma.serverIp.findMany({ orderBy: { slot: 'asc' } });
    const byId = new Map(ips.map((ip) => [ip.id, ip]));
    const defaultIp = ips.find((ip) => ip.isDefault) ?? null;
    const [file, pools, orgs, domains, campaigns, apply, relay] = await Promise.all([
      this.host.ipsFile(),
      this.poolDtos(),
      this.prisma.organization.findMany({ orderBy: { name: 'asc' }, select: { id: true, name: true, sendingIpId: true }, take: 500 }),
      this.prisma.domain.findMany({ orderBy: { name: 'asc' }, select: { id: true, name: true, organizationId: true, sendingIpId: true }, take: 1000 }),
      this.prisma.campaign.findMany({
        where: { OR: [{ status: { in: ACTIVE_CAMPAIGN } }, { ipPoolId: { not: null } }] },
        orderBy: { createdAt: 'desc' },
        select: { id: true, name: true, status: true, organizationId: true, ipPoolId: true },
        take: 200,
      }),
      this.applyStatus(),
      this.prisma.relayHost.findFirst({ where: { domainId: null, enabled: true }, select: { host: true } }),
    ]);
    const orgIp = new Map(orgs.map((o) => [o.id, o.sendingIpId ? (byId.get(o.sendingIpId) ?? null) : null]));
    const configured = new Set(ips.map((ip) => ip.address));
    this.refreshStale(ips);
    return {
      hostname: this.config.hostname,
      ips: await this.toDtos(ips),
      detected: (file?.addresses ?? []).map((a): DetectedIpDto => ({ address: a.address, family: a.family, interface: a.interface, primary: a.primary, configured: configured.has(a.address) })),
      detectedAt: file?.detectedAt ?? null,
      pools,
      organizations: orgs.map((o): AssignmentRowDto => {
        const r = resolveSendingIp({ organizationIp: orgIp.get(o.id) ?? null, defaultIp });
        return { id: o.id, name: o.name, organizationId: null, ipId: o.sendingIpId, effectiveAddress: r.ip?.address ?? null, effectiveFrom: r.from };
      }),
      domains: domains.map((d): AssignmentRowDto => {
        const r = resolveSendingIp({ domainIp: d.sendingIpId ? (byId.get(d.sendingIpId) ?? null) : null, organizationIp: orgIp.get(d.organizationId) ?? null, defaultIp });
        return { id: d.id, name: d.name, organizationId: d.organizationId, ipId: d.sendingIpId, effectiveAddress: r.ip?.address ?? null, effectiveFrom: r.from };
      }),
      campaigns: campaigns.map((c) => ({ id: c.id, name: c.name, status: c.status, organizationId: c.organizationId, poolId: c.ipPoolId })),
      apply,
      serverRelay: relay?.host ?? null,
    };
  }

  /** Addresses organisations and domains may send from: for the "Sends from" fields. */
  async options(): Promise<IpOptionsDto> {
    await this.ensurePrimary();
    const ips = await this.prisma.serverIp.findMany({ orderBy: { slot: 'asc' } });
    return { ips: ips.filter(sendsGeneral).map((ip) => ({ id: ip.id, address: ip.address, label: ip.label, isDefault: ip.isDefault })) };
  }

  private async findIp(id: string): Promise<IpRow> {
    const ip = await this.prisma.serverIp.findUnique({ where: { id } });
    if (!ip) throw notFound('This address');
    return ip;
  }

  // --- addresses -------------------------------------------------------------------

  private checkHelo(name: string | undefined, required: boolean): string {
    const helo = (name ?? '').trim().toLowerCase().replace(/\.$/, '');
    if (!helo) {
      if (required) throw validationFailed({ heloName: 'Give the host name this address greets other servers with, for example mail2.example.org.' });
      return '';
    }
    if (!validHeloName(helo)) throw validationFailed({ heloName: 'Use a full host name such as mail2.example.org: letters, digits and hyphens, with at least one dot.' });
    return helo;
  }

  /** Pools that would have no address left to send from without this one. */
  private async poolsLeftEmpty(ip: IpRow, after: Pick<IpRow, 'enabled' | 'family' | 'purpose'> | null): Promise<string[]> {
    if (after && sendsCampaigns(after)) return [];
    const pools = await this.prisma.ipPool.findMany({ where: { members: { some: { ipId: ip.id } } }, include: { members: { include: { ip: true } } } });
    return pools.filter((p) => !p.members.some((m) => m.ipId !== ip.id && sendsCampaigns(m.ip))).map((p) => p.name);
  }

  async createIp(actor: Actor, dto: CreateIpDto, ctx: AuditContext): Promise<ServerIpDto> {
    const ip = canonicalIp(dto.address);
    if (!ip) throw validationFailed({ address: 'Enter an IPv4 address such as 198.51.100.7, or an IPv6 address.' });
    if (!isPublicIp(ip.address)) throw validationFailed({ address: 'This is a private address. Only public addresses can send mail to other servers.' });
    if (await this.prisma.serverIp.findUnique({ where: { address: ip.address } })) throw conflict('ip_exists', `${ip.address} is already on the list.`, { address: 'Already on the list.' });
    const file = await this.host.ipsFile();
    if (file && !file.addresses.some((a) => a.address === ip.address)) {
      throw validationFailed(
        { address: `This server does not have ${ip.address}. Add it to the server's network settings first (your provider's guide explains how), then press Detect again.` },
        `${ip.address} was not found on this server.`,
      );
    }
    const ipv6 = ip.family === 6;
    const enabled = ipv6 ? false : (dto.enabled ?? true);
    const purpose: IpPurpose = dto.purpose ?? 'general';
    const heloName = this.checkHelo(dto.heloName, enabled);
    await this.ensurePrimary();
    const used = new Set((await this.prisma.serverIp.findMany({ select: { slot: true } })).map((r) => r.slot));
    let slot = 0;
    for (let s = 1; s <= MAX_SLOT; s += 1) {
      if (!used.has(s)) {
        slot = s;
        break;
      }
    }
    if (!slot) throw conflict('too_many_ips', `A server can have at most ${MAX_SLOT + 1} addresses here.`);
    const row = await this.prisma.$transaction(async (tx) => {
      const created = await tx.serverIp.create({
        data: { address: ip.address, family: ip.family, label: (dto.label ?? '').trim(), heloName, enabled, acceptIncoming: ipv6 ? false : (dto.acceptIncoming ?? true), purpose, slot },
      });
      await this.audit.record(
        { action: 'network.ip_create', actor, targetType: 'server_ip', targetId: created.id, target: created.address, details: { label: created.label, heloName, purpose, enabled, acceptIncoming: created.acceptIncoming } },
        ctx,
        tx,
      );
      return created;
    });
    this.refreshStale([row]);
    return (await this.toDtos([row]))[0] as ServerIpDto;
  }

  async updateIp(actor: Actor, id: string, dto: UpdateIpDto, ctx: AuditContext): Promise<ServerIpDto> {
    const ip = await this.findIp(id);
    const ipv6 = ip.family === 6;
    const enabled = ipv6 ? false : (dto.enabled ?? ip.enabled);
    const purpose = (dto.purpose ?? ip.purpose) as IpPurpose;
    const acceptIncoming = ipv6 ? false : ip.primary ? true : (dto.acceptIncoming ?? ip.acceptIncoming);
    if (ip.primary && dto.acceptIncoming === false) {
      throw validationFailed({ acceptIncoming: 'The main address always receives mail: the server\'s host name and every MX record point to it.' });
    }
    if (ip.primary && dto.heloName !== undefined && dto.heloName.trim() !== '' && dto.heloName.trim().toLowerCase() !== this.config.hostname) {
      throw validationFailed({ heloName: `The main address always greets other servers as ${this.config.hostname}, the server's host name.` });
    }
    const heloName = ip.primary ? '' : this.checkHelo(dto.heloName ?? ip.heloName, enabled);
    const after = { enabled, family: ip.family, purpose };
    if (ip.isDefault && !sendsGeneral(after)) {
      throw conflict('default_ip', 'This is the server default, so it must stay on and send for organisations and domains. Make another address the default first.');
    }
    const emptied = await this.poolsLeftEmpty(ip, after);
    if (emptied.length > 0) {
      throw conflict('pool_empty', `The pool ${emptied.join(', ')} would have no address left to send from. Add another address to it first.`);
    }
    if (!sendsGeneral(after)) {
      const assigned = (await this.prisma.domain.count({ where: { sendingIpId: ip.id } })) + (await this.prisma.organization.count({ where: { sendingIpId: ip.id } }));
      if (assigned > 0) {
        throw conflict('ip_assigned', `Organisations or domains send from this address (${assigned}). Move them to another address first, or keep it on for organisations and domains.`);
      }
    }
    const row = await this.prisma.$transaction(async (tx) => {
      const updated = await tx.serverIp.update({ where: { id: ip.id }, data: { label: dto.label !== undefined ? dto.label.trim() : ip.label, heloName, enabled, purpose, acceptIncoming } });
      await this.audit.record(
        {
          action: 'network.ip_update',
          actor,
          targetType: 'server_ip',
          targetId: ip.id,
          target: ip.address,
          details: { label: updated.label, heloName, enabled, purpose, acceptIncoming },
        },
        ctx,
        tx,
      );
      return updated;
    });
    if (row.heloName !== ip.heloName) this.refreshStale([{ ...row, healthCheckedAt: null }]);
    return (await this.toDtos([row]))[0] as ServerIpDto;
  }

  async deleteIp(actor: Actor, id: string, ctx: AuditContext): Promise<void> {
    const ip = await this.findIp(id);
    if (ip.primary) throw conflict('primary_ip', 'The main address cannot be removed: the server\'s host name points to it.');
    if (ip.isDefault) throw conflict('default_ip', 'This is the server default. Make another address the default first.');
    const emptied = await this.poolsLeftEmpty(ip, null);
    if (emptied.length > 0) throw conflict('pool_empty', `The pool ${emptied.join(', ')} would have no address left. Add another address to it first, or remove the pool.`);
    await this.prisma.$transaction(async (tx) => {
      await tx.serverIp.delete({ where: { id: ip.id } });
      await this.audit.record({ action: 'network.ip_delete', actor, targetType: 'server_ip', targetId: ip.id, target: describe(ip) }, ctx, tx);
    });
  }

  async setDefault(actor: Actor, id: string, ctx: AuditContext): Promise<ServerIpDto> {
    const ip = await this.findIp(id);
    if (!sendsGeneral(ip)) {
      throw conflict('default_ip', 'The server default must be an IPv4 address that is on and sends for organisations and domains (purpose General or Both).');
    }
    const row = await this.prisma.$transaction(async (tx) => {
      const before = await tx.serverIp.findFirst({ where: { isDefault: true } });
      await tx.serverIp.updateMany({ where: { isDefault: true, id: { not: ip.id } }, data: { isDefault: false } });
      const updated = await tx.serverIp.update({ where: { id: ip.id }, data: { isDefault: true } });
      await this.audit.record({ action: 'network.ip_default', actor, targetType: 'server_ip', targetId: ip.id, target: ip.address, details: { previous: before?.address ?? null } }, ctx, tx);
      return updated;
    });
    return (await this.toDtos([row]))[0] as ServerIpDto;
  }

  /** Runs the health checks now. At most once a minute per address. */
  async checkNow(id: string): Promise<IpHealthDto> {
    const ip = await this.findIp(id);
    const ok = await this.redis.client.set(`network:health:${ip.id}`, '1', 'EX', 60, 'NX');
    if (ok !== 'OK') throw tooManyRequests('This address was checked less than a minute ago. Wait a moment and check again.', 60);
    return this.health.check(ip);
  }

  // --- pools -------------------------------------------------------------------------

  private async checkPool(dto: SavePoolDto, id: string | null): Promise<{ name: string; ipIds: string[] }> {
    const name = dto.name.trim();
    if (!name) throw validationFailed({ name: 'Give the pool a name.' });
    const clash = await this.prisma.ipPool.findUnique({ where: { name } });
    if (clash && clash.id !== id) throw conflict('pool_exists', 'Another pool has this name.', { name: 'Another pool has this name.' });
    const ipIds = [...new Set(dto.ipIds.map((x) => x.toLowerCase()))];
    if (ipIds.length === 0) throw validationFailed({ ipIds: 'Choose at least one address.' });
    const ips = await this.prisma.serverIp.findMany({ where: { id: { in: ipIds } } });
    if (ips.length !== ipIds.length) throw validationFailed({ ipIds: 'One of these addresses no longer exists. Reload the page.' });
    const wrong = ips.filter((ip) => !sendsCampaigns({ enabled: true, family: ip.family, purpose: ip.purpose }));
    if (wrong.length > 0) {
      throw validationFailed({ ipIds: `${wrong.map((w) => w.address).join(', ')} cannot send campaigns. Set its purpose to Campaigns or Both first (IPv6 addresses cannot send yet).` });
    }
    if (!ips.some(sendsCampaigns)) throw validationFailed({ ipIds: 'At least one of these addresses must be turned on, or the pool has nothing to send from.' });
    return { name, ipIds };
  }

  async createPool(actor: Actor, dto: SavePoolDto, ctx: AuditContext): Promise<IpPoolDto> {
    const { name, ipIds } = await this.checkPool(dto, null);
    const pool = await this.prisma.$transaction(async (tx) => {
      const created = await tx.ipPool.create({ data: { name, rotate: dto.rotate ?? true, members: { create: ipIds.map((ipId, position) => ({ ipId, position })) } } });
      await this.audit.record({ action: 'network.pool_create', actor, targetType: 'ip_pool', targetId: created.id, target: name, details: { rotate: created.rotate, ipIds } }, ctx, tx);
      return created;
    });
    return (await this.poolDtos()).find((p) => p.id === pool.id) as IpPoolDto;
  }

  async updatePool(actor: Actor, id: string, dto: SavePoolDto, ctx: AuditContext): Promise<IpPoolDto> {
    const existing = await this.prisma.ipPool.findUnique({ where: { id } });
    if (!existing) throw notFound('This pool');
    const { name, ipIds } = await this.checkPool(dto, id);
    await this.prisma.$transaction(async (tx) => {
      await tx.ipPoolMember.deleteMany({ where: { poolId: id } });
      await tx.ipPool.update({ where: { id }, data: { name, rotate: dto.rotate ?? existing.rotate, members: { create: ipIds.map((ipId, position) => ({ ipId, position })) } } });
      await this.audit.record({ action: 'network.pool_update', actor, targetType: 'ip_pool', targetId: id, target: name, details: { rotate: dto.rotate ?? existing.rotate, ipIds } }, ctx, tx);
    });
    return (await this.poolDtos()).find((p) => p.id === id) as IpPoolDto;
  }

  async deletePool(actor: Actor, id: string, ctx: AuditContext): Promise<void> {
    const pool = await this.prisma.ipPool.findUnique({ where: { id } });
    if (!pool) throw notFound('This pool');
    const busy = await this.prisma.campaign.count({ where: { ipPoolId: id, status: { in: ['scheduled', 'sending', 'paused'] } } });
    if (busy > 0) throw conflict('pool_in_use', `${busy} scheduled or sending campaign${busy === 1 ? ' uses' : 's use'} this pool. Choose another pool for ${busy === 1 ? 'it' : 'them'} first.`);
    await this.prisma.$transaction(async (tx) => {
      await tx.ipPool.delete({ where: { id } });
      await this.audit.record({ action: 'network.pool_delete', actor, targetType: 'ip_pool', targetId: id, target: pool.name }, ctx, tx);
    });
  }

  // --- assignments -------------------------------------------------------------------

  private async generalIp(ipId: string | null): Promise<IpRow | null> {
    if (ipId === null) return null;
    const ip = await this.prisma.serverIp.findUnique({ where: { id: ipId } });
    if (!ip) throw validationFailed({ ipId: 'This address no longer exists. Reload the page.' });
    if (!sendsGeneral(ip)) throw validationFailed({ ipId: `${ip.address} cannot send for organisations and domains: it is off, IPv6, or kept for campaigns.` });
    return ip;
  }

  private async relayFor(domainId: string | null): Promise<string | null> {
    const own = domainId ? await this.prisma.relayHost.findFirst({ where: { domainId, enabled: true }, select: { host: true } }) : null;
    if (own) return own.host;
    return (await this.prisma.relayHost.findFirst({ where: { domainId: null, enabled: true }, select: { host: true } }))?.host ?? null;
  }

  async domainSendsFrom(id: string): Promise<SendsFromDto> {
    await this.ensurePrimary();
    const domain = await this.prisma.domain.findUnique({ where: { id }, select: { id: true, sendingIp: true, sendingIpId: true, organization: { select: { sendingIp: true } } } });
    if (!domain) throw notFound('This domain');
    const r = resolveSendingIp({ domainIp: domain.sendingIp, organizationIp: domain.organization.sendingIp, defaultIp: await this.prisma.serverIp.findFirst({ where: { isDefault: true } }) });
    return { ipId: domain.sendingIpId, effectiveAddress: r.ip?.address ?? null, effectiveFrom: r.from, relay: await this.relayFor(domain.id) };
  }

  async organizationSendsFrom(id: string): Promise<SendsFromDto> {
    await this.ensurePrimary();
    const org = await this.prisma.organization.findUnique({ where: { id }, select: { sendingIp: true, sendingIpId: true } });
    if (!org) throw notFound('This organisation');
    const r = resolveSendingIp({ organizationIp: org.sendingIp, defaultIp: await this.prisma.serverIp.findFirst({ where: { isDefault: true } }) });
    return { ipId: org.sendingIpId, effectiveAddress: r.ip?.address ?? null, effectiveFrom: r.from, relay: await this.relayFor(null) };
  }

  async assignDomain(actor: Actor, id: string, ipId: string | null, ctx: AuditContext): Promise<SendsFromDto> {
    const domain = await this.prisma.domain.findUnique({ where: { id } });
    if (!domain) throw notFound('This domain');
    const ip = await this.generalIp(ipId);
    await this.prisma.$transaction(async (tx) => {
      await tx.domain.update({ where: { id }, data: { sendingIpId: ip?.id ?? null } });
      await this.audit.record(
        { action: 'network.assign_domain', actor, targetType: 'domain', targetId: id, target: domain.name, organizationId: domain.organizationId, details: { address: ip?.address ?? null } },
        ctx,
        tx,
      );
    });
    return this.domainSendsFrom(id);
  }

  async assignOrganization(actor: Actor, id: string, ipId: string | null, ctx: AuditContext): Promise<SendsFromDto> {
    const org = await this.prisma.organization.findUnique({ where: { id } });
    if (!org) throw notFound('This organisation');
    const ip = await this.generalIp(ipId);
    await this.prisma.$transaction(async (tx) => {
      await tx.organization.update({ where: { id }, data: { sendingIpId: ip?.id ?? null } });
      await this.audit.record(
        { action: 'network.assign_organization', actor, targetType: 'organization', targetId: id, target: org.name, organizationId: id, details: { address: ip?.address ?? null } },
        ctx,
        tx,
      );
    });
    return this.organizationSendsFrom(id);
  }

  async campaignPool(id: string): Promise<CampaignPoolDto> {
    const campaign = await this.prisma.campaign.findUnique({ where: { id }, select: { ipPoolId: true, sendingDomain: { select: { parentDomainId: true } } } });
    if (!campaign) throw notFound('This campaign');
    const pools = await this.prisma.ipPool.findMany({ orderBy: { name: 'asc' }, select: { id: true, name: true } });
    if (campaign.ipPoolId) return { poolId: campaign.ipPoolId, pools, effectiveAddress: null, effectiveFrom: 'pool' };
    const domain = await this.domainSendsFrom(campaign.sendingDomain.parentDomainId);
    return { poolId: null, pools, effectiveAddress: domain.effectiveAddress, effectiveFrom: domain.effectiveFrom };
  }

  async assignCampaign(actor: Actor, id: string, poolId: string | null, ctx: AuditContext): Promise<CampaignPoolDto> {
    const campaign = await this.prisma.campaign.findUnique({ where: { id } });
    if (!campaign) throw notFound('This campaign');
    const pool = poolId ? await this.prisma.ipPool.findUnique({ where: { id: poolId } }) : null;
    if (poolId && !pool) throw validationFailed({ poolId: 'This pool no longer exists. Reload the page.' });
    await this.prisma.$transaction(async (tx) => {
      await tx.campaign.update({ where: { id }, data: { ipPoolId: pool?.id ?? null } });
      await this.audit.record(
        { action: 'network.assign_campaign', actor, targetType: 'campaign', targetId: id, target: campaign.name, organizationId: campaign.organizationId, details: { pool: pool?.name ?? null } },
        ctx,
        tx,
      );
    });
    return this.campaignPool(id);
  }

  // --- the host ----------------------------------------------------------------------

  async requestApply(actor: Actor, ctx: AuditContext): Promise<NetworkApplyDto> {
    const status = await this.applyStatus();
    if (!status.available) {
      throw conflict('host_unavailable', 'This server cannot apply the settings from the admin panel yet. Run sudo rexo update once (it adds the host side), or run sudo rexo ips apply on the server.');
    }
    if (status.state === 'running' || status.state === 'requested') throw conflict('apply_running', 'The server is already applying settings. Wait for it to finish.');
    const ips = await this.prisma.serverIp.findMany({ where: { family: 4, enabled: true, primary: false } });
    const missing = ips.filter((ip) => !ip.heloName);
    if (missing.length > 0) throw validationFailed({ heloName: `Give ${missing.map((m) => m.address).join(', ')} a HELO name first.` }, 'An address has no HELO name.');
    await this.host.request('apply', actor.email, new Date());
    await this.audit.record({ action: 'network.apply_request', actor, targetType: 'server', target: this.config.hostname, details: { lines: await this.desiredLines() } }, ctx);
    return this.applyStatus();
  }

  async requestDetect(actor: Actor, ctx: AuditContext): Promise<NetworkApplyDto> {
    const status = await this.applyStatus();
    if (!status.available) throw conflict('host_unavailable', 'This server cannot look for addresses from the admin panel yet. Run sudo rexo ips detect on the server.');
    if (status.state === 'running' || status.state === 'requested') throw conflict('apply_running', 'The server is busy with the last request. Wait for it to finish.');
    await this.host.request('detect', actor.email, new Date());
    await this.audit.record({ action: 'network.detect_request', actor, targetType: 'server', target: this.config.hostname }, ctx);
    return this.applyStatus();
  }
}
