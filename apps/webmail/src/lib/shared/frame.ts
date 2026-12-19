/**
 * Wraps sanitised message HTML in a complete document for the reading frame.
 *
 * The frame is sandboxed without `allow-scripts`, and this policy is the layer
 * behind that: nothing loads except images from our own `/mailapi/` (inline
 * attachments and the image proxy) and `data:` pictures. No scripts, fonts,
 * frames, forms or connections, whatever the sanitiser might have missed.
 */
export function buildFrameDocument(bodyHtml: string, origin: string): string {
  const csp = [
    "default-src 'none'",
    `img-src ${origin}/mailapi/ data:`,
    "style-src 'unsafe-inline'",
    "form-action 'none'",
    "base-uri 'none'",
  ].join("; ");
  // Messages are written for a white page; showing them on one keeps them readable in the dark theme too.
  const baseStyle =
    "html{color-scheme:light}" +
    "body{margin:0;padding:4px 2px 12px;background:#fff;color:#0f1626;font:15px/1.6 system-ui,-apple-system,'Segoe UI',Roboto,sans-serif;overflow-wrap:anywhere;word-break:break-word}" +
    "img{max-width:100%;height:auto}table{max-width:100%}pre{white-space:pre-wrap}" +
    "a{color:#1a4fe0}blockquote{margin:0 0 0 .6em;padding-left:.8em;border-left:3px solid #d5dbe6;color:#5b6577}";
  return (
    "<!doctype html><html><head><meta charset=\"utf-8\">" +
    `<meta http-equiv="Content-Security-Policy" content="${csp}">` +
    "<meta name=\"referrer\" content=\"no-referrer\">" +
    `<style>${baseStyle}</style></head><body>${bodyHtml}</body></html>`
  );
}
