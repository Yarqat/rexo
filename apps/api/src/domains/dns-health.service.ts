import { isIP } from 'node:net';
import { Inject, Injectable } from '@nestjs/common';
import { type AppConfig, CONFIG } from '../config/config';
import { dkimRecordValue } from './dkim.service';
import { DnsLookupError, DnsResolver } from './dns-resolver';

export type DnsStatus = 'ok' | 'missing' | 'mismatch';

export interface DnsRecordResult {
  /** Which check this is. */
  type: 'MX' | 'SPF' | 'DKIM' | 'DMARC' | 'PTR';
  /** The DNS record type to create at the DNS provider. */
  recordType: 'MX' | 'TXT' | 'PTR';
  name: string;
  expected: string;
  found: string[];
  status: DnsStatus;
  /** One plain-English sentence or two: what this means and what to do. */
  help: string;
  /** True when DNS could not be asked at all, so `missing` is not certain. */
  lookupFailed: boolean;
}

export interface DnsHealthInput {
  domain: string;
  dkimSelector: string | null;
  dkimPublicKey: string | null;
}

const LOOKUP_FAILED_HELP =
  'DNS did not answer in time, so this record could not be checked. Wait a minute and check again.';

/** Splits "v=DKIM1; k=rsa; p=abc" style records into tags. */
export function parseTags(record: string): Map<string, string> {
  const tags = new Map<string, string>();
  for (const part of record.split(';')) {
    const eq = part.indexOf('=');
    if (eq === -1) continue;
    const key = part.slice(0, eq).trim().toLowerCase();
    if (key) tags.set(key, part.slice(eq + 1).trim());
  }
  return tags;
}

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

/** True when an SPF record authorises this server by MX, hostname or address. */
export function spfAuthorises(record: string, hostname: string, ips: string[]): boolean {
  const terms = record.toLowerCase().split(/\s+/).slice(1);
  for (const raw of terms) {
    const term = raw.replace(/^[+]/, '');
    if (/^[-~?]/.test(term)) continue;
    if (term === 'mx' || term.startsWith('mx/')) return true;
    if (term === `a:${hostname}` || term.startsWith(`a:${hostname}/`)) return true;
    for (const ip of ips) {
      const mech = isIP(ip) === 6 ? 'ip6' : 'ip4';
      if (term === `${mech}:${ip.toLowerCase()}`) return true;
    }
  }
  return false;
}

@Injectable()
export class DnsHealthService {
  constructor(
    private readonly dns: DnsResolver,
    @Inject(CONFIG) private readonly config: AppConfig,
  ) {}

  /** Looks up the TXT challenge. Returns the values found, or a lookup failure. */
  async verificationRecords(domain: string): Promise<{ found: string[]; lookupFailed: boolean }> {
    try {
      return { found: await this.dns.txt(`_rexo-verify.${domain}`), lookupFailed: false };
    } catch (err) {
      if (err instanceof DnsLookupError) return { found: [], lookupFailed: true };
      throw err;
    }
  }

  async check(input: DnsHealthInput): Promise<DnsRecordResult[]> {
    const serverIps = await this.serverIps();
    return Promise.all([
      this.guard(this.mx(input.domain), { type: 'MX', recordType: 'MX', name: input.domain, expected: `10 ${this.config.hostname}` }),
      this.guard(this.spf(input.domain, serverIps.ips), { type: 'SPF', recordType: 'TXT', name: input.domain, expected: 'v=spf1 mx ~all' }),
      this.guard(this.dkim(input), {
        type: 'DKIM',
        recordType: 'TXT',
        name: `${input.dkimSelector ?? 'rexo'}._domainkey.${input.domain}`,
        expected: input.dkimPublicKey ? dkimRecordValue(input.dkimPublicKey) : '',
      }),
      this.guard(this.dmarc(input.domain), { type: 'DMARC', recordType: 'TXT', name: `_dmarc.${input.domain}`, expected: 'v=DMARC1; p=none' }),
      this.guard(this.ptr(serverIps), { type: 'PTR', recordType: 'PTR', name: this.config.hostname, expected: this.config.hostname }),
    ]);
  }

