import { BlockList, isIP } from 'node:net';

/**
 * multi-ip: the pure rules behind several addresses on one server. Nothing
 * here touches the database, DNS or files, so all of it is unit tested
 * (test/unit/network.test.ts).
 */

export type IpFamily = 4 | 6;
export type IpPurpose = 'general' | 'campaigns' | 'both';
export const PURPOSES: readonly IpPurpose[] = ['general', 'campaigns', 'both'];
/** Slots 1 to 30 each get a /29 inside REXO_EGRESS_NET on the host; 0 is the primary address. */
export const MAX_SLOT = 30;

/** Canonical text for an address (dotted IPv4, lowercase compressed IPv6), or null when it is not one. */
export function canonicalIp(text: string): { address: string; family: IpFamily } | null {
  const raw = (text ?? '').trim().toLowerCase();
  const family = isIP(raw);
  if (family === 4) {
    const parts = raw.split('.');
    // Leading zeros are refused rather than guessed at (octal in some tools).
    if (parts.some((p) => p.length > 1 && p.startsWith('0'))) return null;
    return { address: parts.map((p) => String(Number(p))).join('.'), family: 4 };
  }
  if (family === 6) {
    if (raw.includes('%')) return null;
    try {
      return { address: new URL(`http://[${raw}]/`).hostname.slice(1, -1), family: 6 };
    } catch {
      return null;
    }
  }
  return null;
}

/**
 * Addresses the internet cannot reach. The same ranges the installer leaves
 * out when it looks for the host's public addresses (is_private_ip in
 * installer/install.sh), so both sides agree on what counts.
 */
const PRIVATE = new BlockList();
for (const [net, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.168.0.0', 16],
  ['224.0.0.0', 3],
] as const) {
  PRIVATE.addSubnet(net, prefix, 'ipv4');
}
for (const [net, prefix] of [
  ['::', 127],
  ['fe80::', 10],
  ['fc00::', 7],
  ['ff00::', 8],
] as const) {
  PRIVATE.addSubnet(net, prefix, 'ipv6');
}

export function isPublicIp(address: string): boolean {
  const ip = canonicalIp(address);
  if (!ip) return false;
  return !PRIVATE.check(ip.address, ip.family === 4 ? 'ipv4' : 'ipv6');
}

const LABEL = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;

/**
 * A HELO/EHLO name: a fully qualified host name (at least two labels, the
 * last one not all digits), lowercase, at most 253 characters. The same
 * rule as the database constraint and the host's check (valid_fqdn in
 * installer/install.sh).
 */
export function validHeloName(name: string): boolean {
  if (typeof name !== 'string' || name.length === 0 || name.length > 253) return false;
  if (name !== name.toLowerCase()) return false;
  const labels = name.split('.');
  if (labels.length < 2) return false;
  if (!labels.every((l) => LABEL.test(l))) return false;
  return !/^[0-9]+$/.test(labels[labels.length - 1] ?? '');
}

// --- precedence ------------------------------------------------------------------

export interface IpChoice {
  id: string;
  address: string;
  enabled: boolean;
  family: number;
  purpose: string;
}

export type SendsFrom = 'pool' | 'domain' | 'organization' | 'default';

function usable(ip: IpChoice | null | undefined, purposes: string[]): ip is IpChoice {
  return Boolean(ip && ip.enabled && ip.family === 4 && purposes.includes(ip.purpose));
}

/**
 * Which address mail leaves from, most specific first: the campaign's pool
 * (for a campaign message), the domain, the organisation, the server
 * default. Mirrors mail_sender_ip() in the migration, which is what Postfix
 * actually asks; this copy is for showing it in the admin panel and for the
 * SPF advice. Outbound relays are not part of it: a relay always wins and is
 * shown separately.
 */
