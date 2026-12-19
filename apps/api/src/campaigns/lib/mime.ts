import { randomBytes } from 'node:crypto';

/**
 * Builds the RFC 5322 message for one recipient: plain text and HTML as
 * multipart/alternative, both quoted-printable UTF-8, lines ending CRLF.
 */

export interface OutgoingMessage {
  from: { name: string; address: string };
  to: string;
  replyTo?: string;
  subject: string;
  html: string;
  text: string;
  messageId: string;
  date?: Date;
  /** Extra headers, already safe values (no CR or LF). */
  headers?: Array<[string, string]>;
}

function isAscii(value: string): boolean {
  return /^[\x20-\x7e]*$/.test(value);
}

/** RFC 2047 encoded words, split so no word is longer than 75 characters. */
export function encodeWords(value: string): string {
  const clean = value.replace(/[\r\n]+/g, ' ');
  if (isAscii(clean)) return clean;
  const words: string[] = [];
  let chunk = '';
  for (const ch of clean) {
    // 45 bytes of UTF-8 become 60 base64 characters, plus 12 for =?UTF-8?B??=.
    if (Buffer.byteLength(chunk + ch, 'utf8') > 45) {
      words.push(chunk);
      chunk = '';
    }
    chunk += ch;
  }
  if (chunk) words.push(chunk);
  return words.map((w) => `=?UTF-8?B?${Buffer.from(w, 'utf8').toString('base64')}?=`).join('\r\n ');
}

/** Folds a long header at spaces so each line stays under 78 characters where possible. */
function fold(name: string, value: string): string {
  const line = `${name}: ${value}`;
  if (line.length <= 78 || value.includes('\r\n')) return line;
  const out: string[] = [];
  let current = `${name}:`;
  for (const word of value.split(' ')) {
    if (current.length + 1 + word.length > 78 && current.length > name.length + 1) {
      out.push(current);
      current = ` ${word}`;
    } else {
      current += ` ${word}`;
    }
  }
  out.push(current);
  return out.join('\r\n');
}

function quoteName(name: string): string {
  const clean = name.replace(/[\r\n"\\]+/g, ' ').trim();
  if (!clean) return '';
  if (!isAscii(clean)) return encodeWords(clean);
  return /^[A-Za-z0-9 !#$%&'*+/=?^_`{|}~-]+$/.test(clean) ? clean : `"${clean}"`;
}

export function formatAddress(name: string, address: string): string {
  const display = quoteName(name);
  return display ? `${display} <${address}>` : `<${address}>`;
}

/** Quoted-printable (RFC 2045) for UTF-8 text, CRLF line ends, soft breaks at 76. */
export function quotedPrintable(text: string): string {
  const lines = text.replace(/\r\n|\r/g, '\n').split('\n');
  const out: string[] = [];
  for (const line of lines) {
    const bytes = Buffer.from(line, 'utf8');
    let encoded = '';
    for (let i = 0; i < bytes.length; i += 1) {
      const b = bytes[i] as number;
      const last = i === bytes.length - 1;
      const plain = (b >= 33 && b <= 126 && b !== 61) || ((b === 32 || b === 9) && !last);
      encoded += plain ? String.fromCharCode(b) : `=${b.toString(16).toUpperCase().padStart(2, '0')}`;
    }
    // Soft line breaks, never splitting an =XX escape.
    while (encoded.length > 76) {
      let cut = 75;
      const escape = encoded.lastIndexOf('=', cut);
      if (escape > cut - 3) cut = escape;
      out.push(`${encoded.slice(0, cut)}=`);
      encoded = encoded.slice(cut);
    }
    out.push(encoded);
  }
  return out.join('\r\n');
}

export function buildMessage(msg: OutgoingMessage): string {
  const boundary = `rexo-${randomBytes(12).toString('hex')}`;
  const headers: string[] = [
    `Date: ${(msg.date ?? new Date()).toUTCString().replace('GMT', '+0000')}`,
    fold('From', formatAddress(msg.from.name, msg.from.address)),
    `To: <${msg.to}>`,
  ];
  if (msg.replyTo) headers.push(`Reply-To: <${msg.replyTo}>`);
  headers.push(fold('Subject', encodeWords(msg.subject)));
  headers.push(`Message-ID: <${msg.messageId}>`);
  for (const [name, value] of msg.headers ?? []) headers.push(fold(name, value.replace(/[\r\n]+/g, ' ')));
  headers.push('MIME-Version: 1.0');
  headers.push(`Content-Type: multipart/alternative; boundary="${boundary}"`);

  const part = (type: string, body: string): string =>
    [`--${boundary}`, `Content-Type: ${type}; charset=utf-8`, 'Content-Transfer-Encoding: quoted-printable', '', quotedPrintable(body)].join('\r\n');

  return [headers.join('\r\n'), '', part('text/plain', msg.text), part('text/html', msg.html), `--${boundary}--`, ''].join('\r\n');
}
