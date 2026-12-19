import { Injectable } from '@nestjs/common';
import { log } from '../../common/logger';
import { PrismaService } from '../../infra/prisma.service';
import { RelayService } from '../../mail-ops/relay.service';
import { PROVIDERS, type ProviderKind } from './catalog';
import { providerHeaders } from './headers';
import { headerOptionsOf } from './options';

export interface ProviderRoute {
  kind: ProviderKind;
  label: string;
  /** Postfix routes the domain through the provider now. */
  ready: boolean;
  /** Why sending waits, when it is not ready. */
  waiting: string;
  /** The headers each message gets for this provider (its bounce token in the place the provider echoes back). */
  headers: (token: string) => Array<[string, string]>;
}

/**
 * Send through, for the campaign and workflow engines: whether a sending
 * domain goes through a provider, the headers its messages need, and
 * whether Postfix already routes it there. A provider wins over the IP
 * pool: Postfix asks the relay map before the address map.
 */
@Injectable()
export class ProviderRouting {
  constructor(
    private readonly prisma: PrismaService,
    private readonly relay: RelayService,
  ) {}

  async forDomain(domain: { id: string; name: string }): Promise<ProviderRoute | null> {
    const row = await this.prisma.campaignSendingProvider.findUnique({ where: { sendingDomainId: domain.id } });
    if (!row) return null;
    const kind = row.kind as ProviderKind;
    const label = PROVIDERS[kind]?.label ?? kind;
    let ready = await this.relay.campaignRouteApplied(domain.name).catch(() => false);
    if (!ready) {
      // Saved but not applied yet (or the mail server was away): try once more now.
      await this.relay.sync().catch((err: unknown) => log('warn', 'Relay sync failed while sending.', { err }));
      ready = await this.relay.campaignRouteApplied(domain.name).catch(() => false);
    }
    const options = headerOptionsOf(row);
    return {
      kind,
      label,
      ready,
      waiting: ready
        ? ''
        : `Waiting for the mail server to start sending ${domain.name} through ${label}, so no message leaves from this server's own address instead. Sending carries on by itself once it does.`,
      headers: (token: string) => providerHeaders(kind, token, options),
    };
  }
}
