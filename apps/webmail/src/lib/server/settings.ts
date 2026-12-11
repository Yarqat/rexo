import { DEFAULT_UNDO_SEND_DELAY, UNDO_SEND_DELAYS, type Density, type Settings, type Theme } from "@/lib/shared/types";
import { HttpError } from "./errors";
import { KEY_PREFIX, redis } from "./redis";

export const DEFAULT_SETTINGS: Settings = { displayName: "", signature: "", theme: "system", density: "comfortable", undoSendSeconds: DEFAULT_UNDO_SEND_DELAY };

const THEMES: Theme[] = ["system", "light", "dark"];
const DENSITIES: Density[] = ["comfortable", "compact"];

function key(address: string): string {
  return `${KEY_PREFIX}settings:${address.toLowerCase()}`;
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

  if (Object.keys(fields).length > 0 || !theme || !density || undoSendSeconds === undefined) {
    throw new HttpError(400, "invalid_settings", "Some settings could not be saved. Check the marked fields.", fields);
  }
  return { displayName, signature, theme, density, undoSendSeconds };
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
