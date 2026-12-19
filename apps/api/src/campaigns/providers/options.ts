import type { CampaignSendingProvider } from '@prisma/client';
import type { ProviderHeaderOptions } from './headers';

/** Per-kind extras stored in campaign_sending_providers.options. */
export interface ProviderOptions {
  /** Postmark: the Broadcast stream ID (X-PM-Message-Stream). */
  messageStream?: string;
  /** Amazon SES: the configuration set (X-SES-CONFIGURATION-SET). */
  configurationSet?: string;
  /** Other SMTP: the SPF include the provider names. */
  spfInclude?: string;
}

export function optionsOf(row: Pick<CampaignSendingProvider, 'options'>): ProviderOptions {
  const raw = row.options;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const o = raw as Record<string, unknown>;
  const text = (v: unknown) => (typeof v === 'string' && v ? v : undefined);
  return { messageStream: text(o.messageStream), configurationSet: text(o.configurationSet), spfInclude: text(o.spfInclude) };
}

export function headerOptionsOf(row: Pick<CampaignSendingProvider, 'options'>): ProviderHeaderOptions {
  const o = optionsOf(row);
  return { messageStream: o.messageStream, configurationSet: o.configurationSet };
}
