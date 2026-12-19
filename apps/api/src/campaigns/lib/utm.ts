/**
 * UTM tags: utm_source, utm_medium and utm_campaign added to the links of a
 * campaign so a website's analytics can tell visits from it apart. Pure.
 *
 * Never tagged: links that are not http(s), links with merge fields (they
 * are personal, such as {{ unsubscribe_url }}), links to this server's own
 * public pages (unsubscribe, web version, tracking), and links to domains
 * outside the chosen list. Tags already in a link are kept as written.
 */

export interface UtmSettings {
  source: string;
  medium: string;
  campaign: string;
  /** Only links to these domains and their subdomains; empty for every link. */
  domains: readonly string[];
}

export const UTM_KEYS = ['utm_source', 'utm_medium', 'utm_campaign'] as const;
const VALUE_RE = /^[A-Za-z0-9 ._+\-/:()&']{0,100}$/;
const DOMAIN_RE = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

/** A tag value people can read in their analytics: letters, digits, spaces and simple punctuation. */
export function utmValueProblem(value: string): string | null {
  return VALUE_RE.test(value) ? null : 'Use letters, digits, spaces, dots, dashes or underscores (up to 100).';
}

/** Cleans a list of domains ("www.example.com", "https://shop.example.com/x" become host names). Returns the clean list or a message. */
export function cleanDomains(input: readonly string[]): { ok: true; value: string[] } | { ok: false; message: string } {
  const out: string[] = [];
  for (const raw of input) {
    let host = raw.trim().toLowerCase();
    if (!host) continue;
    host = host.replace(/^https?:\/\//, '').replace(/[/?#].*$/, '').replace(/^\*\./, '').replace(/\.$/, '');
    if (!DOMAIN_RE.test(host)) return { ok: false, message: `"${raw.slice(0, 60)}" is not a domain name such as example.com.` };
    if (!out.includes(host)) out.push(host);
  }
  if (out.length > 20) return { ok: false, message: 'List at most 20 domains.' };
  return { ok: true, value: out };
}

/** The campaign's name as a tag: "Spring sale 2027!" becomes "spring-sale-2027". */
export function campaignSlug(name: string): string {
  return (
    name
      .normalize('NFKD')
      .replace(/[̀-ͯ]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 60) || 'campaign'
  );
}

export function hostAllowed(host: string, domains: readonly string[]): boolean {
  if (domains.length === 0) return true;
  const h = host.toLowerCase().replace(/\.$/, '');
  return domains.some((d) => h === d || h.endsWith(`.${d}`));
}

/** One link with the tags added, or unchanged when it must not be tagged. */
export function tagUrl(raw: string, s: UtmSettings, skip: (url: string) => boolean = () => false): string {
  if (raw.includes('{{') || skip(raw)) return raw;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return raw;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return raw;
  if (!hostAllowed(url.hostname, s.domains)) return raw;
  const values: Record<(typeof UTM_KEYS)[number], string> = { utm_source: s.source, utm_medium: s.medium, utm_campaign: s.campaign };
  const add: string[] = [];
  for (const key of UTM_KEYS) {
    const value = values[key].trim();
    if (value && !url.searchParams.has(key)) add.push(`${key}=${encodeURIComponent(value)}`);
  }
  if (add.length === 0) return raw;
  // Appended by hand rather than through URLSearchParams, so the rest of the
  // address stays exactly as written.
  const hashAt = raw.indexOf('#');
  const base = hashAt === -1 ? raw : raw.slice(0, hashAt);
  const hash = hashAt === -1 ? '' : raw.slice(hashAt);
  const joiner = base.includes('?') ? (base.endsWith('?') || base.endsWith('&') ? '' : '&') : '?';
  return `${base}${joiner}${add.join('&')}${hash}`;
}

// Same links as click tracking rewrites (lib/render.ts), including the
// Outlook copy of a designer button.
const HREF_RE = /(<(?:a|v:roundrect)\b[^>]*?\bhref\s*=\s*)(["'])(https?:\/\/[^"'\s<>]+)\2/gi;

/** Adds the tags to every eligible link in the HTML. */
export function tagHtml(html: string, s: UtmSettings, skip?: (url: string) => boolean): string {
  return html.replace(HREF_RE, (all, prefix: string, quote: string, href: string) => {
    const decoded = href.replace(/&amp;/g, '&');
    const tagged = tagUrl(decoded, s, skip);
    return tagged === decoded ? all : `${prefix}${quote}${tagged.replace(/&/g, '&amp;')}${quote}`;
  });
}

const TEXT_URL_RE = /https?:\/\/[^\s<>"'()[\]]+[^\s<>"'()[\].,;:!?]/g;

/** Adds the tags to addresses written out in the plain-text version. */
export function tagText(text: string, s: UtmSettings, skip?: (url: string) => boolean): string {
  return text.replace(TEXT_URL_RE, (url) => tagUrl(url, s, skip));
}
