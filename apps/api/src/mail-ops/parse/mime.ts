/**
 * A deliberately small MIME reader for the messages mail-ops handles: DMARC
 * and TLS report mails (to find the attached report) and held spam (to show
 * a sender, a subject and a short text preview). It never executes or
 * fetches anything, decodes only base64 and quoted-printable, and stops at
 * fixed limits instead of following whatever structure a message claims.
 */

export class MimeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MimeError';
  }
}

export interface MimeHeader {
  /** Lowercase header name. */
  name: string;
  /** Unfolded raw value (encoded words are left as they are). */
  value: string;
}

export interface MimeLeaf {
  /** Lowercase type/subtype, e.g. `application/zip`. */
  contentType: string;
  charset: string | null;
  filename: string | null;
  data: Buffer;
}

export interface ParsedMessage {
  headers: MimeHeader[];
  leaves: MimeLeaf[];
}

export const MIME_LIMITS = {
  maxDepth: 5,
  maxParts: 50,
  maxHeaderBytes: 256 * 1024,
};

/** Splits raw bytes into the header block and the body, at the first empty line. */
function splitHeaderBody(raw: string): { head: string; body: string } {
  const match = /\r?\n\r?\n/.exec(raw);
  if (!match) return { head: raw, body: '' };
  return { head: raw.slice(0, match.index), body: raw.slice(match.index + match[0].length) };
}

export function parseHeaders(head: string): MimeHeader[] {
  if (head.length > MIME_LIMITS.maxHeaderBytes) throw new MimeError('The message headers are too large.');
  const headers: MimeHeader[] = [];
  for (const line of head.split(/\r?\n/)) {
    if (/^[ \t]/.test(line) && headers.length > 0) {
      const last = headers[headers.length - 1] as MimeHeader;
      last.value += ' ' + line.trim();
      continue;
    }
    const colon = line.indexOf(':');
    if (colon <= 0) continue;
    const name = line.slice(0, colon).trim().toLowerCase();
    if (!/^[\x21-\x39\x3b-\x7e]+$/.test(name)) continue;
    headers.push({ name, value: line.slice(colon + 1).trim() });
  }
  return headers;
}

export function headerValue(headers: MimeHeader[], name: string): string | null {
  const found = headers.find((h) => h.name === name);
  return found ? found.value : null;
}

/** `type/subtype; a=b; c="d"` → type and lowercase parameter names. */
export function parseContentType(value: string | null): { type: string; params: Map<string, string> } {
  const params = new Map<string, string>();
  if (!value) return { type: 'text/plain', params };
  const [first = '', ...rest] = splitParams(value);
  const type = first.trim().toLowerCase() || 'text/plain';
  for (const part of rest) {
    const eq = part.indexOf('=');
    if (eq <= 0) continue;
    let key = part.slice(0, eq).trim().toLowerCase();
    let val = part.slice(eq + 1).trim();
    if (val.startsWith('"') && val.endsWith('"') && val.length >= 2) val = val.slice(1, -1).replace(/\\(.)/g, '$1');
    // RFC 2231 (filename*=utf-8''report.zip, or split as filename*0=...): the
    // name is only used to recognise a file type, so the plain text is enough.
    if (key.endsWith('*')) {
      key = key.slice(0, -1);
      const quote = val.indexOf("''");
      if (quote !== -1) val = safeDecodeURIComponent(val.slice(quote + 2));
    }
    const section = /^(.*)\*\d+$/.exec(key);
    if (section) {
      key = section[1] ?? key;
      params.set(key, (params.get(key) ?? '') + val);
      continue;
    }
    if (!params.has(key)) params.set(key, val);
  }
  return { type, params };
}

