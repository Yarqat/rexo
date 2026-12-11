import { HttpError } from "@/lib/server/errors";
import { authed, json, readJson } from "@/lib/server/http";
import { loadSettings } from "@/lib/server/settings";
import { signatureForCompose } from "@/lib/server/signatures";
import { isSignatureId } from "@/lib/shared/signatures";

/** A signature ready to place in a message being written, with its pictures copied into uploads. */
export const POST = authed(async ({ request, session }) => {
  const { id } = await readJson<{ id?: unknown }>(request, 4096);
  if (!isSignatureId(id)) throw new HttpError(400, "invalid_request", "Choose a signature.");
  const settings = await loadSettings(session.address);
  return json(await signatureForCompose(session.address, id, settings.signature));
});