  /** A failed lookup for one record must not hide the other four. */
  private async guard(
    work: Promise<DnsRecordResult>,
    fallback: Pick<DnsRecordResult, 'type' | 'recordType' | 'name' | 'expected'>,
  ): Promise<DnsRecordResult> {
    try {
      return await work;
    } catch (err) {
      if (!(err instanceof DnsLookupError)) throw err;
      return { ...fallback, found: [], status: 'missing', help: LOOKUP_FAILED_HELP, lookupFailed: true };
    }
  }

  private async serverIps(): Promise<{ ips: string[]; lookupFailed: boolean }> {
    if (this.config.publicIp) return { ips: [this.config.publicIp], lookupFailed: false };
    try {
      const [v4, v6] = await Promise.all([this.dns.a(this.config.hostname), this.dns.aaaa(this.config.hostname)]);
      return { ips: [...v4, ...v6], lookupFailed: false };
    } catch (err) {
      if (err instanceof DnsLookupError) return { ips: [], lookupFailed: true };
      throw err;
    }
  }

  private async mx(domain: string): Promise<DnsRecordResult> {
    const host = this.config.hostname;
    const answers = await this.dns.mx(domain);
    const found = answers.map((a) => `${a.priority} ${a.exchange}`);
    const base = { type: 'MX', recordType: 'MX', name: domain, expected: `10 ${host}`, found, lookupFailed: false } as const;
    if (answers.length === 0) {
      return {
        ...base,
        status: 'missing',
        help: `Add an MX record for ${domain} that points to ${host} with priority 10. Until then, other mail servers do not know where to deliver mail for this domain.`,
      };
    }
    if (!answers.some((a) => a.exchange === host)) {
      return {
        ...base,
        status: 'mismatch',
        help: `The MX record for ${domain} points to another server, so mail for this domain is not delivered here. Change it to ${host}.`,
      };
    }
    const others = answers.filter((a) => a.exchange !== host);
    return {
      ...base,
      status: 'ok',
      help: others.length
        ? `Mail for ${domain} is delivered to this server, but other servers are listed too (${others.map((o) => o.exchange).join(', ')}). Remove them unless they are meant to receive mail for this domain.`
        : `Mail for ${domain} is delivered to this server.`,
    };
  }

  private async spf(domain: string, serverIps: string[]): Promise<DnsRecordResult> {
    const host = this.config.hostname;
    const records = (await this.dns.txt(domain)).filter((t) => /^v=spf1(\s|$)/i.test(t.trim()));
    const base = { type: 'SPF', recordType: 'TXT', name: domain, expected: 'v=spf1 mx ~all', found: records, lookupFailed: false } as const;
    if (records.length === 0) {
      return {
        ...base,
        status: 'missing',
        help: `Add a TXT record for ${domain} with the value shown. It tells other mail servers that this server may send mail for the domain; without it, your mail is more likely to be marked as spam.`,
      };
    }
    if (records.length > 1) {
      return {
        ...base,
        status: 'mismatch',
        help: `${domain} has more than one SPF record, which makes other servers ignore all of them. Combine them into a single TXT record that includes "mx".`,
      };
    }
    if (!spfAuthorises(records[0] ?? '', host, serverIps)) {
      return {
        ...base,
        status: 'mismatch',
        help: `The SPF record for ${domain} does not list this server. Add "mx" to it (before the "all" part) and keep the entries for any other services that send mail for you.`,
      };
    }
    return { ...base, status: 'ok', help: `Other mail servers can see that this server may send mail for ${domain}.` };
  }

