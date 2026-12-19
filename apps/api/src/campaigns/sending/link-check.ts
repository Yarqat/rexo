import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { lookup } from 'node:dns/promises';
import type { LookupFunction } from 'node:net';
import { isIP } from 'node:net';
import { isPublicAddress, mappedIpv4 } from '../../identity/webhooks/address-policy';

/**
 * Checks the links in a campaign before it is sent, without becoming a way
 * to reach the server's own network (SSRF): a link is only fetched when its
 * host is an ordinary name whose every address is public. Loopback, private,
 * link-local and other reserved ranges, bare internal names (postgres,
 * redis, rspamd-ctl, ...) and names under .local/.internal are refused. The
 * connection is pinned to the checked address, so a DNS answer that changes
 * in between cannot redirect it, and redirects are reported, never followed.
 */

export interface LinkCheckNetwork {
  resolve(hostname: string): Promise<string[]>;
  /** Hosts allowed whatever their address. Tests only; empty in production. */
  trustedHosts?: ReadonlySet<string>;
  timeoutMs?: number;
}

export const LINK_CHECK_NETWORK = Symbol('REXO_LINK_CHECK_NETWORK');

export const defaultLinkCheckNetwork: LinkCheckNetwork = {
  resolve: async (hostname) => (await lookup(hostname, { all: true, verbatim: true })).map((a) => a.address),
};

/** The service names of Rexo's own containers: never checked even if a name server answered for them. */
export const INTERNAL_HOSTS = new Set([
  'localhost',
  'api',
  'admin',
  'webmail',
  'website',
  'postgres',
  'redis',
  'rspamd',
  'rspamd-ctl',
  'rspamd-milter',
  'postfix',
  'postfix-campaigns',
  'dovecot',
  'dovecot-migrate',
  'clamav',
  'caddy',
  'unbound',
  'radicale',
  'postsrsd',
  'backup-agent',
]);

const INTERNAL_SUFFIXES = ['.localhost', '.local', '.internal', '.lan', '.home.arpa', '.intranet', '.corp'];
const MAX_REPLY_BYTES = 64 * 1024;

export type LinkStatus = 'ok' | 'redirect' | 'broken' | 'unreachable' | 'blocked';

export interface LinkResult {
  url: string;
  status: LinkStatus;
  code: number | null;
  detail: string;
}

/** Why a host must not be fetched, or null when it may be resolved and checked. */
export function hostProblem(hostname: string, extraInternal: readonly string[] = []): string | null {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (isIP(host)) return isPublicAddress(host) ? null : 'It points to a private or local address.';
  if (!host.includes('.') || INTERNAL_HOSTS.has(host) || extraInternal.includes(host)) return "It points to one of this server's own internal services.";
  if (INTERNAL_SUFFIXES.some((s) => host.endsWith(s))) return 'It points to a private network name.';
  return null;
}

