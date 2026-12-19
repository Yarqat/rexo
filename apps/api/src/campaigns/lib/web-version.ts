import { escapeHtml } from './render';

/**
 * The web version is HTML written by whoever wrote the campaign, served
 * from the same host as the admin panel. The sandbox directive gives the
 * page an origin of its own (no cookies, no storage, nothing of the panel's)
 * and no scripts run at all; images, styles and fonts may come from
 * anywhere, as they do in the mail itself.
 */
export const WEB_VERSION_CSP = [
  "default-src 'none'",
  'img-src https: http: data:',
  "style-src 'unsafe-inline' https: http:",
  'font-src https: http: data:',
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
  'sandbox allow-popups allow-popups-to-escape-sandbox allow-top-navigation-by-user-activation',
].join('; ');

/** A whole document around the message, unless it already is one. */
export function webPage(subject: string, html: string): string {
  if (/<html\b/i.test(html)) {
    // Keep the author's document; make sure search engines leave it alone.
    return /<head\b[^>]*>/i.test(html) ? html.replace(/<head\b[^>]*>/i, (tag) => `${tag}<meta name="robots" content="noindex">`) : html;
  }
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${escapeHtml(subject || 'Message')}</title>
</head>
<body style="margin:0;padding:24px 12px;background:#ffffff">
<div style="max-width:680px;margin:0 auto">
${html}
</div>
</body>
</html>`;
}

const ANCHOR_RE = /(<a\b[^>]*?\bhref\s*=\s*(["'])(https?:\/\/[^"'\s<>]+)\2[^>]*>)([\s\S]*?)(<\/a>)/gi;

/**
 * The click map: the message with a small label after each tracked link
 * saying what share of all clicks it got. Labels are text, not only colour.
 */
export function clickMap(html: string, links: ReadonlyArray<{ url: string; clicks: number }>): string {
  const total = links.reduce((n, l) => n + l.clicks, 0);
  const byUrl = new Map(links.map((l) => [l.url, l.clicks]));
  return html.replace(ANCHOR_RE, (all, _open: string, _q: string, rawUrl: string, _inner: string, _close: string) => {
    const clicks = byUrl.get(rawUrl.replace(/&amp;/g, '&'));
    if (clicks === undefined) return all;
    const share = total > 0 ? Math.round((clicks / total) * 100) : 0;
    const label = `${share}% of clicks (${clicks})`;
    return `${all}<span title="${escapeHtml(label)}" style="display:inline-block;margin:0 4px;padding:1px 7px;border-radius:999px;background:#1f5bff;color:#ffffff;font:600 11px/1.6 system-ui,sans-serif;vertical-align:middle;white-space:nowrap">${escapeHtml(`${share}%`)}<span style="position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0)"> of clicks</span></span>`;
  });
}
