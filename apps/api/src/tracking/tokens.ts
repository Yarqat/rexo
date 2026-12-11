import { createHmac, hkdfSync, randomBytes, timingSafeEqual } from 'node:crypto';

/**
 * Tracking addresses: /t/o/<token> (the open pixel) and /t/c/<token> (one
 * link). A token is the message's random public id, the link's position and
 * an HMAC over both, keyed from REXO_SECRET_KEY. Every token has the same
 * length, so nothing about a message shows in its addresses, and a token
 * that was not issued by this server can be refused without a lookup.
 */

export type TokenKind = 'open' | 'click';

const VERSION = 1;
const KIND_BYTE: Record<TokenKind, number> = { open: 1, click: 2 };
const PUBLIC_ID_BYTES = 16;
const MAC_BYTES = 16;
/** version + kind + public id + index (uint16) */
const PAYLOAD_BYTES = 2 + PUBLIC_ID_BYTES + 2;
const TOKEN_BYTES = PAYLOAD_BYTES + MAC_BYTES;

/** 36 bytes in base64url. */
export const TOKEN_LENGTH = 48;
export const TOKEN_RE = /^[A-Za-z0-9_-]{48}$/;
export const PUBLIC_ID_RE = /^[A-Za-z0-9_-]{22}$/;
/** Links per message; the index travels as a 16-bit number. */
export const MAX_LINKS = 200;

/** Looked up when a token is malformed, so a bad token costs the same query as a good one. */
const DUMMY_PUBLIC_ID = 'AAAAAAAAAAAAAAAAAAAAAA';

export interface ReadToken {
  publicId: string;
  index: number;
  /** True only for a token this server signed, for this kind of address. */
  valid: boolean;
}

export class TrackingKeys {
  private readonly tokenKey: Buffer;
  private readonly networkKey: Buffer;

  constructor(master: Buffer) {
    // Separate keys per purpose, so a network hash can never be used as a token signature.
    this.tokenKey = Buffer.from(hkdfSync('sha256', master, Buffer.alloc(0), 'rexo:tracking-token', 32));
    this.networkKey = Buffer.from(hkdfSync('sha256', master, Buffer.alloc(0), 'rexo:tracking-network', 32));
  }

  private payload(kind: TokenKind, publicId: Buffer, index: number): Buffer {
    const out = Buffer.alloc(PAYLOAD_BYTES);
    out[0] = VERSION;
    out[1] = KIND_BYTE[kind];
    publicId.copy(out, 2, 0, PUBLIC_ID_BYTES);
    out.writeUInt16BE(index, 2 + PUBLIC_ID_BYTES);
    return out;
  }

  private mac(payload: Buffer): Buffer {
    return createHmac('sha256', this.tokenKey).update(payload).digest().subarray(0, MAC_BYTES);
  }

  sign(kind: TokenKind, publicId: string, index = 0): string {
    const id = Buffer.from(publicId, 'base64url');
    if (!PUBLIC_ID_RE.test(publicId) || id.length !== PUBLIC_ID_BYTES) throw new Error('Not a tracking public id.');
    if (!Number.isInteger(index) || index < 0 || index >= MAX_LINKS) throw new Error('Link index out of range.');
    const payload = this.payload(kind, id, index);
    return Buffer.concat([payload, this.mac(payload)]).toString('base64url');
  }

  /** Never throws. A malformed token reads as the dummy id, so callers do the same work either way. */
  read(kind: TokenKind, token: string): ReadToken {
    if (typeof token !== 'string' || !TOKEN_RE.test(token)) return { publicId: DUMMY_PUBLIC_ID, index: 0, valid: false };
    const raw = Buffer.from(token, 'base64url');
    if (raw.length !== TOKEN_BYTES) return { publicId: DUMMY_PUBLIC_ID, index: 0, valid: false };
    const payload = raw.subarray(0, PAYLOAD_BYTES);
    const expected = this.mac(payload);
    const macOk = timingSafeEqual(expected, raw.subarray(PAYLOAD_BYTES));
    const index = payload.readUInt16BE(2 + PUBLIC_ID_BYTES);
    const valid = macOk && payload[0] === VERSION && payload[1] === KIND_BYTE[kind] && index < MAX_LINKS;
    return { publicId: payload.subarray(2, 2 + PUBLIC_ID_BYTES).toString('base64url'), index: index < MAX_LINKS ? index : 0, valid };
  }

  /**
   * A keyed hash of the network an event came from, different for every
   * message: it counts distinct readers of one message, and cannot be used
   * to follow a reader from one message to another or to recover the address.
   */
  networkHash(publicId: string, prefix: string): string {
    return createHmac('sha256', this.networkKey).update(`${publicId}|${prefix}`).digest('hex').slice(0, 32);
  }
}

export function newPublicId(): string {
  return randomBytes(PUBLIC_ID_BYTES).toString('base64url');
}
