import { Resolver } from 'node:dns/promises';
import { isIP } from 'node:net';
import { Inject, Injectable } from '@nestjs/common';
import { type AppConfig, CONFIG } from '../config/config';

/** The lookup itself failed (timeout, server failure), as opposed to "no such record". */
export class DnsLookupError extends Error {
  constructor(
    public readonly name_: string,
    public readonly reason: string,
  ) {
    super(`DNS lookup for ${name_} failed (${reason}).`);
    this.name = 'DnsLookupError';
  }
}

// Answers that mean "the name or record does not exist". Everything else is a failed lookup.
const EMPTY_CODES = new Set(['ENODATA', 'ENOTFOUND', 'ENONAME', 'NXDOMAIN']);

export interface MxAnswer {
  exchange: string;
  priority: number;
}

/** The in-addr.arpa or ip6.arpa name that holds an address's reverse DNS. */
export function reverseName(ip: string): string {
  if (isIP(ip) === 4) return `${ip.split('.').reverse().join('.')}.in-addr.arpa`;
  // Expand the IPv6 address to 32 nibbles, then reverse them.
  const [head = '', tail = ''] = ip.split('::');
  const headParts = head ? head.split(':') : [];
  const tailParts = tail ? tail.split(':') : [];
  const missing = Math.max(0, 8 - headParts.length - tailParts.length);
  const groups = ip.includes('::')
    ? [...headParts, ...Array<string>(missing).fill('0'), ...tailParts]
    : ip.split(':');
  const nibbles = groups.map((g) => g.padStart(4, '0')).join('');
  return `${nibbles.split('').reverse().join('.')}.ip6.arpa`;
}

/**
 * Thin wrapper over Node's resolver: bounded time, and a clear line between
 * "nothing published" (empty list) and "could not ask" (DnsLookupError).
 * It is a class of its own so tests can replace it without touching DNS.
 */
@Injectable()
export class DnsResolver {
  constructor(@Inject(CONFIG) private readonly config: AppConfig) {}

  private resolver(): Resolver {
    const resolver = new Resolver({ timeout: this.config.dnsTimeoutMs, tries: 2 });
    if (this.config.dnsServers.length > 0) resolver.setServers(this.config.dnsServers);
    return resolver;
  }

  private async ask<T>(name: string, run: (r: Resolver) => Promise<T[]>): Promise<T[]> {
    const resolver = this.resolver();
    // c-ares applies its timeout per try and per server; this is the hard
    // ceiling for the whole question so a request can never hang on DNS.
    const ceiling = this.config.dnsTimeoutMs * 3;
    let timer: NodeJS.Timeout | undefined;
    try {
      return await Promise.race([
        run(resolver),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            resolver.cancel();
            reject(new DnsLookupError(name, 'timeout'));
          }, ceiling);
        }),
      ]);
    } catch (err) {
      if (err instanceof DnsLookupError) throw err;
      const code = (err as NodeJS.ErrnoException)?.code ?? 'UNKNOWN';
      if (EMPTY_CODES.has(code)) return [];
      throw new DnsLookupError(name, code);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  /** TXT records with their 255-byte chunks joined back together. */
  async txt(name: string): Promise<string[]> {
    const rows = await this.ask(name, (r) => r.resolveTxt(name));
    return rows.map((chunks) => chunks.join(''));
  }

  async mx(name: string): Promise<MxAnswer[]> {
    const rows = await this.ask(name, (r) => r.resolveMx(name));
    return rows
      .map((row) => ({ exchange: row.exchange.toLowerCase().replace(/\.$/, ''), priority: row.priority }))
      .sort((a, b) => a.priority - b.priority || a.exchange.localeCompare(b.exchange));
  }

  a(name: string): Promise<string[]> {
    return this.ask(name, (r) => r.resolve4(name));
  }

  aaaa(name: string): Promise<string[]> {
    return this.ask(name, (r) => r.resolve6(name));
  }

  async ptr(ip: string): Promise<string[]> {
    // resolvePtr rather than reverse(): reverse() reports every failure,
    // including a server failure, as "not found", which would show a broken
    // lookup as a missing record.
    const name = reverseName(ip);
    const rows = await this.ask(name, (r) => r.resolvePtr(name));
    return rows.map((host) => host.toLowerCase().replace(/\.$/, ''));
  }
}
