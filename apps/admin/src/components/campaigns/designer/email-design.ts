/**
 * The email designer's document (EmailDesign) and its renderer.
 *
 * KEEP IN SYNC: this file exists three times, byte for byte, at
 *   apps/api/src/campaigns/lib/email-design.ts
 *   apps/admin/src/components/campaigns/designer/email-design.ts
 *   apps/webmail/src/components/mail-rules/designer/email-design.ts
 * because each app is built on its own (separate Docker contexts) and the
 * repository has no shared package. A unit test in the API fails when the
 * copies differ. Edit one, then copy it over the others.
 *
 * Two kinds of design use it (DesignOptions.kind):
 *   'campaign' (the default): campaign messages and templates. Always ends
 *     with the footer (unsubscribe link and postal address).
 *   'reply': an automatic reply made in webmail. No footer and no merge
 *     fields to fill in; it may hold the person's own signature.
 *
 * The admin panel renders the design while someone edits it; the API renders
 * it again on save, so the HTML that is sent is always what this code makes
 * from the stored design, never HTML the browser sent. That is also where
 * the HTML block and rich text are sanitised.
 *
 * The output is email-client HTML: tables, inline styles, a fixed-width
 * centred column that becomes fluid on phones (one small media query, with
 * inline widths as the fallback), buttons with an Outlook (VML) fallback,
 * alt text on images, no scripts, forms, external CSS or web fonts. Merge
 * fields ({{ first_name | there }}) are left as they are for the sending
 * code (lib/render.ts) to fill in and escape per recipient.
 *
 * Pure TypeScript with no imports, so it runs in Node and in the browser.
 */

export const DESIGN_VERSION = 1;

// --- the document ------------------------------------------------------------

export type Align = 'left' | 'center' | 'right';

/** Web-safe font stacks only: email clients do not load web fonts reliably. */
export type FontKey = 'system' | 'arial' | 'helvetica' | 'verdana' | 'tahoma' | 'trebuchet' | 'georgia' | 'courier';

export const FONTS: Record<FontKey, { label: string; stack: string }> = {
  system: { label: 'System sans', stack: "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif" },
  arial: { label: 'Arial', stack: 'Arial, Helvetica, sans-serif' },
  helvetica: { label: 'Helvetica', stack: "'Helvetica Neue', Helvetica, Arial, sans-serif" },
  verdana: { label: 'Verdana', stack: 'Verdana, Geneva, sans-serif' },
  tahoma: { label: 'Tahoma', stack: 'Tahoma, Verdana, Segoe, sans-serif' },
  trebuchet: { label: 'Trebuchet MS', stack: "'Trebuchet MS', 'Lucida Grande', Tahoma, sans-serif" },
  georgia: { label: 'Georgia', stack: "Georgia, 'Times New Roman', Times, serif" },
  courier: { label: 'Courier New', stack: "'Courier New', Courier, monospace" },
};

/** Settings for the whole message. Colours are #rrggbb. */
export interface DesignStyle {
  /** Around the message. */
  pageBackground: string;
  /** Behind the message column. */
  contentBackground: string;
  /** Width of the message column in pixels, 480 to 720. Phones get the full screen width. */
  contentWidth: number;
  fontFamily: FontKey;
  /** Body text size in pixels, 13 to 20. */
  fontSize: number;
  textColor: string;
  headingColor: string;
  linkColor: string;
  buttonColor: string;
  buttonTextColor: string;
  /** Corner radius of buttons in pixels, 0 to 30. */
  buttonRadius: number;
  /** Space left and right inside the message column, 0 to 60 pixels. */
  padding: number;
  /** The line mail apps show after the subject in the inbox. Optional. */
  preheader: string;
}

/** Every block has an id (unique in the design), its own vertical spacing and an optional background. */
export interface BlockBase {
  id: string;
  /** Pixels, 0 to 96. */
  paddingTop: number;
  paddingBottom: number;
  /** '' for none (the message background shows), otherwise #rrggbb. */
  background: string;
}

export interface HeadingBlock extends BlockBase {
  type: 'heading';
  /** Plain text; line breaks are kept. Merge fields allowed. */
  text: string;
  level: 1 | 2 | 3;
  align: Align;
  /** '' uses the style's heading colour. */
  color: string;
}

export interface TextBlock extends BlockBase {
  type: 'text';
  /** Rich text: p, br, strong, em, u, s, a[href], ul, ol, li. Anything else is removed. */
  html: string;
  align: Align;
}

export interface ImageBlock extends BlockBase {
  type: 'image';
  /** http(s) address of the image; an image without one is left out. */
  src: string;
  alt: string;
  /** Percent of the available width, 10 to 100. */
  width: number;
  /** Optional link; http, https, mailto, tel or a merge field. */
  link: string;
  align: Align;
}

export interface ButtonBlock extends BlockBase {
  type: 'button';
  label: string;
  url: string;
  align: Align;
  /** '' uses the style's button colours and radius (-1). */
  color: string;
  textColor: string;
  radius: number;
  fullWidth: boolean;
}

export interface DividerBlock extends BlockBase {
  type: 'divider';
  color: string;
  /** 1 to 8 pixels. */
  thickness: number;
  /** Percent, 10 to 100. */
  width: number;
}

export interface SpacerBlock extends BlockBase {
  type: 'spacer';
  /** 4 to 160 pixels. */
  height: number;
}

/** Blocks that may sit inside a column. */
export type ColumnChild = HeadingBlock | TextBlock | ImageBlock | ButtonBlock | DividerBlock | SpacerBlock | SocialBlock | QuoteBlock | HtmlBlock;

export interface ColumnsBlock extends BlockBase {
  type: 'columns';
  /** Two or three columns, each a list of blocks. They stack on phones. */
  columns: ColumnChild[][];
  /** Two columns only: equal, or one twice as wide as the other. */
  layout: 'equal' | 'wide-left' | 'wide-right';
  /** Space between columns, 0 to 48 pixels. */
  gap: number;
}

export interface ImageTextBlock extends BlockBase {
  type: 'imageText';
  src: string;
  alt: string;
  link: string;
  imageSide: 'left' | 'right';
  /** Percent of the row the image takes, 25 to 60. */
  imageWidth: number;
  /** Rich text, as in TextBlock. */
  html: string;
  verticalAlign: 'top' | 'middle';
}

export type SocialNetwork =
  | 'website'
  | 'email'
  | 'x'
  | 'bluesky'
  | 'mastodon'
  | 'threads'
  | 'facebook'
  | 'instagram'
  | 'linkedin'
  | 'youtube'
  | 'tiktok'
  | 'pinterest'
  | 'github';

/** Names and the short marks used on round badges. Plain letters, no logos. */
export const SOCIAL_NETWORKS: Record<SocialNetwork, { label: string; mark: string }> = {
  website: { label: 'Website', mark: 'www' },
  email: { label: 'Email', mark: '@' },
  x: { label: 'X', mark: 'X' },
  bluesky: { label: 'Bluesky', mark: 'Bs' },
  mastodon: { label: 'Mastodon', mark: 'M' },
  threads: { label: 'Threads', mark: 'Th' },
  facebook: { label: 'Facebook', mark: 'f' },
  instagram: { label: 'Instagram', mark: 'IG' },
  linkedin: { label: 'LinkedIn', mark: 'in' },
  youtube: { label: 'YouTube', mark: 'YT' },
  tiktok: { label: 'TikTok', mark: 'TT' },
  pinterest: { label: 'Pinterest', mark: 'P' },
  github: { label: 'GitHub', mark: 'GH' },
};

export interface SocialBlock extends BlockBase {
  type: 'social';
  links: { network: SocialNetwork; url: string }[];
  /** Round badges with short letters, or the networks' names as text links. */
  look: 'badges' | 'text';
  align: Align;
  /** '' uses the text colour. */
  color: string;
}

