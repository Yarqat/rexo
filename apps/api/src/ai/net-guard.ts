import { lookup as dnsLookup, type LookupAddress, type LookupOptions } from 'node:dns';
import { BlockList, isIP } from 'node:net';
import { Agent, fetch as undiciFetch } from 'undici';

/**
 * Keeps organisation-owned providers away from the server's own network.
 *
 * An organisation administrator may give the address of an OpenAI-compatible
 * server or an Azure resource. Without a check, that address could point at
 * services on the Docker network (the database, the mail queue agent) or the
 * host. The server owner may use private addresses (a self-hosted model on
 * the same network is the point); organisation administrators may not.
 *
 * The check runs on the address each connection actually uses (inside DNS
 * lookup for the connection), so a name that resolves to a public address
 * when saved and a private one later is still refused.
 */

const blocked = new BlockList();
// IPv4: "this network", private, carrier-grade NAT, loopback, link-local,
// IETF protocol assignments, documentation, benchmarking, multicast, reserved.
for (const [net, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
] as const) {
  blocked.addSubnet(net, prefix, 'ipv4');
}
// IPv6: unspecified, loopback, unique local, link-local, multicast, documentation,
// and the IPv4-translation prefix (checked again as IPv4 below).
for (const [net, prefix] of [
  ['::', 128],
  ['::1', 128],
  ['fc00::', 7],
  ['fe80::', 10],
  ['ff00::', 8],
  ['2001:db8::', 32],
] as const) {
  blocked.addSubnet(net, prefix, 'ipv6');
}

/** True for an address on the public internet. */
export function isPublicAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return !blocked.check(address, 'ipv4');
  if (family !== 6) return false;
  const lower = address.toLowerCase();
  // IPv4-mapped (::ffff:a.b.c.d) and NAT64 (64:ff9b::a.b.c.d) addresses reach IPv4 hosts.
  const embedded = /^(?:::ffff:|64:ff9b::)(\d+\.\d+\.\d+\.\d+)$/.exec(lower);
  if (embedded?.[1]) return isPublicAddress(embedded[1]);
  if (lower.startsWith('::ffff:') || lower.startsWith('64:ff9b::')) return false;
  return !blocked.check(address, 'ipv6');
}

/** Thrown (as the cause of a fetch failure) when a connection would reach a private address. */
export class BlockedAddressError extends Error {
  constructor(readonly host: string) {
    super('The address is on a private network.');
    this.name = 'BlockedAddressError';
  }
}

/** Finds a BlockedAddressError anywhere in an error's chain of causes. */
export function isBlockedAddress(err: unknown): boolean {
  let current: unknown = err;
  for (let depth = 0; current && depth < 8; depth += 1) {
    if (current instanceof BlockedAddressError) return true;
    current = (current as { cause?: unknown }).cause;
  }
  return false;
}

type LookupCallback = (err: NodeJS.ErrnoException | null, address: string | LookupAddress[], family?: number) => void;

function filteredLookup(allow: (address: string) => boolean) {
  return (hostname: string, options: LookupOptions, callback: LookupCallback): void => {
    dnsLookup(hostname, { ...options, all: true }, (err, addresses) => {
      if (err) return callback(err, []);
      const allowed = addresses.filter((a) => allow(a.address));
      if (allowed.length === 0) return callback(new BlockedAddressError(hostname), []);
      if (options.all) return callback(null, allowed);
      const [first] = allowed;
      return first ? callback(null, first.address, first.family) : callback(new BlockedAddressError(hostname), []);
    });
  };
}

/**
 * A fetch that only connects to addresses `allow` accepts. An IP address
 * written in the URL is checked here, because no DNS lookup happens for it.
 * Redirects are never followed: a redirect to an IP address would skip the
 * lookup check, so the caller sees the 3xx answer as it is.
 */
export function guardedFetch(allow: (address: string) => boolean): typeof fetch {
  let agent: Agent | null = null;
  return (async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = new URL(typeof input === 'string' || input instanceof URL ? input.toString() : input.url);
    const host = url.hostname.replace(/^\[|\]$/g, '');
    if (isIP(host) && !allow(host)) throw new TypeError('fetch failed', { cause: new BlockedAddressError(host) });
    agent ??= new Agent({ connect: { lookup: filteredLookup(allow) } });
    // undici's fetch and the global one share the WHATWG types; only the dispatcher option is extra.
    return (await undiciFetch(input as Parameters<typeof undiciFetch>[0], {
      ...(init as Parameters<typeof undiciFetch>[1]),
      redirect: 'manual',
      dispatcher: agent,
    })) as unknown as Response;
  }) as typeof fetch;
}

/** A fetch that refuses private addresses, for SDK clients of organisation-owned providers. */
export const publicOnlyFetch = guardedFetch(isPublicAddress);

/**
 * Checks an address an administrator typed: http or https, no user name or
 * password in it, and (when `publicOnly`) a host that resolves only to public
 * addresses. Returns a sentence for the form, or null when it is fine.
 */
export async function checkBaseUrl(raw: string, publicOnly: boolean): Promise<string | null> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return 'Enter a full address starting with https:// or http://.';
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return 'Enter an address starting with https:// or http://.';
  if (url.username || url.password) return 'Leave the user name and password out of the address; put the key in the key field.';
  if (url.search || url.hash) return 'Leave out anything after ? or # in the address.';
  if (!publicOnly) return null;
  if (url.protocol !== 'https:') return 'Use an https:// address. Only the server owner can use plain http, for servers on a private network.';
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (isIP(host)) return isPublicAddress(host) ? null : 'This address is on a private network. Only the server owner can use it.';
  const addresses = await new Promise<LookupAddress[] | null>((resolve) => {
    dnsLookup(host, { all: true }, (err, list) => resolve(err ? null : list));
  });
  if (!addresses || addresses.length === 0) return 'This server name could not be found. Check the address.';
  if (!addresses.some((a) => isPublicAddress(a.address))) {
    return 'This address is on a private network. Only the server owner can use it.';
  }
  return null;
}
