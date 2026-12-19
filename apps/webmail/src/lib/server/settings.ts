import { DEFAULT_UNDO_SEND_DELAY, UNDO_SEND_DELAYS, type Density, type Settings, type Theme } from "@/lib/shared/types";
import { HttpError } from "./errors";
import { KEY_PREFIX, redis } from "./redis";

export const DEFAULT_SETTINGS: Settings = { displayName: "", signature: "", theme: "system", density: "comfortable", undoSendSeconds: DEFAULT_UNDO_SEND_DELAY };

const THEMES: Theme[] = ["system", "light", "dark"];
const DENSITIES: Density[] = ["comfortable", "compact"];

function key(address: string): string {
  return `${KEY_PREFIX}settings:${address.toLowerCase()}`;
}

export const MAX_TRUSTED_IMAGE_SENDERS = 500;
const DOMAIN_RE = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;

/** An address or "@domain" for "always load pictures", lowercased, or null when it is neither. */
export function cleanTrustedSender(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const v = value.trim().toLowerCase();
  if (v.startsWith("@")) return DOMAIN_RE.test(v.slice(1)) ? v : null;
  const at = v.lastIndexOf("@");
  if (at <= 0 || v.indexOf("@") !== at || at > 64 || v.length > 254 || /[\s<>"(),;:\\[\]\u0000-\u001f]/.test(v)) return null;
  return DOMAIN_RE.test(v.slice(at + 1)) ? v : null;
}

/** Accepts only known fields with sane values; anything else is an error the form can show. */
export function validateSettings(input: unknown): Settings {
  const v = (typeof input === "object" && input !== null ? input : {}) as Record<string, unknown>;
  const fields: Record<string, string> = {};

  const displayName = typeof v.displayName === "string" ? v.displayName.trim() : "";
  if (displayName.length > 100 || /[\u0000-\u001f\u007f]/.test(displayName)) {
    fields.displayName = "Use a name of up to 100 characters on one line.";
  }
  const signature = typeof v.signature === "string" ? v.signature.replace(/\r\n/g, "\n").trimEnd() : "";
  if (signature.length > 2000) fields.signature = "Keep the signature under 2,000 characters.";

  const theme = THEMES.includes(v.theme as Theme) ? (v.theme as Theme) : null;
  if (!theme) fields.theme = "Choose light, dark or match my device.";
  const density = DENSITIES.includes(v.density as Density) ? (v.density as Density) : null;
  if (!density) fields.density = "Choose comfortable or compact.";

  const undoSendSeconds = v.undoSendSeconds === undefined ? DEFAULT_UNDO_SEND_DELAY : UNDO_SEND_DELAYS.find((d) => d === v.undoSendSeconds);
  if (undoSendSeconds === undefined) fields.undoSendSeconds = "Choose off, 5, 10, 20 or 30 seconds.";

  let trustedImageSenders: string[] | undefined;
  if (v.trustedImageSenders !== undefined) {
    const list = Array.isArray(v.trustedImageSenders) ? v.trustedImageSenders.map(cleanTrustedSender) : [null];
    if (list.some((x) => x === null) || list.length > MAX_TRUSTED_IMAGE_SENDERS) {
      fields.trustedImageSenders = `List up to ${MAX_TRUSTED_IMAGE_SENDERS} addresses or @domains.`;
    } else {
      trustedImageSenders = [...new Set(list as string[])];
    }
  }

  // --- tracking: whether "Track" starts ticked; absent means both off.
  const td = v.trackingDefault as Record<string, unknown> | null | undefined;
  const trackingDefault =
    td === undefined || td === null
      ? undefined
      : typeof td === "object" && typeof td.opens === "boolean" && typeof td.clicks === "boolean" && Object.keys(td).length === 2
        ? { opens: td.opens, clicks: td.clicks }
        : null;
  if (trackingDefault === null) fields.trackingDefault = "Choose whether opens and clicks are tracked by default.";

  if (Object.keys(fields).length > 0 || !theme || !density || undoSendSeconds === undefined || trackingDefault === null) {
    throw new HttpError(400, "invalid_settings", "Some settings could not be saved. Check the marked fields.", fields);
  }
  return {
    displayName,
    signature,
    theme,
    density,
    undoSendSeconds,
    ...(trustedImageSenders ? { trustedImageSenders } : {}),
    ...(trackingDefault ? { trackingDefault } : {}),
  };
}

export async function loadSettings(address: string): Promise<Settings> {
  const raw = await redis().get(key(address));
  if (!raw) return { ...DEFAULT_SETTINGS };
  try {
    return validateSettings({ ...DEFAULT_SETTINGS, ...(JSON.parse(raw) as object) });
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export async function saveSettings(address: string, settings: Settings): Promise<void> {
  await redis().set(key(address), JSON.stringify(settings));
}

/** Adds or removes one "always load pictures" sender. Returns the list as saved. */
export async function changeTrustedImageSenders(address: string, change: { add?: unknown; remove?: unknown }): Promise<string[]> {
  const add = change.add === undefined ? null : cleanTrustedSender(change.add);
  const remove = change.remove === undefined ? null : cleanTrustedSender(change.remove);
  if ((change.add !== undefined && !add) || (change.remove !== undefined && !remove) || (!add && !remove)) {
    throw new HttpError(400, "invalid_sender", "Enter an address such as news@example.com, or @example.com for a whole domain.", { address: "Enter an address or @domain." });
  }
  const settings = await loadSettings(address);
  let list = (settings.trustedImageSenders ?? []).filter((x) => x !== remove);
  if (add && !list.includes(add)) {
    if (list.length >= MAX_TRUSTED_IMAGE_SENDERS) {
      throw new HttpError(409, "too_many_senders", `You can list at most ${MAX_TRUSTED_IMAGE_SENDERS} senders. Remove some first.`);
    }
    list = [...list, add];
  }
  await saveSettings(address, { ...settings, trustedImageSenders: list });
  return list;
}
