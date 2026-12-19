/**
 * Merge fields and per-recipient rendering.
 *
 *   {{ name }}                the subscriber's name, empty when unknown
 *   {{ name | there }}        ... or "there" when the name is empty
 *   {{ email }}               the subscriber's address
 *   {{ company }}             a custom field (any name made of letters, digits, _ and -)
 *   {{ unsubscribe_url }}     the person's own unsubscribe link
 *   {{ postal_address }}      the list's postal address
 *   {{ list_name }}           the list's name
 *   {{ web_version_url }}     the person's own copy of the message on the web
 *
 * Values are HTML-escaped in the HTML part, so a subscriber who typed markup
 * into a sign-up form cannot change the message other people receive.
 */

const TAG_RE = /\{\{\s*([a-zA-Z_][a-zA-Z0-9_.-]{0,63})\s*(?:\|\s*([^}]{0,200}?))?\s*\}\}/g;
const UNSUB_TAG_RE = /\{\{\s*unsubscribe_url\s*(\|[^}]*)?\}\}/;
const ADDRESS_TAG_RE = /\{\{\s*postal_address\s*(\|[^}]*)?\}\}/;
const WEB_TAG_RE = /\{\{\s*web_version_url\s*(\|[^}]*)?\}\}/;

export interface MergeContext {
  email: string;
  name: string;
  fields: Record<string, unknown>;
  unsubscribeUrl: string;
  postalAddress: string;
  listName: string;
  /** Tracked link addresses by index, when click tracking is on. */
  clickUrls?: string[];
  /** The person's own web version of the message ({{ web_version_url }}). */
  webVersionUrl?: string;
}

export interface Content {
  subject: string;
  html: string;
  text: string;
}

export function escapeHtml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function lookup(key: string, ctx: MergeContext): string {
  const k = key.toLowerCase();
  if (k === 'email') return ctx.email;
  if (k === 'name') return ctx.name;
  if (k === 'first_name') return ctx.name.trim().split(/\s+/)[0] ?? '';
  if (k === 'unsubscribe_url') return ctx.unsubscribeUrl;
  if (k === 'postal_address') return ctx.postalAddress;
  if (k === 'list_name') return ctx.listName;
  if (k === 'web_version_url') return ctx.webVersionUrl ?? '';
  const click = /^__click_(\d+)$/.exec(k);
  if (click) return ctx.clickUrls?.[Number(click[1])] ?? '';
  const field = k.startsWith('fields.') ? key.slice('fields.'.length) : key;
  const value = ctx.fields[field] ?? ctx.fields[field.toLowerCase()];
  if (value === null || value === undefined) return '';
  return typeof value === 'string' ? value : typeof value === 'number' || typeof value === 'boolean' ? String(value) : '';
}

export function merge(template: string, ctx: MergeContext, mode: 'html' | 'text' | 'header'): string {
  return template.replace(TAG_RE, (_all, key: string, fallback: string | undefined) => {
    let value = lookup(key, ctx);
    if (!value.trim() && fallback !== undefined) value = fallback.trim();
    if (mode === 'html') return escapeHtml(value);
    if (mode === 'header') return value.replace(/[\r\n]+/g, ' ');
    return value;
  });
}

/** Tags in a template that are not known names or custom fields seen in the list; for the preview's warnings. */
export function mergeTags(template: string): string[] {
  const out = new Set<string>();
  for (const match of template.matchAll(TAG_RE)) out.add((match[1] ?? '').toLowerCase());
  return [...out];
}

