import { authed, json, readJson } from "@/lib/server/http";
import { loadSettings, saveSettings, validateSettings } from "@/lib/server/settings";

export const PUT = authed(async ({ request, session }) => {
  const settings = validateSettings(await readJson<unknown>(request, 64_000));
  // The settings form may not know the "always load pictures" list; leaving it out keeps it.
  const saved = settings.trustedImageSenders === undefined ? { ...settings, ...pick((await loadSettings(session.address)).trustedImageSenders) } : settings;
  await saveSettings(session.address, saved);
  return json(saved);
});

function pick(list: string[] | undefined): { trustedImageSenders?: string[] } {
  return list && list.length > 0 ? { trustedImageSenders: list } : {};
}
