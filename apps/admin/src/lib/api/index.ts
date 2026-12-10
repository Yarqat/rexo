/**
 * Every call the admin panel makes to the Rexo API, in one place. Paths,
 * bodies and answers match the API's controllers and DTOs (apps/api/src);
 * test/contract runs these same functions against the real API.
 * Screens import `api` from here and never call fetch themselves.
 *
 * The API refuses unknown body fields and query parameters, so each function
 * sends exactly what its DTO names and nothing else.
 */

import { createHttp, type Http } from "./client";
import type {
  Admin,
  AdminCreateInput,
  AdminUpdateInput,
  Alias,
  AliasCreateInput,
  AliasListParams,
  ApiToken,
  ApiTokenCreateInput,
  AuditEvent,
  AuditParams,
  BootstrapInput,
  BootstrapResult,
  CreatedApiToken,
  DeletedDomain,
  DeletedMailbox,
  DkimRotation,
  DnsReport,
  Domain,
  DomainCreateInput,
  DomainListParams,
  DomainUpdateInput,
  DomainVerifyResult,
  Health,
  ListParams,
  LoginInput,
  Mailbox,
  MailboxCreateInput,
  MailboxListParams,
  MailboxUpdateInput,
  Me,
  MfaConfirmed,
  MfaEnrollment,
  MfaRemoveInput,
  Ok,
  Organization,
  OrganizationCreateInput,
  OrganizationUpdateInput,
  Overview,
  Paged,
  QueueItem,
  RecoveryCodes,
  RecoveryCodesInput,
  ServiceStatus,
  SetupStatus,
} from "./types";

export * from "./types";
export { ApiError, toApiError } from "./client";

const id = (value: string) => encodeURIComponent(value);

