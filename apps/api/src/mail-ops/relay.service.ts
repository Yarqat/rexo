import { createHmac } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import type { Prisma, RelayHost } from '@prisma/client';
import { type AuditContext, AuditService } from '../audit/audit.service';
import type { Actor } from '../auth/actor';
import { SecretBox } from '../common/crypto';
import { badRequest, notFound, upstreamUnavailable, validationFailed } from '../common/errors';
import { log } from '../common/logger';
import { type AppConfig, CONFIG } from '../config/config';
import { DnsLookupError, DnsResolver } from '../domains/dns-resolver';
import { EventsService } from '../events/events.service';
import { PrismaService } from '../infra/prisma.service';
import { type AgentRelay, AgentRefused, AgentUnavailable, MailOpsAgent } from './agent.client';
import type {
  DomainRelayDto,
  RelayDto,
  RelayInputDto,
  RelayOverviewDto,
  RelaySyncDto,
  RelayTestInputDto,
  RelayTestResultDto,
} from './mail-ops.dto';
import { isPublicIpv4, normalizeRelayHost, passwordHint } from './relay';
import { findDomain, findManageableDomain } from './scope';

const PASSWORD_PURPOSE = 'relay-password';
const SYNC_KEY = 'mail_ops.relay_sync';

/** SecretBox purpose of a campaign sending provider's password (src/campaigns/providers). */
export const CAMPAIGN_PROVIDER_PURPOSE = 'campaign-provider-password';

interface SyncState {
  fingerprint: string | null;
  agentHash: string | null;
  /** match -> keyed fingerprint of that line, as last applied. */
  entries: Record<string, string>;
  at: string | null;
  error: string | null;
}

const unavailable = (): Error =>
  upstreamUnavailable(
    'mailops_unavailable',
    'The mail server could not be reached to try the relay. Check that the Postfix service is running, then try again.',
  );

