import { lookup } from 'node:dns/promises';
import { BlockList, isIP } from 'node:net';

/**
 * Where webhooks may be sent. Production uses the strict default; tests
 * replace it (through the WEBHOOK_NETWORK provider) to reach a local receiver.
 */
export interface WebhookNetworkPolicy {
  /** Allow private, loopback and link-local addresses. Never true in production. */
  allowPrivateAddresses: boolean;
  /** Extra certificate authorities to trust (tests only). */
  ca?: string;
  /** Name resolution; returns every address of a name. */
  resolve(hostname: string): Promise<string[]>;
}

export const WEBHOOK_NETWORK = Symbol('REXO_WEBHOOK_NETWORK');

export const defaultWebhookNetwork: WebhookNetworkPolicy = {
  allowPrivateAddresses: false,
  resolve: async (hostname) => (await lookup(hostname, { all: true, verbatim: true })).map((a) => a.address),
};

// Everything that is not an ordinary public unicast address: private,
// shared (CGNAT, which also holds some clouds' metadata service),
// loopback, link-local (169.254.169.254 metadata), documentation,
// benchmarking, multicast and reserved ranges, and the IPv6 forms of the
// same (unique local fc00::/7 also holds fd00:ec2::254), plus the IPv6
// ranges that embed an IPv4 address and so could smuggle one past the check.
const BLOCKED = new BlockList();
for (const [net, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
] as const) {
  BLOCKED.addSubnet(net, prefix, 'ipv4');
}
for (const [net, prefix] of [
  ['::', 128],
  ['::1', 128],
  ['::', 96], // IPv4-compatible (deprecated)
  ['64:ff9b::', 96], // NAT64
  ['64:ff9b:1::', 48],
  ['100::', 64], // discard
  ['2001::', 32], // Teredo
  ['2001:2::', 48],
  ['2001:db8::', 32], // documentation
  ['2001:10::', 28], // ORCHID
  ['2002::', 16], // 6to4
  ['fc00::', 7],
  ['fe80::', 10],
  ['fec0::', 10],
  ['ff00::', 8],
] as const) {
  BLOCKED.addSubnet(net, prefix, 'ipv6');
}

/** `::ffff:a.b.c.d` and `::ffff:XXXX:XXXX` written forms of an IPv4 address, or null. */
export function mappedIpv4(address: string): string | null {
  const lower = address.toLowerCase();
  const dotted = /^(?:0{0,4}:){0,5}:?ffff:(\d{1,3}(?:\.\d{1,3}){3})$/.exec(lower);
  if (dotted?.[1] && isIP(dotted[1]) === 4) return dotted[1];
  const hex = /^(?:0{0,4}:){0,5}:?ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(lower);
  if (hex?.[1] && hex[2]) {
    const hi = parseInt(hex[1], 16);
    const lo = parseInt(hex[2], 16);
    return `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`;
  }
  return null;
}

/** True only for an ordinary public unicast address. Anything unparseable is not public. */
export function isPublicAddress(address: string): boolean {
  const bare = address.replace(/^\[|\]$/g, '').replace(/%.*$/, '');
  const family = isIP(bare);
  if (family === 4) return !BLOCKED.check(bare, 'ipv4');
  if (family === 6) {
    const v4 = mappedIpv4(bare);
    if (v4) return !BLOCKED.check(v4, 'ipv4');
    return !BLOCKED.check(bare, 'ipv6');
  }
  return false;
}

export class BlockedAddressError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BlockedAddressError';
  }
}

export interface CheckedTarget {
  url: URL;
  /** Host name as written in the URL, without brackets. */
  hostname: string;
  /** The address the connection must go to (checked here, pinned there). */
  address: string;
  family: 4 | 6;
}

/** Plain-English problem with a webhook URL, or null when its form is fine. */
export function urlProblem(raw: string): string | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return 'Enter a full web address that starts with https://.';
  }
  if (url.protocol !== 'https:') return 'Webhook addresses must start with https://.';
  if (url.username || url.password) return 'Leave the user name and password out of the address.';
  if (!url.hostname) return 'Enter a full web address that starts with https://.';
  if (raw.length > 2000) return 'This address is too long.';
  return null;
}

/**
 * Resolves the URL's host and refuses it if ANY of its addresses is not
 * public (a name with one public and one private address could otherwise
 * be steered to the private one). Returns the address to connect to.
 */
export async function checkTarget(raw: string, policy: WebhookNetworkPolicy): Promise<CheckedTarget> {
  const problem = urlProblem(raw);
  if (problem) throw new BlockedAddressError(problem);
  const url = new URL(raw);
  const hostname = url.hostname.replace(/^\[|\]$/g, '');
  let addresses: string[];
  if (isIP(hostname)) {
    addresses = [hostname];
  } else {
    try {
      addresses = await policy.resolve(hostname);
    } catch {
      throw new BlockedAddressError(`The name ${hostname} could not be found. Check the address.`);
    }
  }
  if (addresses.length === 0) throw new BlockedAddressError(`The name ${hostname} could not be found. Check the address.`);
  if (!policy.allowPrivateAddresses && addresses.some((a) => !isPublicAddress(a))) {
    throw new BlockedAddressError(
      'This address points to a private or local network. Webhooks can only be sent to public internet addresses.',
    );
  }
  const address = addresses[0] as string;
  const v4 = mappedIpv4(address);
  const pinned = v4 ?? address;
  return { url, hostname, address: pinned, family: isIP(pinned) === 6 ? 6 : 4 };
}
