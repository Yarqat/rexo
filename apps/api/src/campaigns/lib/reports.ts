/**
 * Reading what comes back to a campaign's bounce and complaint addresses:
 * delivery status notifications (RFC 3464, sent by Postfix and by the
 * receiving servers) and abuse reports in the Abuse Reporting Format
 * (RFC 5965, sent by feedback loops). Only the parts that are needed are
 * parsed; anything unexpected is ignored rather than guessed at.
 */

export type Headers = Map<string, string[]>;

export interface MimePart {
  headers: Headers;
  contentType: string;
  params: Record<string, string>;
  /** Decoded body as text (binary parts are not needed here). */
  body: string;
  parts: MimePart[];
}

const MAX_DEPTH = 5;
const MAX_PARTS = 50;

export function header(headers: Headers, name: string): string | undefined {
  return headers.get(name.toLowerCase())?.[0];
}

/** Splits a header block into fields, unfolding continuation lines. */
export function parseHeaderBlock(block: string): Headers {
  const headers: Headers = new Map();
  const lines = block.replace(/\r\n/g, '\n').split('\n');
  let current: string | null = null;
  const commit = (): void => {
    if (current === null) return;
    const colon = current.indexOf(':');
    if (colon > 0) {
      const name = current.slice(0, colon).trim().toLowerCase();
      const value = current.slice(colon + 1).trim();
      const list = headers.get(name) ?? [];
      list.push(value);
      headers.set(name, list);
    }
    current = null;
  };
  for (const line of lines) {
    if (/^[ \t]/.test(line) && current !== null) {
      current += ` ${line.trim()}`;
    } else {
      commit();
      if (line.trim()) current = line;
    }
  }
  commit();
  return headers;
}

export function parseContentType(value: string | undefined): { type: string; params: Record<string, string> } {
  if (!value) return { type: 'text/plain', params: {} };
  const [rawType = '', ...rest] = value.split(';');
  const params: Record<string, string> = {};
  for (const piece of rest) {
    const eq = piece.indexOf('=');
    if (eq === -1) continue;
    const key = piece.slice(0, eq).trim().toLowerCase();
    let val = piece.slice(eq + 1).trim();
    if (val.startsWith('"') && val.endsWith('"')) val = val.slice(1, -1).replace(/\\(.)/g, '$1');
    params[key] = val;
  }
  return { type: rawType.trim().toLowerCase() || 'text/plain', params };
}

function decodeBody(body: string, encoding: string | undefined): string {
  const enc = (encoding ?? '').trim().toLowerCase();
  if (enc === 'base64') return Buffer.from(body.replace(/\s+/g, ''), 'base64').toString('utf8');
  if (enc === 'quoted-printable') {
    const bytes = body.replace(/=\r?\n/g, '').replace(/=([0-9A-Fa-f]{2})/g, (_m, hex: string) => String.fromCharCode(parseInt(hex, 16)));
    return Buffer.from(bytes, 'latin1').toString('utf8');
  }
  return body;
}

function splitHeadersAndBody(raw: string): { head: string; body: string } {
  const normal = raw.replace(/\r\n/g, '\n');
  const index = normal.indexOf('\n\n');
  if (index === -1) return { head: normal, body: '' };
  return { head: normal.slice(0, index), body: normal.slice(index + 2) };
}