@Injectable()
export class RelayService {
  private readonly box: SecretBox;
  /** Syncs run one at a time so two changes never write the maps at once. */
  private syncing: Promise<RelaySyncDto> | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly events: EventsService,
    private readonly agent: MailOpsAgent,
    private readonly dns: DnsResolver,
    @Inject(CONFIG) private readonly config: AppConfig,
  ) {
    this.box = new SecretBox(config.secretKey);
  }

  private password(row: RelayHost): string | null {
    if (!row.passwordEnc) return null;
    try {
      return this.box.open(PASSWORD_PURPOSE, row.passwordEnc);
    } catch {
      log('error', 'A stored relay password could not be decrypted. Was REXO_SECRET_KEY changed?', { relayId: row.id });
      return null;
    }
  }

  private toDto(row: RelayHost, domainName: string | null): RelayDto {
    return {
      id: row.id,
      scope: row.domainId ? 'domain' : 'server',
      domainId: row.domainId,
      domainName,
      host: row.host,
      port: row.port,
      tlsMode: row.tlsMode === 'tls' ? 'tls' : 'starttls',
      username: row.username,
      passwordSet: row.passwordEnc !== null,
      passwordHint: passwordHint(this.password(row)),
      enabled: row.enabled,
      lastTest:
        row.lastTestAt && row.lastTestOk !== null
          ? { at: row.lastTestAt, ok: row.lastTestOk, message: row.lastTestMessage ?? '' }
          : null,
      updatedAt: row.updatedAt,
    };
  }

  /** Normalises the host and refuses names that point inside this server's networks. */
  private async checkHost(value: string): Promise<string> {
    const host = normalizeRelayHost(value);
    if (!host) {
      throw validationFailed({ host: 'Enter the public host name of the relay, such as smtp.example.net.' });
    }
    if (isPublicIpv4(host)) return host;
    let addresses: string[];
    try {
      addresses = await this.dns.a(host);
    } catch (err) {
      if (err instanceof DnsLookupError) {
        throw validationFailed({ host: 'DNS did not answer in time, so the host could not be checked. Try again in a minute.' });
      }
      throw err;
    }
    if (addresses.length === 0) throw validationFailed({ host: `${host} could not be found in DNS. Check the spelling.` });
    if (!addresses.every(isPublicIpv4)) {
      throw validationFailed({ host: `${host} points to a private address. A relay must be a service on the internet.` });
    }
    return host;
  }

  /** The row's new credential columns from the input, keeping what is stored when nothing new is given. */
  private credentials(dto: RelayInputDto, existing: RelayHost | null): { username: string | null; passwordEnc: string | null } {
    if (dto.clearCredentials) {
      if (dto.username !== undefined || dto.password !== undefined) {
        throw badRequest('conflicting_fields', 'Either clear the sign-in details or give new ones, not both.');
      }
      return { username: null, passwordEnc: null };
    }
    const username = dto.username ?? existing?.username ?? null;
    const passwordEnc = dto.password !== undefined ? this.box.seal(PASSWORD_PURPOSE, dto.password) : (existing?.passwordEnc ?? null);
    if (username && !passwordEnc) throw validationFailed({ password: 'Enter the password or API key for this user name.' });
    if (!username && passwordEnc) throw validationFailed({ username: 'Enter the user name that goes with this password.' });
    return { username, passwordEnc };
  }

  private async save(
    actor: Actor,
    domain: { id: string; name: string; organizationId: string } | null,
    dto: RelayInputDto,
    ctx: AuditContext,
  ): Promise<RelayDto> {
    const host = await this.checkHost(dto.host);
    const existing = await this.prisma.relayHost.findFirst({ where: { domainId: domain?.id ?? null } });
    const creds = this.credentials(dto, existing);
    const data = { host, port: dto.port, tlsMode: dto.tlsMode, enabled: dto.enabled ?? true, ...creds };
    const changedTarget = !existing || existing.host !== host || existing.port !== dto.port || existing.tlsMode !== dto.tlsMode;
    const row = await this.prisma.$transaction(async (tx) => {
      const saved = existing
        ? await tx.relayHost.update({
            where: { id: existing.id },
            // A test of the old settings says nothing about new ones.
            data: changedTarget || creds.passwordEnc !== existing.passwordEnc
              ? { ...data, lastTestAt: null, lastTestOk: null, lastTestMessage: null }
              : data,
          })
        : await tx.relayHost.create({ data: { ...data, domainId: domain?.id ?? null } });
      const details = {
        scope: domain ? 'domain' : 'server',
        host,
        port: dto.port,
        tlsMode: dto.tlsMode,
        enabled: data.enabled,
        signIn: creds.username !== null,
        credentialsChanged: dto.password !== undefined || dto.clearCredentials === true,
      };
      await this.audit.record(
        {
          action: 'relay.update',
          actor,
          targetType: domain ? 'domain' : 'server',
          targetId: domain?.id ?? saved.id,
          target: domain ? domain.name : 'server-wide relay',
          organizationId: domain?.organizationId ?? null,
          details,
        },
        ctx,
        tx,
      );
      await this.events.emit(
        'relay.updated',
        { scope: details.scope, domainId: domain?.id ?? null, host, port: dto.port, tlsMode: dto.tlsMode, enabled: data.enabled },
        { organizationId: domain?.organizationId ?? null, domainId: domain?.id ?? null },
        tx,
      );
      return saved;
    });
    await this.sync();
    return this.toDto(row, domain?.name ?? null);
  }

  private async remove(actor: Actor, domain: { id: string; name: string; organizationId: string } | null, ctx: AuditContext): Promise<void> {
    const existing = await this.prisma.relayHost.findFirst({ where: { domainId: domain?.id ?? null } });
    if (!existing) throw notFound(domain ? 'A relay for this domain' : 'The server-wide relay');
    await this.prisma.$transaction(async (tx) => {
      await tx.relayHost.delete({ where: { id: existing.id } });
      await this.audit.record(
        {
          action: 'relay.delete',
          actor,
          targetType: domain ? 'domain' : 'server',
          targetId: domain?.id ?? existing.id,
          target: domain ? domain.name : 'server-wide relay',
          organizationId: domain?.organizationId ?? null,
          details: { host: existing.host, port: existing.port },
        },
        ctx,
        tx,
      );
      await this.events.emit(
        'relay.removed',
        { scope: domain ? 'domain' : 'server', domainId: domain?.id ?? null, host: existing.host },
        { organizationId: domain?.organizationId ?? null, domainId: domain?.id ?? null },
        tx,
      );
    });
    await this.sync();
  }

  private async test(
    actor: Actor,
    domain: { id: string; name: string; organizationId: string } | null,
    dto: RelayTestInputDto,
    ctx: AuditContext,
  ): Promise<RelayTestResultDto> {
    const row = await this.prisma.relayHost.findFirst({ where: { domainId: domain?.id ?? null } });
    if (!row) throw notFound(domain ? 'A relay for this domain' : 'The server-wide relay');
    const from = (dto.from ?? `postmaster@${domain?.name ?? this.config.hostname}`).toLowerCase();
    const password = this.password(row);
    if (row.passwordEnc && password === null) {
      throw badRequest('relay_password_unreadable', 'The stored relay password cannot be read. Enter it again and save.');
    }
    let result;
    try {
      result = await this.agent.testRelay({
        host: row.host,
        port: row.port,
        tls: row.tlsMode === 'tls' ? 'tls' : 'starttls',
        username: row.username,
        password,
        from,
        to: dto.to.toLowerCase(),
      });
    } catch (err) {
      if (err instanceof AgentRefused) throw badRequest('relay_test_refused', err.message);
      if (err instanceof AgentUnavailable) throw unavailable();
      throw err;
    }
    const testedAt = new Date();
    const stage = (['connect', 'tls', 'auth', 'send', 'done'] as const).includes(result.stage) ? result.stage : 'connect';
    const message = String(result.message ?? '').slice(0, 500);
    await this.prisma.$transaction(async (tx) => {
      await tx.relayHost.update({
        where: { id: row.id },
        data: { lastTestAt: testedAt, lastTestOk: result.ok === true, lastTestMessage: message },
      });
      await this.audit.record(
        {
          action: 'relay.test',
          actor,
          targetType: domain ? 'domain' : 'server',
          targetId: domain?.id ?? row.id,
          target: domain ? domain.name : 'server-wide relay',
          organizationId: domain?.organizationId ?? null,
          details: { ok: result.ok === true, stage, to: dto.to.toLowerCase() },
        },
        ctx,
        tx,
      );
    });
    return { ok: result.ok === true, stage, message, testedAt };
  }

  // --- Server-wide (owner) --------------------------------------------------------

  async overview(): Promise<RelayOverviewDto> {
    const rows = await this.prisma.relayHost.findMany({ orderBy: { createdAt: 'asc' } });
    const domainIds = rows.map((r) => r.domainId).filter((id): id is string => id !== null);
    const names = new Map(
      (await this.prisma.domain.findMany({ where: { id: { in: domainIds } }, select: { id: true, name: true } })).map((d) => [d.id, d.name]),
    );
    const server = rows.find((r) => r.domainId === null) ?? null;
    return {
      server: server ? this.toDto(server, null) : null,
      domains: rows
        .filter((r) => r.domainId !== null)
        .map((r) => this.toDto(r, names.get(r.domainId as string) ?? null))
        .sort((a, b) => (a.domainName ?? '').localeCompare(b.domainName ?? '')),
      sync: await this.syncState(),
    };
  }

  putServer(actor: Actor, dto: RelayInputDto, ctx: AuditContext): Promise<RelayDto> {
    return this.save(actor, null, dto, ctx);
  }

  removeServer(actor: Actor, ctx: AuditContext): Promise<void> {
    return this.remove(actor, null, ctx);
  }

  testServer(actor: Actor, dto: RelayTestInputDto, ctx: AuditContext): Promise<RelayTestResultDto> {
    return this.test(actor, null, dto, ctx);
  }

  // --- Per domain -------------------------------------------------------------------

  async getForDomain(actor: Actor, domainId: string): Promise<DomainRelayDto> {
    const domain = await findDomain(this.prisma, actor, domainId);
    const [row, server] = await Promise.all([
      this.prisma.relayHost.findUnique({ where: { domainId: domain.id } }),
      this.prisma.relayHost.findFirst({ where: { domainId: null, enabled: true } }),
    ]);
    return {
      relay: row ? this.toDto(row, domain.name) : null,
      server: server ? { host: server.host, port: server.port } : null,
    };
  }

  async putForDomain(actor: Actor, domainId: string, dto: RelayInputDto, ctx: AuditContext): Promise<RelayDto> {
    const domain = await findManageableDomain(this.prisma, actor, domainId, "this domain's relay");
    return this.save(actor, domain, dto, ctx);
  }

  async removeForDomain(actor: Actor, domainId: string, ctx: AuditContext): Promise<void> {
    const domain = await findManageableDomain(this.prisma, actor, domainId, "this domain's relay");
    return this.remove(actor, domain, ctx);
  }

  async testForDomain(actor: Actor, domainId: string, dto: RelayTestInputDto, ctx: AuditContext): Promise<RelayTestResultDto> {
    const domain = await findManageableDomain(this.prisma, actor, domainId, "this domain's relay");
    return this.test(actor, domain, dto, ctx);
  }

  // --- Writing the Postfix maps --------------------------------------------------------

  /**
   * Send through: campaign sending domains that go through an outside
   * provider. Each is one more line in the same maps, keyed by the sending
   * domain, so only mail whose envelope sender is on that subdomain (its
   * campaigns, workflows, tests and confirmations) takes that route;
   * everyday mail from the parent domain is untouched. A sending domain
   * whose domain or organisation is suspended is left out: the campaign
   * listener refuses its mail anyway.
   */
  async campaignProviderRelays(): Promise<AgentRelay[]> {
    const rows = await this.prisma.campaignSendingProvider.findMany({
      where: { sendingDomain: { parentDomain: { suspended: false, organization: { suspended: false } } } },
      include: { sendingDomain: { select: { name: true } } },
    });
    const relays: AgentRelay[] = [];
    for (const row of rows) {
      let password: string;
      try {
        password = this.box.open(CAMPAIGN_PROVIDER_PURPOSE, row.passwordEnc);
      } catch {
        log('error', 'A stored provider password could not be decrypted. Was REXO_SECRET_KEY changed?', { sendingDomainId: row.sendingDomainId });
        continue;
      }
      relays.push({
        match: row.sendingDomain.name,
        host: row.host,
        port: row.port,
        tls: row.tlsMode === 'tls' ? 'tls' : 'starttls',
        username: row.username,
        password,
      });
    }
    return relays;
  }

  /** What Postfix should use now: the enabled server relay, enabled relays of domains that can send, and campaign providers. */
  async desiredRelays(): Promise<AgentRelay[]> {
    const campaign = await this.campaignProviderRelays();
    // A sending domain is never also a mail domain, but if one ever were, its provider wins.
    const taken = new Set(campaign.map((r) => r.match));
    const rows = await this.prisma.relayHost.findMany({ where: { enabled: true } });
    const domainIds = rows.map((r) => r.domainId).filter((id): id is string => id !== null);
    const active = new Map(
      (
        await this.prisma.domain.findMany({
          where: { id: { in: domainIds }, verifiedAt: { not: null }, suspended: false, organization: { suspended: false } },
          select: { id: true, name: true },
        })
      ).map((d) => [d.id, d.name]),
    );
    const relays: AgentRelay[] = [...campaign];
    for (const row of rows) {
      const match = row.domainId === null ? '*' : active.get(row.domainId);
      if (!match || taken.has(match)) continue;
      const password = this.password(row);
      // A relay whose password cannot be read is left out rather than used without one.
      if (row.passwordEnc && password === null) continue;
      relays.push({
        match,
        host: row.host,
        port: row.port,
        tls: row.tlsMode === 'tls' ? 'tls' : 'starttls',
        username: password === null ? null : row.username,
        password,
      });
    }
    return relays.sort((a, b) => Number(a.match === '*') - Number(b.match === '*') || (a.match < b.match ? -1 : a.match > b.match ? 1 : 0));
  }

  private fingerprint(relays: AgentRelay[]): string {
    // Keyed, so the stored value says nothing about the passwords in it.
    return createHmac('sha256', this.config.secretKey).update(JSON.stringify(relays)).digest('hex');
  }

  /** One keyed fingerprint per line of the maps, so a single domain's route can be checked. */
  private entries(relays: AgentRelay[]): Record<string, string> {
    return Object.fromEntries(relays.map((r) => [r.match, this.fingerprint([r])]));
  }

  private async readState(): Promise<SyncState> {
    const row = await this.prisma.setting.findUnique({ where: { key: SYNC_KEY } });
    const value = (row?.value ?? {}) as Partial<SyncState>;
    return {
      fingerprint: value.fingerprint ?? null,
      agentHash: value.agentHash ?? null,
      entries: value.entries && typeof value.entries === 'object' ? value.entries : {},
      at: value.at ?? null,
      error: value.error ?? null,
    };
  }

  /**
   * Send through: whether Postfix routes this sending domain through its
   * provider now, with the settings stored. Campaign and workflow sending
   * waits until it does, so mail meant for the provider never leaves from
   * this server's own address instead.
   */
  async campaignRouteApplied(sendingDomainName: string): Promise<boolean> {
    const wanted = (await this.campaignProviderRelays()).find((r) => r.match === sendingDomainName);
    if (!wanted) return false;
    const state = await this.readState();
    return state.entries[sendingDomainName] === this.fingerprint([wanted]);
  }

  private async writeState(state: SyncState): Promise<void> {
    const value = state as unknown as Prisma.InputJsonValue;
    await this.prisma.setting.upsert({ where: { key: SYNC_KEY }, create: { key: SYNC_KEY, value }, update: { value } });
  }

  private async syncState(): Promise<RelaySyncDto> {
    const [state, desired] = await Promise.all([this.readState(), this.desiredRelays()]);
    return {
      applied: state.error === null && state.fingerprint === this.fingerprint(desired) && state.agentHash !== null,
      checkedAt: state.at ? new Date(state.at) : null,
      message: state.error,
    };
  }

  /**
   * Makes Postfix use the stored relay settings. Writes the maps only when
   * they differ from what the agent last applied (or the agent lost them).
   * Never throws: the outcome is recorded and returned.
   */
  sync(): Promise<RelaySyncDto> {
    if (this.syncing) {
      // One more run after the current one, so the latest change is applied.
      const next = this.syncing.then(() => this.runSync());
      this.syncing = next.finally(() => {
        if (this.syncing === next) this.syncing = null;
      });
      return next;
    }
    const run = this.runSync();
    this.syncing = run.finally(() => {
      if (this.syncing === run) this.syncing = null;
    });
    return run;
  }

  private async runSync(): Promise<RelaySyncDto> {
    const at = new Date();
    try {
      const desired = await this.desiredRelays();
      const fingerprint = this.fingerprint(desired);
      const state = await this.readState();
      const agentHash = await this.agent.relayHash();
      if (state.fingerprint === fingerprint && agentHash !== null && state.agentHash === agentHash && state.error === null) {
        await this.writeState({ ...state, entries: this.entries(desired), at: at.toISOString() });
        return { applied: true, checkedAt: at, message: null };
      }
      const applied = await this.agent.applyRelays(desired);
      await this.writeState({ fingerprint, agentHash: applied, entries: this.entries(desired), at: at.toISOString(), error: null });
      return { applied: true, checkedAt: at, message: null };
    } catch (err) {
      const message =
        err instanceof AgentRefused
          ? `Postfix refused the relay settings: ${err.message}`
          : err instanceof AgentUnavailable
            ? 'The mail server could not be reached; the relay settings will be applied when it is back.'
            : 'The relay settings could not be applied.';
      if (!(err instanceof AgentRefused) && !(err instanceof AgentUnavailable)) log('error', 'Relay sync failed.', { err });
      const state = await this.readState().catch(() => null);
      // What the agent applied last is still what Postfix uses, so its entries are kept.
      await this.writeState({
        fingerprint: state?.fingerprint ?? null,
        agentHash: state?.agentHash ?? null,
        entries: state?.entries ?? {},
        at: at.toISOString(),
        error: message,
      }).catch(() => undefined);
      return { applied: false, checkedAt: at, message };
    }
  }
}