function safeDecodeURIComponent(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/** Splits on semicolons that are not inside double quotes. */
function splitParams(value: string): string[] {
  const out: string[] = [];
  let current = '';
  let quoted = false;
  for (let i = 0; i < value.length; i += 1) {
    const ch = value[i] as string;
    if (ch === '"' && value[i - 1] !== '\\') quoted = !quoted;
    if (ch === ';' && !quoted) {
      out.push(current);
      current = '';
    } else {
      current += ch;
    }
  }
  out.push(current);
  return out;
}

function decodeQuotedPrintable(text: string): Buffer {
  const cleaned = text.replace(/=\r?\n/g, '');
  const bytes: number[] = [];
  for (let i = 0; i < cleaned.length; i += 1) {
    const ch = cleaned.charCodeAt(i);
    if (ch === 0x3d && /^[0-9A-Fa-f]{2}$/.test(cleaned.slice(i + 1, i + 3))) {
      bytes.push(parseInt(cleaned.slice(i + 1, i + 3), 16));
      i += 2;
    } else {
      bytes.push(ch & 0xff);
    }
  }
  return Buffer.from(bytes);
}

function decodeBody(body: string, encoding: string): Buffer {
  switch (encoding) {
    case 'base64':
      return Buffer.from(body.replace(/[^A-Za-z0-9+/=]/g, ''), 'base64');
    case 'quoted-printable':
      return decodeQuotedPrintable(body);
    default:
      // 7bit, 8bit, binary: the latin1 string holds the original bytes.
      return Buffer.from(body, 'latin1');
  }
}

function filenameOf(headers: MimeHeader[], typeParams: Map<string, string>): string | null {
  const disposition = parseContentType(headerValue(headers, 'content-disposition'));
  const name = disposition.params.get('filename') ?? typeParams.get('name') ?? null;
  return name ? decodeEncodedWords(name).slice(0, 255) : null;
}

/**
 * Reads a whole message. `raw` is the message as bytes; the parse works on
 * its latin1 form so every byte survives until a part is decoded.
 */
export function parseMessage(raw: Buffer): ParsedMessage {
  const text = raw.toString('latin1');
  const { head, body } = splitHeaderBody(text);
  const headers = parseHeaders(head);
  const leaves: MimeLeaf[] = [];
  const counter = { parts: 0 };
  walk(headers, body, 0, leaves, counter);
  return { headers, leaves };
}

function walk(headers: MimeHeader[], body: string, depth: number, leaves: MimeLeaf[], counter: { parts: number }): void {
  counter.parts += 1;
  if (counter.parts > MIME_LIMITS.maxParts) throw new MimeError('The message has too many parts.');
  const { type, params } = parseContentType(headerValue(headers, 'content-type'));
  if (type.startsWith('multipart/')) {
    if (depth >= MIME_LIMITS.maxDepth) throw new MimeError('The message is nested too deeply.');
    const boundary = params.get('boundary');
    if (!boundary || boundary.length > 200) return;
    for (const part of splitMultipart(body, boundary)) {
      const split = splitHeaderBody(part);
      walk(parseHeaders(split.head), split.body, depth + 1, leaves, counter);
    }
    return;
  }
  if (type === 'message/rfc822' && depth < MIME_LIMITS.maxDepth) {
    const encoding = (headerValue(headers, 'content-transfer-encoding') ?? '').toLowerCase().trim();
    const inner = decodeBody(body, encoding).toString('latin1');
    const split = splitHeaderBody(inner);
    walk(parseHeaders(split.head), split.body, depth + 1, leaves, counter);
    return;
  }
  const encoding = (headerValue(headers, 'content-transfer-encoding') ?? '').toLowerCase().trim();
  leaves.push({
    contentType: type,
    charset: params.get('charset')?.toLowerCase() ?? null,
    filename: filenameOf(headers, params),
    data: decodeBody(body, encoding),
  });
}

function splitMultipart(body: string, boundary: string): string[] {
  const delimiter = `--${boundary}`;
  const parts: string[] = [];
  const lines = body.split(/\r?\n/);
  let current: string[] | null = null;
  for (const line of lines) {
    if (line === delimiter || line.startsWith(delimiter + ' ') || line.startsWith(delimiter + '\t') || line === delimiter + '--' || line.startsWith(delimiter + '--')) {
      if (current) parts.push(current.join('\r\n'));
      if (line.startsWith(delimiter + '--')) return parts;
      current = [];
      if (parts.length >= MIME_LIMITS.maxParts) throw new MimeError('The message has too many parts.');
      continue;
    }
    if (current) current.push(line);
  }
  if (current) parts.push(current.join('\r\n'));
  return parts;
}

function decodeCharset(bytes: Buffer, charset: string | null): string {
  const label = (charset ?? 'utf-8').toLowerCase();
  try {
    return new TextDecoder(label, { fatal: false }).decode(bytes);
  } catch {
    return new TextDecoder('utf-8', { fatal: false }).decode(bytes);
  }
}

/** RFC 2047 encoded words (=?utf-8?B?...?= and =?utf-8?Q?...?=) to text. */
export function decodeEncodedWords(value: string): string {
  return value
    .replace(/(=\?[^?]+\?[BbQq]\?[^?]*\?=)\s+(?==\?)/g, '$1')
    .replace(/=\?([^?]+)\?([BbQq])\?([^?]*)\?=/g, (_whole, charset: string, kind: string, data: string) => {
      const bytes =
        kind.toUpperCase() === 'B'
          ? Buffer.from(data, 'base64')
          : decodeQuotedPrintable(data.replace(/_/g, ' '));
      return decodeCharset(bytes, charset.replace(/\*.*$/, ''));
    });
}

/** A header value as people read it, without control characters, cut to `max`. */
export function readableHeader(headers: MimeHeader[], name: string, max = 300): string {
  const raw = headerValue(headers, name);
  if (!raw) return '';
  // The latin1 view of a raw UTF-8 header is turned back into UTF-8 first.
  const utf8 = Buffer.from(raw, 'latin1').toString('utf8');
  return decodeEncodedWords(utf8)
    // eslint-disable-next-line no-control-regex -- removing control characters is the point
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
}

/**
 * Plain text for a short preview: the first text/plain part, or the first
 * text/html part with every tag removed. Never HTML, never more than `max`.
 */
export function textPreview(message: ParsedMessage, max = 2000): string {
  const plain = message.leaves.find((l) => l.contentType === 'text/plain');
  const html = message.leaves.find((l) => l.contentType === 'text/html');
  let text = '';
  if (plain) {
    text = decodeCharset(plain.data.subarray(0, max * 4), plain.charset);
  } else if (html) {
    text = decodeCharset(html.data.subarray(0, max * 8), html.charset)
      .replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ')
      .replace(/<[^>]*>/g, ' ')
      .replace(/&nbsp;/gi, ' ')
      .replace(/&amp;/gi, '&')
      .replace(/&lt;/gi, '<')
      .replace(/&gt;/gi, '>')
      .replace(/&quot;/gi, '"')
      .replace(/&#39;/gi, "'");
  }
  return text
    // eslint-disable-next-line no-control-regex -- removing control characters is the point
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
    .replace(/[ \t]+/g, ' ')
    .replace(/(\r?\n\s*){3,}/g, '\n\n')
    .trim()
    .slice(0, max);
}
