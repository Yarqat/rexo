/**
 * QR codes for two-step sign-in, drawn in the browser. The otpauth address
 * contains the shared secret, so it must never be sent to an outside
 * "QR image" service.
 */

import qrcode from "qrcode-generator";

export interface QrMatrix {
  size: number;
  /** One SVG path covering every dark square, in a `size` by `size` grid. */
  path: string;
}

export function qrMatrix(text: string): QrMatrix {
  const qr = qrcode(0, "M");
  qr.addData(text);
  qr.make();
  const size = qr.getModuleCount();
  let path = "";
  for (let row = 0; row < size; row += 1) {
    for (let col = 0; col < size; col += 1) {
      if (!qr.isDark(row, col)) continue;
      // Merge a run of dark squares into one rectangle to keep the path short.
      let run = 1;
      while (col + run < size && qr.isDark(row, col + run)) run += 1;
      path += `M${col} ${row}h${run}v1h-${run}z`;
      col += run - 1;
    }
  }
  return { size, path };
}

export interface OtpAuthDetails {
  issuer: string;
  account: string;
  secret: string;
}

/** Reads the parts of an otpauth:// address shown beside the QR code. */
export function parseOtpAuthUrl(url: string): OtpAuthDetails | null {
  if (!url.toLowerCase().startsWith("otpauth://totp/")) return null;
  const queryAt = url.indexOf("?");
  const labelRaw = url.slice("otpauth://totp/".length, queryAt === -1 ? undefined : queryAt);
  const params = new URLSearchParams(queryAt === -1 ? "" : url.slice(queryAt + 1));
  let label = labelRaw;
  try {
    label = decodeURIComponent(labelRaw);
  } catch {
    // Keep the raw label if it is not valid percent-encoding.
  }
  const colon = label.indexOf(":");
  return {
    issuer: params.get("issuer") ?? (colon === -1 ? "" : label.slice(0, colon).trim()),
    account: colon === -1 ? label : label.slice(colon + 1).trim(),
    secret: params.get("secret") ?? "",
  };
}

/** Secrets are easier to type in groups of four. */
export function groupSecret(secret: string): string {
  return secret.replace(/\s+/g, "").replace(/(.{4})(?=.)/g, "$1 ");
}
