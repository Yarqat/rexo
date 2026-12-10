import os from "node:os";
import path from "node:path";

/**
 * Every environment variable the webmail reads is read here, lazily, so that
 * `next build` works without a configured server and tests can set values first.
 */

function str(name: string, fallback: string): string {
  const v = process.env[name];
  return v === undefined || v === "" ? fallback : v;
}

function int(name: string, fallback: number, min: number, max: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < min || n > max) {
    throw new Error(`${name} must be a whole number between ${min} and ${max}.`);
  }
  return n;
}

function bool(name: string, fallback: boolean): boolean {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return fallback;
  return raw === "1" || raw.toLowerCase() === "true";
}

export interface MailEndpoint {
  host: string;
  port: number;
  /** True for TLS from the first byte; false means STARTTLS is required. */
  implicitTls: boolean;
  /** Accept a certificate that cannot be verified. Only for the internal container hop. */
  allowSelfSigned: boolean;
}

export function imapEndpoint(): MailEndpoint {
  const host = str("IMAP_HOST", "dovecot");
  return {
    host,
    port: int("IMAP_PORT", 143, 1, 65535),
    implicitTls: bool("IMAP_SECURE", false),
    // Inside the compose network Dovecot is reached by its service name, which
    // no public certificate can cover. Any other host is verified as usual.
    allowSelfSigned: bool("IMAP_TLS_ALLOW_SELF_SIGNED", host === "dovecot"),
  };
}

export function smtpEndpoint(): MailEndpoint {
  const host = str("SMTP_HOST", "postfix");
  return {
    host,
    port: int("SMTP_PORT", 587, 1, 65535),
    implicitTls: bool("SMTP_SECURE", false),
    allowSelfSigned: bool("SMTP_TLS_ALLOW_SELF_SIGNED", host === "postfix"),
  };
}

export function redisUrl(): string {
  return str("REDIS_URL", "redis://redis:6379");
}

export function secretKeyHex(): string {
  const v = process.env.REXO_SECRET_KEY ?? "";
  if (!/^[0-9a-fA-F]{64}$/.test(v)) {
    throw new Error("REXO_SECRET_KEY must be set to 64 hexadecimal characters.");
  }
  return v;
}

/** Public hostname of this server, shown in the mail-app setup card. */
export function publicHostname(): string {
  return str("WEBMAIL_PUBLIC_MAIL_HOST", str("REXO_HOSTNAME", ""));
}

export function mailAppPorts() {
  return {
    imapPort: int("WEBMAIL_PUBLIC_IMAP_PORT", 993, 1, 65535),
    smtpPort: int("WEBMAIL_PUBLIC_SMTP_PORT", 465, 1, 65535),
    smtpStartTlsPort: int("WEBMAIL_PUBLIC_SMTP_STARTTLS_PORT", 587, 1, 65535),
  };
}

/** Total size of the attachments of one message. */
export function maxAttachmentBytes(): number {
  return int("WEBMAIL_MAX_ATTACHMENT_MB", 20, 1, 200) * 1024 * 1024;
}

export function uploadDir(): string {
  return str("WEBMAIL_UPLOAD_DIR", path.join(os.tmpdir(), "rexo-webmail-uploads"));
}

/** The session cookie is Secure unless explicitly turned off for plain-HTTP local development. */
export function cookieSecure(): boolean {
  return bool("WEBMAIL_COOKIE_SECURE", true);
}

export function imapPoolSize(): number {
  return int("WEBMAIL_IMAP_POOL_SIZE", 3, 1, 10);
}

export function imapIdleMs(): number {
  return int("WEBMAIL_IMAP_IDLE_SECONDS", 120, 5, 3600) * 1000;
}

/**
 * Extra origins allowed to call state-changing routes, comma separated.
 * The origin matching the request's own Host header is always allowed.
 */
export function extraAllowedOrigins(): string[] {
  return str("WEBMAIL_ALLOWED_ORIGINS", "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}
