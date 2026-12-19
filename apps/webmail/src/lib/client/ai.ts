import type { ApiErrorBody } from "@/lib/shared/types";
import { createEventReader, type DraftBody, type DraftEvent } from "@/lib/shared/ai-text";
import { accountHeaders, ApiError } from "./api";

export type DoneEvent = Extract<DraftEvent, { type: "done" }>;

/**
 * Asks for an AI draft and calls `onText` with each piece as it arrives.
 * Resolves with the final event, or rejects with an ApiError worded for the
 * person (code "aborted" when cancelled). Never sends anything by email.
 */
export async function streamDraft(
  body: DraftBody,
  csrf: string,
  options: { signal: AbortSignal; onText: (delta: string) => void; fetchImpl?: typeof fetch },
): Promise<DoneEvent> {
  const doFetch = options.fetchImpl ?? fetch;
  let response: Response;
  try {
    response = await doFetch("/mailapi/ai/draft", {
      method: "POST",
      headers: { ...accountHeaders(), accept: "application/x-ndjson, application/json", "content-type": "application/json", "x-rexo-csrf": csrf },
      body: JSON.stringify(body),
      credentials: "same-origin",
      cache: "no-store",
      signal: options.signal,
    });
  } catch {
    if (options.signal.aborted) throw new ApiError(0, "aborted", "Stopped.");
    throw new ApiError(0, "offline", "The server could not be reached. Check your connection and try again.");
  }
  if (!response.ok) {
    let parsed: ApiErrorBody | null = null;
    try {
      parsed = (await response.json()) as ApiErrorBody;
    } catch {
      parsed = null;
    }
    const error = parsed?.error;
    throw new ApiError(response.status, error?.code ?? "unexpected", error?.message ?? "The assistant could not start. Try again in a moment.", error?.fields ?? {});
  }

  let done: DoneEvent | null = null;
  let failure: Extract<DraftEvent, { type: "error" }> | null = null;
  const reader = createEventReader((event) => {
    if (event.type === "text") options.onText(event.text);
    else if (event.type === "done") done = event;
    else failure = event;
  });
  const decoder = new TextDecoder();
  try {
    const stream = response.body?.getReader();
    if (stream) {
      for (;;) {
        const { value, done: finished } = await stream.read();
        if (finished) break;
        reader.push(decoder.decode(value, { stream: true }));
      }
    }
    reader.push(decoder.decode());
    reader.end();
  } catch {
    if (options.signal.aborted) throw new ApiError(0, "aborted", "Stopped.");
    throw new ApiError(0, "interrupted", "The connection was lost while the draft was being written. Try again.");
  }
  if (failure) {
    const f = failure as Extract<DraftEvent, { type: "error" }>;
    throw new ApiError(502, f.code, f.message);
  }
  if (!done) {
    if (options.signal.aborted) throw new ApiError(0, "aborted", "Stopped.");
    throw new ApiError(0, "interrupted", "The draft stopped before it was finished. Try again.");
  }
  return done;
}
