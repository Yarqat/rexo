/**
 * Alias loop detection.
 *
 * Postfix expands aliases recursively. If following an alias's destinations
 * through other aliases on this server ever leads back to the alias itself,
 * mail to it would circle until Postfix gives up and bounces it. This walks
 * the same path Postfix would and reports the circle before it is saved.
 */

export interface AliasWorld {
  /** Destinations of the alias with exactly this source address, or null. */
  aliasDestinations(address: string): Promise<string[] | null>;
  mailboxExists(address: string): Promise<boolean>;
  /** Destinations of the domain's active catch-all, or null. */
  catchAllDestinations(domain: string): Promise<string[] | null>;
}

const MAX_STEPS = 500;

function domainOf(address: string): string {
  return address.slice(address.lastIndexOf('@') + 1);
}

/**
 * Returns the chain of addresses that forms a loop (starting and ending at
 * the new alias's source), or null when there is none.
 *
 * `source` is a full address, or "@domain" for a catch-all.
 */
export async function findAliasLoop(
  source: string,
  destinations: readonly string[],
  world: AliasWorld,
): Promise<string[] | null> {
  const isCatchAll = source.startsWith('@');
  const catchAllDomain = isCatchAll ? source.slice(1) : null;
  const seen = new Set<string>();
  const queue: Array<{ address: string; path: string[] }> = destinations.map((d) => ({ address: d, path: [source, d] }));
  let steps = 0;

  while (queue.length > 0) {
    const item = queue.shift();
    if (!item) break;
    const { address, path } = item;
    if (address === source) return path;
    if (seen.has(address)) continue;
    seen.add(address);
    steps += 1;
    // A chain this long is not something a person set up on purpose; treat it as a loop.
    if (steps > MAX_STEPS) return [...path, '...'];

    const explicit = await world.aliasDestinations(address);
    if (explicit) {
      for (const next of explicit) queue.push({ address: next, path: [...path, next] });
      continue;
    }
    if (await world.mailboxExists(address)) continue;

    const domain = domainOf(address);
    // An address nobody owns falls through to the domain's catch-all. If
    // that catch-all is the alias being created, it would feed itself.
    if (catchAllDomain !== null && domain === catchAllDomain) return [...path, source];
    const viaCatchAll = await world.catchAllDestinations(domain);
    if (viaCatchAll) {
      const hop = `@${domain}`;
      for (const next of viaCatchAll) queue.push({ address: next, path: [...path, hop, next] });
    }
  }
  return null;
}