export function parseMime(raw: string, depth = 0, budget = { parts: 0 }): MimePart {
  const { head, body } = splitHeadersAndBody(raw);
  const headers = parseHeaderBlock(head);
  const { type, params } = parseContentType(header(headers, 'content-type'));
  const part: MimePart = { headers, contentType: type, params, body: '', parts: [] };
  if (type.startsWith('multipart/') && params.boundary && depth < MAX_DEPTH) {
    const delimiter = `--${params.boundary}`;
    const pieces = body.split(new RegExp(`^${escapeRegExp(delimiter)}(?:--)?[ \\t]*$`, 'm'));
    // pieces[0] is the preamble; the last is the epilogue after the closing delimiter.
    for (const piece of pieces.slice(1)) {
      const trimmed = piece.replace(/^\n/, '');
      if (!trimmed.trim() || budget.parts >= MAX_PARTS) continue;
      budget.parts += 1;
      part.parts.push(parseMime(trimmed, depth + 1, budget));
    }
    return part;
  }
  part.body = decodeBody(body, header(headers, 'content-transfer-encoding'));
  return part;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function findPart(part: MimePart, types: string[]): MimePart | null {
  if (types.includes(part.contentType)) return part;
  for (const child of part.parts) {
    const found = findPart(child, types);
    if (found) return found;
  }
  return null;
}

export type BounceType = 'hard' | 'soft';
export type DsnAction = 'failed' | 'delayed' | 'delivered' | 'relayed' | 'expanded';

export interface DsnRecipient {
  recipient: string;
  action: DsnAction;
  status: string;
  diagnostic: string;
  /** For `failed`: whether the address itself is bad (hard) or the failure may pass (soft). */
  bounceType: BounceType | null;
}

export type InboundReport =
  | { kind: 'dsn'; envid: string | null; recipients: DsnRecipient[]; originalHeaders: Headers | null }
  | {
      kind: 'complaint';
      feedbackType: string;
      originalMailFrom: string | null;
      originalRcptTo: string | null;
      originalHeaders: Headers | null;
    }
  | { kind: 'other' };

const ADDRESS_GONE_RE =
  /user unknown|unknown user|no such (user|mailbox|recipient)|does ?n[o']t exist|unknown recipient|recipient (address )?rejected|invalid (recipient|mailbox|address)|mailbox (unavailable|not found)|address rejected|account (has been )?(disabled|deactivated|closed)/i;

/**
 * Hard means the address will never work and must not be mailed again.
 * Soft means it may work later (full mailbox, temporary trouble, or a
 * refusal that is about this server rather than the address).
 */
export function classifyBounce(status: string, diagnostic: string): BounceType {
  const [klass, subject, detail] = status.split('.').map((n) => Number(n));
  if (klass !== 5) return 'soft';
  if (subject === 1) return 'hard'; // bad mailbox, bad domain, null MX
  if (subject === 2) return detail === 1 ? 'hard' : 'soft'; // 5.2.1 disabled; 5.2.2 full; 5.2.3 too big
  if (subject === 4 && detail === 4) return 'hard'; // no route to the domain at all
  if (ADDRESS_GONE_RE.test(diagnostic)) return 'hard';
  return 'soft';
}

function addressValue(value: string | undefined): string {
  if (!value) return '';
  const semicolon = value.indexOf(';');
  const raw = semicolon === -1 ? value : value.slice(semicolon + 1);
  return raw.trim().replace(/^<|>$/g, '').toLowerCase();
}

function parseFieldGroups(body: string): Headers[] {
  return body
    .replace(/\r\n/g, '\n')
    .split(/\n[ \t]*\n/)
    .map((block) => block.trim())
    .filter(Boolean)
    .map(parseHeaderBlock);
}

function originalHeadersOf(root: MimePart): Headers | null {
  const original = findPart(root, ['message/rfc822', 'text/rfc822-headers', 'message/global', 'message/global-headers']);
  if (!original) return null;
  if (original.parts.length > 0) return original.parts[0]?.headers ?? null;
  return parseHeaderBlock(splitHeadersAndBody(original.body).head);
}

export function parseInbound(raw: string): InboundReport {
  const root = parseMime(raw);
  const feedback = findPart(root, ['message/feedback-report']);
  if (feedback) {
    const fields = parseHeaderBlock(feedback.body);
    return {
      kind: 'complaint',
      feedbackType: (header(fields, 'feedback-type') ?? 'abuse').toLowerCase(),
      originalMailFrom: addressValue(header(fields, 'original-mail-from')) || null,
      originalRcptTo: addressValue(header(fields, 'original-rcpt-to')) || null,
      originalHeaders: originalHeadersOf(root),
    };
  }
  const status = findPart(root, ['message/delivery-status', 'message/global-delivery-status']);
  if (status) {
    const groups = parseFieldGroups(status.body);
    const perMessage = groups[0] ?? new Map<string, string[]>();
    const recipients: DsnRecipient[] = [];
    for (const group of groups.slice(1)) {
      const action = (header(group, 'action') ?? '').toLowerCase() as DsnAction;
      if (!['failed', 'delayed', 'delivered', 'relayed', 'expanded'].includes(action)) continue;
      const statusCode = (/\d\.\d{1,3}\.\d{1,3}/.exec(header(group, 'status') ?? '')?.[0] ?? (action === 'failed' ? '5.0.0' : '2.0.0'));
      const diagnostic = (header(group, 'diagnostic-code') ?? '').replace(/^smtp;\s*/i, '').slice(0, 500);
      recipients.push({
        recipient: addressValue(header(group, 'final-recipient') ?? header(group, 'original-recipient')),
        action,
        status: statusCode,
        diagnostic,
        bounceType: action === 'failed' ? classifyBounce(statusCode, diagnostic) : null,
      });
    }
    const envid = header(perMessage, 'original-envelope-id') ?? null;
    return { kind: 'dsn', envid: envid ? envid.trim() : null, recipients, originalHeaders: originalHeadersOf(root) };
  }
  return { kind: 'other' };
}
