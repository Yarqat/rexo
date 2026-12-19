import { isIP } from 'node:net';

/**
 * Checks for relay host names. A relay is an outside service, so the name
 * must be a real public host: never a container name, a private address or
 * anything else on this server's own networks, which would let a relay
 * setting reach internal services.
 */

const HOST_RE = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]([a-z0-9-]{0,61}[a-z0-9])?$/;
const RESERVED_SUFFIXES = ['.local', '.localhost', '.internal', '.lan', '.home.arpa', '.test', '.invalid', '.example'];

export function normalizeRelayHost(value: string): string | null {
  const host = value.trim().toLowerCase().replace(/\.$/, '');
  if (isIP(host) === 4) return isPublicIpv4(host) ? host : null;
  if (!HOST_RE.test(host)) return null;
  if (RESERVED_SUFFIXES.some((s) => host.endsWith(s)) || host === 'localhost') return null;
  return host;
}

/**
 * False for addresses on private, shared, loopback, link-local, multicast
 * and reserved ranges. The documentation ranges are allowed: they lead
 * nowhere, so they cannot reach anything internal.
 */
export function isPublicIpv4(ip: string): boolean {
  if (isIP(ip) !== 4) return false;
  const [a = 0, b = 0] = ip.split('.').map(Number);
  if (a === 0 || a === 10 || a === 127 || a >= 224) return false;
  if (a === 100 && b >= 64 && b <= 127) return false;
  if (a === 169 && b === 254) return false;
  if (a === 172 && b >= 16 && b <= 31) return false;
  if (a === 192 && b === 168) return false;
  if (a === 198 && (b === 18 || b === 19)) return false;
  return true;
}

export function passwordHint(password: string | null): string | null {
  if (!password) return null;
  return password.length <= 4 ? '•'.repeat(password.length) : password.slice(-4);
}