  private async dkim(input: DnsHealthInput): Promise<DnsRecordResult> {
    const name = `${input.dkimSelector ?? 'rexo'}._domainkey.${input.domain}`;
    const expected = input.dkimPublicKey ? dkimRecordValue(input.dkimPublicKey) : '';
    if (!input.dkimSelector || !input.dkimPublicKey) {
      return {
        type: 'DKIM',
        recordType: 'TXT',
        name,
        expected,
        found: [],
        status: 'missing',
        lookupFailed: false,
        help: 'This domain has no signing key yet. Rotate the DKIM key to create one, then publish the record shown here.',
      };
    }
    const records = await this.dns.txt(name);
    const base = { type: 'DKIM', recordType: 'TXT', name, expected, found: records, lookupFailed: false } as const;
    if (records.length === 0) {
      return {
        ...base,
        status: 'missing',
        help: `Add a TXT record named ${name} with the value shown. It lets other mail servers check that messages from ${input.domain} really came from this server and were not changed on the way.`,
      };
    }
    const wanted = input.dkimPublicKey.replace(/\s+/g, '');
    const matches = records.some((r) => (parseTags(r).get('p') ?? '').replace(/\s+/g, '') === wanted);
    if (!matches) {
      return {
        ...base,
        status: 'mismatch',
        help: `The record at ${name} holds a different key from the one this server signs with, so signatures will fail. Replace its value with the one shown. Copy it in full: it is long and easy to cut short.`,
      };
    }
    return { ...base, status: 'ok', help: `Messages from ${input.domain} are signed, and other servers can check the signature.` };
  }

  private async dmarc(domain: string): Promise<DnsRecordResult> {
    const name = `_dmarc.${domain}`;
    const records = (await this.dns.txt(name)).filter((t) => /^v=dmarc1\s*(;|$)/i.test(t.trim()));
    const base = { type: 'DMARC', recordType: 'TXT', name, expected: 'v=DMARC1; p=none', found: records, lookupFailed: false } as const;
    if (records.length === 0) {
      return {
        ...base,
        status: 'missing',
        help: `Add a TXT record named ${name} with the value shown. It tells other mail servers what to do with mail that claims to be from ${domain} but fails the checks. "p=none" only watches; tighten it to "quarantine" once SPF and DKIM are both passing.`,
      };
    }
    if (records.length > 1) {
      return {
        ...base,
        status: 'mismatch',
        help: `${name} has more than one DMARC record, which makes other servers ignore them. Keep exactly one.`,
      };
    }
    const policy = (parseTags(records[0] ?? '').get('p') ?? '').toLowerCase();
    if (!['none', 'quarantine', 'reject'].includes(policy)) {
      return {
        ...base,
        status: 'mismatch',
        help: `The DMARC record at ${name} has no valid policy. It must contain "p=none", "p=quarantine" or "p=reject".`,
      };
    }
    return {
      ...base,
      status: 'ok',
      help:
        policy === 'none'
          ? `DMARC is watching mail from ${domain} without blocking anything. When SPF and DKIM are both passing, change "p=none" to "p=quarantine" for real protection.`
          : `Other mail servers are told to ${policy} mail that pretends to be from ${domain}.`,
    };
  }

  private async ptr(server: { ips: string[]; lookupFailed: boolean }): Promise<DnsRecordResult> {
    const host = this.config.hostname;
    if (server.lookupFailed) throw new DnsLookupError(host, 'timeout');
    const ip = server.ips[0];
    if (!ip) {
      return {
        type: 'PTR',
        recordType: 'PTR',
        name: host,
        expected: host,
        found: [],
        status: 'missing',
        lookupFailed: false,
        help: `${host} has no address record yet, so its reverse DNS could not be checked. Add an A record for ${host} that points to this server's public IP address.`,
      };
    }
    const found = await this.dns.ptr(ip);
    const base = { type: 'PTR', recordType: 'PTR', name: reverseName(ip), expected: host, found, lookupFailed: false } as const;
    if (found.length === 0) {
      return {
        ...base,
        status: 'missing',
        help: `The address ${ip} has no reverse DNS. Ask your server provider to set the reverse DNS (PTR) of ${ip} to ${host}; this is done in the provider's control panel, not in your domain's DNS. Many mail providers refuse mail from servers without it.`,
      };
    }
    if (!found.includes(host)) {
      return {
        ...base,
        status: 'mismatch',
        help: `The reverse DNS of ${ip} is ${found.join(', ')}, not ${host}. Ask your server provider to change the reverse DNS (PTR) of ${ip} to ${host}.`,
      };
    }
    return { ...base, status: 'ok', help: `The address ${ip} points back to ${host}, as other mail servers expect.` };
  }
}