export function resolveSendingIp(input: {
  poolIp?: IpChoice | null;
  domainIp?: IpChoice | null;
  organizationIp?: IpChoice | null;
  defaultIp: IpChoice | null;
}): { ip: IpChoice | null; from: SendsFrom } {
  if (usable(input.poolIp, ['campaigns', 'both'])) return { ip: input.poolIp, from: 'pool' };
  if (usable(input.domainIp, ['general', 'both'])) return { ip: input.domainIp, from: 'domain' };
  if (usable(input.organizationIp, ['general', 'both'])) return { ip: input.organizationIp, from: 'organization' };
  return { ip: input.defaultIp, from: 'default' };
}

/** The address a pool sends the next message from: in turn when it rotates, otherwise the first usable one. */
export function pickFromPool<T extends IpChoice>(members: T[], counter: number, rotate: boolean): T | null {
  const ready = members.filter((m) => usable(m, ['campaigns', 'both']));
  if (ready.length === 0) return null;
  if (!rotate) return ready[0] ?? null;
  const index = ((Math.floor(counter) % ready.length) + ready.length) % ready.length;
  return ready[index] ?? null;
}

// --- SPF -------------------------------------------------------------------------

function ipv4ToInt(ip: string): number {
  return ip.split('.').reduce((acc, p) => (acc << 8) + Number(p), 0) >>> 0;
}

/** True when an SPF term names this address: ip4:a.b.c.d, ip4:a.b.c.d/nn, or the same for ip6. */
function termCovers(term: string, ip: { address: string; family: IpFamily }): boolean {
  const mech = ip.family === 4 ? 'ip4:' : 'ip6:';
  if (!term.startsWith(mech)) return false;
  const [net = '', prefixText] = term.slice(mech.length).split('/');
  const base = canonicalIp(net);
  if (!base || base.family !== ip.family) return false;
  if (prefixText === undefined) return base.address === ip.address;
  const prefix = Number(prefixText);
  if (ip.family === 4) {
    if (!Number.isInteger(prefix) || prefix < 0 || prefix > 32) return false;
    if (prefix === 0) return true;
    const mask = (0xffffffff << (32 - prefix)) >>> 0;
    return (ipv4ToInt(base.address) & mask) === (ipv4ToInt(ip.address) & mask);
  }
  if (!Number.isInteger(prefix) || prefix < 0 || prefix > 128) return false;
  const list = new BlockList();
  list.addSubnet(base.address, prefix, 'ipv6');
  return list.check(ip.address, 'ipv6');
}

/**
 * True when an SPF record names this address explicitly (ip4: or ip6:,
 * with or without a prefix). `mx` and `a` are accepted only when the caller
 * says they point here (`viaMx`): the primary address is what the server's
 * host name, and so the MX, resolves to.
 */
export function spfCovers(record: string, address: string, viaMx = false): boolean {
  const ip = canonicalIp(address);
  if (!ip) return false;
  const terms = record.toLowerCase().trim().split(/\s+/).slice(1);
  for (const raw of terms) {
    const term = raw.replace(/^\+/, '');
    if (/^[-~?]/.test(term)) continue;
    if (viaMx && (term === 'mx' || term.startsWith('mx/') || term === 'a' || term.startsWith('a/'))) return true;
    if (termCovers(term, ip)) return true;
  }
  return false;
}

/**
 * The SPF record to publish so these addresses may send: the current record
 * with ip4:/ip6: terms added before its "all", or a new one. Terms already
 * there are kept as they are.
 */
export function spfWithAddresses(current: string | null, addresses: string[]): string {
  const wanted = addresses
    .map((a) => canonicalIp(a))
    .filter((ip): ip is { address: string; family: IpFamily } => ip !== null)
    .filter((ip, i, all) => all.findIndex((o) => o.address === ip.address) === i);
  const base = current && /^v=spf1(\s|$)/i.test(current.trim()) ? current.trim().split(/\s+/) : ['v=spf1', 'mx', '~all'];
  const missing = wanted.filter((ip) => !spfCovers(base.join(' '), ip.address)).map((ip) => `${ip.family === 4 ? 'ip4' : 'ip6'}:${ip.address}`);
  if (missing.length === 0) return base.join(' ');
  const allAt = base.findIndex((t, i) => i > 0 && /^[-~?+]?all$/i.test(t));
  const redirectAt = base.findIndex((t, i) => i > 0 && /^redirect=/i.test(t));
  const at = allAt !== -1 ? allAt : redirectAt !== -1 ? redirectAt : base.length;
  return [...base.slice(0, at), ...missing, ...base.slice(at)].join(' ');
}