export interface QuoteBlock extends BlockBase {
  type: 'quote';
  /** Plain text; line breaks kept. */
  text: string;
  /** Who said it; optional. */
  cite: string;
  /** '' uses the link colour. */
  accent: string;
}

export interface HtmlBlock extends BlockBase {
  type: 'html';
  /** Your own HTML. Scripts, forms, event handlers, unsafe links and styles are removed. */
  html: string;
}

/** Always present, always last: the unsubscribe link and the list's postal address. */
export interface FooterBlock extends BlockBase {
  type: 'footer';
  /** Rich text shown above the address. Merge fields allowed. */
  html: string;
  unsubscribeLabel: string;
  align: Align;
  /** '' for the default grey. */
  color: string;
}

/** Automatic replies only: the person's saved HTML signature, copied in. Cleaned like the HTML block. */
export interface SignatureBlock extends BlockBase {
  type: 'signature';
  html: string;
}

export type Block =
  | SignatureBlock
  | HeadingBlock
  | TextBlock
  | ImageBlock
  | ButtonBlock
  | DividerBlock
  | SpacerBlock
  | ColumnsBlock
  | ImageTextBlock
  | SocialBlock
  | QuoteBlock
  | HtmlBlock
  | FooterBlock;

export type BlockType = Block['type'];

/**
 * A message made in the designer. Stored as JSON with the campaign or
 * template (`design`); `html` stays what is sent.
 */
export interface EmailDesign {
  version: 1;
  style: DesignStyle;
  /** Top to bottom. The footer block is always the last one. */
  blocks: Block[];
}

/** What a design is for: see the top of this file. */
export type DesignKind = 'campaign' | 'reply';

export interface DesignOptions {
  /** 'campaign' when left out. */
  kind?: DesignKind;
}

export const BLOCK_TYPES: BlockType[] = ['heading', 'text', 'image', 'button', 'divider', 'spacer', 'columns', 'imageText', 'social', 'quote', 'html', 'footer', 'signature'];
export const COLUMN_CHILD_TYPES: BlockType[] = ['heading', 'text', 'image', 'button', 'divider', 'spacer', 'social', 'quote', 'html'];

export const LIMITS = {
  blocks: 200,
  text: 20_000,
  html: 40_000,
  heading: 500,
  url: 2_000,
  alt: 300,
  label: 120,
  socialLinks: 12,
  /** The whole design as JSON. */
  json: 90_000,
} as const;

export const MUTED = '#6b7280';

export function defaultStyle(): DesignStyle {
  return {
    pageBackground: '#f3f5f8',
    contentBackground: '#ffffff',
    contentWidth: 600,
    fontFamily: 'system',
    fontSize: 16,
    textColor: '#1f2937',
    headingColor: '#0f1626',
    linkColor: '#1f5bff',
    buttonColor: '#1f5bff',
    buttonTextColor: '#ffffff',
    buttonRadius: 8,
    padding: 32,
    preheader: '',
  };
}

const BASE = { paddingTop: 12, paddingBottom: 12, background: '' };

/** A new block of a type with sensible content. `id` must be unique in the design. */
export function newBlock(type: BlockType, id: string): Block {
  switch (type) {
    case 'heading':
      return { id, type, ...BASE, text: 'A clear headline', level: 1, align: 'left', color: '' };
    case 'text':
      return { id, type, ...BASE, html: '<p>Write something worth reading. Select text to make it bold, italic or a link.</p>', align: 'left' };
    case 'image':
      return { id, type, ...BASE, src: '', alt: '', width: 100, link: '', align: 'center' };
    case 'button':
      return { id, type, ...BASE, paddingTop: 16, paddingBottom: 16, label: 'Read more', url: '', align: 'left', color: '', textColor: '', radius: -1, fullWidth: false };
    case 'divider':
      return { id, type, ...BASE, color: '#e5e7eb', thickness: 1, width: 100 };
    case 'spacer':
      return { id, type, paddingTop: 0, paddingBottom: 0, background: '', height: 32 };
    case 'columns':
      return { id, type, ...BASE, columns: [[], []], layout: 'equal', gap: 24 };
    case 'imageText':
      return {
        id,
        type,
        ...BASE,
        src: '',
        alt: '',
        link: '',
        imageSide: 'left',
        imageWidth: 40,
        html: '<p><strong>A short title</strong></p><p>A few lines about the picture.</p>',
        verticalAlign: 'middle',
      };
    case 'social':
      return {
        id,
        type,
        ...BASE,
        links: [
          { network: 'website', url: '' },
          { network: 'linkedin', url: '' },
        ],
        look: 'badges',
        align: 'center',
        color: '',
      };
    case 'quote':
      return { id, type, ...BASE, paddingTop: 16, paddingBottom: 16, text: 'Something a customer said about you.', cite: '', accent: '' };
    case 'html':
      return { id, type, ...BASE, html: '<p>Your own HTML.</p>' };
    case 'footer':
      return {
        id,
        type,
        ...BASE,
        paddingTop: 24,
        paddingBottom: 32,
        html: '<p>You are receiving this because you subscribed to {{ list_name }}.</p>',
        unsubscribeLabel: 'Unsubscribe',
        align: 'center',
        color: '',
      };
    case 'signature':
      return { id, type, ...BASE, html: '' };
  }
}

export function emptyDesign(footerId = 'footer'): EmailDesign {
  return { version: 1, style: defaultStyle(), blocks: [newBlock('footer', footerId)] };
}

/** A new automatic reply: a heading, a few lines and the person's signature. */
export function emptyReplyDesign(): EmailDesign {
  return {
    version: 1,
    style: defaultStyle(),
    blocks: [
      { ...(newBlock('heading', 'heading') as HeadingBlock), text: 'Thanks for your message', level: 2 },
      { ...(newBlock('text', 'text') as TextBlock), html: '<p>I am away at the moment and will reply when I am back.</p>' },
      newBlock('signature', 'signature'),
    ],
  };
}

// --- reading untrusted JSON --------------------------------------------------

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function str(value: unknown, max: number, fallback = ''): string {
  return typeof value === 'string' ? value.slice(0, max) : fallback;
}

function int(value: unknown, min: number, max: number, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.round(value)));
}

function oneOf<T extends string | number>(value: unknown, options: readonly T[], fallback: T): T {
  return options.includes(value as T) ? (value as T) : fallback;
}

