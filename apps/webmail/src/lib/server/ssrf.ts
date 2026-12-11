import dns from "node:dns/promises";
import http from "node:http";
import https from "node:https";
import net from "node:net";

/**
 * Fetching a remote image for the user means our server makes a request to an
 * address chosen by whoever wrote the message. Everything here exists so that
 * address can only ever be a public web server, never one of our own services.
 */

export class UnsafeUrlError extends Error {}

export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const TIMEOUT_MS = 8000;
const MAX_REDIRECTS = 3;
const IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp", "image/avif", "image/bmp", "image/x-icon", "image/vnd.microsoft.icon"]);

function ipv4ToInt(ip: string): number {
  return ip.split(".").reduce((acc, part) => (acc << 8) + Number(part), 0) >>> 0;
}

function inRange4(ip: number, base: string, bits: number): boolean {
  const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
  return (ip & mask) >>> 0 === (ipv4ToInt(base) & mask) >>> 0;
}

const BLOCKED_V4: Array<[string, number]> = [
  ["0.0.0.0", 8], // "this network"
  ["10.0.0.0", 8], // private
  ["100.64.0.0", 10], // carrier-grade NAT
  ["127.0.0.0", 8], // loopback
  ["169.254.0.0", 16], // link-local, cloud metadata
  ["172.16.0.0", 12], // private (Docker networks live here)
  ["192.0.0.0", 24], // protocol assignments
  ["192.0.2.0", 24], // documentation
  ["192.88.99.0", 24], // 6to4 relay
  ["192.168.0.0", 16], // private
  ["198.18.0.0", 15], // benchmarking
  ["198.51.100.0", 24], // documentation
  ["203.0.113.0", 24], // documentation
  ["224.0.0.0", 4], // multicast
  ["240.0.0.0", 4], // reserved and broadcast
];

function isPublicV4(ip: string): boolean {
  const n = ipv4ToInt(ip);
  return !BLOCKED_V4.some(([base, bits]) => inRange4(n, base, bits));
}

/** Expands an IPv6 address to eight 16-bit groups, or null when it is not valid. */
function parseV6(input: string): number[] | null {
  let ip = input;
  const zone = ip.indexOf("%");
  if (zone !== -1) ip = ip.slice(0, zone);
  if (!net.isIPv6(ip)) return null;
  // A dotted IPv4 tail counts as the last two groups.
  const lastColon = ip.lastIndexOf(":");
  const tail = ip.slice(lastColon + 1);
  if (tail.includes(".")) {
    const n = ipv4ToInt(tail);
    ip = `${ip.slice(0, lastColon + 1)}${(n >>> 16).toString(16)}:${(n & 0xffff).toString(16)}`;
  }
  const [head, rest] = ip.split("::") as [string, string | undefined];
  const left = head ? head.split(":") : [];
  const right = rest ? rest.split(":") : [];
  const fill = rest === undefined ? 0 : 8 - left.length - right.length;
  const groups = [...left, ...Array<string>(fill).fill("0"), ...right].map((g) => parseInt(g, 16));
  return groups.length === 8 && groups.every((g) => Number.isInteger(g)) ? groups : null;
}

function v4FromGroups(hi: number, lo: number): string {
  return `${hi >>> 8}.${hi & 0xff}.${lo >>> 8}.${lo & 0xff}`;
}

function isPublicV6(ip: string): boolean {
  const g = parseV6(ip);
  if (!g) return false;
  const [a, b, c, d, e, f, h, i] = g as [number, number, number, number, number, number, number, number];
  if (g.every((x) => x === 0)) return false; // unspecified
  if (g.slice(0, 7).every((x) => x === 0) && i === 1) return false; // loopback
  // Addresses that carry an IPv4 address inside are judged by that address.
  if (a === 0 && b === 0 && c === 0 && d === 0 && e === 0 && (f === 0xffff || f === 0)) return isPublicV4(v4FromGroups(h, i)); // mapped, compatible
  if (a === 0x64 && b === 0xff9b && c === 0 && d === 0 && e === 0 && f === 0) return isPublicV4(v4FromGroups(h, i)); // NAT64
  if (a === 0x64 && b === 0xff9b && c === 1) return false; // local-use NAT64
  if (a === 0x2002) return isPublicV4(v4FromGroups(b, c)); // 6to4
  if (a === 0x2001 && b === 0) return false; // Teredo
  if (a === 0x2001 && b === 0xdb8) return false; // documentation
  if ((a & 0xfe00) === 0xfc00) return false; // unique local
  if ((a & 0xffc0) === 0xfe80) return false; // link-local
  if ((a & 0xffc0) === 0xfec0) return false; // site-local (deprecated)
  if ((a & 0xff00) === 0xff00) return false; // multicast
  // Only global unicast space (2000::/3) is routable on the internet.
  return (a & 0xe000) === 0x2000;
}

/** True only for addresses that belong to the public internet. */
export function isPublicAddress(ip: string): boolean {
  if (net.isIPv4(ip)) return isPublicV4(ip);
  if (net.isIPv6(ip.split("%")[0]!)) return isPublicV6(ip);
  return false;
}