// --- blocklists ------------------------------------------------------------------

export interface Blocklist {
  id: string;
  name: string;
  zone: string;
  /** Where to look the address up and ask for removal. */
  lookupUrl: string;
}

/**
 * The lists checked, through the server's own resolver (Unbound), the same
 * way Rspamd asks them. All are free for a server's own low-volume use; a
 * few lookups per address an hour is far inside every limit. Spamhaus
 * refuses lookups that come through big public resolvers (Google,
 * Cloudflare, Quad9 and the like) and answers 127.255.255.x instead, which
 * is reported as "could not check", never as "listed". Barracuda is left
 * out on purpose: it answers only resolvers registered with it.
 */
export const BLOCKLISTS: readonly Blocklist[] = [
  { id: 'spamhaus', name: 'Spamhaus ZEN', zone: 'zen.spamhaus.org', lookupUrl: 'https://check.spamhaus.org/' },
  { id: 'spamcop', name: 'SpamCop', zone: 'bl.spamcop.net', lookupUrl: 'https://www.spamcop.net/bl.shtml' },
  { id: 'mailspike', name: 'Mailspike', zone: 'bl.mailspike.net', lookupUrl: 'https://mailspike.org/iplookup.html' },
  { id: 'psbl', name: 'PSBL', zone: 'psbl.surriel.com', lookupUrl: 'https://psbl.org/' },
];

/** The name to look up: the address's octets reversed (IPv4) or nibbles reversed (IPv6), then the list's zone. */
export function dnsblQuery(address: string, zone: string): string | null {
  const ip = canonicalIp(address);
  if (!ip) return null;
  if (ip.family === 4) return `${ip.address.split('.').reverse().join('.')}.${zone}`;
  const [head = '', tail = ''] = ip.address.split('::');
  const h = head ? head.split(':') : [];
  const t = tail ? tail.split(':') : [];
  const groups = ip.address.includes('::') ? [...h, ...Array<string>(8 - h.length - t.length).fill('0'), ...t] : ip.address.split(':');
  return `${groups.map((g) => g.padStart(4, '0')).join('').split('').reverse().join('.')}.${zone}`;
}

export type DnsblVerdict = 'clean' | 'listed' | 'unknown';

/** What a list's answer means. 127.255.255.x is a refusal (public resolver, too many queries), never a listing. */
export function classifyDnsbl(answers: string[]): { verdict: DnsblVerdict; codes: string[] } {
  if (answers.length === 0) return { verdict: 'clean', codes: [] };
  if (answers.some((a) => a.startsWith('127.255.255.'))) return { verdict: 'unknown', codes: answers };
  const codes = answers.filter((a) => /^127\.\d+\.\d+\.\d+$/.test(a));
  return codes.length > 0 ? { verdict: 'listed', codes } : { verdict: 'unknown', codes: answers };
}

/** Spamhaus ZEN return codes in words. */
export function spamhausMeaning(code: string): string {
  switch (code) {
    case '127.0.0.2':
    case '127.0.0.9':
      return 'SBL (known spam source)';
    case '127.0.0.3':
      return 'CSS (recent spam from this address)';
    case '127.0.0.4':
    case '127.0.0.5':
    case '127.0.0.6':
    case '127.0.0.7':
      return 'XBL (infected or hijacked machine)';
    case '127.0.0.10':
    case '127.0.0.11':
      return 'PBL (a range not meant to send mail directly)';
    default:
      return code;
  }
}

// --- host files ------------------------------------------------------------------

