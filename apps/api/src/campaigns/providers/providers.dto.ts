import { IsEmail, IsIn, IsInt, IsOptional, IsString, Matches, Max, MaxLength, Min, MinLength } from 'class-validator';
import { type DnsHint, PROVIDER_KINDS, type ProviderKind, type ProviderInfo, type WebhookAuth } from './catalog';

/** Send through: what the settings page sends to choose a provider for a sending domain. */
export class SendingProviderInputDto {
  /** ses, mailgun, sendgrid, brevo, mailjet, sparkpost, postmark, elasticemail, smtp2go, mailersend or smtp (Other SMTP). */
  @IsIn(PROVIDER_KINDS)
  kind!: ProviderKind;

  /** Mailgun and SparkPost: us or eu. Amazon SES: the AWS region, e.g. eu-west-1. */
  @IsOptional()
  @IsString()
  @MaxLength(32)
  region?: string;

  /** Other SMTP only: the provider's SMTP host name. */
  @IsOptional()
  @IsString()
  @MaxLength(253)
  host?: string;

  /** One of the provider's ports (587 STARTTLS, 465 TLS, 2525 STARTTLS); any port for Other SMTP. */
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(65535)
  port?: number;

  /** starttls or tls. Required for Other SMTP; otherwise it follows the port. */
  @IsOptional()
  @IsIn(['starttls', 'tls'])
  tlsMode?: 'starttls' | 'tls';

  /** SMTP user name. Leave out to keep the stored one; not needed where it is fixed (SendGrid, SparkPost). */
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(256)
  @Matches(/^[\x21-\x39\x3b-\x7e]+$/, { message: 'Use letters, digits and symbols only, without spaces or colons.' })
  username?: string;

  /** SMTP password or API key. Required the first time; leave out to keep the stored one. Never returned. */
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(512)
  @Matches(/^[\x21-\x7e]([\x20-\x7e]*[\x21-\x7e])?$/, { message: 'Use printable characters only, without spaces at the start or end.' })
  password?: string;

  /** Mailgun webhook signing key, or MailerSend signing secret. Leave out to keep the stored one. Never returned. */
  @IsOptional()
  @IsString()
  @MinLength(8)
  @MaxLength(256)
  @Matches(/^[\x21-\x7e]+$/, { message: 'Paste the key without spaces.' })
  signingKey?: string;

  /** SendGrid's verification key (base64), from the signed Event Webhook settings. */
  @IsOptional()
  @IsString()
  @MaxLength(1024)
  publicKey?: string;

  /** Postmark: the Broadcast stream ID. When given, X-PM-Message-Stream is set on every message. */
  @IsOptional()
  @IsString()
  @MaxLength(64)
  @Matches(/^([a-z0-9-]{1,64})?$/, { message: 'Use lowercase letters, digits and hyphens, as Postmark shows the stream ID.' })
  messageStream?: string;

  /** Amazon SES: a configuration set to send with (X-SES-CONFIGURATION-SET). */
  @IsOptional()
  @IsString()
  @MaxLength(64)
  @Matches(/^([A-Za-z0-9_-]{1,64})?$/, { message: 'Use letters, digits, hyphens and underscores only.' })
  configurationSet?: string;

  /** Other SMTP: the SPF include the provider names, e.g. spf.example.net. */
  @IsOptional()
  @IsString()
  @MaxLength(253)
  spfInclude?: string;
}

export class SendingProviderTestInputDto {
  /** Where to send the test message. */
  @IsEmail({ require_tld: true })
  @MaxLength(254)
  to!: string;

  /** Sender on the sending domain; defaults to postmaster@ the sending domain. */
  @IsOptional()
  @IsEmail({ require_tld: true })
  @MaxLength(254)
  from?: string;
}

export class SendingProviderTestDto {
  at!: Date;
  ok!: boolean;
  /** connect, tls, auth (sign-in), send (sender or recipient refused) or done. */
  stage!: 'connect' | 'tls' | 'auth' | 'send' | 'done';
  message!: string;
}

export class SendingProviderWebhookDto {
  /** The events URL to paste into the provider. Contains the unguessable token. Null for people with campaign access only. */
  url!: string | null;
  /** The same URL with the user name and password in it, for providers that use basic auth; null otherwise. Shown only to those who manage the domain. */
  urlWithPassword!: string | null;
  auth!: WebhookAuth;
  /** Basic auth: the user name and password Rexo made. Null for providers that sign their requests. */
  username!: string | null;
  password!: string | null;
  /** Mailgun and MailerSend: a signing key is saved (it is never shown again). */
  signingKeySet!: boolean;
  signingKeyHint!: string | null;
  /** SendGrid: the verification key saved. */
  publicKey!: string | null;
  /** Amazon SES: the SNS topic the subscription was confirmed for. */
  topicArn!: string | null;
  lastEventAt!: Date | null;
  lastEventType!: string | null;
  eventCount!: number;
  lastRejectedAt!: Date | null;
  lastRejectedReason!: string | null;
}

export class SendingProviderDto {
  kind!: ProviderKind;
  label!: string;
  region!: string;
  host!: string;
  port!: number;
  tlsMode!: 'starttls' | 'tls';
  username!: string;
  passwordSet!: boolean;
  /** The last characters of the password or key, so the person can tell which one is saved. */
  passwordHint!: string | null;
  messageStream!: string;
  configurationSet!: string;
  spfInclude!: string;
  webhook!: SendingProviderWebhookDto;
  lastTest!: SendingProviderTestDto | null;
  /** Whether Postfix sends this domain's mail through the provider now. Sending waits until it does. */
  routing!: { applied: boolean; message: string | null };
  /** Records the provider asks for, to add at the DNS host. */
  dnsHints!: DnsHint[];
  updatedAt!: Date;
}

export class SendThroughDto {
  sendingDomainId!: string;
  name!: string;
  /** Null: this server sends (directly or through the campaign's IP pool). */
  provider!: SendingProviderDto | null;
}

export class ProviderCatalogDto {
  items!: ProviderInfo[];
}
