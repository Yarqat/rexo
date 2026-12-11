import type { DeliveryOptions } from "@/lib/shared/delivery";
import { authed, json } from "@/lib/server/http";
import { internalApi } from "@/lib/server/internal-api";

/** What the compose window may offer. Nothing to offer when the API cannot be reached. */
export const GET = authed(async ({ session }) => {
  try {
    const options = await internalApi<{ readSignalAllowed: boolean }>(session.address, "/delivery/options", { timeoutMs: 5000 });
    return json({ available: true, readSignalAllowed: options.readSignalAllowed === true } satisfies DeliveryOptions);
  } catch {
    return json({ available: false, readSignalAllowed: false } satisfies DeliveryOptions);
  }
});