export interface DetectedIp {
  address: string;
  family: IpFamily;
  interface: string;
  /** The address the host uses by default for outgoing connections. */
  primary: boolean;
}

export interface HostIpsFile {
  detectedAt: string | null;
  primary: string | null;
  addresses: DetectedIp[];
}

function str(value: unknown): string | null {
  return typeof value === 'string' && value.length <= 400 ? value : null;
}

/** run/ips.json, written by the installer (write_host_ips). Anything malformed is left out. */
export function parseIpsFile(text: string): HostIpsFile | null {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return null;
  }
  if (!data || typeof data !== 'object') return null;
  const obj = data as Record<string, unknown>;
  const addresses: DetectedIp[] = [];
  for (const raw of Array.isArray(obj.addresses) ? obj.addresses.slice(0, 64) : []) {
    if (!raw || typeof raw !== 'object') continue;
    const entry = raw as Record<string, unknown>;
    const ip = canonicalIp(str(entry.address) ?? '');
    if (!ip || addresses.some((a) => a.address === ip.address)) continue;
    const iface = str(entry.interface) ?? '';
    addresses.push({ address: ip.address, family: ip.family, interface: /^[A-Za-z0-9_.:@-]{0,32}$/.test(iface) ? iface : '', primary: entry.primary === true });
  }
  const primary = canonicalIp(str(obj.primary) ?? '')?.address ?? addresses.find((a) => a.primary)?.address ?? null;
  return { detectedAt: str(obj.detectedAt), primary, addresses: addresses.map((a) => ({ ...a, primary: a.address === primary })) };
}

export type ApplyState = 'running' | 'succeeded' | 'failed';

export interface HostNetworkStatus {
  state: ApplyState;
  kind: 'apply' | 'detect';
  startedAt: string | null;
  finishedAt: string | null;
  message: string | null;
  /** The host_network_config lines in force after the last successful apply. */
  applied: string[];
  /** Per address: whether Postfix could send from it. */
  transports: { slot: number; address: string; ok: boolean; message: string }[];
}

/** run/network-status.json, written by the host (write_network_status). Null when it is not one. */
export function parseNetworkStatus(text: string): HostNetworkStatus | null {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return null;
  }
  if (!data || typeof data !== 'object') return null;
  const obj = data as Record<string, unknown>;
  const state = obj.state;
  if (state !== 'running' && state !== 'succeeded' && state !== 'failed') return null;
  const applied = (Array.isArray(obj.applied) ? obj.applied : []).filter((l): l is string => typeof l === 'string' && /^ip\|[0-9a-z.:|-]{0,320}$/.test(l)).slice(0, 64);
  const transports: HostNetworkStatus['transports'] = [];
  for (const raw of Array.isArray(obj.transports) ? obj.transports.slice(0, 64) : []) {
    if (!raw || typeof raw !== 'object') continue;
    const t = raw as Record<string, unknown>;
    const slot = typeof t.slot === 'number' && Number.isInteger(t.slot) ? t.slot : -1;
    if (slot < 0 || slot > MAX_SLOT) continue;
    transports.push({ slot, address: canonicalIp(str(t.address) ?? '')?.address ?? '', ok: t.ok === true, message: str(t.message) ?? '' });
  }
  return {
    state,
    kind: obj.kind === 'detect' ? 'detect' : 'apply',
    startedAt: str(obj.startedAt),
    finishedAt: str(obj.finishedAt),
    message: str(obj.message),
    applied,
    transports,
  };
}

/** True when the settings in the database differ from what the host last applied. Order does not matter. */
export function changesWaiting(desired: string[], applied: string[]): boolean {
  const a = [...desired].sort();
  const b = [...applied].sort();
  return a.length !== b.length || a.some((line, i) => line !== b[i]);
}

/** True when nothing needs the host at all: only the primary address, sending and receiving, as the default. */
export function isSingleAddress(desired: string[]): boolean {
  return desired.length === 0 || (desired.length === 1 && /^ip\|0\|[^|]+\|\|1\|1\|1$/.test(desired[0] ?? ''));
}
