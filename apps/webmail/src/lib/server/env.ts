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
  /** Accept a certificate that cannot be verified. Off unless explicitly turned on. */
  allowSelfSigned: boolean;
  /**
   * Name the server's certificate must be valid for. Inside the compose
   * network Dovecot and Postfix are reached by service name but present the
   * server's real certificate for REXO_HOSTNAME (shared from Caddy), so that
   * name is checked instead of the service name.
   */
  tlsServername: string | undefined;
}

function servername(variable: string): string | undefined {
  return str(variable, str("REXO_HOSTNAME", "")) || undefined;
}

export function imapEndpoint(): MailEndpoint {
  const host = str("IMAP_HOST", "dovecot");
  return {
    host,
    port: int("IMAP_PORT", 143, 1, 65535),
    implicitTls: bool("IMAP_SECURE", false),
    // Verified like any other TLS connection: anything on the private
    // network that tried to sit in the middle would have to present a valid
    // certificate for this server's name to read people's passwords.
    allowSelfSigned: bool("IMAP_TLS_ALLOW_SELF_SIGNED", false),
    tlsServername: servername("IMAP_TLS_SERVERNAME"),
  };
}

export function smtpEndpoint(): MailEndpoint {
  const host = str("SMTP_HOST", "postfix");
  return {
    host,
    port: int("SMTP_PORT", 587, 1, 65535),
    implicitTls: bool("SMTP_SECURE", false),
    allowSelfSigned: bool("SMTP_TLS_ALLOW_SELF_SIGNED", false),
    tlsServername: servername("SMTP_TLS_SERVERNAME"),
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

/** This server's own name, which its mail checks use as the authserv-id in Authentication-Results. */
export function serverHostname(): string {
  return str("REXO_HOSTNAME", "").trim().toLowerCase();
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

/** Base URL of the API on the private network, for internal calls made for the signed-in mailbox. */
export function internalApiUrl(): string {
  return str("REXO_API_INTERNAL_URL", "http://api:4000").replace(/\/+$/, "");
}

/** Shared secret for the API's internal routes. Empty when not configured. */
export function internalApiToken(): string {
  return str("REXO_INTERNAL_TOKEN", "");
}

// --- workspace (calendar and contacts) ---

/** The calendar and contacts server (Radicale) on the private network. */
export function davUrl(): string {
  return str("REXO_DAV_URL", "http://radicale:5232").replace(/\/+$/, "");
}
