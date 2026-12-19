import { Resolver } from 'node:dns/promises';

/**
 * Checks the local recursive resolver for GET /services: does it answer at
 * all, and does a DNS blocklist answer it? Spamhaus lists 127.0.0.2 in ZEN
 * permanently as a test entry; an answer in 127.255.255.0/24 is Spamhaus
 * refusing the query (public resolver, or too many queries from one place).
 */

export interface ResolverStatus {
  /** Null when the resolver answers; otherwise why it is counted as down. */
  problem: string | null;
  detail: string;
}

export const RBL_TEST_NAME = '2.0.0.127.zen.spamhaus.org';

export function classifyRblAnswer(addresses: string[]): 'listed' | 'refused' | 'empty' {
  if (addresses.some((a) => a.startsWith('127.255.255.'))) return 'refused';
  if (addresses.some((a) => /^127\.0\.0\.\d+$/.test(a))) return 'listed';
  return 'empty';
}

export async function resolverStatus(addr: string, timeoutMs = 3000): Promise<ResolverStatus> {
  const resolver = new Resolver({ timeout: timeoutMs, tries: 1 });
  // node:dns takes "ip" or "ip:port".
  resolver.setServers([addr]);
  try {
    // Answered by Unbound itself (its built-in localhost zone): no internet needed.
    await resolver.resolvePtr('1.0.0.127.in-addr.arpa');
  } catch {
    return { problem: 'the resolver did not answer', detail: '' };
  }
  let rbl: 'listed' | 'refused' | 'empty';
  try {
    rbl = classifyRblAnswer(await resolver.resolve4(RBL_TEST_NAME));
  } catch {
    rbl = 'empty';
  }
  const detail =
    rbl === 'listed'
      ? 'Resolver is answering, and blocklist checks work.'
      : rbl === 'refused'
        ? 'Resolver is answering, but a blocklist refused its test query. Blocklist checks may not work from this address.'
        : 'Resolver is answering, but a blocklist test query got no answer. Check that this server can reach DNS servers on the internet.';
  return { problem: null, detail };
}