/** Checks everything that can be checked without touching the network. */
export function parseSafeUrl(raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new UnsafeUrlError("Not a valid address.");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new UnsafeUrlError("Only web addresses can be loaded.");
  if (url.username || url.password) throw new UnsafeUrlError("Addresses with sign-in details are not loaded.");
  // Default ports only: nothing legitimate serves mail images from a database port.
  if (url.port !== "") throw new UnsafeUrlError("Only the standard web ports are allowed.");

  const host = url.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (net.isIP(host)) {
    if (!isPublicAddress(host)) throw new UnsafeUrlError("That address is not on the public internet.");
    return url;
  }
  const name = host.replace(/\.$/, "");
  // Single-label names ("redis", "dovecot", "localhost") resolve inside our own network.
  if (!name.includes(".")) throw new UnsafeUrlError("That name is not on the public internet.");
  if (/\.(localhost|local|internal|lan|home|corp|intranet|test|invalid|example|onion)$/.test(`.${name}`)) {
    throw new UnsafeUrlError("That name is not on the public internet.");
  }
  // WHATWG URL parsing already turned "0x7f.1", "2130706433" and the like into dotted IPv4,
  // so an all-numeric last label here is something else trying to look like an address.
  if (/^\d+$/.test(name.split(".").pop()!)) throw new UnsafeUrlError("That address is not valid.");
  return url;
}

export interface ResolvedAddress {
  address: string;
  family: 4 | 6;
}

export type Resolver = (hostname: string) => Promise<ResolvedAddress[]>;

const systemResolver: Resolver = async (hostname) => {
  const found = await dns.lookup(hostname, { all: true, verbatim: true });
  return found.map((f) => ({ address: f.address, family: f.family === 6 ? 6 : 4 }));
};

/**
 * Resolves the name and returns one address to connect to. Every address the
 * name resolves to must be public, otherwise a name with one public and one
 * private record could be used to reach the private one.
 */
export async function resolvePublic(url: URL, resolver: Resolver = systemResolver): Promise<ResolvedAddress> {
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (net.isIP(host)) {
    if (!isPublicAddress(host)) throw new UnsafeUrlError("That address is not on the public internet.");
    return { address: host, family: net.isIPv6(host) ? 6 : 4 };
  }
  let addresses: ResolvedAddress[];
  try {
    addresses = await resolver(host);
  } catch {
    throw new UnsafeUrlError("That name could not be found.");
  }
  if (addresses.length === 0) throw new UnsafeUrlError("That name could not be found.");
  if (!addresses.every((a) => isPublicAddress(a.address))) {
    throw new UnsafeUrlError("That name points to an address that is not on the public internet.");
  }
  return addresses.find((a) => a.family === 4) ?? addresses[0]!;
}

export interface FetchedImage {
  contentType: string;
  body: Buffer;
}

export interface FetchImageOptions {
  resolver?: Resolver;
  maxBytes?: number;
  timeoutMs?: number;
}

function requestOnce(url: URL, target: ResolvedAddress, maxBytes: number, timeoutMs: number): Promise<{ redirect?: string; image?: FetchedImage }> {
  return new Promise((resolve, reject) => {
    const client = url.protocol === "https:" ? https : http;
    const request = client.request(
      url,
      {
        method: "GET",
        // The connection goes to the address we just validated, not to whatever
        // the name resolves to a moment later (DNS rebinding).
        lookup: (_hostname, options, callback) => {
          if (typeof options === "object" && options.all) {
            (callback as unknown as (err: null, list: ResolvedAddress[]) => void)(null, [target]);
          } else {
            (callback as (err: null, address: string, family: number) => void)(null, target.address, target.family);
          }
        },
        headers: {
          // Nothing that identifies the user or this server: no cookies, no referrer.
          "user-agent": "Mozilla/5.0 (compatible; webmail image loader)",
          accept: "image/avif,image/webp,image/png,image/jpeg,image/gif,image/*;q=0.8",
        },
        timeout: timeoutMs,
        agent: false,
      },
      (response) => {
        const status = response.statusCode ?? 0;
        if (status >= 300 && status < 400 && response.headers.location) {
          response.resume();
          resolve({ redirect: new URL(response.headers.location, url).toString() });
          return;
        }
        if (status !== 200) {
          response.resume();
          reject(new UnsafeUrlError(`The other server answered with status ${status}.`));
          return;
        }
        const contentType = (response.headers["content-type"] ?? "").split(";")[0]!.trim().toLowerCase();
        // SVG is refused on purpose: it is a document that can carry script.
        if (!IMAGE_TYPES.has(contentType)) {
          response.destroy();
          reject(new UnsafeUrlError("That address did not return an image."));
          return;
        }
        const declared = Number(response.headers["content-length"] ?? 0);
        if (declared > maxBytes) {
          response.destroy();
          reject(new UnsafeUrlError("That image is too large."));
          return;
        }
        const chunks: Buffer[] = [];
        let size = 0;
        response.on("data", (chunk: Buffer) => {
          size += chunk.length;
          if (size > maxBytes) {
            response.destroy();
            reject(new UnsafeUrlError("That image is too large."));
            return;
          }
          chunks.push(chunk);
        });
        response.on("end", () => resolve({ image: { contentType, body: Buffer.concat(chunks) } }));
        response.on("error", () => reject(new UnsafeUrlError("The image could not be downloaded.")));
      },
    );
    request.on("timeout", () => request.destroy(new UnsafeUrlError("The other server took too long.")));
    request.on("error", (err) => reject(err instanceof UnsafeUrlError ? err : new UnsafeUrlError("The image could not be downloaded.")));
    request.end();
  });
}

