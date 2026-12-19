/**
 * Asks the server's own Rspamd how spam-like a campaign's content looks.
 * The controller (rspamd-ctl:11334 on the private rexo_rspamdctl network)
 * accepts /checkv2 with the controller password; nothing leaves the server.
 * When Rspamd cannot be reached, the check says so instead of failing.
 */

export const SPAM_CHECK_TIMEOUT_MS = 8_000;

export interface SpamSymbol {
  name: string;
  score: number;
  /** In plain words. */
  description: string;
}

export type SpamResult =
  | { status: 'ok'; score: number; required: number; action: string; symbols: SpamSymbol[] }
  | { status: 'unavailable'; reason: string };

/** Plain words for the rules campaign content most often trips. Rspamd's own description is used for the rest. */
const PLAIN: Record<string, string> = {
  MISSING_MID: 'The message has no Message-ID header.',
  MIME_HTML_ONLY: 'The message has HTML but no plain-text version.',
  R_PARTS_DIFFER: 'The plain-text and HTML versions say quite different things.',
  HTML_SHORT_LINK_IMG_1: 'The message is mostly a linked picture with little text.',
  HTML_SHORT_LINK_IMG_2: 'The message is mostly linked pictures with little text.',
  HTML_SHORT_LINK_IMG_3: 'The message is mostly linked pictures with little text.',
  HTML_IMAGE_ONLY_15: 'The message is almost only pictures.',
  HTML_IMAGE_ONLY_16: 'The message is almost only pictures.',
  HTML_IMAGE_ONLY_24: 'The message is almost only pictures.',
  HTML_IMAGE_ONLY_28: 'The message is almost only pictures.',
  HTML_IMAGE_ONLY_29: 'The message is almost only pictures.',
  HTML_IMAGE_ONLY_30: 'The message is almost only pictures.',
  R_SUSPICIOUS_URL: 'A link looks suspicious, for example it uses a bare IP address.',
  PHISHING: 'A link shows one address but goes to another.',
  URL_SHORTENER: 'A link uses a URL shortener, which spammers use to hide where it goes.',
  SUBJ_ALL_CAPS: 'The subject is in capital letters.',
  SUBJECT_ENDS_EXCLAIM: 'The subject ends with an exclamation mark.',
  SUBJECT_HAS_EXCLAIM: 'The subject has an exclamation mark.',
  SUBJECT_HAS_CURRENCY: 'The subject mentions money.',
  FROM_NAME_HAS_TITLE: 'The sender name contains a title such as Mr or Dr.',
  FROM_EXCESS_BASE64: 'The sender name is encoded more than it needs to be.',
  HTML_SHORT_LINK_IMG: 'The message is mostly a linked picture with little text.',
  ZERO_FONT: 'The message has text in a tiny or invisible font.',
  MANY_INVISIBLE_PARTS: 'The message has several hidden parts.',
  BAYES_SPAM: 'It looks like mail this server has learned to be spam.',
  SURBL_MULTI: 'A link points to a domain on a spam blocklist.',
  URIBL_BLACK: 'A link points to a domain on a spam blocklist.',
  DBL_SPAM: 'A link points to a domain on a spam blocklist.',
  RSPAMD_URIBL: 'A link points to a domain on a spam blocklist.',
  FUZZY_DENIED: 'The content matches messages reported as spam elsewhere.',
  CTYPE_MIXED_BOGUS: 'The message parts are put together oddly.',
  R_MIXED_CHARSET: 'The text mixes alphabets, which spammers do to dodge filters.',
  HAS_DATA_URI: 'A picture is embedded in the HTML as data, which many filters dislike.',
};

interface RawSymbol {
  name?: string;
  score?: number;
  description?: string;
}

/** Turns /checkv2's answer into the score and the rules that added most to it. */
export function readSpamAnswer(body: unknown): SpamResult {
  if (!body || typeof body !== 'object') return { status: 'unavailable', reason: 'Rspamd gave an answer that could not be read.' };
  const b = body as { score?: unknown; required_score?: unknown; action?: unknown; symbols?: unknown };
  if (typeof b.score !== 'number') return { status: 'unavailable', reason: 'Rspamd gave an answer that could not be read.' };
  const symbols = Object.entries((b.symbols ?? {}) as Record<string, RawSymbol>)
    .map(([key, s]) => ({ name: s?.name ?? key, score: typeof s?.score === 'number' ? s.score : 0, description: PLAIN[s?.name ?? key] ?? s?.description ?? '' }))
    .filter((s) => s.score > 0)
    .sort((a, z) => z.score - a.score)
    .slice(0, 8)
    .map((s) => ({ ...s, score: Math.round(s.score * 100) / 100, description: s.description || 'A spam rule matched.' }));
  return {
    status: 'ok',
    score: Math.round(b.score * 100) / 100,
    required: typeof b.required_score === 'number' ? b.required_score : 15,
    action: typeof b.action === 'string' ? b.action : 'no action',
    symbols,
  };
}

export async function checkSpam(
  baseUrl: string,
  password: string,
  message: string,
  envelope: { from: string; to: string; helo: string },
): Promise<SpamResult> {
  if (!baseUrl) return { status: 'unavailable', reason: 'No spam filter address is set up.' };
  try {
    const res = await fetch(`${baseUrl}/checkv2`, {
      method: 'POST',
      headers: {
        ...(password ? { Password: password } : {}),
        From: envelope.from,
        Rcpt: envelope.to,
        Helo: envelope.helo,
        Hostname: envelope.helo,
        // Scored as if sent by a signed-in user of this server, as campaign
        // mail is: only the content is judged.
        User: 'rexo-campaign-check',
        'Content-Type': 'message/rfc822',
      },
      body: message,
      signal: AbortSignal.timeout(SPAM_CHECK_TIMEOUT_MS),
      redirect: 'error',
    });
    if (res.status === 401 || res.status === 403) return { status: 'unavailable', reason: 'The spam filter refused the request (check RSPAMD_CONTROLLER_PASSWORD).' };
    if (!res.ok) return { status: 'unavailable', reason: `The spam filter answered with status ${res.status}.` };
    return readSpamAnswer(await res.json());
  } catch {
    return { status: 'unavailable', reason: 'The spam filter could not be reached.' };
  }
}
