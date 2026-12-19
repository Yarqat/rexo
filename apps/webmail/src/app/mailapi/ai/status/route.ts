import { authed, json } from "@/lib/server/http";
import { internalApi } from "@/lib/server/internal-api";
import type { AiStatus } from "@/lib/shared/ai-text";

const OFF: AiStatus = { enabled: false, provider: null, model: null, learnFromSent: 0, savedAnswers: [], notice: null };

/**
 * Whether AI drafting is on for the signed-in mailbox's domain, which
 * provider it uses (for the privacy notice) and the domain's saved answers.
 * If the API cannot be asked, compose simply shows no AI buttons.
 */
export const GET = authed(async ({ session }) => {
  try {
    return json(await internalApi<AiStatus>(session.address, "/ai/status"));
  } catch {
    return json(OFF);
  }
});
