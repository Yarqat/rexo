import { recentSentTexts, originalForDraft } from "@/lib/server/ai";
import { parseDraftBody } from "@/lib/server/ai-request";
import { HttpError } from "@/lib/server/errors";
import { authed, readJson } from "@/lib/server/http";
import { internalApi, internalApiStream } from "@/lib/server/internal-api";
import { type AiStatus, fitPayload } from "@/lib/shared/ai-text";

/**
 * Streams an AI draft to the compose window, as newline-delimited JSON
 * events (`text` pieces, then `done` or `error`). Webmail never holds a
 * provider key: it reads the mail the draft needs from the person's own
 * mailbox and passes it to the API, which calls the provider.
 */
export const POST = authed(async ({ request, session, imap }) => {
  const body = parseDraftBody(await readJson<unknown>(request, 64_000));
  const status = await internalApi<AiStatus>(session.address, "/ai/status");
  if (!status.enabled) throw new HttpError(403, "ai_disabled", "AI drafting is not switched on for your domain. Ask your administrator.");

  const original = body.original ? await imap((client) => originalForDraft(client, body.original!.folder, body.original!.uid)) : undefined;
  // Only when the administrator allows it for the domain. A failure here only means drafts sound less like the person.
  const sentExamples = status.learnFromSent > 0 ? await imap((client) => recentSentTexts(client, status.learnFromSent)).catch(() => []) : [];

  const payload = fitPayload({
    action: body.action,
    instruction: body.instruction,
    subject: body.subject,
    draft: body.draft,
    original,
    sentExamples: sentExamples.length > 0 ? sentExamples : undefined,
  });
  const upstream = await internalApiStream(session.address, "/ai/draft", payload, request.signal);
  return new Response(upstream.body, {
    status: 200,
    headers: {
      "content-type": "application/x-ndjson; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      "referrer-policy": "no-referrer",
      // Pieces must reach the browser as they arrive, not after the whole draft.
      "x-accel-buffering": "no",
    },
  });
});
