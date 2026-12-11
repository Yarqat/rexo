import { Parser } from "htmlparser2";

/**
 * Counts the pictures a message would fetch from other servers, and how many
 * of them look like trackers: a 1x1 or hidden image, or an address shaped
 * like the "opened" pixels mailing tools use. The patterns describe common
 * address shapes only; no company is named anywhere the person sees.
 */

const TRACKER_PATHS: RegExp[] = [
  /\/(open|opens|opened)(\.(gif|png|jpe?g)|\/|\?|$)/i,
  /\/track(ing|er)?(\/|\.|\?|$)/i,
  /\/pixels?(\/|\.|\?|$)/i,
  /\/beacons?(\/|\.|\?|$)/i,
  /\/wf\/open/i,
  /\/(o|t|p|e|b|1x1|blank|spacer|transparent)\.(gif|png)(\?|$)/i,
  /\/trk\//i,
  /\/imp(ression)?s?(\/|\?|$)/i,
  /\/(mo|eo|oo)\/[^/]+\/[^/]+/i,
  /[?&](open|track|tracking|pixel)=/i,
];

export function isTrackerUrl(url: string): boolean {
  let path: string;
  try {
    const u = new URL(url, "https://example.invalid/");
    path = `${u.pathname}${u.search}`;
  } catch {
    return false;
  }
  return TRACKER_PATHS.some((p) => p.test(path));
}

function tinyOrHidden(attrs: Record<string, string>): boolean {
  const px = (v: string | undefined) => (v === undefined ? null : Number.parseFloat(v));
  const w = px(attrs.width);
  const h = px(attrs.height);
  if ((w !== null && w <= 1 && h !== null && h <= 1) || w === 0 || h === 0) return true;
  const style = (attrs.style ?? "").toLowerCase().replace(/\s+/g, "");
  if (/display:none|visibility:hidden|opacity:0(?![.\d])/.test(style)) return true;
  const sw = /(?:^|;)(?:max-)?width:([\d.]+)px/.exec(style)?.[1];
  const sh = /(?:^|;)(?:max-)?height:([\d.]+)px/.exec(style)?.[1];
  return sw !== undefined && sh !== undefined && Number(sw) <= 1 && Number(sh) <= 1;
}

export interface RemoteImageCount {
  count: number;
  trackers: number;
}

/** Looks at the unsanitised HTML only to count; nothing here is shown or fetched. */
export function countRemoteImages(html: string | null): RemoteImageCount {
  let count = 0;
  let trackers = 0;
  if (!html) return { count, trackers };
  const parser = new Parser(
    {
      onopentag(name, attrs) {
        if (name !== "img") return;
        const src = (attrs.src ?? "").trim();
        if (!/^(https?:)?\/\//i.test(src)) return;
        count += 1;
        if (tinyOrHidden(attrs) || isTrackerUrl(src.startsWith("//") ? `https:${src}` : src)) trackers += 1;
      },
    },
    { decodeEntities: true, lowerCaseTags: true, lowerCaseAttributeNames: true },
  );
  parser.write(html.slice(0, 2 * 1024 * 1024));
  parser.end();
  return { count, trackers };
}
