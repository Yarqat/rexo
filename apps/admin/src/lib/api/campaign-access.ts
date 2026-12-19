/**
 * Who may use campaigns, and nothing else (apps/api/src/campaign-access).
 * For the server owner and organisation administrators. Mounted as
 * `api.campaignAccess`.
 */

import type { Http } from "./client";
import type { ListParams, Paged } from "./types";

export type CampaignSignIn = "mailbox" | "separate";

export interface CampaignPerson {
  adminId: string;
  name: string;
  email: string;
  /** `mailbox`: signs in with their mailbox address and password. `separate`: their own admin-panel sign-in. */
  signIn: CampaignSignIn;
  organizationId: string;
  organizationName: string;
  grantedAt: string;
  lastLoginAt: string | null;
  disabled: boolean;
  mfaEnabled: boolean;
  /** Also has other roles in the admin panel. */
  otherAccess: boolean;
}

export interface CampaignPeopleParams extends ListParams {
  organizationId?: string;
}

export type CampaignAccessInput =
  | { signIn: "mailbox"; mailboxId: string; organizationId?: string }
  | { signIn: "separate"; email: string; name: string; password: string; organizationId?: string };

export interface CampaignAccessRevoked {
  ok: boolean;
  /** The account went too (it had no other access). */
  accountDeleted: boolean;
}

const id = (value: string) => encodeURIComponent(value);

export function createCampaignAccessApi(http: Http) {
  return {
    list: (params?: CampaignPeopleParams) => http.get<Paged<CampaignPerson>>("/campaign-access", { query: params }),
    /** 409 `already_has_access` when they can already use campaigns there. */
    grant: (input: CampaignAccessInput) => http.post<CampaignPerson>("/campaign-access", { body: input }),
    /** Their sessions end at once. `deleteAccount` removes a separate sign-in that has no other access left. */
    revoke: (adminId: string, options: { organizationId?: string; deleteAccount?: boolean } = {}) =>
      http.delete<CampaignAccessRevoked>(`/campaign-access/${id(adminId)}`, {
        query: {
          ...(options.organizationId ? { organizationId: options.organizationId } : {}),
          ...(options.deleteAccount ? { deleteAccount: "true" } : {}),
        },
      }),
  };
}
