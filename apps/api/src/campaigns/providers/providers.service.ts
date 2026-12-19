import { Injectable } from '@nestjs/common';
import type { CampaignSendingDomain, CampaignSendingProvider, Prisma } from '@prisma/client';
import { AuditService } from '../../audit/audit.service';
import type { Actor } from '../../auth/actor';
import type { RequestContext } from '../../auth/decorators';
import { randomHex } from '../../common/crypto';
import { badRequest, notFound, upstreamUnavailable, validationFailed } from '../../common/errors';
import { log } from '../../common/logger';
import { DnsLookupError } from '../../domains/dns-resolver';
import { EventsService } from '../../events/events.service';
import { PrismaService } from '../../infra/prisma.service';
import { AgentRefused, AgentUnavailable, MailOpsAgent } from '../../mail-ops/agent.client';
import { isPublicIpv4, normalizeRelayHost, passwordHint } from '../../mail-ops/relay';
import { CAMPAIGN_PROVIDER_PURPOSE, RelayService } from '../../mail-ops/relay.service';
import { scoped, type CampaignReach } from '../scope';
import { CampaignsSupport } from '../support.service';
import { dnsHints, PROVIDERS, presetHost, type ProviderKind } from './catalog';
import { optionsOf, type ProviderOptions } from './options';
import { SendingDomainsService } from '../sending-domains.service';
import type { SendingProviderDto, SendingProviderInputDto, SendingProviderTestDto, SendingProviderTestInputDto, SendThroughDto } from './providers.dto';
import { readablePublicKey, WEBHOOK_USER } from './signatures';

/** SecretBox purposes. The password one is shared with RelayService, which writes it into the Postfix maps. */
export const PROVIDER_PASSWORD_PURPOSE = CAMPAIGN_PROVIDER_PURPOSE;
export const PROVIDER_SIGNING_PURPOSE = 'campaign-provider-signing-key';
export const PROVIDER_WEBHOOK_PURPOSE = 'campaign-provider-webhook-password';

const DOMAIN_RE = /^(?=.{1,253}$)([a-z0-9_]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]([a-z0-9-]{0,61}[a-z0-9])?$/;
const SES_REGION_RE = /^[a-z]{2}(-gov)?-[a-z]+-\d$/;

/** A new unguessable events token: 24 random bytes, hex. */
export function newWebhookToken(): string {
  return randomHex(24);
}

type DomainRow = CampaignSendingDomain & { sendingProvider: CampaignSendingProvider | null };

/**
 * Send through: which provider a campaign sending domain's mail goes
 * through, its credentials (sealed, never returned), the test message, and
 * the events URL. Every change re-applies the Postfix relay maps through
 * RelayService, which owns them.
 */
