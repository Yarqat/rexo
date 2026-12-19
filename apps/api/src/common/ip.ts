import { isIPv4, isIPv6 } from 'node:net';

/**
 * The key rate limits and sign-in lockouts count a client under.
 *
 * An IPv4 address is one client. An IPv6 client usually controls a whole
 * /64 (often far more), so counting single IPv6 addresses would let it make
 * a fresh attempt from a new address every time. IPv6 addresses are counted
 * by their first 64 bits instead. IPv4 addresses written in IPv6 form
 * (`::ffff:192.0.2.1`) count as the IPv4 address.
 */
export function clientKey(ip: string): string {
  const value = ip.trim().toLowerCase();
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/.exec(value);
  if (mapped?.[1] && isIPv4(mapped[1])) return mapped[1];
  if (isIPv4(value)) return value;
  // Drop a zone id (fe80::1%eth0); it is local to this machine.
  const bare = value.split('%')[0] ?? value;
  if (!isIPv6(bare)) return value;
  const groups = expandIPv6(bare);
  return groups ? `${groups.slice(0, 4).join(':')}::/64` : value;
}

/** The eight 16-bit groups of an IPv6 address, each as lowercase hex without leading zeros. */
export function expandIPv6(address: string): string[] | null {
  let text = address;
  // An embedded IPv4 tail (::ffff:1.2.3.4, 64:ff9b::1.2.3.4) becomes two groups.
  const v4 = /(\d{1,3}(?:\.\d{1,3}){3})$/.exec(text);
  if (v4?.[1]) {
    const octets = v4[1].split('.').map(Number);
    const hi = (((octets[0] ?? 0) << 8) | (octets[1] ?? 0)).toString(16);
    const lo = (((octets[2] ?? 0) << 8) | (octets[3] ?? 0)).toString(16);
    text = `${text.slice(0, -v4[1].length)}${hi}:${lo}`;
  }
  const halves = text.split('::');
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(':') : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const missing = 8 - head.length - tail.length;
  if (halves.length === 1 ? missing !== 0 : missing < 1) return null;
  const groups = [...head, ...Array<string>(halves.length === 2 ? missing : 0).fill('0'), ...tail];
  return groups.map((g) => parseInt(g, 16).toString(16));
}
