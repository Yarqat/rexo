import { Parser } from "htmlparser2";
import postcss from "postcss";
import sanitizeHtml from "sanitize-html";
import { composeImageUrl, uploadIdFromSrc } from "@/lib/shared/inline-images";
import { SIGNATURE_ATTR } from "@/lib/shared/signatures";

/**
 * Turns the HTML of a received message into something safe to show.
 *
 * This is one of three layers. The browser side shows the result in a sandboxed
 * iframe without `allow-scripts`, under a Content-Security-Policy that loads
 * nothing but images from our own server. Each layer is meant to hold alone.
 */

export interface SanitizeOptions {
  /** "block" replaces remote images with a blank; "proxy" rewrites them through our server. */
  remoteImages: "block" | "proxy";
  /** Builds the same-origin URL that fetches a remote image for the user. */
  proxyUrl: (remoteUrl: string) => string;
  /** Resolves `cid:` references to an attachment URL, or null when there is no such part. */
  cidUrl: (contentId: string) => string | null;
}

export interface SanitizeResult {
  html: string;
  hasRemoteImages: boolean;
}

const BLANK_IMAGE = "data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==";
const MAX_CSS_BYTES = 200_000;

/* --------------------------------- CSS ---------------------------------- */

// Anything that can make the browser fetch a URL, run code, or hide such a
// thing behind an escape sequence. A declaration that matches is dropped whole.
const UNSAFE_CSS_VALUE =
  /url\s*\(|image-set|image\s*\(|element\s*\(|src\s*\(|expression|javascript:|vbscript:|data:|progid:|@import|behaviou?r|-moz-binding|\\|<|>/i;
const UNSAFE_CSS_PROPERTY = /^(behavior|-moz-binding|src)$/i;
// @media only: @import and @font-face fetch, the rest is not worth the risk.
const ALLOWED_AT_RULES = new Set(["media"]);

function isSafeDeclaration(decl: postcss.Declaration): boolean {
  if (UNSAFE_CSS_PROPERTY.test(decl.prop) || /[\\<>]/.test(decl.prop)) return false;
  if (UNSAFE_CSS_VALUE.test(decl.value)) return false;
  // A fixed layer could cover the whole frame with a fake sign-in box.
  if (/^position$/i.test(decl.prop) && /fixed|sticky/i.test(decl.value)) return false;
  return true;
}

// For HTML that is shown inside our own page (the compose editor) rather than in the
// sandboxed frame: text formatting only, nothing that can move an element out of its place.
const COMPOSE_STYLE_PROPERTY =
  /^(color|background-color|font|font-family|font-size|font-style|font-weight|font-variant|line-height|letter-spacing|text-align|text-decoration|text-decoration-line|text-indent|text-transform|white-space|vertical-align|list-style-type|margin|margin-(top|right|bottom|left)|padding|padding-(top|right|bottom|left)|border|border-(top|right|bottom|left)|border-(color|style|width|collapse|spacing|radius)|border-(top|right|bottom|left)-(color|style|width)|width|max-width|min-width|height|direction)$/i;

function isSafeComposeDeclaration(decl: postcss.Declaration): boolean {
  if (!isSafeDeclaration(decl) || !COMPOSE_STYLE_PROPERTY.test(decl.prop)) return false;
  // Negative margins and the like pull content over its neighbours.
  return !/(^|[\s,(])-\s*[\d.]/.test(decl.value) && !/calc|var\s*\(/i.test(decl.value);
}

/** Sanitises the contents of a `style="..."` attribute. Returns "" when nothing survives. */
export function sanitizeInlineStyle(style: string, mode: "message" | "compose" = "message"): string {
  if (style.length > 10_000) return "";
  try {
    const root = postcss.parse(`a{${style}}`);
    // The wrapper rule must still be the only thing there: "}" in the input could close it early.
    if (root.nodes.length !== 1 || root.first?.type !== "rule") return "";
    return root.first.nodes
      .filter((n): n is postcss.Declaration => n.type === "decl")
      .filter(mode === "compose" ? isSafeComposeDeclaration : isSafeDeclaration)
      .map((d) => `${d.prop}:${d.value}${d.important ? " !important" : ""}`)
      .join(";");
  } catch {
    return "";
  }
}

/** Sanitises the contents of a `<style>` element. The result is safe to place inside one. */
export function sanitizeStylesheet(css: string): string {
  if (css.length > MAX_CSS_BYTES) return "";
  try {
    const root = postcss.parse(css);
    root.walkComments((c) => void c.remove());
    root.walkAtRules((rule) => {
      if (!ALLOWED_AT_RULES.has(rule.name.toLowerCase()) || /[\\<>]|url\s*\(/i.test(rule.params)) rule.remove();
    });
    root.walkRules((rule) => {
      if (/[\\<>]/.test(rule.selector)) rule.remove();
    });
    root.walkDecls((decl) => {
      if (!isSafeDeclaration(decl)) decl.remove();
    });
    // "<" can no longer be part of anything legitimate; escaping it makes
    // closing the surrounding <style> element impossible.
    return root.toString().replace(/</g, "\\3c ");
  } catch {
    return "";
  }
}

/** Collects the text of every `<style>` element in a document. */
function extractStylesheets(html: string): string {
  let depth = 0;
  let css = "";
  const parser = new Parser(
    {
      onopentag(name) {
        if (name === "style") depth += 1;
      },
      ontext(text) {
        if (depth > 0 && css.length <= MAX_CSS_BYTES) css += text;
      },
      onclosetag(name) {
        if (name === "style" && depth > 0) {
          depth -= 1;
          css += "\n";
        }
      },
    },
    { decodeEntities: false },
  );
  parser.write(html);
  parser.end();
  return css;
}

/* --------------------------------- HTML --------------------------------- */

const TEXT_TAGS = [
  "a", "abbr", "address", "b", "bdi", "bdo", "big", "blockquote", "br", "caption", "center", "cite", "code",
  "col", "colgroup", "dd", "del", "details", "dfn", "div", "dl", "dt", "em", "figcaption", "figure", "font",
  "h1", "h2", "h3", "h4", "h5", "h6", "hr", "i", "ins", "kbd", "li", "mark", "ol", "p", "pre", "q", "s",
  "samp", "small", "span", "strike", "strong", "sub", "summary", "sup", "table", "tbody", "td", "tfoot", "th",
  "thead", "time", "tr", "tt", "u", "ul", "var", "wbr",
];

// Dropped together with everything inside them, instead of leaving their text behind.
const DROP_WITH_CONTENT = [
  "script", "style", "textarea", "option", "select", "noscript", "title", "xmp", "svg", "math", "iframe",
  "object", "embed", "template", "noembed", "noframes", "plaintext", "audio", "video", "canvas", "applet",
];

const PRESENTATION_ATTRIBUTES = [
  "style", "class", "id", "title", "dir", "lang", "align", "valign", "bgcolor", "color", "width", "height",
  "border", "cellpadding", "cellspacing", "colspan", "rowspan", "nowrap", "face", "size", "role",
  "aria-label", "aria-hidden",
];

/** Removes the whitespace and control characters browsers ignore inside a URL scheme. */
function tidyUrl(value: string): string {
  return value.replace(/[\u0000-\u0020\u007f-\u009f\u200b-\u200f\u2028\u2029\ufeff]/g, "");
}

function safeLink(href: string | undefined): string | null {
  if (!href) return null;
  const url = tidyUrl(href);
  // Absolute web and mail links only. A relative link would point into the webmail itself.
  if (/^https?:\/\//i.test(url) || /^mailto:/i.test(url)) return url;
  return null;
}

function styleTransform(attribs: sanitizeHtml.Attributes, mode: "message" | "compose" = "message"): void {
  if (attribs.style !== undefined) {
    const clean = sanitizeInlineStyle(attribs.style, mode);
    if (clean) attribs.style = clean;
    else delete attribs.style;
  }
}

export function sanitizeEmailHtml(input: string, options: SanitizeOptions): SanitizeResult {
  let hasRemoteImages = false;

  const body = sanitizeHtml(input, {
    allowedTags: [...TEXT_TAGS, "img"],
    nonTextTags: DROP_WITH_CONTENT,
    allowedAttributes: {
      "*": PRESENTATION_ATTRIBUTES,
      a: ["href", "name", "target", "rel"],
      img: ["src", "alt", "width", "height"],
    },
    // Links and image sources are fully decided in the transform below; this is the backstop.
    allowedSchemes: ["http", "https", "mailto"],
    allowedSchemesByTag: { img: ["data", "http", "https"] },
    allowProtocolRelative: false,
    // Inline styles are cleaned by our own parser, which is stricter than a per-property list.
    parseStyleAttributes: false,
    nestingLimit: 120,
    transformTags: {
      // The message's own <body> carries its background and text colours.
      body: (_tag, attribs) => ({ tagName: "div", attribs }),
      "*": (tagName, attribs) => {
        styleTransform(attribs);
        if (tagName === "a") {
          const href = safeLink(attribs.href);
          if (href) {
            attribs.href = href;
            attribs.target = "_blank";
            attribs.rel = "noopener noreferrer";
          } else {
            delete attribs.href;
            delete attribs.target;
          }
        }
        if (tagName === "img") {
          const src = tidyUrl(attribs.src ?? "");
          if (/^cid:/i.test(src)) {
            const local = options.cidUrl(src.slice(4));
            if (local) attribs.src = local;
            else delete attribs.src;
          } else if (/^data:image\/(png|jpeg|gif|webp);base64,[a-z0-9+/=]+$/i.test(src)) {
            attribs.src = src;
          } else if (/^https?:\/\//i.test(src)) {
            hasRemoteImages = true;
            attribs.src = options.remoteImages === "proxy" ? options.proxyUrl(src) : BLANK_IMAGE;
          } else {
            delete attribs.src;
          }
        }
        return { tagName, attribs };
      },
    },
  });

  const css = sanitizeStylesheet(extractStylesheets(input));
  return { html: css ? `<style>${css}</style>${body}` : body, hasRemoteImages };
}

export interface ComposeSanitizeOptions {
  /**
   * Decides the address of each picture the person placed in the message,
   * given its upload id; null drops the picture. By default the editor
   * address is kept. Any other image is always dropped.
   */
  imageSrc?: (uploadId: string) => string | null;
  /** For a saved draft: turns a `cid:` reference into the upload id its part was copied to. */
  resolveCid?: (contentId: string) => string | null;
  /**
   * tracking: a new address for the link at `position` (counting links with
   * an allowed address, in document order, as `collectComposeLinks` does),
   * or null to keep it. Used only for the copy that is sent.
   */
  linkHref?: (href: string, position: number) => string | null;
  /**
   * signatures: decides the address of a picture that is not an upload or a
   * `cid:` reference (a saved signature's own picture); null drops it. By
   * default every such picture is dropped.
   */
  otherImageSrc?: (src: string) => string | null;
  /**
   * signatures: keeps the marker on the signature's wrapper (default). Off
   * for the quoted text of a message being answered, so a signature quoted
   * from someone else is never taken for this person's own.
   */
  signatureMarker?: boolean;
}

/**
 * For HTML that will sit inside our own page or go out in a message: text
 * formatting, plus pictures the person uploaded themselves. No other images,
 * no style sheets, no ids or classes.
 */
export function sanitizeComposeHtml(input: string, options: ComposeSanitizeOptions = {}): string {
  let linkPosition = 0;
  return sanitizeHtml(input, {
    allowedTags: [...TEXT_TAGS, "img"],
    nonTextTags: DROP_WITH_CONTENT,
    allowedAttributes: {
      "*": ["style", "dir", "align", "valign", "bgcolor", "color", "width", "height", "border", "cellpadding", "cellspacing", "colspan", "rowspan", "face", "size"],
      a: ["href", "target", "rel"],
      img: ["src", "alt"],
      div: [SIGNATURE_ATTR],
    },
    allowedSchemes: ["http", "https", "mailto", "tel"],
    // Our own pictures are a same-origin path in the editor and a cid: reference in the sent message.
    allowedSchemesByTag: { img: ["cid"] },
    allowProtocolRelative: false,
    parseStyleAttributes: false,
    nestingLimit: 120,
    // A picture whose address was refused is removed rather than left as an empty frame.
    exclusiveFilter: (frame) => frame.tag === "img" && !frame.attribs.src,
    transformTags: {
      body: (_tag, attribs) => ({ tagName: "div", attribs }),
      "*": (tagName, attribs) => {
        styleTransform(attribs, "compose");
        if (tagName === "img") {
          const raw = tidyUrl(attribs.src ?? "");
          const isCid = /^cid:/i.test(raw);
          const id = isCid ? (options.resolveCid?.(raw) ?? null) : uploadIdFromSrc(raw);
          const other = !id && !isCid && options.otherImageSrc ? options.otherImageSrc(raw) : null;
          const src = id ? (options.imageSrc ? options.imageSrc(id) : composeImageUrl(id)) : other;
          if (src) attribs.src = src;
          else delete attribs.src;
        }
        if (tagName === "div" && attribs[SIGNATURE_ATTR] !== undefined) {
          // Only ever an empty marker; whatever value it came with is dropped.
          if (options.signatureMarker === false) delete attribs[SIGNATURE_ATTR];
          else attribs[SIGNATURE_ATTR] = "";
        }
        // signatures: a phone number link. Not a web link, so never counted or tracked.
        const tel = tagName === "a" ? /^tel:\+?[\d\-. ()]{3,32}$/i.exec(tidyUrl(attribs.href ?? "")) : null;
        if (tel) {
          attribs.href = tel[0];
          delete attribs.target;
          return { tagName, attribs };
        }
        if (tagName === "a") {
          const href = safeLink(attribs.href);
          if (href) {
            const replaced = options.linkHref?.(href, linkPosition) ?? null;
            linkPosition += 1;
            // Only an absolute https address may replace a link.
            attribs.href = replaced && /^https:\/\/[^\s"'<>]+$/.test(replaced) ? replaced : href;
            attribs.target = "_blank";
            attribs.rel = "noopener noreferrer";
          } else {
            delete attribs.href;
            delete attribs.target;
          }
        }
        return { tagName, attribs };
      },
    },
  });
}

/** One link in compose HTML: its address as the sanitiser keeps it, and its text. */
export interface ComposeLink {
  href: string;
  text: string;
}

/**
 * tracking: the links of HTML that has already been through
 * `sanitizeComposeHtml`, in the order (and with the positions) that its
 * `linkHref` option sees them.
 */
export function collectComposeLinks(html: string): ComposeLink[] {
  const links: ComposeLink[] = [];
  const open: Array<ComposeLink | null> = [];
  const parser = new Parser(
    {
      onopentag(name, attribs) {
        if (name !== "a") return;
        const href = safeLink(attribs.href);
        const link = href ? { href, text: "" } : null;
        if (link) links.push(link);
        open.push(link);
      },
      ontext(text) {
        for (const link of open) if (link && link.text.length < 1000) link.text += text;
      },
      onclosetag(name) {
        if (name === "a") open.pop();
      },
    },
    { decodeEntities: true },
  );
  parser.write(html);
  parser.end();
  return links;
}

/* --------------------------------- Text --------------------------------- */

const ENTITIES: Record<string, string> = { "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&#39;": "'", "&nbsp;": " " };

/** A readable plain-text version of an HTML body. The result is text, never markup. */
export function htmlToText(html: string): string {
  const spaced = html
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li|tr|h[1-6]|blockquote|pre|table)\s*>/gi, "\n")
    .replace(/<li[\s>]/gi, "\n- $&");
  const stripped = sanitizeHtml(spaced, { allowedTags: [], allowedAttributes: {}, nonTextTags: DROP_WITH_CONTENT });
  return stripped
    .replace(/&(amp|lt|gt|quot|#39|nbsp);/g, (m) => ENTITIES[m] ?? m)
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function escapeHtml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

/** Plain text as simple HTML, keeping line breaks. */
export function textToHtml(text: string): string {
  return escapeHtml(text).replace(/\r?\n/g, "<br>");
}