/** '#rgb' or '#rrggbb' as lowercase '#rrggbb'; anything else gives the fallback. */
export function cleanColor(value: unknown, fallback: string): string {
  if (typeof value !== 'string') return fallback;
  const v = value.trim().toLowerCase();
  if (/^#[0-9a-f]{6}$/.test(v)) return v;
  const short = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/.exec(v);
  if (short) return `#${short[1]}${short[1]}${short[2]}${short[2]}${short[3]}${short[3]}`;
  return fallback;
}

const ALIGNS: readonly Align[] = ['left', 'center', 'right'];

/** True when the value looks like a stored design at all (an object with a list of blocks). */
export function isDesign(value: unknown): boolean {
  return isRecord(value) && Array.isArray(value.blocks);
}

/**
 * Turns any JSON into a valid design: unknown blocks and fields are dropped,
 * numbers clamped, colours checked, strings cut to their limits, ids made
 * unique, and exactly one footer kept, at the end. Text is not escaped here;
 * the renderer does that. Safe to run on a design that is already valid
 * (it comes back equal).
 *
 * For kind 'reply' there is no footer (any is dropped) and signature blocks
 * are kept; for campaigns signature blocks are dropped.
 */
export function normalizeDesign(input: unknown, options: DesignOptions = {}): EmailDesign {
  const reply = options.kind === 'reply';
  const source = isRecord(input) ? input : {};
  const rawStyle = isRecord(source.style) ? source.style : {};
  const d = defaultStyle();
  const style: DesignStyle = {
    pageBackground: cleanColor(rawStyle.pageBackground, d.pageBackground),
    contentBackground: cleanColor(rawStyle.contentBackground, d.contentBackground),
    contentWidth: int(rawStyle.contentWidth, 480, 720, d.contentWidth),
    fontFamily: oneOf(rawStyle.fontFamily, Object.keys(FONTS) as FontKey[], d.fontFamily),
    fontSize: int(rawStyle.fontSize, 13, 20, d.fontSize),
    textColor: cleanColor(rawStyle.textColor, d.textColor),
    headingColor: cleanColor(rawStyle.headingColor, d.headingColor),
    linkColor: cleanColor(rawStyle.linkColor, d.linkColor),
    buttonColor: cleanColor(rawStyle.buttonColor, d.buttonColor),
    buttonTextColor: cleanColor(rawStyle.buttonTextColor, d.buttonTextColor),
    buttonRadius: int(rawStyle.buttonRadius, 0, 30, d.buttonRadius),
    padding: int(rawStyle.padding, 0, 60, d.padding),
    preheader: str(rawStyle.preheader, 200).replace(/[\r\n]+/g, ' '),
  };

  const seen = new Set<string>();
  let counter = 0;
  let count = 0;
  const uniqueId = (raw: unknown): string => {
    let id = typeof raw === 'string' && /^[A-Za-z0-9_-]{1,40}$/.test(raw) ? raw : '';
    while (!id || seen.has(id)) id = `n${++counter}`;
    seen.add(id);
    return id;
  };

  let footer: FooterBlock | null = null;

  const readBlock = (raw: unknown, inColumn: boolean): Block | null => {
    if (!isRecord(raw) || count >= LIMITS.blocks) return null;
    const type = raw.type;
    if (typeof type !== 'string' || !BLOCK_TYPES.includes(type as BlockType)) return null;
    if (inColumn && !COLUMN_CHILD_TYPES.includes(type as BlockType)) return null;
    if (type === (reply ? 'footer' : 'signature')) return null;
    const fresh = newBlock(type as BlockType, 'x');
    const base = {
      paddingTop: int(raw.paddingTop, 0, 96, fresh.paddingTop),
      paddingBottom: int(raw.paddingBottom, 0, 96, fresh.paddingBottom),
      background: cleanColor(raw.background, ''),
    };
    if (type === 'footer') {
      const f = fresh as FooterBlock;
      if (!footer) {
        footer = {
          id: uniqueId(raw.id),
          type: 'footer',
          ...base,
          html: str(raw.html, LIMITS.text, f.html),
          unsubscribeLabel: str(raw.unsubscribeLabel, LIMITS.label).trim() || f.unsubscribeLabel,
          align: oneOf(raw.align, ALIGNS, f.align),
          color: cleanColor(raw.color, ''),
        };
      }
      return null;
    }
    count++;
    const id = uniqueId(raw.id);
    switch (type) {
      case 'heading':
        return {
          id,
          type,
          ...base,
          text: str(raw.text, LIMITS.heading),
          level: oneOf(raw.level, [1, 2, 3] as const, 1),
          align: oneOf(raw.align, ALIGNS, 'left'),
          color: cleanColor(raw.color, ''),
        };
      case 'text':
        return { id, type, ...base, html: str(raw.html, LIMITS.text), align: oneOf(raw.align, ALIGNS, 'left') };
      case 'image':
        return {
          id,
          type,
          ...base,
          src: str(raw.src, LIMITS.url).trim(),
          alt: str(raw.alt, LIMITS.alt),
          width: int(raw.width, 10, 100, 100),
          link: str(raw.link, LIMITS.url).trim(),
          align: oneOf(raw.align, ALIGNS, 'center'),
        };
      case 'button':
        return {
          id,
          type,
          ...base,
          label: str(raw.label, LIMITS.label),
          url: str(raw.url, LIMITS.url).trim(),
          align: oneOf(raw.align, ALIGNS, 'left'),
          color: cleanColor(raw.color, ''),
          textColor: cleanColor(raw.textColor, ''),
          radius: raw.radius === -1 ? -1 : int(raw.radius, 0, 30, -1),
          fullWidth: raw.fullWidth === true,
        };
      case 'divider':
        return {
          id,
          type,
          ...base,
          color: cleanColor(raw.color, '#e5e7eb'),
          thickness: int(raw.thickness, 1, 8, 1),
          width: int(raw.width, 10, 100, 100),
        };
      case 'spacer':
        return { id, type, ...base, height: int(raw.height, 4, 160, 32) };
      case 'columns': {
        const rawColumns = Array.isArray(raw.columns) ? raw.columns.slice(0, 3) : [];
        while (rawColumns.length < 2) rawColumns.push([]);
        const columns = rawColumns.map((column) =>
          (Array.isArray(column) ? column : []).map((child) => readBlock(child, true)).filter((b): b is ColumnChild => b !== null),
        );
        return {
          id,
          type,
          ...base,
          columns,
          layout: columns.length === 2 ? oneOf(raw.layout, ['equal', 'wide-left', 'wide-right'] as const, 'equal') : 'equal',
          gap: int(raw.gap, 0, 48, 24),
        };
      }
      case 'imageText':
        return {
          id,
          type,
          ...base,
          src: str(raw.src, LIMITS.url).trim(),
          alt: str(raw.alt, LIMITS.alt),
          link: str(raw.link, LIMITS.url).trim(),
          imageSide: oneOf(raw.imageSide, ['left', 'right'] as const, 'left'),
          imageWidth: int(raw.imageWidth, 25, 60, 40),
          html: str(raw.html, LIMITS.text),
          verticalAlign: oneOf(raw.verticalAlign, ['top', 'middle'] as const, 'middle'),
        };
      case 'social': {
        const links = (Array.isArray(raw.links) ? raw.links : [])
          .filter(isRecord)
          .slice(0, LIMITS.socialLinks)
          .map((l) => ({ network: oneOf(l.network, Object.keys(SOCIAL_NETWORKS) as SocialNetwork[], 'website'), url: str(l.url, LIMITS.url).trim() }));
        return { id, type, ...base, links, look: oneOf(raw.look, ['badges', 'text'] as const, 'badges'), align: oneOf(raw.align, ALIGNS, 'center'), color: cleanColor(raw.color, '') };
      }
      case 'quote':
        return { id, type, ...base, text: str(raw.text, LIMITS.text), cite: str(raw.cite, LIMITS.label), accent: cleanColor(raw.accent, '') };
      case 'html':
        return { id, type, ...base, html: str(raw.html, LIMITS.html) };
      case 'signature':
        return { id, type, ...base, html: str(raw.html, LIMITS.html) };
      default:
        return null;
    }
  };

  const blocks = (Array.isArray(source.blocks) ? source.blocks : []).map((b) => readBlock(b, false)).filter((b): b is Block => b !== null);
  if (reply) return { version: 1, style, blocks };
  const kept: FooterBlock = footer ?? { ...(newBlock('footer', 'x') as FooterBlock), id: uniqueId('footer') };
  blocks.push(kept);
  return { version: 1, style, blocks };
}

// --- escaping and addresses --------------------------------------------------

/** The sending code's merge-tag pattern (lib/render.ts TAG_RE). */
const MERGE_TAG_RE = /\{\{\s*[a-zA-Z_][a-zA-Z0-9_.-]{0,63}\s*(?:\|\s*[^}]{0,200}?)?\s*\}\}/g;

