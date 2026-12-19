import { Prisma } from '@prisma/client';
import { validationFailed } from '../common/errors';
import { isDesign, LIMITS, normalizeDesign, renderDesign } from './lib/email-design';

/** Rendered HTML of a design can be larger than hand-written HTML (tables, inline styles), but not without bound. */
export const MAX_DESIGN_HTML = 400_000;

/**
 * What to store for a message sent from the email designer: the cleaned
 * design and the HTML rendered from it here, on the server. HTML the browser
 * sent with a design is never used, so the HTML block's sanitising and the
 * link checks cannot be skipped by a hand-made request.
 *
 * `undefined` (not sent) changes nothing; `null` stops using the designer
 * and keeps whatever HTML is stored or sent.
 */
export function designUpdate(design: unknown): { design?: Prisma.InputJsonValue | typeof Prisma.DbNull; html?: string } {
  if (design === undefined) return {};
  if (design === null) return { design: Prisma.DbNull };
  if (!isDesign(design)) throw validationFailed({ design: 'This is not a design made with the email designer.' });
  if (JSON.stringify(design).length > LIMITS.json) {
    throw validationFailed({ design: 'The design is too large. Remove some blocks or split it into two messages.' });
  }
  const clean = normalizeDesign(design);
  const html = renderDesign(clean);
  if (html.length > MAX_DESIGN_HTML) throw validationFailed({ design: 'The design makes a message too large to send. Remove some blocks.' });
  return { design: clean as unknown as Prisma.InputJsonValue, html };
}

/** The stored design for API answers. */
export function storedDesign(value: Prisma.JsonValue | null): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value : null;
}
