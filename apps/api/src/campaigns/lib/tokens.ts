import { createHmac, hkdfSync, timingSafeEqual } from 'node:crypto';

/**
 * Signed tokens for links and addresses in campaign mail. Each purpose has
 * its own key derived from REXO_SECRET_KEY, so a token made for one thing
 * (a click link) cannot be replayed as another (an unsubscribe).
 *
 * Ids are UUIDs written as 32 lowercase hex characters. Everything is
 * lowercase hex so a mail server that lowercases the bounce address does not
 * break it.
 */
export type TokenPurpose = 'unsubscribe' | 'confirm' | 'bounce' | 'click' | 'open' | 'web';

const MAC_HEX = { unsubscribe: 24, confirm: 24, bounce: 12, click: 16, open: 16, web: 24 } as const;

export function uuidToHex(id: string): string {
  return id.replace(/-/g, '').toLowerCase();
}

export function hexToUuid(hex: string): string | null {
  if (!/^[0-9a-f]{32}$/.test(hex)) return null;
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export class CampaignTokens {
  private readonly keys = new Map<TokenPurpose, Buffer>();

  constructor(master: Buffer) {
    for (const purpose of Object.keys(MAC_HEX) as TokenPurpose[]) {
      this.keys.set(purpose, Buffer.from(hkdfSync('sha256', master, Buffer.alloc(0), `rexo:campaigns:${purpose}`, 32)));
    }
  }

  private mac(purpose: TokenPurpose, body: string): string {
    const key = this.keys.get(purpose) as Buffer;
    return createHmac('sha256', key).update(body).digest('hex').slice(0, MAC_HEX[purpose]);
  }

  /** `<body><mac>`: the body is one or more ids in hex, the mac a fixed number of hex digits. */
  sign(purpose: TokenPurpose, ...ids: string[]): string {
    const body = ids.map(uuidToHex).join('');
    return body + this.mac(purpose, body);
  }

  /** The ids, or null when the token was not made by this server for this purpose. */
  verify(purpose: TokenPurpose, token: string, idCount: number): string[] | null {
    const want = idCount * 32 + MAC_HEX[purpose];
    if (typeof token !== 'string' || token.length !== want || !/^[0-9a-f]+$/.test(token)) return null;
    const body = token.slice(0, idCount * 32);
    const given = Buffer.from(token.slice(idCount * 32));
    const expected = Buffer.from(this.mac(purpose, body));
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
    const ids: string[] = [];
    for (let i = 0; i < idCount; i += 1) {
      const id = hexToUuid(body.slice(i * 32, (i + 1) * 32));
      if (!id) return null;
      ids.push(id);
    }
    return ids;
  }
}

/** Local part of the bounce (VERP) address for one campaign message: bounces+<token>. */
export const BOUNCE_PREFIX = 'bounces+';
/** Address for feedback-loop (complaint) reports on each sending subdomain. */
export const FBL_LOCAL_PART = 'fbl';
/** Bounce address local part for mail that is not a campaign message (tests, confirmations). */
export const SYSTEM_BOUNCE_TOKEN = 'system';
