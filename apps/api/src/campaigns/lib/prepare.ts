import { escapeHtml, htmlToText, PREHEADER_END } from './render';
import { campaignSlug, tagHtml, tagText } from './utm';

/**
 * The content a campaign is sent with, made from what was written: the
 * organisation's footer text, UTM tags on links, a plain-text version made
 * from the HTML when none was written, and the hidden preview text. Pure,
 * and the same for every recipient (merge fields are filled in later by
 * renderFor), so the link list fixed at the start stays valid throughout.
 */

export interface PrepareInput {
  name: string;
  html: string;
  text: string;
  preheader: string;
  footerText: string;
  utmEnabled: boolean;
  utmSource: string;
  utmMedium: string;
  utmCampaign: string;
  utmDomains: readonly string[];
}

export interface Prepared {
  html: string;
  text: string;
}

/** Hidden preview text right after <body>, padded so the inbox does not show the message's first words after it. */
export function withPreheader(html: string, preheader: string): string {
  const value = preheader.replace(/\s+/g, ' ').trim();
  if (!value) return html;
  const padding = '&#847;&zwnj;&nbsp;'.repeat(60);
  const block =
    `<div style="display:none;font-size:1px;line-height:1px;max-height:0;max-width:0;opacity:0;overflow:hidden;mso-hide:all;color:transparent">` +
    `${escapeBraces(value)}${padding}</div>${PREHEADER_END}`;
  const body = /<body\b[^>]*>/i.exec(html);
  if (body) return `${html.slice(0, body.index + body[0].length)}${block}${html.slice(body.index + body[0].length)}`;
  return `${block}${html}`;
}

/** Escapes the text but keeps merge fields such as {{ first_name }} working. */
function escapeBraces(value: string): string {
  return value
    .split(/(\{\{[^}]{0,250}\}\})/)
    .map((part, i) => (i % 2 === 1 ? part : escapeHtml(part)))
    .join('');
}

function withFooterText(html: string, text: string, footer: string): Prepared {
  const value = footer.trim();
  if (!value) return { html, text };
  const block = `<p style="margin:24px 0 0;font-size:12px;line-height:1.5;color:#6b7280">${escapeBraces(value).replace(/\r?\n/g, '<br>')}</p>`;
  const nextHtml = /<\/body>/i.test(html) ? html.replace(/<\/body>/i, `${block}</body>`) : `${html}\n${block}`;
  const nextText = text.trim() ? `${text.replace(/\s+$/, '')}\n\n${value}\n` : text;
  return { html: nextHtml, text: nextText };
}

/** Whether a link goes to this server's own public campaign pages, which are never tagged. */
export function ownLink(publicBase: string): (url: string) => boolean {
  const base = publicBase.replace(/\/+$/, '').toLowerCase();
  return (url) => Boolean(base) && url.toLowerCase().startsWith(`${base}/api/v1/public/`);
}

export function prepareContent(c: PrepareInput, skip: (url: string) => boolean): Prepared {
  let { html, text } = withFooterText(c.html, c.text, c.footerText);
  if (c.utmEnabled) {
    const utm = { source: c.utmSource, medium: c.utmMedium, campaign: c.utmCampaign.trim() || campaignSlug(c.name), domains: c.utmDomains };
    html = tagHtml(html, utm, skip);
    if (text.trim()) text = tagText(text, utm, skip);
  }
  // Made here rather than at rendering so the preview text never shows in it.
  if (!text.trim() && html.trim()) text = htmlToText(html);
  return { html: withPreheader(html, c.preheader), text };
}