// v:roundrect: the Outlook copy of a designer button links to the same address.
const HREF_RE = /(<(?:a|v:roundrect)\b[^>]*?\bhref\s*=\s*)(["'])(https?:\/\/[^"'\s<>]+)\2/gi;

/**
 * Links that click tracking would rewrite: plain http(s) links in the HTML.
 * Links containing merge fields are personal and are left alone.
 */
export function trackableLinks(html: string): string[] {
  const seen: string[] = [];
  for (const match of html.matchAll(HREF_RE)) {
    const url = decodeEntities(match[3] ?? '');
    if (url.includes('{{') || seen.includes(url)) continue;
    seen.push(url);
  }
  return seen.slice(0, 200);
}

function decodeEntities(value: string): string {
  return value.replace(/&amp;/g, '&');
}

/** Replaces each trackable link with a merge tag that resolves to that recipient's tracked address. */
export function withTrackedLinks(html: string, links: readonly string[]): string {
  return html.replace(HREF_RE, (all, prefix: string, quote: string, raw: string) => {
    const index = links.indexOf(decodeEntities(raw));
    if (index === -1) return all;
    return `${prefix}${quote}{{__click_${index}}}${quote}`;
  });
}

/**
 * Every message gets a visible unsubscribe link and the postal address. When
 * the template already places them, nothing is added.
 */
export function withFooter(content: Content): Content {
  let { html, text } = content;
  const htmlNeedsLink = !UNSUB_TAG_RE.test(html);
  const htmlNeedsAddress = !ADDRESS_TAG_RE.test(html);
  if (htmlNeedsLink || htmlNeedsAddress) {
    const parts: string[] = [];
    if (htmlNeedsLink) {
      parts.push('You are receiving this because you subscribed to {{list_name}}. <a href="{{unsubscribe_url}}">Unsubscribe</a>');
    }
    if (htmlNeedsAddress) parts.push('{{postal_address}}');
    const footer = `<p style="margin:24px 0 0;font-size:12px;line-height:1.5;color:#6b7280">${parts.join('<br>')}</p>`;
    html = /<\/body>/i.test(html) ? html.replace(/<\/body>/i, `${footer}</body>`) : `${html}\n${footer}`;
  }
  const textNeedsLink = !UNSUB_TAG_RE.test(text);
  const textNeedsAddress = !ADDRESS_TAG_RE.test(text);
  if (textNeedsLink || textNeedsAddress) {
    const lines = ['', '--'];
    if (textNeedsLink) lines.push('You are receiving this because you subscribed to {{list_name}}.', 'Unsubscribe: {{unsubscribe_url}}');
    if (textNeedsAddress) lines.push('{{postal_address}}');
    text = `${text.replace(/\s+$/, '')}\n${lines.join('\n')}\n`;
  }
  return { subject: content.subject, html, text };
}

/** A plain-text part for campaigns written only in HTML. */
export function htmlToText(html: string): string {
  return html
    .replace(/<(script|style|head)[\s\S]*?<\/\1>/gi, '')
    // Outlook-only copies (the designer's button fallback) would repeat the text.
    .replace(/<!--\[if mso\]>[\s\S]*?<!\[endif\]-->/gi, '')
    .replace(/<a\b[^>]*href\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi, (_m, href: string, label: string) => `${label} (${href})`)
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|h[1-6]|li|tr)>/gi, '\n\n')
    .replace(/<li[^>]*>/gi, '- ')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export interface RenderOptions {
  /** Click tracking: the links of the campaign, in index order. */
  links?: readonly string[];
  /** Open tracking: address of the 1x1 image. */
  openPixelUrl?: string;
  /** Put a "View in browser" line at the top, unless the message already places {{ web_version_url }}. */
  webVersionLine?: boolean;
}

/** Ends the hidden preview text block that lib/prepare.ts puts first in the HTML. */
export const PREHEADER_END = '<!--/rexo-preheader-->';

/** Adds the "View in browser" line at the top of both parts, where the message has no web version link of its own. */
export function withWebVersionLine(content: Content): Content {
  let { html, text } = content;
  if (!WEB_TAG_RE.test(html)) {
    const line =
      '<p style="margin:0 0 16px;font-size:12px;line-height:1.5;color:#6b7280;text-align:center"><a href="{{web_version_url}}" style="color:#6b7280">View in browser</a></p>';
    // After the hidden preview text (lib/prepare.ts), so the inbox still shows that first.
    html = html.includes(PREHEADER_END)
      ? html.replace(PREHEADER_END, (end) => `${end}${line}`)
      : /<body\b[^>]*>/i.test(html)
        ? html.replace(/<body\b[^>]*>/i, (tag) => `${tag}${line}`)
        : `${line}\n${html}`;
  }
  if (!WEB_TAG_RE.test(text)) text = `View in browser: {{web_version_url}}\n\n${text}`;
  return { subject: content.subject, html, text };
}

/** The message one subscriber receives. */
export function renderFor(content: Content, ctx: MergeContext, options: RenderOptions = {}): Content {
  let source: Content = { ...content, text: content.text.trim() ? content.text : htmlToText(content.html) };
  if (options.webVersionLine && ctx.webVersionUrl) source = withWebVersionLine(source);
  const base = withFooter(source);
  let html = base.html;
  if (options.links?.length) html = withTrackedLinks(html, options.links);
  let renderedHtml = merge(html, ctx, 'html');
  if (options.openPixelUrl) {
    const pixel = `<img src="${escapeHtml(options.openPixelUrl)}" width="1" height="1" alt="" style="display:block;width:1px;height:1px;border:0">`;
    renderedHtml = /<\/body>/i.test(renderedHtml) ? renderedHtml.replace(/<\/body>/i, `${pixel}</body>`) : `${renderedHtml}${pixel}`;
  }
  return {
    subject: merge(base.subject, ctx, 'header'),
    html: renderedHtml,
    text: merge(base.text, { ...ctx, clickUrls: undefined }, 'text'),
  };
}