function escapePlain(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/**
 * Escapes text for HTML but keeps merge fields as they are, so the sending
 * code can fill them in (and escape the value) per recipient. A tag whose
 * default contains < > or " is escaped like any other text.
 */
export function escapeText(value: string): string {
  let out = '';
  let last = 0;
  for (const match of value.matchAll(MERGE_TAG_RE)) {
    const index = match.index ?? 0;
    out += escapePlain(value.slice(last, index));
    out += /[<>"]/.test(match[0]) ? escapePlain(match[0]) : match[0];
    last = index + match[0].length;
  }
  return out + escapePlain(value.slice(last));
}

function escapeMultiline(value: string): string {
  return escapeText(value.replace(/\r\n?/g, '\n')).replace(/\n/g, '<br>');
}

/** For attribute values: quotes and angle brackets escaped, existing entities kept. */
function escapeAttr(value: string): string {
  return value
    .replace(/&(?!(?:#\d{1,7}|#x[0-9a-fA-F]{1,6}|[a-zA-Z][a-zA-Z0-9]{1,31});)/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

const URL_MERGE_TAG = /\{\{\s*[a-zA-Z_][a-zA-Z0-9_.-]{0,63}\s*(?:\|[^}<>"'`]{0,200})?\}\}/g;

function hasControlChars(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code < 32 || code === 127) return true;
  }
  return false;
}

/**
 * A link address that is safe to put in a message, or '' when it is not:
 * http(s) with a host, mailto:, tel:, or a merge field such as
 * {{ unsubscribe_url }}. http(s) addresses may contain merge fields
 * (https://example.com/?ref={{ email }}). Everything else, including
 * javascript: and data:, gives ''.
 */
export function safeUrl(value: string): string {
  const url = value.trim();
  if (!url || url.length > LIMITS.url) return '';
  if (/^\{\{[^{}]*\}\}$/.test(url)) return url.replace(URL_MERGE_TAG, '') === '' ? url : '';
  const plain = url.replace(URL_MERGE_TAG, 'x');
  if (/[\s<>"'`{}\\]/.test(plain) || hasControlChars(plain)) return '';
  if (/^https?:\/\/[^/?#@]+/i.test(plain)) return url;
  if (/^mailto:[^:]+@[^:]+$/i.test(plain)) return url;
  if (/^tel:\+?[0-9().-]{3,40}$/i.test(plain)) return url;
  return '';
}

/** An image address recipients can load: http(s) only, no merge fields. */
export function safeImageSrc(value: string): string {
  const url = value.trim();
  if (!url || url.length > LIMITS.url) return '';
  if (/[\s<>"'`{}\\]/.test(url) || hasControlChars(url)) return '';
  return /^https?:\/\/[^/?#@]+/i.test(url) ? url : '';
}

// --- the HTML sanitiser -------------------------------------------------------

const VOID_TAGS = new Set(['br', 'hr', 'img', 'col']);
/**
 * Removed together with everything inside them. Void elements (embed, frame,
 * input...) are not listed: they have no end tag, and simply being left out
 * of the allowlist removes them.
 */
const DROP_WITH_CONTENT = new Set([
  'script',
  'style',
  'iframe',
  'frameset',
  'object',
  'applet',
  'noscript',
  'template',
  'textarea',
  'select',
  'svg',
  'math',
  'title',
  'head',
  'audio',
  'video',
  'canvas',
  'button',
  'xml',
]);
const BLOCK_TAGS = new Set([
  'a',
  'abbr',
  'b',
  'blockquote',
  'br',
  'caption',
  'center',
  'code',
  'col',
  'colgroup',
  'div',
  'em',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'hr',
  'i',
  'img',
  'li',
  'ol',
  'p',
  'pre',
  's',
  'small',
  'span',
  'strong',
  'sub',
  'sup',
  'table',
  'tbody',
  'td',
  'tfoot',
  'th',
  'thead',
  'tr',
  'u',
  'ul',
]);
/** Rich text: what the designer's text editor makes, with near relatives mapped onto it. */
const INLINE_MAP: Record<string, string> = {
  p: 'p',
  div: 'p',
  h1: 'p',
  h2: 'p',
  h3: 'p',
  h4: 'p',
  h5: 'p',
  h6: 'p',
  blockquote: 'p',
  br: 'br',
  strong: 'strong',
  b: 'strong',
  em: 'em',
  i: 'em',
  u: 'u',
  s: 's',
  strike: 's',
  a: 'a',
  ul: 'ul',
  ol: 'ol',
  li: 'li',
};

const STYLE_PROPS =
  /^(color|background|background-color|border|border-(top|right|bottom|left)(-(color|style|width))?|border-(color|style|width|radius|collapse|spacing)|margin(-(top|right|bottom|left))?|padding(-(top|right|bottom|left))?|font|font-(family|size|style|weight|variant)|text-(align|decoration|transform|indent)|line-height|letter-spacing|word-spacing|width|min-width|max-width|height|min-height|max-height|vertical-align|display|table-layout|white-space|word-break|word-wrap|overflow-wrap|list-style|list-style-type|list-style-position|direction|opacity|mso-[a-z-]+)$/;

/** Keeps declarations that cannot load anything or run anything. */
export function sanitizeStyle(value: string): string {
  const out: string[] = [];
  for (const declaration of value.split(';')) {
    const colon = declaration.indexOf(':');
    if (colon === -1) continue;
    const prop = declaration.slice(0, colon).trim().toLowerCase();
    const val = declaration.slice(colon + 1).trim();
    if (!STYLE_PROPS.test(prop) || !val || val.length > 200) continue;
    if (/[&\\<>"@]|\/\*|url|expression|javascript|behavio|binding|import/i.test(val)) continue;
    if (/\(/.test(val.replace(/rgba?\(\s*[\d.%\s,/]+\)/gi, ''))) continue;
    out.push(`${prop}:${val}`);
  }
  return out.join(';');
}

function attrValue(raw: string): string {
  if (raw.startsWith('"') || raw.startsWith("'")) return raw.slice(1, -1);
  return raw;
}

const ATTR_RE = /([^\s"'>/=]+)(?:\s*=\s*("[^"]*"|'[^']*'|[^\s"'=<>`]+))?/g;
const TOKEN_RE =
  /<!--[\s\S]*?(?:-->|$)|<!\[CDATA\[[\s\S]*?(?:\]\]>|$)|<![^>]*>?|<\?[^>]*>?|<\/([a-zA-Z][a-zA-Z0-9:-]*)\s*>|<([a-zA-Z][a-zA-Z0-9:-]*)((?:\s+[^\s"'>/=]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))?)*)\s*\/?>/g;

function blockAttributes(tag: string, rawAttrs: string): string {
  const out: string[] = [];
  for (const match of rawAttrs.matchAll(ATTR_RE)) {
    const name = (match[1] ?? '').toLowerCase();
    const value = match[2] === undefined ? '' : attrValue(match[2]);
    let keep: string | null = null;
    switch (name) {
      case 'style':
        keep = sanitizeStyle(value) || null;
        break;
      case 'href':
        if (tag === 'a') keep = safeUrl(value) || null;
        break;
      case 'src':
        if (tag === 'img') keep = safeImageSrc(value) || null;
        break;
      case 'alt':
      case 'title':
        keep = value.slice(0, LIMITS.alt);
        break;
      case 'target':
        keep = tag === 'a' && value === '_blank' ? value : null;
        break;
      case 'width':
      case 'height':
      case 'border':
      case 'cellpadding':
      case 'cellspacing':
      case 'colspan':
      case 'rowspan':
        keep = /^\d{1,4}%?$/.test(value) ? value : null;
        break;
      case 'align':
        keep = /^(left|center|right|justify)$/i.test(value) ? value.toLowerCase() : null;
        break;
      case 'valign':
        keep = /^(top|middle|bottom|baseline)$/i.test(value) ? value.toLowerCase() : null;
        break;
      case 'bgcolor':
        keep = /^(#[0-9a-f]{3}|#[0-9a-f]{6}|[a-z]{3,20})$/i.test(value) ? value : null;
        break;
      case 'role':
        keep = value === 'presentation' ? value : null;
        break;
      case 'dir':
        keep = /^(ltr|rtl|auto)$/.test(value) ? value : null;
        break;
      case 'lang':
        keep = /^[a-zA-Z]{2,3}(-[a-zA-Z0-9]{2,8})*$/.test(value) ? value : null;
        break;
      default:
        keep = null;
    }
    if (keep !== null) out.push(` ${name}="${escapeAttr(keep)}"`);
  }
  if (tag === 'img' && !out.some((a) => a.startsWith(' alt='))) out.push(' alt=""');
  return out.join('');
}

function escapeLooseText(text: string): string {
  return text.replace(/&(?!(?:#\d{1,7}|#x[0-9a-fA-F]{1,6}|[a-zA-Z][a-zA-Z0-9]{1,31});)/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** Styles the renderer gives rich-text elements, so text looks the same in every mail app. */
export interface TextLook {
  fontFamily: string;
  fontSize: number;
  color: string;
  linkColor: string;
  align: Align;
}

function inlineStyle(tag: string, first: boolean, look: TextLook): string {
  const top = first ? 0 : Math.round(look.fontSize * 0.9);
  switch (tag) {
    case 'p':
      return `margin:${top}px 0 0;font-family:${look.fontFamily};font-size:${look.fontSize}px;line-height:1.6;color:${look.color};text-align:${look.align}`;
    case 'ul':
    case 'ol':
      return `margin:${top}px 0 0;padding:0 0 0 24px;font-family:${look.fontFamily};font-size:${look.fontSize}px;line-height:1.6;color:${look.color};text-align:left;list-style-type:${tag === 'ul' ? 'disc' : 'decimal'}`;
    case 'li':
      return 'margin:0 0 4px';
    case 'a':
      return `color:${look.linkColor};text-decoration:underline`;
    case 'strong':
      return 'font-weight:700';
    case 'em':
      return 'font-style:italic';
    case 'u':
      return 'text-decoration:underline';
    case 's':
      return 'text-decoration:line-through';
    default:
      return '';
  }
}

/**
 * Cleans HTML against an allowlist.
 *
 * mode 'block' (the HTML block): layout and text tags, with only harmless
 * attributes; links must pass safeUrl, images safeImageSrc, styles
 * sanitizeStyle. Scripts, styles, frames, forms, comments and event
 * handlers go.
 *
 * mode 'inline' (rich text): only p, br, strong, em, u, s, a, ul, ol, li,
 * every attribute but a link's address dropped, and the renderer's own
 * inline styles added (pass `look`).
 *
 * Tags are balanced: whatever is left open is closed at the end, so a
 * fragment cannot break the layout around it.
 */
export function sanitizeHtml(html: string, mode: 'block' | 'inline', look?: TextLook): string {
  return mode === 'inline' ? sanitizeInline(html, look) : sanitizeBlock(html);
}

/** Splits HTML into text runs and tags; comments, doctypes and dropped elements never reach `onTag`. */
function walk(html: string, onText: (text: string) => void, onTag: (name: string, closing: boolean, attrs: string) => void): void {
  let dropUntil: string | null = null;
  let last = 0;
  for (const match of html.matchAll(TOKEN_RE)) {
    const index = match.index ?? 0;
    if (!dropUntil && index > last) onText(html.slice(last, index));
    last = index + match[0].length;
    const closing = match[1]?.toLowerCase();
    const opening = match[2]?.toLowerCase();
    if (dropUntil) {
      if (closing === dropUntil) dropUntil = null;
      continue;
    }
    if (closing) onTag(closing, true, '');
    else if (opening) {
      if (DROP_WITH_CONTENT.has(opening)) {
        if (!/\/>$/.test(match[0])) dropUntil = opening;
        continue;
      }
      onTag(opening, false, match[3] ?? '');
    }
    // Anything else is a comment, doctype or processing instruction: dropped.
  }
  if (!dropUntil && last < html.length) onText(html.slice(last));
}

function sanitizeBlock(html: string): string {
  const out: string[] = [];
  const stack: string[] = [];
  walk(
    html,
    (text) => out.push(escapeLooseText(text)),
    (name, closing, attrs) => {
      if (!BLOCK_TAGS.has(name)) return;
      if (closing) {
        const at = VOID_TAGS.has(name) ? -1 : stack.lastIndexOf(name);
        if (at === -1) return;
        while (stack.length > at) out.push(`</${stack.pop() as string}>`);
        return;
      }
      out.push(`<${name}${blockAttributes(name, attrs)}>`);
      if (!VOID_TAGS.has(name)) stack.push(name);
    },
  );
  while (stack.length > 0) out.push(`</${stack.pop() as string}>`);
  return out.join('');
}

function sanitizeInline(html: string, look?: TextLook): string {
  const out: string[] = [];
  const stack: string[] = [];
  let blocks = 0;
  const top = (): string | undefined => stack[stack.length - 1];
  const closeAll = (): void => {
    while (stack.length > 0) out.push(`</${stack.pop() as string}>`);
  };
  const open = (tag: string, attrs = ''): void => {
    let first = false;
    if (stack.length === 0) {
      first = blocks === 0;
      blocks++;
    }
    const style = look ? inlineStyle(tag, first, look) : '';
    out.push(`<${tag}${attrs}${style ? ` style="${escapeAttr(style)}"` : ''}>`);
    stack.push(tag);
  };
  // Text and inline formatting need a paragraph (or a list item) around them.
  const ensureFlow = (): void => {
    if (stack.length === 0) open('p');
    else if (top() === 'ul' || top() === 'ol') open('li');
  };

  walk(
    html,
    (text) => {
      if (stack.length === 0 && !text.trim()) return;
      if ((top() === 'ul' || top() === 'ol') && !text.trim()) return;
      ensureFlow();
      out.push(escapeLooseText(text));
    },
    (name, closing, attrs) => {
      const tag = INLINE_MAP[name];
      if (!tag) return;
      if (closing) {
        if (tag === 'br') return;
        const at = stack.lastIndexOf(tag);
        if (at === -1) return;
        while (stack.length > at) out.push(`</${stack.pop() as string}>`);
        return;
      }
      switch (tag) {
        case 'br':
          if (stack.length > 0 && top() !== 'ul' && top() !== 'ol') out.push('<br>');
          return;
        case 'p':
          // A paragraph inside a list item adds nothing; anywhere else it starts a new top-level paragraph.
          if (stack.includes('li')) return;
          closeAll();
          open('p');
          return;
        case 'ul':
        case 'ol':
          if (!stack.includes('li')) closeAll();
          else if (top() !== 'li') return;
          open(tag);
          return;
        case 'li': {
          const list = Math.max(stack.lastIndexOf('ul'), stack.lastIndexOf('ol'));
          if (list === -1) return;
          while (stack.length > list + 1) out.push(`</${stack.pop() as string}>`);
          open('li');
          return;
        }
        case 'a': {
          const href = /\bhref\s*=\s*("[^"]*"|'[^']*'|[^\s"'=<>`]+)/i.exec(attrs);
          const url = href?.[1] ? safeUrl(attrValue(href[1])) : '';
          if (!url || stack.includes('a')) return; // an unsafe link keeps its text but not the link
          ensureFlow();
          open('a', ` href="${escapeAttr(url)}" target="_blank"`);
          return;
        }
        default:
          ensureFlow();
          open(tag);
      }
    },
  );
  closeAll();
  return out.join('');
}

// --- rendering ----------------------------------------------------------------

interface Ctx {
  style: DesignStyle;
  font: string;
  /** Pixels available to the block's content. */
  width: number;
}

function alignAttr(align: Align): string {
  return align;
}

function headingSize(level: 1 | 2 | 3, base: number): number {
  return level === 1 ? Math.round(base * 1.85) : level === 2 ? Math.round(base * 1.45) : Math.round(base * 1.18);
}

function renderImage(src: string, alt: string, link: string, widthPx: number, percent: number, align: Align): string {
  const url = safeImageSrc(src);
  if (!url) return '';
  const margin = align === 'center' ? 'margin:0 auto' : align === 'right' ? 'margin:0 0 0 auto' : 'margin:0';
  const img = `<img src="${escapeAttr(url)}" alt="${escapeText(alt)}" width="${widthPx}" style="display:block;width:${percent}%;max-width:${widthPx}px;height:auto;border:0;outline:none;text-decoration:none;${margin}">`;
  const href = safeUrl(link);
  return href ? `<a href="${escapeAttr(href)}" target="_blank" style="text-decoration:none">${img}</a>` : img;
}

function renderButton(b: ButtonBlock, ctx: Ctx): string {
  const s = ctx.style;
  const bg = b.color || s.buttonColor;
  const fg = b.textColor || s.buttonTextColor;
  const radius = b.radius >= 0 ? b.radius : s.buttonRadius;
  const label = escapeText(b.label.trim() || 'Button');
  const href = safeUrl(b.url);
  const fontSize = Math.max(14, s.fontSize);
  const height = Math.round(fontSize * 2.75);
  const vmlWidth = b.fullWidth ? ctx.width : Math.min(ctx.width, Math.max(120, Math.round(b.label.length * fontSize * 0.62 + 56)));
  const arc = Math.min(50, Math.round((radius / height) * 100));
  const tableWidth = b.fullWidth ? ' width="100%"' : '';
  const linkStyle = `display:${b.fullWidth ? 'block' : 'inline-block'};padding:${Math.round(fontSize * 0.75)}px ${Math.round(fontSize * 1.5)}px;font-family:${ctx.font};font-size:${fontSize}px;line-height:1.25;font-weight:700;color:${fg};text-decoration:none;text-align:center;border-radius:${radius}px;background-color:${bg};mso-hide:all`;
  const inner = href
    ? `<!--[if mso]><v:roundrect xmlns:v="urn:schemas-microsoft-com:vml" xmlns:w="urn:schemas-microsoft-com:office:word" href="${escapeAttr(href)}" style="height:${height}px;v-text-anchor:middle;width:${vmlWidth}px;" arcsize="${arc}%" stroke="f" fillcolor="${bg}"><w:anchorlock/><center style="color:${fg};font-family:Arial,sans-serif;font-size:${fontSize}px;font-weight:bold;">${label}</center></v:roundrect><![endif]--><!--[if !mso]><!--><a href="${escapeAttr(href)}" target="_blank" style="${linkStyle}">${label}</a><!--<![endif]-->`
    : `<span style="${linkStyle.replace(';mso-hide:all', '')}">${label}</span>`;
  return `<table role="presentation" border="0" cellpadding="0" cellspacing="0"${tableWidth} align="${alignAttr(b.align)}" style="border-collapse:separate;${b.align === 'center' ? 'margin:0 auto' : b.align === 'right' ? 'margin:0 0 0 auto' : 'margin:0'}"><tr><td align="center" bgcolor="${bg}" style="border-radius:${radius}px;background-color:${bg}">${inner}</td></tr></table>`;
}

function renderSocial(b: SocialBlock, ctx: Ctx): string {
  const color = b.color || ctx.style.textColor;
  const links = b.links.map((l) => ({ ...l, href: safeUrl(l.network === 'email' && l.url && !/^mailto:|^\{\{/i.test(l.url) ? `mailto:${l.url}` : l.url) })).filter((l) => l.href);
  if (links.length === 0) return '';
  if (b.look === 'text') {
    const items = links.map(
      (l) => `<a href="${escapeAttr(l.href)}" target="_blank" style="color:${color};text-decoration:underline">${escapeText(SOCIAL_NETWORKS[l.network].label)}</a>`,
    );
    return `<p style="margin:0;font-family:${ctx.font};font-size:${ctx.style.fontSize - 2}px;line-height:1.6;color:${color};text-align:${b.align}">${items.join(' &nbsp;&middot;&nbsp; ')}</p>`;
  }
  const cells = links
    .map((l) => {
      const n = SOCIAL_NETWORKS[l.network];
      return `<td style="padding:0 4px"><a href="${escapeAttr(l.href)}" target="_blank" title="${escapeText(n.label)}" style="display:inline-block;width:36px;height:36px;border-radius:18px;background-color:${color};color:#ffffff;font-family:Arial,Helvetica,sans-serif;font-size:${n.mark.length > 2 ? 11 : 13}px;font-weight:700;line-height:36px;text-align:center;text-decoration:none">${escapeText(n.mark)}</a></td>`;
    })
    .join('');
  const margin = b.align === 'center' ? 'margin:0 auto' : b.align === 'right' ? 'margin:0 0 0 auto' : 'margin:0';
  return `<table role="presentation" border="0" cellpadding="0" cellspacing="0" align="${b.align}" style="${margin}"><tr>${cells}</tr></table>`;
}

function look(ctx: Ctx, align: Align, color?: string, size?: number): TextLook {
  return { fontFamily: ctx.font, fontSize: size ?? ctx.style.fontSize, color: color ?? ctx.style.textColor, linkColor: ctx.style.linkColor, align };
}

/**
 * The inside of one block's cell (not columns): what the designer's canvas
 * shows for it and what the message contains. '' for an image without an
 * address or a social block without links.
 */
export function renderBlockContent(block: Block, style: DesignStyle, width: number): string {
  const ctx: Ctx = { style, font: FONTS[style.fontFamily].stack, width };
  return blockContent(block, ctx);
}

function blockContent(block: Block, ctx: Ctx): string {
  const s = ctx.style;
  switch (block.type) {
    case 'heading': {
      const size = headingSize(block.level, s.fontSize);
      return `<h${block.level} style="margin:0;font-family:${ctx.font};font-size:${size}px;line-height:1.25;font-weight:700;color:${block.color || s.headingColor};text-align:${block.align}">${escapeMultiline(block.text)}</h${block.level}>`;
    }
    case 'text':
      return sanitizeHtml(block.html, 'inline', look(ctx, block.align));
    case 'image': {
      const px = Math.max(16, Math.round((ctx.width * block.width) / 100));
      return renderImage(block.src, block.alt, block.link, px, block.width, block.align);
    }
    case 'button':
      return renderButton(block, ctx);
    case 'divider': {
      const margin = 'margin:0 auto';
      return `<table role="presentation" border="0" cellpadding="0" cellspacing="0" width="${block.width}%" align="center" style="width:${block.width}%;${margin}"><tr><td style="height:0;font-size:0;line-height:0;border-top:${block.thickness}px solid ${block.color}">&nbsp;</td></tr></table>`;
    }
    case 'spacer':
      return `<table role="presentation" border="0" cellpadding="0" cellspacing="0" width="100%"><tr><td height="${block.height}" style="height:${block.height}px;font-size:1px;line-height:${block.height}px">&nbsp;</td></tr></table>`;
    case 'imageText': {
      const gap = 24;
      const imgPct = block.imageWidth;
      const imgPx = Math.max(16, Math.round(((ctx.width - gap) * imgPct) / 100));
      const image = renderImage(block.src, block.alt, block.link, imgPx, 100, 'center') || '&nbsp;';
      const text = sanitizeHtml(block.html, 'inline', look(ctx, 'left'));
      const rtl = block.imageSide === 'right';
      const imageCell = `<td class="rx-col" width="${imgPct}%" valign="${block.verticalAlign}" dir="ltr" style="width:${imgPct}%;${rtl ? `padding:0 0 0 ${gap / 2}px` : `padding:0 ${gap / 2}px 0 0`}">${image}</td>`;
      const textCell = `<td class="rx-col rx-col-next" width="${100 - imgPct}%" valign="${block.verticalAlign}" dir="ltr" style="width:${100 - imgPct}%;${rtl ? `padding:0 ${gap / 2}px 0 0` : `padding:0 0 0 ${gap / 2}px`}">${text}</td>`;
      // The image comes first in the source so it is on top when the columns
      // stack on a phone; dir="rtl" puts it on the right on wider screens.
      return `<table role="presentation" border="0" cellpadding="0" cellspacing="0" width="100%"${rtl ? ' dir="rtl"' : ''}><tr>${imageCell}${textCell}</tr></table>`;
    }
    case 'social':
      return renderSocial(block, ctx);
    case 'quote': {
      const accent = block.accent || s.linkColor;
      const cite = block.cite.trim()
        ? `<p style="margin:10px 0 0;font-family:${ctx.font};font-size:${s.fontSize - 2}px;line-height:1.5;color:${MUTED}">&mdash; ${escapeText(block.cite.trim())}</p>`
        : '';
      return `<table role="presentation" border="0" cellpadding="0" cellspacing="0" width="100%"><tr><td style="border-left:4px solid ${accent};padding:4px 0 4px 18px"><p style="margin:0;font-family:${ctx.font};font-size:${s.fontSize + 2}px;line-height:1.55;font-style:italic;color:${s.textColor}">${escapeMultiline(block.text)}</p>${cite}</td></tr></table>`;
    }
    case 'html':
      return `<div style="font-family:${ctx.font};font-size:${s.fontSize}px;line-height:1.6;color:${s.textColor}">${sanitizeHtml(block.html, 'block')}</div>`;
    case 'signature': {
      const html = sanitizeHtml(block.html, 'block');
      return html.trim() ? `<div style="font-family:${ctx.font};font-size:${s.fontSize}px;line-height:1.6;color:${s.textColor}">${html}</div>` : '';
    }
    case 'footer': {
      const color = block.color || MUTED;
      const size = 13;
      const footerLook: TextLook = { fontFamily: ctx.font, fontSize: size, color, linkColor: color, align: block.align };
      const text = sanitizeHtml(block.html, 'inline', footerLook);
      const line = `margin:${text ? 10 : 0}px 0 0;font-family:${ctx.font};font-size:${size}px;line-height:1.6;color:${color};text-align:${block.align}`;
      return `${text}<p style="${line}">{{ postal_address }}</p><p style="margin:10px 0 0;font-family:${ctx.font};font-size:${size}px;line-height:1.6;color:${color};text-align:${block.align}"><a href="{{ unsubscribe_url }}" target="_blank" style="color:${color};text-decoration:underline">${escapeText(block.unsubscribeLabel.trim() || 'Unsubscribe')}</a></p>`;
    }
    case 'columns':
      return renderColumns(block, ctx);
  }
}

/** Column widths in percent for a columns block. */
export function columnWidths(block: ColumnsBlock): number[] {
  if (block.columns.length === 3) return [33.33, 33.33, 33.34];
  if (block.layout === 'wide-left') return [66.67, 33.33];
  if (block.layout === 'wide-right') return [33.33, 66.67];
  return [50, 50];
}

function renderColumns(block: ColumnsBlock, ctx: Ctx): string {
  const widths = columnWidths(block);
  const n = block.columns.length;
  const half = block.gap / 2;
  const cells = block.columns
    .map((children, i) => {
      const pct = widths[i] ?? 50;
      const colWidth = Math.round(((ctx.width - block.gap * (n - 1)) * pct) / 100);
      const left = i === 0 ? 0 : half;
      const right = i === n - 1 ? 0 : half;
      const rows = children
        .map((child) => {
          const content = blockContent(child, { ...ctx, width: colWidth });
          const bg = child.background ? ` bgcolor="${child.background}"` : '';
          const bgStyle = child.background ? `;background-color:${child.background}` : '';
          const align = 'align' in child ? ` align="${child.align}"` : '';
          return `<tr><td${align}${bg} style="padding:${child.paddingTop}px 0 ${child.paddingBottom}px${bgStyle}">${content}</td></tr>`;
        })
        .join('');
      const body = rows || '<tr><td>&nbsp;</td></tr>';
      return `<td class="rx-col${i > 0 ? ' rx-col-next' : ''}" width="${Math.round(pct)}%" valign="top" style="width:${pct}%;padding:0 ${right}px 0 ${left}px"><table role="presentation" border="0" cellpadding="0" cellspacing="0" width="100%">${body}</table></td>`;
    })
    .join('');
  return `<table role="presentation" border="0" cellpadding="0" cellspacing="0" width="100%"><tr>${cells}</tr></table>`;
}

/**
 * The complete message for a design: a full HTML document ready for the
 * sending code, merge fields still in place.
 */
export function renderDesign(input: EmailDesign, options: DesignOptions = {}): string {
  const design = normalizeDesign(input, options);
  const s = design.style;
  const font = FONTS[s.fontFamily].stack;
  const inner = s.contentWidth - 2 * s.padding;
  const ctx: Ctx = { style: s, font, width: inner };
  const mobilePad = Math.min(s.padding, 20);
  const rows = design.blocks
    .map((block) => {
      const content = blockContent(block, ctx);
      const bg = block.background ? ` bgcolor="${block.background}"` : '';
      const bgStyle = block.background ? `;background-color:${block.background}` : '';
      const align = 'align' in block ? ` align="${block.align}"` : '';
      return `<tr>\n<td class="rx-pad"${align}${bg} style="padding:${block.paddingTop}px ${s.padding}px ${block.paddingBottom}px${bgStyle}">${content}</td>\n</tr>`;
    })
    .join('\n');
  const breakpoint = s.contentWidth + 32;
  const css = [
    'body{margin:0;padding:0;-webkit-text-size-adjust:100%;-ms-text-size-adjust:100%}',
    'table,td{border-collapse:collapse;mso-table-lspace:0pt;mso-table-rspace:0pt}',
    'img{border:0;outline:none;text-decoration:none;-ms-interpolation-mode:bicubic}',
    `@media only screen and (max-width:${breakpoint}px){`,
    '.rx-outer{padding:0 !important}',
    '.rx-container{width:100% !important;max-width:100% !important}',
    `.rx-pad{padding-left:${mobilePad}px !important;padding-right:${mobilePad}px !important}`,
    '.rx-col{display:block !important;width:100% !important;max-width:100% !important;padding-left:0 !important;padding-right:0 !important}',
    '.rx-col-next{padding-top:16px !important}',
    // Pictures in stacked columns may use the whole width of the phone.
    '.rx-col img{max-width:100% !important}',
    '}',
  ].join('\n');
  const preheader = s.preheader.trim()
    ? `<div style="display:none;font-size:1px;line-height:1px;max-height:0;max-width:0;opacity:0;overflow:hidden;mso-hide:all">${escapeText(s.preheader.trim())}</div>\n`
    : '';
  return `<!DOCTYPE html>
<html lang="en" xmlns="http://www.w3.org/1999/xhtml" xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="x-apple-disable-message-reformatting">
<meta name="color-scheme" content="light">
<meta name="supported-color-schemes" content="light">
<style>
${css}
</style>
</head>
<body style="margin:0;padding:0;background-color:${s.pageBackground}">
${preheader}<table role="presentation" border="0" cellpadding="0" cellspacing="0" width="100%" bgcolor="${s.pageBackground}" style="background-color:${s.pageBackground}">
<tr>
<td class="rx-outer" align="center" style="padding:24px 12px">
<!--[if mso]><table role="presentation" border="0" cellpadding="0" cellspacing="0" width="${s.contentWidth}" align="center"><tr><td><![endif]-->
<table role="presentation" class="rx-container" border="0" cellpadding="0" cellspacing="0" width="${s.contentWidth}" bgcolor="${s.contentBackground}" style="width:100%;max-width:${s.contentWidth}px;background-color:${s.contentBackground};font-family:${font};color:${s.textColor}">
${rows}
</table>
<!--[if mso]></td></tr></table><![endif]-->
</td>
</tr>
</table>
</body>
</html>
`;
}

// --- checks for the editor ------------------------------------------------------

export interface DesignIssue {
  blockId: string;
  message: string;
}

/** Things worth fixing before sending; shown in the designer, never blocking. */
export function designIssues(design: EmailDesign): DesignIssue[] {
  const issues: DesignIssue[] = [];
  const visit = (block: Block): void => {
    switch (block.type) {
      case 'image':
      case 'imageText':
        if (!block.src.trim()) issues.push({ blockId: block.id, message: 'An image has no picture yet.' });
        else if (!safeImageSrc(block.src)) issues.push({ blockId: block.id, message: 'An image address must start with https://.' });
        if (block.src.trim() && !block.alt.trim()) issues.push({ blockId: block.id, message: 'An image has no alt text for people who cannot see it.' });
        if (block.link.trim() && !safeUrl(block.link)) issues.push({ blockId: block.id, message: 'An image link is not a full web address.' });
        break;
      case 'button':
        if (!block.url.trim()) issues.push({ blockId: block.id, message: `The button "${block.label}" has no link.` });
        else if (!safeUrl(block.url)) issues.push({ blockId: block.id, message: `The button "${block.label}" links to an address that cannot be used.` });
        break;
      case 'social':
        if (!block.links.some((l) => l.url.trim())) issues.push({ blockId: block.id, message: 'The social links have no addresses yet.' });
        break;
      case 'signature':
        if (!sanitizeHtml(block.html, 'block').trim()) issues.push({ blockId: block.id, message: 'The signature block is empty. Insert your signature or remove the block.' });
        break;
      case 'columns':
        for (const column of block.columns) for (const child of column) visit(child);
        break;
      default:
        break;
    }
  };
  for (const block of design.blocks) visit(block);
  return issues;
}

// --- plain text -----------------------------------------------------------------

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  mdash: '—',
  ndash: '–',
  middot: '·',
  hellip: '…',
  lsquo: '‘',
  rsquo: '’',
  ldquo: '“',
  rdquo: '”',
  copy: '©',
};

function decodeEntities(text: string): string {
  return text.replace(/&(#\d{1,7}|#x[0-9a-fA-F]{1,6}|[a-zA-Z][a-zA-Z0-9]{1,31});/g, (whole, entity: string) => {
    if (entity.startsWith('#')) {
      const code = entity[1] === 'x' || entity[1] === 'X' ? parseInt(entity.slice(2), 16) : parseInt(entity.slice(1), 10);
      return code > 0 && code <= 0x10ffff && (code < 0xd800 || code > 0xdfff) ? String.fromCodePoint(code) : '';
    }
    return NAMED_ENTITIES[entity.toLowerCase()] ?? whole;
  });
}

/** A link as a person would type it: without "mailto:". */
function plainHref(href: string): string {
  return href.replace(/^mailto:/i, '');
}

/** Collapses spaces, trims every line and keeps at most one empty line in a row. */
function tidyText(text: string): string {
  return text
    .split('\n')
    .map((line) => line.replace(/[ \t\xa0]+/g, ' ').trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

const TEXT_BREAK_TAGS = new Set(['p', 'div', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'ul', 'ol', 'table', 'tr', 'blockquote', 'hr', 'center']);

/** Rich text or HTML as plain text: paragraphs, line breaks and list items kept, a link's address written after its text. */
export function htmlToText(html: string): string {
  const out: string[] = [];
  const links: Array<{ href: string; start: number }> = [];
  walk(
    html,
    (text) => out.push(decodeEntities(text.replace(/\s+/g, ' '))),
    (name, closing, attrs) => {
      if (name === 'br') {
        if (!closing) out.push('\n');
      } else if (TEXT_BREAK_TAGS.has(name)) {
        out.push('\n\n');
      } else if (name === 'li') {
        if (!closing) out.push('\n- ');
      } else if (name === 'td' || name === 'th') {
        if (closing) out.push(' ');
      } else if (name === 'img' && !closing) {
        const alt = /\balt\s*=\s*("[^"]*"|'[^']*'|[^\s"'=<>`]+)/i.exec(attrs);
        const text = alt?.[1] ? decodeEntities(attrValue(alt[1])).trim() : '';
        if (text) out.push(text);
      } else if (name === 'a') {
        if (!closing) {
          const href = /\bhref\s*=\s*("[^"]*"|'[^']*'|[^\s"'=<>`]+)/i.exec(attrs);
          links.push({ href: href?.[1] ? safeUrl(decodeEntities(attrValue(href[1]))) : '', start: out.length });
        } else {
          const link = links.pop();
          if (!link || !link.href) return;
          const label = out.slice(link.start).join('').trim();
          const shown = plainHref(link.href);
          if (label !== shown && label !== link.href) out.push(` (${shown})`);
        }
      }
    },
  );
  return tidyText(out.join(''));
}

/**
 * The plain-text version of a design, for the text/plain part next to the
 * HTML: every block's words in order, links written out, pictures by their
 * alt text. Merge fields are left as they are, as in renderDesign.
 */
export function renderDesignText(input: EmailDesign, options: DesignOptions = {}): string {
  const design = normalizeDesign(input, options);
  const parts: string[] = [];
  const visit = (block: Block): void => {
    switch (block.type) {
      case 'heading':
        parts.push(block.text);
        break;
      case 'text':
      case 'html':
      case 'signature':
        parts.push(htmlToText(block.html));
        break;
      case 'image': {
        const href = safeUrl(block.link);
        if (block.alt.trim()) parts.push(href ? `${block.alt.trim()} (${plainHref(href)})` : block.alt.trim());
        break;
      }
      case 'imageText':
        if (block.alt.trim()) parts.push(block.alt.trim());
        parts.push(htmlToText(block.html));
        break;
      case 'button': {
        const href = safeUrl(block.url);
        const label = block.label.trim() || 'Button';
        parts.push(href ? `${label}: ${plainHref(href)}` : label);
        break;
      }
      case 'divider':
        parts.push('---');
        break;
      case 'spacer':
        break;
      case 'social':
        parts.push(
          block.links
            .map((l) => ({ label: SOCIAL_NETWORKS[l.network].label, href: safeUrl(l.network === 'email' && l.url && !/^mailto:|^\{\{/i.test(l.url) ? `mailto:${l.url}` : l.url) }))
            .filter((l) => l.href)
            .map((l) => `${l.label}: ${plainHref(l.href)}`)
            .join('\n'),
        );
        break;
      case 'quote':
        parts.push(`“${block.text.trim()}”${block.cite.trim() ? `\n— ${block.cite.trim()}` : ''}`);
        break;
      case 'columns':
        for (const column of block.columns) for (const child of column) visit(child);
        break;
      case 'footer':
        parts.push(htmlToText(block.html), '{{ postal_address }}', `${block.unsubscribeLabel.trim() || 'Unsubscribe'}: {{ unsubscribe_url }}`);
        break;
    }
  };
  for (const block of design.blocks) visit(block);
  return `${tidyText(parts.filter((p) => p.trim()).join('\n\n'))}\n`;
}
