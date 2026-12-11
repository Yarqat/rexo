import { escapeHtml } from './render';

/**
 * The few pages people see after clicking a link in a campaign message
 * (confirm, unsubscribe). Plain HTML with inline styles and no scripts, so
 * they work in every browser and under a strict content security policy.
 */

export const PAGE_CSP = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; form-action 'self'; frame-ancestors 'none'; base-uri 'none'";

export interface PageOptions {
  title: string;
  /** Plain-text paragraphs. */
  paragraphs: string[];
  /** A button that posts back to `action` (same address by default). */
  button?: { label: string; action: string };
}

export function renderPage(options: PageOptions): string {
  const paragraphs = options.paragraphs.map((p) => `<p>${escapeHtml(p)}</p>`).join('\n      ');
  const form = options.button
    ? `<form method="post" action="${escapeHtml(options.button.action)}"><button type="submit">${escapeHtml(options.button.label)}</button></form>`
    : '';
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <meta name="robots" content="noindex">
    <title>${escapeHtml(options.title)}</title>
    <style>
      body { margin: 0; font-family: system-ui, -apple-system, "Segoe UI", sans-serif; background: #f6f7f9; color: #111827; }
      main { max-width: 32rem; margin: 12vh auto; padding: 2rem; background: #fff; border-radius: 1.25rem; box-shadow: 0 1px 3px rgba(0,0,0,.08); }
      h1 { font-size: 1.375rem; margin: 0 0 1rem; }
      p { line-height: 1.6; color: #374151; }
      button { margin-top: 1rem; font: inherit; font-weight: 600; padding: .75rem 1.25rem; border: 0; border-radius: .75rem; background: #111827; color: #fff; cursor: pointer; }
      @media (prefers-color-scheme: dark) { body { background: #0b0d12; color: #f3f4f6; } main { background: #151821; } p { color: #d1d5db; } button { background: #f3f4f6; color: #111827; } }
    </style>
  </head>
  <body>
    <main>
      <h1>${escapeHtml(options.title)}</h1>
      ${paragraphs}
      ${form}
    </main>
  </body>
</html>
`;
}

/** A transparent 1x1 GIF. */
export const PIXEL_GIF = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');