/** Downloads an image from the public internet, re-checking the destination on every redirect. */
export async function fetchRemoteImage(raw: string, options: FetchImageOptions = {}): Promise<FetchedImage> {
  const maxBytes = options.maxBytes ?? MAX_IMAGE_BYTES;
  const timeoutMs = options.timeoutMs ?? TIMEOUT_MS;
  let current = raw;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    const url = parseSafeUrl(current);
    const target = await resolvePublic(url, options.resolver);
    const result = await requestOnce(url, target, maxBytes, timeoutMs);
    if (result.image) return result.image;
    current = result.redirect!;
  }
  throw new UnsafeUrlError("Too many redirects.");
}

/* ------------------------- One-click unsubscribe ------------------------- */

const ONE_CLICK_TIMEOUT_MS = 10_000;
const ONE_CLICK_BODY = "List-Unsubscribe=One-Click";

/** The part of `https.request` the one-click request uses; replaceable in tests. */
export type HttpsRequest = (url: URL, options: https.RequestOptions, callback: (response: http.IncomingMessage) => void) => http.ClientRequest;

export interface OneClickOptions {
  resolver?: Resolver;
  timeoutMs?: number;
  request?: HttpsRequest;
}

/**
 * Sends an RFC 8058 one-click unsubscribe: a single HTTPS POST of
 * "List-Unsubscribe=One-Click" to the address in the message's header. The
 * same checks as for images apply (public addresses only, the connection
 * pinned to the address that was checked), and more: HTTPS only, a redirect
 * is never followed, no cookies or anything else about the person is sent,
 * and the whole exchange is cut off after ten seconds. Resolves when the
 * other server answered with a 2xx status.
 */
export async function postOneClick(raw: string, options: OneClickOptions = {}): Promise<void> {
  const url = parseSafeUrl(raw);
  if (url.protocol !== "https:") throw new UnsafeUrlError("One-click unsubscribe needs an https address.");
  const target = await resolvePublic(url, options.resolver);
  const timeoutMs = options.timeoutMs ?? ONE_CLICK_TIMEOUT_MS;
  const send: HttpsRequest = options.request ?? ((u, o, cb) => https.request(u, o, cb));

  await new Promise<void>((resolve, reject) => {
    let settled = false;
    const clock: { timer?: ReturnType<typeof setTimeout> } = {};
    const finish = (err?: Error) => {
      if (settled) return;
      settled = true;
      if (clock.timer) clearTimeout(clock.timer);
      if (err) reject(err);
      else resolve();
    };
    const request = send(
      url,
      {
        method: "POST",
        lookup: (_hostname, opts, callback) => {
          if (typeof opts === "object" && opts.all) {
            (callback as unknown as (err: null, list: ResolvedAddress[]) => void)(null, [target]);
          } else {
            (callback as (err: null, address: string, family: number) => void)(null, target.address, target.family);
          }
        },
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          "content-length": String(Buffer.byteLength(ONE_CLICK_BODY)),
          "user-agent": "Mozilla/5.0 (compatible; webmail unsubscribe)",
          accept: "*/*",
        },
        timeout: timeoutMs,
        agent: false,
      },
      (response) => {
        const status = response.statusCode ?? 0;
        // Nothing in the answer is needed; it is drained (up to a limit) so the socket can close.
        let size = 0;
        response.on("data", (chunk: Buffer) => {
          size += chunk.length;
          if (size > 64 * 1024) response.destroy();
        });
        response.on("error", () => {});
        response.resume();
        if (status >= 200 && status < 300) finish();
        else if (status >= 300 && status < 400) finish(new UnsafeUrlError("The sender's server answered with a redirect, which is not followed."));
        else finish(new UnsafeUrlError(`The sender's server answered with status ${status}.`));
      },
    );
    clock.timer = setTimeout(() => {
      request.destroy();
      finish(new UnsafeUrlError("The sender's server took too long."));
    }, timeoutMs);
    request.on("timeout", () => {
      request.destroy();
      finish(new UnsafeUrlError("The sender's server took too long."));
    });
    request.on("error", (err) => finish(err instanceof UnsafeUrlError ? err : new UnsafeUrlError("The sender's server could not be reached.")));
    request.end(ONE_CLICK_BODY);
  });
}
