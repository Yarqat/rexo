import { afterEach, describe, expect, it } from "vitest";
import { cookieSecure, imapEndpoint, maxAttachmentBytes, redisUrl, secretKeyHex, smtpEndpoint } from "@/lib/server/env";

const KEYS = [
  "IMAP_HOST", "IMAP_PORT", "IMAP_SECURE", "IMAP_TLS_ALLOW_SELF_SIGNED", "SMTP_HOST", "SMTP_PORT", "SMTP_SECURE",
  "SMTP_TLS_ALLOW_SELF_SIGNED", "REDIS_URL", "REXO_SECRET_KEY", "WEBMAIL_COOKIE_SECURE", "WEBMAIL_MAX_ATTACHMENT_MB",
];
const saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));

function clear() {
  for (const k of KEYS) delete process.env[k];
}

afterEach(() => {
  for (const k of KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});

describe("defaults follow the contract", () => {
  it("reaches Dovecot on 143 and Postfix on 587, both with STARTTLS", () => {
    clear();
    expect(imapEndpoint()).toEqual({ host: "dovecot", port: 143, implicitTls: false, allowSelfSigned: false, tlsServername: undefined });
    expect(smtpEndpoint()).toEqual({ host: "postfix", port: 587, implicitTls: false, allowSelfSigned: false, tlsServername: undefined });
    expect(redisUrl()).toBe("redis://redis:6379");
  });

  it("sets the Secure flag on the session cookie unless told otherwise", () => {
    clear();
    expect(cookieSecure()).toBe(true);
    process.env.WEBMAIL_COOKIE_SECURE = "false";
    expect(cookieSecure()).toBe(false);
  });
});

describe("certificate checking", () => {
  it("verifies certificates by default, including for the internal container hosts", () => {
    clear();
    expect(imapEndpoint().allowSelfSigned).toBe(false);
    expect(smtpEndpoint().allowSelfSigned).toBe(false);
    process.env.IMAP_HOST = "mail.example.org";
    process.env.SMTP_HOST = "mail.example.org";
    expect(imapEndpoint().allowSelfSigned).toBe(false);
    expect(smtpEndpoint().allowSelfSigned).toBe(false);
  });

  it("checks the certificate against the server's public name, not the container name", () => {
    clear();
    process.env.REXO_HOSTNAME = "mail.example.org";
    expect(imapEndpoint()).toMatchObject({ host: "dovecot", tlsServername: "mail.example.org" });
    expect(smtpEndpoint()).toMatchObject({ host: "postfix", tlsServername: "mail.example.org" });
    process.env.IMAP_TLS_SERVERNAME = "imap.example.org";
    expect(imapEndpoint().tlsServername).toBe("imap.example.org");
  });

  it("can be switched either way explicitly", () => {
    clear();
    process.env.IMAP_TLS_ALLOW_SELF_SIGNED = "false";
    expect(imapEndpoint().allowSelfSigned).toBe(false);
    process.env.SMTP_HOST = "127.0.0.1";
    process.env.SMTP_TLS_ALLOW_SELF_SIGNED = "true";
    expect(smtpEndpoint().allowSelfSigned).toBe(true);
  });
});

describe("validation", () => {
  it("refuses a missing or malformed secret", () => {
    clear();
    expect(() => secretKeyHex()).toThrow();
    process.env.REXO_SECRET_KEY = "z".repeat(64);
    expect(() => secretKeyHex()).toThrow();
    process.env.REXO_SECRET_KEY = "a".repeat(63);
    expect(() => secretKeyHex()).toThrow();
    process.env.REXO_SECRET_KEY = "A1".repeat(32);
    expect(secretKeyHex()).toBe("A1".repeat(32));
  });

  it("refuses nonsense numbers instead of guessing", () => {
    clear();
    process.env.IMAP_PORT = "imap";
    expect(() => imapEndpoint()).toThrow(/IMAP_PORT/);
    process.env.WEBMAIL_MAX_ATTACHMENT_MB = "0";
    expect(() => maxAttachmentBytes()).toThrow(/WEBMAIL_MAX_ATTACHMENT_MB/);
    process.env.WEBMAIL_MAX_ATTACHMENT_MB = "25";
    expect(maxAttachmentBytes()).toBe(25 * 1024 * 1024);
  });
});
