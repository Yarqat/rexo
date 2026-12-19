import type { ProviderKind } from './catalog';

export interface ProviderHeaderOptions {
  messageStream?: string;
  configurationSet?: string;
}

/**
 * Headers added to a campaign or workflow message that goes through a
 * provider:
 * - Rexo's bounce token, in the place each provider echoes back in its
 *   webhook events, so every event names its message and recipient;
 * - the provider's own open and click tracking switched off where a header
 *   can do it: Rexo tracks itself, and rewritten links would break Rexo's
 *   DKIM signature.
 * None of these headers is in Rspamd's signed header list, so a provider
 * that removes them leaves the signature intact.
 */
export function providerHeaders(kind: ProviderKind, token: string, options: ProviderHeaderOptions = {}): Array<[string, string]> {
  switch (kind) {
    case 'ses':
      // The envelope sender (mail.source in SES events) is Rexo's bounce address, which carries the token.
      return options.configurationSet ? [['X-SES-CONFIGURATION-SET', options.configurationSet]] : [];
    case 'mailgun':
      return [
        ['X-Mailgun-Variables', JSON.stringify({ rexo: token })],
        ['X-Mailgun-Track', 'no'],
      ];
    case 'sendgrid':
      return [
        [
          'X-SMTPAPI',
          JSON.stringify({
            unique_args: { rexo: token },
            filters: { clicktrack: { settings: { enable: 0 } }, opentrack: { settings: { enable: 0 } }, subscriptiontrack: { settings: { enable: 0 } } },
          }),
        ],
      ];
    case 'brevo':
      return [['X-Mailin-custom', token]];
    case 'mailjet':
      return [
        ['X-MJ-CustomID', token],
        ['X-Mailjet-TrackOpen', '0'],
        ['X-Mailjet-TrackClick', '0'],
      ];
    case 'sparkpost':
      return [['X-MSYS-API', JSON.stringify({ metadata: { rexo: token }, options: { open_tracking: false, click_tracking: false } })]];
    case 'postmark':
      return [
        ['X-PM-Metadata-rexo', token],
        ['X-PM-TrackOpens', 'false'],
        ['X-PM-TrackLinks', 'None'],
        // Keeps Rexo's Message-ID, which Rexo's DKIM signature covers.
        ['X-PM-KeepID', 'true'],
        ...(options.messageStream ? ([['X-PM-Message-Stream', options.messageStream]] as Array<[string, string]>) : []),
      ];
    case 'elasticemail':
      // Echoed as "postback" in every notification once custom headers are allowed in the account.
      return [['X-ElasticEmail-Postback', token]];
    case 'mailersend':
      // Tags work on every plan (other custom headers are removed on the smaller ones) and come back in each event.
      return [['X-MailerSend-Tags', `rexo-${token}`]];
    case 'smtp2go':
      // X-Rexo-Message (on every message) is echoed when the webhook lists it under custom headers.
      return [];
    case 'smtp':
      return [];
  }
}