/** Checks one link. Never throws. */
export async function checkLink(raw: string, net: LinkCheckNetwork, extraInternal: readonly string[] = []): Promise<LinkResult> {
  const result = (status: LinkStatus, detail: string, code: number | null = null): LinkResult => ({ url: raw, status, code, detail });
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return result('broken', 'This is not a complete web address.');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return result('ok', 'Not a web link; not checked.');
  if (url.username || url.password) return result('blocked', 'It contains a user name or password; not checked.');
  const hostname = url.hostname.replace(/^\[|\]$/g, '');
  const trusted = net.trustedHosts?.has(hostname.toLowerCase()) ?? false;
  if (!trusted) {
    const problem = hostProblem(hostname, extraInternal);
    if (problem) return result('blocked', `${problem} Not checked.`);
  }
  let addresses: string[];
  if (isIP(hostname)) addresses = [hostname];
  else {
    try {
      addresses = await net.resolve(hostname);
    } catch {
      return result('broken', `The name ${hostname} does not exist.`);
    }
  }
  if (addresses.length === 0) return result('broken', `The name ${hostname} does not exist.`);
  if (!trusted && addresses.some((a) => !isPublicAddress(a))) return result('blocked', 'It points to a private or local address. Not checked.');
  const address = mappedIpv4(addresses[0] as string) ?? (addresses[0] as string);
  const first = await fetchStatus(url, address, 'HEAD', net.timeoutMs ?? 5_000);
  // Some sites refuse HEAD; ask again the ordinary way.
  const answer = first.code !== null && [403, 405, 501].includes(first.code) ? await fetchStatus(url, address, 'GET', net.timeoutMs ?? 5_000) : first;
  if (answer.code === null) return result('unreachable', answer.error ?? 'The site did not answer.');
  if (answer.code >= 200 && answer.code < 300) return result('ok', '', answer.code);
  if (answer.code >= 300 && answer.code < 400) {
    return result('redirect', answer.location ? `Moves on to ${answer.location.slice(0, 200)}` : 'Moves on to another address.', answer.code);
  }
  if (answer.code === 404 || answer.code === 410) return result('broken', 'The page does not exist (not found).', answer.code);
  if (answer.code === 401 || answer.code === 403) return result('ok', 'The page asks for a sign-in; people may not see it without one.', answer.code);
  if (answer.code === 429) return result('ok', 'The site asked us to slow down; it is probably fine.', answer.code);
  return result('broken', `The site answered with an error (${answer.code}).`, answer.code);
}

interface Answer {
  code: number | null;
  location?: string;
  error?: string;
}

function fetchStatus(url: URL, address: string, method: 'HEAD' | 'GET', timeoutMs: number): Promise<Answer> {
  const family = isIP(address) === 6 ? 6 : 4;
  const pinned: LookupFunction = (_hostname, options, callback) => {
    if (options.all) callback(null, [{ address, family }]);
    else callback(null, address, family);
  };
  const request = url.protocol === 'https:' ? httpsRequest : httpRequest;
  return new Promise<Answer>((resolve) => {
    let settled = false;
    const finish = (answer: Answer): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      req.destroy();
      resolve(answer);
    };
    const req = request(
      {
        protocol: url.protocol,
        hostname: url.hostname.replace(/^\[|\]$/g, ''),
        port: url.port || (url.protocol === 'https:' ? 443 : 80),
        path: `${url.pathname}${url.search}`,
        method,
        lookup: pinned,
        agent: false,
        headers: { 'User-Agent': 'Rexo-LinkCheck/1 (checking a newsletter before it is sent)', Accept: '*/*' },
      },
      (res) => {
        let received = 0;
        res.on('data', (chunk: Buffer) => {
          received += chunk.length;
          if (received > MAX_REPLY_BYTES) res.destroy();
        });
        const location = typeof res.headers.location === 'string' ? res.headers.location : undefined;
        finish({ code: res.statusCode ?? null, location });
      },
    );
    const timer = setTimeout(() => finish({ code: null, error: `No answer within ${Math.round(timeoutMs / 1000)} seconds.` }), timeoutMs);
    req.on('error', (err: NodeJS.ErrnoException) => {
      const reason =
        err.code === 'ECONNREFUSED'
          ? 'The site refused the connection.'
          : /certificate|self[- ]signed|CERT|SSL|TLS/i.test(`${err.code ?? ''} ${err.message}`)
            ? "The site's security certificate is not valid, so browsers will warn people."
            : 'The site could not be reached.';
      finish({ code: null, error: reason });
    });
    req.end();
  });
}

/** Checks up to `max` distinct links, a few at a time. */
export async function checkLinks(urls: readonly string[], net: LinkCheckNetwork, extraInternal: readonly string[] = [], max = 40): Promise<LinkResult[]> {
  const unique = [...new Set(urls)].slice(0, max);
  const out: LinkResult[] = new Array<LinkResult>(unique.length);
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < unique.length) {
      const i = next;
      next += 1;
      out[i] = await checkLink(unique[i] as string, net, extraInternal);
    }
  };
  await Promise.all(Array.from({ length: Math.min(5, unique.length) }, worker));
  return out;
}
