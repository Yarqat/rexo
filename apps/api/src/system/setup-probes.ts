import { connect as netConnect, type Socket } from 'node:net';
import { checkServerIdentity, connect as tlsConnect, type PeerCertificate, type TLSSocket } from 'node:tls';
import { Injectable } from '@nestjs/common';

/**
 * The two network checks behind the setup checklist, each bounded in time
 * and done with nothing but a plain socket. They are a class of their own
 * so tests can point them at local stand-ins (or replace them).
 */

export type ProbeFailure = 'timeout' | 'refused' | 'unreachable' | 'not_found' | 'protocol' | 'handshake';

export type SmtpProbe =
  | { ok: true; greeting: string }
  | { ok: false; reason: ProbeFailure; message: string };

export interface CertificateFacts {
  /** Trusted by the system's certificate authorities, with a valid chain. */
  trusted: boolean;
  /** Why it is not trusted, in OpenSSL's words (e.g. DEPTH_ZERO_SELF_SIGNED_CERT), or null. */
  trustError: string | null;
  /** The certificate names the host name. */
  matchesHost: boolean;
  validFrom: string | null;
  validTo: string | null;
  issuer: string | null;
  names: string[];
}

export type TlsProbe = { ok: true; certificate: CertificateFacts } | { ok: false; reason: ProbeFailure; message: string };

function failure(err: unknown): { reason: ProbeFailure; message: string } {
  const code = (err as NodeJS.ErrnoException)?.code ?? '';
  if (code === 'ECONNREFUSED') return { reason: 'refused', message: 'The connection was refused.' };
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') return { reason: 'not_found', message: 'The name could not be looked up.' };
  if (code === 'ETIMEDOUT') return { reason: 'timeout', message: 'There was no answer in time.' };
  if (code === 'EHOSTUNREACH' || code === 'ENETUNREACH' || code === 'ECONNRESET' || code === 'EPIPE') {
    return { reason: 'unreachable', message: 'The connection could not be made or was cut off.' };
  }
  if (code.startsWith('ERR_SSL') || code.startsWith('ERR_TLS') || /alert|handshake|ssl/i.test(String((err as Error)?.message))) {
    return { reason: 'handshake', message: 'The secure connection could not be set up. There is probably no certificate for this name yet.' };
  }
  return { reason: 'unreachable', message: 'The connection failed.' };
}

/** Printable ASCII only, at most `max` characters: a remote greeting is display text, nothing more. */
function printable(text: string, max: number): string {
  return text.replace(/[^\x20-\x7e]/g, '').trim().slice(0, max);
}

/** "host:port", with [brackets] around an IPv6 address. */
export function splitHostPort(addr: string): { host: string; port: number } {
  const index = addr.lastIndexOf(':');
  return { host: addr.slice(0, index).replace(/^\[|\]$/g, ''), port: Number(addr.slice(index + 1)) };
}

function nameOf(entry: unknown): string | null {
  if (typeof entry === 'string') return entry;
  if (Array.isArray(entry) && typeof entry[0] === 'string') return entry[0];
  return null;
}

export function certificateFacts(cert: PeerCertificate, host: string, socket: Pick<TLSSocket, 'authorized' | 'authorizationError'>): CertificateFacts {
  const names = (cert.subjectaltname ?? '')
    .split(',')
    .map((part) => part.trim())
    .filter((part) => part.startsWith('DNS:'))
    .map((part) => part.slice(4).toLowerCase())
    .slice(0, 20);
  const validFrom = cert.valid_from ? new Date(cert.valid_from) : null;
  const validTo = cert.valid_to ? new Date(cert.valid_to) : null;
  const issuer = nameOf(cert.issuer?.O) ?? nameOf(cert.issuer?.CN);
  const authorizationError: unknown = socket.authorizationError;
  const trustError =
    typeof authorizationError === 'string'
      ? authorizationError
      : authorizationError instanceof Error
        ? ((authorizationError as NodeJS.ErrnoException).code ?? authorizationError.message)
        : 'not trusted';
  return {
    trusted: socket.authorized,
    trustError: socket.authorized ? null : printable(trustError, 100),
    matchesHost: checkServerIdentity(host, cert) === undefined,
    validFrom: validFrom && !Number.isNaN(validFrom.getTime()) ? validFrom.toISOString() : null,
    validTo: validTo && !Number.isNaN(validTo.getTime()) ? validTo.toISOString() : null,
    issuer: issuer ? printable(issuer, 120) : null,
    names,
  };
}

@Injectable()
export class SetupProbes {
  /**
   * Connects to a mail server's port 25, reads its greeting and says QUIT.
   * Nothing is sent; only whether the greeting arrives matters (many
   * providers block outgoing port 25, and then it never does).
   */
  smtpGreeting(addr: string, timeoutMs: number): Promise<SmtpProbe> {
    const { host, port } = splitHostPort(addr);
    return new Promise((resolve) => {
      let buffer = '';
      let settled = false;
      const socket: Socket = netConnect({ host, port });
      const done = (result: SmtpProbe) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (result.ok && socket.writable) {
          socket.end('QUIT\r\n');
          // Do not wait for the goodbye; let it go quietly.
          setTimeout(() => socket.destroy(), 500).unref();
        } else {
          socket.destroy();
        }
        resolve(result);
      };
      const timer = setTimeout(() => done({ ok: false, reason: 'timeout', message: `There was no answer within ${Math.round(timeoutMs / 1000)} seconds.` }), timeoutMs);
      socket.setEncoding('latin1');
      socket.on('data', (chunk: string) => {
        buffer += chunk;
        if (buffer.length > 4096) return done({ ok: false, reason: 'protocol', message: 'The server sent an unexpected answer.' });
        // A greeting may run over several lines ("220-..."); the last one has a space after the code.
        const lines = buffer.split('\r\n');
        for (const line of lines.slice(0, -1)) {
          if (/^220 /.test(line)) return done({ ok: true, greeting: printable(line, 200) });
          if (/^220-/.test(line)) continue;
          return done({ ok: false, reason: 'protocol', message: `The server answered "${printable(line, 120)}" instead of a greeting.` });
        }
      });
      socket.on('error', (err) => done({ ok: false, ...failure(err) }));
      socket.on('close', () => done({ ok: false, reason: 'unreachable', message: 'The connection was closed before the server said hello.' }));
    });
  }

  /** Asks `addr` for the certificate it serves for `host` (SNI), without trusting or sending anything. */
  certificate(addr: string, host: string, timeoutMs: number): Promise<TlsProbe> {
    const { host: connectHost, port } = splitHostPort(addr);
    return new Promise((resolve) => {
      let settled = false;
      const socket = tlsConnect({ host: connectHost, port, servername: host, rejectUnauthorized: false });
      const done = (result: TlsProbe) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        socket.destroy();
        resolve(result);
      };
      const timer = setTimeout(() => done({ ok: false, reason: 'timeout', message: `There was no answer within ${Math.round(timeoutMs / 1000)} seconds.` }), timeoutMs);
      socket.once('secureConnect', () => {
        const cert = socket.getPeerCertificate();
        if (!cert || Object.keys(cert).length === 0) return done({ ok: false, reason: 'handshake', message: 'No certificate was offered.' });
        done({ ok: true, certificate: certificateFacts(cert, host, socket) });
      });
      socket.on('error', (err) => done({ ok: false, ...failure(err) }));
      socket.on('close', () => done({ ok: false, reason: 'handshake', message: 'The connection was closed before a certificate was offered.' }));
    });
  }
}
