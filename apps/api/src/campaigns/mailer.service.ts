import { Injectable } from '@nestjs/common';
import { buildMessage, type OutgoingMessage } from './lib/mime';
import { parseHostPort, SmtpConnection, SmtpError } from './lib/smtp';
import { CAMPAIGNS_OFF_MESSAGE } from '../campaigns-switch/campaigns-switch.service';
import { BOUNCE_PREFIX, SYSTEM_BOUNCE_TOKEN, uuidToHex } from './lib/tokens';
import { CampaignsSupport } from './support.service';

/**
 * Hands campaign mail to Postfix's private campaign listener
 * (postfix-campaigns:2525 on the rexo_campaigns network). Postfix passes it
 * through Rspamd, which signs it with the sending subdomain's DKIM key
 * because it comes from that network (dkim_signing sign_networks), and
 * delivers it. Delivery reports come back to the bounce address.
 */
@Injectable()
export class CampaignMailer {
  constructor(private readonly support: CampaignsSupport) {}

  async open(): Promise<SmtpConnection> {
    // The last check before the campaign listener: no campaign mail leaves while marketing is off.
    // A temporary refusal, so a message caught here goes back in the queue rather than failing.
    if (!(await this.support.campaignsOn())) throw new SmtpError(CAMPAIGNS_OFF_MESSAGE, 421, 'connect');
    const { host, port } = parseHostPort(this.support.config.campaigns.smtpAddr);
    return SmtpConnection.open(host, port, this.support.config.hostname);
  }

  /** The bounce token for one campaign message; also used as ENVID and in X-Rexo-Message. */
  bounceToken(messageId: string): string {
    return this.support.tokens.sign('bounce', messageId);
  }

  bounceAddress(token: string, domain: string): string {
    return `${BOUNCE_PREFIX}${token}@${domain}`;
  }

  /** Envelope sender for mail that is not a campaign message (test sends, sign-up confirmations). */
  systemBounceAddress(domain: string): string {
    return this.bounceAddress(SYSTEM_BOUNCE_TOKEN, domain);
  }

  messageId(id: string, domain: string): string {
    return `${uuidToHex(id)}@${domain}`;
  }

  render(msg: OutgoingMessage): string {
    return buildMessage(msg);
  }

  /** One message on its own connection: for test sends and confirmations, not for campaigns. */
  async sendSingle(msg: OutgoingMessage, envelopeFrom: string): Promise<string> {
    const conn = await this.open();
    try {
      return await conn.send({ from: envelopeFrom, to: msg.to }, buildMessage(msg));
    } finally {
      await conn.close();
    }
  }
}