export function createApi(http: Http) {
  return {
    http,

    health: () => http.get<Health>("/health", { quietUnauthorized: true }),

    setup: {
      status: () => http.get<SetupStatus>("/setup/status", { quietUnauthorized: true }),
      /** Creates the owner and first organisation, and signs the owner in. Works once. */
      bootstrap: (input: BootstrapInput) =>
        http.post<BootstrapResult>("/setup/bootstrap", { body: input, quietUnauthorized: true }),
    },

    auth: {
      /** Rejects with `error.mfaRequired` when a two-step code is needed or was wrong. */
      login: (input: LoginInput) => http.post<Me>("/auth/login", { body: input, quietUnauthorized: true }),
      logout: () => http.post<Ok>("/auth/logout", { quietUnauthorized: true }),
      me: () => http.get<Me>("/auth/me", { quietUnauthorized: true }),
      mfaEnroll: () => http.post<MfaEnrollment>("/auth/mfa/enroll"),
      /** Turns two-step sign-in on and returns the recovery codes, once. */
      mfaConfirm: (code: string) => http.post<MfaConfirmed>("/auth/mfa/confirm", { body: { code } }),
      /** Needs the current password, or a current code from the authenticator app (a recovery code also works). */
      mfaRemove: (input: MfaRemoveInput) => http.delete<Ok>("/auth/mfa", { body: input }),
      /** Replaces the recovery codes and returns the new ones, once. Needs the current password or an authenticator code. */
      regenerateRecoveryCodes: (input: RecoveryCodesInput) =>
        http.post<RecoveryCodes>("/auth/mfa/recovery-codes", { body: input }),
    },

    organizations: {
      list: (params?: ListParams) => http.get<Paged<Organization>>("/organizations", { query: params }),
      get: (orgId: string) => http.get<Organization>(`/organizations/${id(orgId)}`),
      create: (input: OrganizationCreateInput) => http.post<Organization>("/organizations", { body: input }),
      update: (orgId: string, input: OrganizationUpdateInput) =>
        http.patch<Organization>(`/organizations/${id(orgId)}`, { body: input }),
      /** Refused with 409 `organization_not_empty` while it still has domains. */
      remove: (orgId: string) => http.delete<Ok>(`/organizations/${id(orgId)}`),
    },

    domains: {
      list: (params?: DomainListParams) => http.get<Paged<Domain>>("/domains", { query: params }),
      get: (domainId: string) => http.get<Domain>(`/domains/${id(domainId)}`),
      create: (input: DomainCreateInput) => http.post<Domain>("/domains", { body: input }),
      update: (domainId: string, input: DomainUpdateInput) =>
        http.patch<Domain>(`/domains/${id(domainId)}`, { body: input }),
      /**
       * Refused with 409 `domain_not_empty` while the domain has mailboxes or
       * aliases, unless `force` is set, which deletes them with it. Mail on
       * disk is never deleted; the answer says where it still is.
       */
      remove: (domainId: string, options: { force?: boolean } = {}) =>
        http.delete<DeletedDomain>(`/domains/${id(domainId)}`, { query: options.force ? { force: true } : undefined }),
      /** Looks for the ownership TXT record now. Always resolves; read `verified`. */
      verify: (domainId: string) => http.post<DomainVerifyResult>(`/domains/${id(domainId)}/verify`),
      /** A live DNS check, done again on every call. */
      dns: (domainId: string) => http.get<DnsReport>(`/domains/${id(domainId)}/dns`),
      rotateDkim: (domainId: string) => http.post<DkimRotation>(`/domains/${id(domainId)}/dkim/rotate`),
    },

    mailboxes: {
      list: (params?: MailboxListParams) => http.get<Paged<Mailbox>>("/mailboxes", { query: params }),
      get: (mailboxId: string) => http.get<Mailbox>(`/mailboxes/${id(mailboxId)}`),
      create: (input: MailboxCreateInput) => http.post<Mailbox>("/mailboxes", { body: input }),
      update: (mailboxId: string, input: MailboxUpdateInput) =>
        http.patch<Mailbox>(`/mailboxes/${id(mailboxId)}`, { body: input }),
      setPassword: (mailboxId: string, password: string) =>
        http.post<Ok>(`/mailboxes/${id(mailboxId)}/password`, { body: { password } }),
      /** The mailbox goes; its mail stays on the server's disk, and the answer says where. */
      remove: (mailboxId: string) => http.delete<DeletedMailbox>(`/mailboxes/${id(mailboxId)}`),
    },

    aliases: {
      list: (params?: AliasListParams) => http.get<Paged<Alias>>("/aliases", { query: params }),
      create: (input: AliasCreateInput) => http.post<Alias>("/aliases", { body: input }),
      remove: (aliasId: string) => http.delete<Ok>(`/aliases/${id(aliasId)}`),
    },

    admins: {
      list: (params?: ListParams) => http.get<Paged<Admin>>("/admins", { query: params }),
      create: (input: AdminCreateInput) => http.post<Admin>("/admins", { body: input }),
      /**
       * Anyone may change their own name, and their own password or email
       * address with `currentPassword`. Only an owner may change someone
       * else's email address. Roles, disabling and resetting two-step sign-in
       * are for other people's accounts only.
       */
      update: (adminId: string, input: AdminUpdateInput) => http.patch<Admin>(`/admins/${id(adminId)}`, { body: input }),
      remove: (adminId: string) => http.delete<Ok>(`/admins/${id(adminId)}`),
      /** Another administrator's API tokens, for owners and for organisation administrators within their scope. */
      tokens: (adminId: string, params?: ListParams) =>
        http.get<Paged<ApiToken>>(`/admins/${id(adminId)}/api-tokens`, { query: params }),
      /** Revokes one of another administrator's API tokens. It stops working at once. */
      removeToken: (adminId: string, tokenId: string) =>
        http.delete<Ok>(`/admins/${id(adminId)}/api-tokens/${id(tokenId)}`),
    },

    /** The caller's own tokens. Creating one needs the caller's current password. */
    tokens: {
      list: (params?: ListParams) => http.get<Paged<ApiToken>>("/api-tokens", { query: params }),
      create: (input: ApiTokenCreateInput) => http.post<CreatedApiToken>("/api-tokens", { body: input }),
      remove: (tokenId: string) => http.delete<Ok>(`/api-tokens/${id(tokenId)}`),
    },

    /** Owner only. Answers 502 `queue_unavailable` when Postfix cannot be reached. */
    queue: {
      list: (params?: ListParams) => http.get<Paged<QueueItem>>("/queue", { query: params }),
      flush: () => http.post<Ok>("/queue/flush"),
      retry: (queueId: string) => http.post<Ok>(`/queue/${id(queueId)}/retry`),
      remove: (queueId: string) => http.delete<Ok>(`/queue/${id(queueId)}`),
    },

    /** Owner only. */
    services: () => http.get<ServiceStatus[]>("/services"),

    /** Owner sees everything; an organisation's administrator sees their organisation's events. */
    audit: (params?: AuditParams) => http.get<Paged<AuditEvent>>("/audit", { query: params }),

    /**
     * Totals over everything the caller administers, or over one organisation
     * they can see (404 otherwise). The queue size is server-wide and owner-only.
     */
    overview: (params: { organizationId?: string } = {}) =>
      http.get<Overview>("/stats/overview", { query: params.organizationId ? { organizationId: params.organizationId } : undefined }),
  };
}

export type Api = ReturnType<typeof createApi>;

/** Same-origin `/api/v1` in production; a full address only when one is set for development. */
export const API_BASE_URL = process.env.NEXT_PUBLIC_API_URL || "/api/v1";

export const api = createApi(createHttp({ baseUrl: API_BASE_URL }));
