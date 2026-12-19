import { AI_TEXT_LIMITS, type DraftAction, type DraftBody } from "@/lib/shared/ai-text";
import { HttpError } from "./errors";

/** AI drafting: checks the browser's request before anything is read from the mailbox or sent to the API. */

const ACTIONS: DraftAction[] = ["draft", "improve", "shorter", "formal"];

function optionalText(value: unknown, field: string, max: number): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") throw new HttpError(400, "invalid_request", `The field "${field}" must be text.`);
  if (value.length > max) {
    const what = field === "draft" ? "Your text is too long for the assistant. Shorten it, or work on one part at a time." : `The ${field} is too long.`;
    throw new HttpError(400, "too_long", what, { [field]: what });
  }
  return value;
}

/** Checks what the browser sent to /mailapi/ai/draft. Unknown fields are ignored, never forwarded. */
export function parseDraftBody(input: unknown): DraftBody {
  const body = (input ?? {}) as Record<string, unknown>;
  const action = body.action as DraftAction;
  if (!ACTIONS.includes(action)) throw new HttpError(400, "invalid_request", "Choose what the assistant should do.");
  const out: DraftBody = {
    action,
    instruction: optionalText(body.instruction, "instruction", AI_TEXT_LIMITS.instruction),
    subject: optionalText(body.subject, "subject", AI_TEXT_LIMITS.subject),
    draft: optionalText(body.draft, "draft", AI_TEXT_LIMITS.draft),
  };
  if (body.original !== undefined && body.original !== null) {
    const original = body.original as Record<string, unknown>;
    const folder = original.folder;
    const uid = original.uid;
    if (typeof folder !== "string" || !folder || folder.length > 500 || /[\u0000-\u001f]/.test(folder)) {
      throw new HttpError(400, "invalid_request", "The message being answered could not be found.");
    }
    if (typeof uid !== "number" || !Number.isInteger(uid) || uid < 1 || uid > 0xffffffff) {
      throw new HttpError(400, "invalid_request", "The message being answered could not be found.");
    }
    out.original = { folder, uid };
  }
  if (action !== "draft" && !out.draft?.trim()) {
    throw new HttpError(400, "draft_required", "Write something first, then ask to improve, shorten or formalise it.");
  }
  if (action === "draft" && !out.instruction?.trim() && !out.original && !out.draft?.trim()) {
    throw new HttpError(400, "instruction_required", "Say what the email should be about.", { instruction: "Say what the email should be about." });
  }
  return out;
}