@Injectable()
export class SendingProvidersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly events: EventsService,
    private readonly support: CampaignsSupport,
    private readonly relay: RelayService,
    private readonly agent: MailOpsAgent,
    private readonly domains: SendingDomainsService,
  ) {}

  /** After a change of route: apply the Postfix maps, and check DNS again against what the new route needs. */
  private async applied(actor: Actor, domainId: string): Promise<void> {
    await this.relay.sync();
    await this.domains.checkDns(actor, domainId).catch((err: unknown) => log('warn', 'The DNS check after a provider change failed.', { err }));
  }

  private open(purpose: string, sealed: string | null): string | null {
    if (!sealed) return null;
    try {
      return this.support.box.open(purpose, sealed);
    } catch {
      log('error', 'A stored provider secret could not be decrypted. Was REXO_SECRET_KEY changed?', { purpose });
      return null;
    }
  }

  private async find(actor: Actor, id: string, reach: CampaignReach = 'use'): Promise<DomainRow> {
    const row = await this.prisma.campaignSendingDomain.findFirst({ where: scoped(actor, { id }, reach), include: { sendingProvider: true } });
    if (!row) throw notFound('The sending domain');
    return row;
  }

  webhookUrl(token: string): string {
    return this.support.publicLink(`provider-events/${token}`);
  }

  /**
   * `manages`: the events URL and its password are shown only to those who
   * may change the provider (owner, organisation administrators). Provider
   * passwords and signing keys are never returned to anyone, only a hint.
   */
  private async toDto(domain: CampaignSendingDomain, row: CampaignSendingProvider, manages = true): Promise<SendingProviderDto> {
    const info = PROVIDERS[row.kind as ProviderKind];
    const opts = optionsOf(row);
    const url = manages ? this.webhookUrl(row.webhookToken) : null;
    const basic = info.webhookAuth === 'basic' || info.webhookAuth === 'basic_optional';
    const webhookPassword = basic && manages ? this.open(PROVIDER_WEBHOOK_PURPOSE, row.webhookPasswordEnc) : null;
    const signingKey = this.open(PROVIDER_SIGNING_PURPOSE, row.signingKeyEnc);
    let applied = false;
    try {
      applied = await this.relay.campaignRouteApplied(domain.name);
    } catch (err) {
      log('warn', 'Could not read the relay state.', { err });
    }
    const withPassword = url && webhookPassword ? url.replace(/^https:\/\//, `https://${WEBHOOK_USER}:${webhookPassword}@`) : null;
    return {
      kind: info.kind,
      label: info.label,
      region: row.region,
      host: row.host,
      port: row.port,
      tlsMode: row.tlsMode === 'tls' ? 'tls' : 'starttls',
      // Some providers' user names are account keys (Mailjet's API key, an AWS key id): kept from those who cannot change them.
      username: manages ? row.username : '',
      passwordSet: true,
      passwordHint: manages ? passwordHint(this.open(PROVIDER_PASSWORD_PURPOSE, row.passwordEnc)) : null,
      messageStream: opts.messageStream ?? '',
      configurationSet: opts.configurationSet ?? '',
      spfInclude: opts.spfInclude ?? '',
      webhook: {
        url,
        urlWithPassword: withPassword,
        auth: info.webhookAuth,
        username: basic ? WEBHOOK_USER : null,
        password: webhookPassword,
        signingKeySet: row.signingKeyEnc !== null,
        signingKeyHint: manages ? passwordHint(signingKey) : null,
        publicKey: row.publicKey,
        topicArn: row.topicArn,
        lastEventAt: row.lastEventAt,
        lastEventType: row.lastEventType,
        eventCount: row.eventCount,
        lastRejectedAt: row.lastRejectedAt,
        lastRejectedReason: row.lastRejectedReason,
      },
      lastTest:
        row.lastTestAt && row.lastTestOk !== null
          ? { at: row.lastTestAt, ok: row.lastTestOk, stage: (row.lastTestStage ?? 'connect') as SendingProviderTestDto['stage'], message: row.lastTestMessage ?? '' }
          : null,
      routing: applied
        ? { applied: true, message: null }
        : { applied: false, message: `The mail server has not started sending ${domain.name} through ${info.label} yet. Campaigns from this domain wait until it does.` },
      dnsHints: dnsHints(info.kind, domain.name, row.region),
      updatedAt: row.updatedAt,
    };
  }

  async get(actor: Actor, id: string): Promise<SendThroughDto> {
    const domain = await this.find(actor, id);
    const manages = (await this.prisma.campaignSendingDomain.count({ where: scoped(actor, { id: domain.id }, 'manage') })) > 0;
    return { sendingDomainId: domain.id, name: domain.name, provider: domain.sendingProvider ? await this.toDto(domain, domain.sendingProvider, manages) : null };
  }

  /** Normalises and checks an Other SMTP host: it must be a public name, never one inside this server's networks. */
  private async checkHost(value: string | undefined): Promise<string> {
    const host = normalizeRelayHost(value ?? '');
    if (!host) throw validationFailed({ host: 'Enter the public host name of the SMTP service, such as smtp.example.net.' });
    if (isPublicIpv4(host)) return host;
    let addresses: string[];
    try {
      addresses = await this.support.dns.a(host);
    } catch (err) {
      if (err instanceof DnsLookupError) throw validationFailed({ host: 'DNS did not answer in time, so the host could not be checked. Try again in a minute.' });
      throw err;
    }
    if (addresses.length === 0) throw validationFailed({ host: `${host} could not be found in DNS. Check the spelling.` });
    if (!addresses.every(isPublicIpv4)) throw validationFailed({ host: `${host} points to a private address. The provider must be a service on the internet.` });
    return host;
  }

  async put(actor: Actor, id: string, dto: SendingProviderInputDto, ctx: RequestContext): Promise<SendThroughDto> {
    const domain = await this.find(actor, id, 'manage');
    const existing = domain.sendingProvider;
    const sameKind = existing?.kind === dto.kind;
    const info = PROVIDERS[dto.kind];

    // Where the mail goes.
    let region = '';
    let host: string;
    if (dto.kind === 'smtp') {
      host = await this.checkHost(dto.host);
    } else if (dto.kind === 'ses') {
      region = (dto.region ?? (sameKind ? existing.region : info.defaultRegion)).trim().toLowerCase();
      if (!SES_REGION_RE.test(region)) throw validationFailed({ region: 'Choose the AWS region your SES account sends from.' });
      host = presetHost('ses', region) ?? `email-smtp.${region}.amazonaws.com`;
    } else {
      region = info.regions ? (dto.region ?? (sameKind ? existing.region : info.defaultRegion)).trim().toLowerCase() : '';
      const preset = presetHost(dto.kind, region);
      if (!preset) throw validationFailed({ region: `Choose one of ${info.label}'s regions.` });
      host = preset;
    }
    let port: number;
    let tlsMode: 'starttls' | 'tls';
    if (dto.kind === 'smtp') {
      port = dto.port ?? (sameKind ? existing.port : 587);
      tlsMode = dto.tlsMode ?? (port === 465 ? 'tls' : 'starttls');
    } else {
      port = dto.port ?? (sameKind ? existing.port : (info.ports[0]?.port ?? 587));
      const preset = info.ports.find((p) => p.port === port);
      if (!preset) throw validationFailed({ port: `${info.label} takes ${info.ports.map((p) => p.port).join(', ')}.` });
      tlsMode = preset.tlsMode;
    }

    // Credentials: never carried over from another provider.
    const username = info.fixedUsername ?? dto.username ?? (sameKind ? existing.username : undefined);
    if (!username) throw validationFailed({ username: `Enter the ${info.usernameLabel.toLowerCase()} from ${info.label}.` });
    const passwordEnc = dto.password !== undefined ? this.support.box.seal(PROVIDER_PASSWORD_PURPOSE, dto.password) : sameKind ? existing.passwordEnc : null;
    if (!passwordEnc) throw validationFailed({ password: `Enter the ${info.passwordLabel.toLowerCase()} from ${info.label}.` });

    // Webhook keys.
    let signingKeyEnc: string | null = null;
    if (info.webhookAuth === 'mailgun' || info.webhookAuth === 'mailersend') {
      signingKeyEnc = dto.signingKey !== undefined ? this.support.box.seal(PROVIDER_SIGNING_PURPOSE, dto.signingKey) : sameKind ? existing.signingKeyEnc : null;
    } else if (dto.signingKey !== undefined) {
      throw validationFailed({ signingKey: `${info.label} does not use a signing key.` });
    }
    let publicKey: string | null = null;
    if (info.webhookAuth === 'sendgrid') {
      const given = dto.publicKey?.replace(/-----(BEGIN|END) PUBLIC KEY-----/g, '').replace(/\s+/g, '');
      if (given !== undefined && given !== '' && !readablePublicKey(given)) {
        throw validationFailed({ publicKey: 'This is not a verification key SendGrid shows. Copy it again from the signed Event Webhook settings.' });
      }
      publicKey = given === undefined ? (sameKind ? existing.publicKey : null) : given || null;
    } else if (dto.publicKey) {
      throw validationFailed({ publicKey: `${info.label} does not use a verification key.` });
    }

    // Extras.
    const options: ProviderOptions = {};
    if (dto.kind === 'postmark') {
      const stream = dto.messageStream ?? (sameKind ? optionsOf(existing).messageStream : undefined);
      if (stream) options.messageStream = stream;
    }
    if (dto.kind === 'ses') {
      const set = dto.configurationSet ?? (sameKind ? optionsOf(existing).configurationSet : undefined);
      if (set) options.configurationSet = set;
    }
    if (dto.kind === 'smtp') {
      const include = (dto.spfInclude ?? (sameKind ? optionsOf(existing).spfInclude : undefined) ?? '').trim().toLowerCase().replace(/^include:/, '');
      if (include && !DOMAIN_RE.test(include)) throw validationFailed({ spfInclude: 'Enter the name after "include:", such as spf.example.net.' });
      if (include) options.spfInclude = include;
    }

    const target = { kind: dto.kind, region, host, port, tlsMode, username };
    const changedTarget =
      !existing || existing.kind !== target.kind || existing.host !== host || existing.port !== port || existing.tlsMode !== tlsMode || existing.username !== username || existing.passwordEnc !== passwordEnc;
    const data = {
      ...target,
      passwordEnc,
      signingKeyEnc,
      publicKey,
      options: options as Prisma.InputJsonValue,
      // A test of other settings says nothing about these.
      ...(changedTarget ? { lastTestAt: null, lastTestOk: null, lastTestStage: null, lastTestMessage: null } : {}),
      // A topic confirmed for another provider is not this one's.
      ...(existing && !sameKind ? { topicArn: null, lastRejectedAt: null, lastRejectedReason: null } : {}),
    };
    const row = await this.prisma.$transaction(async (tx) => {
      const saved = existing
        ? await tx.campaignSendingProvider.update({ where: { id: existing.id }, data })
        : await tx.campaignSendingProvider.create({
            data: {
              ...data,
              sendingDomainId: domain.id,
              organizationId: domain.organizationId,
              webhookToken: newWebhookToken(),
              webhookPasswordEnc: this.support.box.seal(PROVIDER_WEBHOOK_PURPOSE, randomHex(18)),
            },
          });
      await this.audit.record(
        {
          action: 'campaigns.sending_provider.update',
          actor,
          targetType: 'sending_domain',
          targetId: domain.id,
          target: domain.name,
          organizationId: domain.organizationId,
          details: {
            kind: dto.kind,
            region,
            host,
            port,
            tlsMode,
            credentialsChanged: dto.password !== undefined,
            signingKeyChanged: dto.signingKey !== undefined,
            previous: existing?.kind ?? 'server',
          },
        },
        ctx,
        tx,
      );
      await this.events.emit(
        'sending_domain.provider_changed',
        { id: domain.id, name: domain.name, provider: dto.kind },
        { organizationId: domain.organizationId, domainId: domain.parentDomainId },
        tx,
      );
      return saved;
    });
    await this.applied(actor, domain.id);
    return { sendingDomainId: domain.id, name: domain.name, provider: await this.toDto(domain, row) };
  }

  /** Back to this server: the provider row and its credentials are deleted. */
  async remove(actor: Actor, id: string, ctx: RequestContext): Promise<SendThroughDto> {
    const domain = await this.find(actor, id, 'manage');
    const existing = domain.sendingProvider;
    if (!existing) throw notFound('A provider for this sending domain');
    await this.prisma.$transaction(async (tx) => {
      await tx.campaignSendingProvider.delete({ where: { id: existing.id } });
      await this.audit.record(
        { action: 'campaigns.sending_provider.delete', actor, targetType: 'sending_domain', targetId: domain.id, target: domain.name, organizationId: domain.organizationId, details: { kind: existing.kind } },
        ctx,
        tx,
      );
      await this.events.emit(
        'sending_domain.provider_changed',
        { id: domain.id, name: domain.name, provider: 'server' },
        { organizationId: domain.organizationId, domainId: domain.parentDomainId },
        tx,
      );
    });
    await this.applied(actor, domain.id);
    return { sendingDomainId: domain.id, name: domain.name, provider: null };
  }

  /** A new events URL (and basic-auth password); the old one stops working at once. */
  async rotateWebhook(actor: Actor, id: string, ctx: RequestContext): Promise<SendThroughDto> {
    const domain = await this.find(actor, id, 'manage');
    const existing = domain.sendingProvider;
    if (!existing) throw notFound('A provider for this sending domain');
    const row = await this.prisma.campaignSendingProvider.update({
      where: { id: existing.id },
      data: { webhookToken: newWebhookToken(), webhookPasswordEnc: this.support.box.seal(PROVIDER_WEBHOOK_PURPOSE, randomHex(18)), topicArn: null },
    });
    await this.audit.record(
      { action: 'campaigns.sending_provider.webhook_rotate', actor, targetType: 'sending_domain', targetId: domain.id, target: domain.name, organizationId: domain.organizationId },
      ctx,
    );
    return { sendingDomainId: domain.id, name: domain.name, provider: await this.toDto(domain, row) };
  }

  /** Connects to the provider now, signs in and sends one message; says which step failed. */
  async test(actor: Actor, id: string, dto: SendingProviderTestInputDto, ctx: RequestContext): Promise<SendingProviderTestDto> {
    const domain = await this.find(actor, id, 'manage');
    const row = domain.sendingProvider;
    if (!row) throw notFound('A provider for this sending domain');
    const from = (dto.from ?? `postmaster@${domain.name}`).toLowerCase();
    if (!from.endsWith(`@${domain.name}`)) throw validationFailed({ from: `Use an address on ${domain.name}, the domain set up with the provider.` });
    const password = this.open(PROVIDER_PASSWORD_PURPOSE, row.passwordEnc);
    if (password === null) throw badRequest('provider_password_unreadable', 'The stored password cannot be read. Enter it again and save.');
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
      if (err instanceof AgentRefused) throw badRequest('provider_test_refused', err.message);
      if (err instanceof AgentUnavailable) {
        throw upstreamUnavailable('mailops_unavailable', 'The mail server could not be reached to try the provider. Check that the Postfix service is running, then try again.');
      }
      throw err;
    }
    const at = new Date();
    const stage = (['connect', 'tls', 'auth', 'send', 'done'] as const).includes(result.stage) ? result.stage : 'connect';
    const message = String(result.message ?? '').replace(/relay/g, 'provider').slice(0, 500);
    await this.prisma.campaignSendingProvider.update({ where: { id: row.id }, data: { lastTestAt: at, lastTestOk: result.ok === true, lastTestStage: stage, lastTestMessage: message } });
    await this.audit.record(
      {
        action: 'campaigns.sending_provider.test',
        actor,
        targetType: 'sending_domain',
        targetId: domain.id,
        target: domain.name,
        organizationId: domain.organizationId,
        details: { kind: row.kind, ok: result.ok === true, stage, to: dto.to.toLowerCase() },
      },
      ctx,
    );
    return { at, ok: result.ok === true, stage, message };
  }
}
