import { BlockList, isIPv4, isIPv6 } from 'node:net';
import { expandIPv6 } from '../common/ip';

/**
 * What little is worked out about whoever fetched a tracking address. The
 * address and user agent are read here and then dropped: only the network
 * prefix (hashed by the caller) and a coarse class are kept.
 */

export type ClientClass = 'desktop' | 'mobile' | 'webmail' | 'proxy' | 'unknown';
export const CLIENT_CLASSES: readonly ClientClass[] = ['desktop', 'mobile', 'webmail', 'proxy', 'unknown'];

/**
 * Services that fetch every image of a message on delivery, before (or
 * without) anyone opening it. Recognised by words in their user agent and
 * by published address ranges. Kept short on purpose: anything missed only
 * means an open is not flagged as possibly automatic.
 */
const PROXY_USER_AGENTS = [/imageproxy/i, /mailproxy/i, /image[-_ ]?fetcher/i, /\bprefetch/i, /\bproxy\b/i];
const PROXY_RANGES: ReadonlyArray<[string, number, 'ipv4' | 'ipv6']> = [
  // Privacy-protection image fetching from one large mail app vendor's own network.
  ['17.0.0.0', 8, 'ipv4'],
  // Image proxies of a large web mail service.
  ['66.102.0.0', 20, 'ipv4'],
  ['66.249.80.0', 20, 'ipv4'],
];

const proxyRanges = (() => {
  const list = new BlockList();
  for (const [net, prefix, family] of PROXY_RANGES) list.addSubnet(net, prefix, family);
  return list;
})();

/** `::ffff:192.0.2.1` is the IPv4 address. */
function plainIp(ip: string): string {
  const value = ip.trim().toLowerCase();
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/.exec(value);
  if (mapped?.[1] && isIPv4(mapped[1])) return mapped[1];
  return value.split('%')[0] ?? value;
}

/** The /24 (IPv4) or /48 (IPv6) the address belongs to; "unknown" for anything else. */
export function networkPrefix(ip: string): string {
  const value = plainIp(ip);
  if (isIPv4(value)) return `${value.split('.').slice(0, 3).join('.')}.0/24`;
  if (isIPv6(value)) {
    const groups = expandIPv6(value);
    if (groups) return `${groups.slice(0, 3).join(':')}::/48`;
  }
  return 'unknown';
}

export function isProxy(userAgent: string, ip: string): boolean {
  if (PROXY_USER_AGENTS.some((re) => re.test(userAgent))) return true;
  const value = plainIp(ip);
  if (isIPv4(value)) return proxyRanges.check(value, 'ipv4');
  if (isIPv6(value)) return proxyRanges.check(value, 'ipv6');
  return false;
}

/**
 * A rough class from the user agent. A full browser on a computer is most
 * likely someone reading in web mail; a computer without a browser name is
 * a mail app; phones and tablets say so.
 */
export function clientClass(userAgent: string, ip: string): ClientClass {
  const ua = userAgent.slice(0, 512);
  if (isProxy(ua, ip)) return 'proxy';
  if (!ua.trim()) return 'unknown';
  if (/\b(Mobile|Android|iPhone|iPad|iPod)\b/i.test(ua)) return 'mobile';
  const desktopOs = /\b(Windows|Macintosh|Mac OS X|X11|Linux|CrOS)\b/i.test(ua);
  const browser = /\b(Chrome|Chromium|Firefox|Safari|Edg|OPR)\//.test(ua);
  if (desktopOs && browser) return 'webmail';
  if (desktopOs) return 'desktop';
  return 'unknown';
}
