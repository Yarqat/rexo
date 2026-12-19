import type { Identity } from "@/lib/shared/sharing";
import { HttpError } from "./errors";
import { internalApi } from "./internal-api";

/** Who a message is sent as, after the server has checked the person may use that address. */
export interface SendIdentity {
  /** Goes in From and is the envelope sender. */
  address: string;
  /** Display name for From; empty to use the person's own name. */
  displayName: string;
  /** True when the person sends on behalf of another mailbox: their own address goes in Sender. */
  onBehalf: boolean;
}

type FetchIdentities = (address: string) => Promise<Identity[]>;

const fromApi: FetchIdentities = async (address) => {
  const result = await internalApi<{ items?: unknown }>(address, "/sharing/identities");
  const items = Array.isArray(result?.items) ? result.items : [];
  return items.flatMap((raw): Identity[] => {
    if (!raw || typeof raw !== "object") return [];
    const r = raw as Record<string, unknown>;
    const kind = r.kind;
    if (typeof r.address !== "string" || (kind !== "own" && kind !== "alias" && kind !== "send_as" && kind !== "on_behalf")) return [];
    return [{ address: r.address.toLowerCase(), displayName: typeof r.displayName === "string" ? r.displayName : "", kind }];
  });
};

/**
 * The addresses the signed-in mailbox may send from. When the API cannot be
 * reached the mailbox's own address is still offered, so sending never
 * depends on it.
 */
export async function listIdentities(address: string, fetchIdentities: FetchIdentities = fromApi): Promise<Identity[]> {
  const own: Identity = { address: address.toLowerCase(), displayName: "", kind: "own" };
  let items: Identity[];
  try {
    items = await fetchIdentities(address);
  } catch {
    return [own];
  }
  const rest = items.filter((i) => i.address !== own.address);
  const seen = new Set<string>();
  return [own, ...rest.filter((i) => (seen.has(i.address) ? false : (seen.add(i.address), true)))];
}

/**
 * Checks the From address the browser asked for against what the API says
 * this mailbox may use, right now. The browser's list is never trusted, and
 * Postfix checks the envelope sender again (mail_sender_logins).
 */
export async function resolveIdentity(address: string, requested: unknown, fetchIdentities: FetchIdentities = fromApi): Promise<SendIdentity> {
  const me = address.toLowerCase();
  const wanted = typeof requested === "string" ? requested.trim().toLowerCase() : "";
  if (!wanted || wanted === me) return { address: me, displayName: "", onBehalf: false };

  let items: Identity[];
  try {
    items = await fetchIdentities(address);
  } catch {
    throw new HttpError(
      503,
      "identities_unavailable",
      "Sending from another address is not available right now. Send from your own address, or try again in a moment.",
      { from: "This address cannot be checked right now." },
    );
  }
  const match = items.find((i) => i.address === wanted && i.kind !== "own");
  if (!match) {
    throw new HttpError(403, "from_not_allowed", `You are not allowed to send from ${wanted}. Choose another address, or ask your administrator for access.`, {
      from: "You cannot send from this address.",
    });
  }
  return {
    address: match.address,
    // An alias is still the person: their own name stays on it.
    displayName: match.kind === "alias" ? "" : match.displayName,
    onBehalf: match.kind === "on_behalf",
  };
}
