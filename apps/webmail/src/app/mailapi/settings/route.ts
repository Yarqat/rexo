import { authed, json, readJson } from "@/lib/server/http";
import { saveSettings, validateSettings } from "@/lib/server/settings";

export const PUT = authed(async ({ request, session }) => {
  const settings = validateSettings(await readJson<unknown>(request, 20_000));
  await saveSettings(session.address, settings);
  return json(settings);
});
