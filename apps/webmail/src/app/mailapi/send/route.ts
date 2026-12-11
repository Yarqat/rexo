import type { ComposePayload } from "@/lib/shared/types";
import { sendMessage } from "@/lib/server/compose";
import { authed, json, readJson } from "@/lib/server/http";
import { buildOutgoing } from "@/lib/server/outgoing";
import { finishSent } from "@/lib/server/outbox/deliver";
import { loadSettings } from "@/lib/server/settings";

/** Sends at once. With undo send switched on, the compose window uses `/mailapi/outbox` instead. */
export const POST = authed(async ({ request, session, imap }) => {
  const payload = await readJson<ComposePayload>(request, 5 * 1024 * 1024);
  const settings = await loadSettings(session.address);
  // Checks the From address and registers the "opened" signal before anything is sent.
  const built = await buildOutgoing(session.address, settings, payload);

  await sendMessage(session, built);

  // The message is on its way. Nothing below may turn that into an error,
  // or the person would send it a second time.
  const savedToSent = await finishSent(imap, session.address, payload, built).catch(() => false);
  return json({ ok: true, savedToSent });
});
