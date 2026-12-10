/**
 * Every call the admin panel makes to the Rexo API, in one place.
 * Paths and field names follow docs/architecture/CONTRACTS.md section 7.
 * Screens import `api` from here and never call fetch themselves.
 */

import { createHttp, type Http } from "./client";
import {
  normaliseAdmin,
  normaliseApiToken,
  normaliseAuditEvent,
  normaliseCreatedToken,
  normaliseDns,
  normaliseDomain,
  normaliseEnrollment,
  normaliseMe,
  normalisePaged,
  normaliseQueue,
  normaliseServices,
} from "./normalise";
import type {
  Admin,
  AdminCreateInput,
  AdminUpdateInput,
  Alias,
  AliasCreateInput,
  ApiToken,
  ApiTokenCreateInput,
  AuditEvent,
  AuditParams,
  BootstrapInput,
  CreatedApiToken,
  DnsReport,
  Domain,
  DomainCreateInput,
  DomainListParams,
  DomainUpdateInput,
  Health,
  ListParams,
  LoginInput,
  Mailbox,
  MailboxCreateInput,
  MailboxListParams,
  MailboxUpdateInput,
  Me,
  MfaEnrollment,
  Organization,
  Overview,
  Paged,
  QueueItem,
  ServiceStatus,
  SetupStatus,
} from "./types";

export * from "./types";
export { ApiError, toApiError } from "./client";

const id = (value: string) => encodeURIComponent(value);
const same = <T>(item: unknown) => item as T;

export function createApi(http: Http) {
  return {
    http,

    health: () => http.get<Health>("/health", { quietUnauthorized: true }),

    setup: {
      status: () => http.get<SetupStatus>("/setup/status", { quietUnauthorized: true }),
      bootstrap: (input: BootstrapInput) =>
        http.post<unknown>("/setup/bootstrap", { body: input, quietUnauthorized: true }),
    },

    auth: {
      /** Rejects with `error.mfaRequired` when a two-step code is needed. */
      login: (input: LoginInput) => http.post<unknown>("/auth/login", { body: input, quietUnauthorized: true }),
      logout: () => http.post<unknown>("/auth/logout", { quietUnauthorized: true }),
      me: async (): Promise<Me> => normaliseMe(await http.get<unknown>("/auth/me", { quietUnauthorized: true })),
      mfaEnroll: async (): Promise<MfaEnrollment> => normaliseEnrollment(await http.post<unknown>("/auth/mfa/enroll")),
      mfaConfirm: (code: string) => http.post<unknown>("/auth/mfa/confirm", { body: { code } }),
      mfaRemove: () => http.delete<unknown>("/auth/mfa"),
    },

    organizations: {
      list: async (params?: ListParams): Promise<Paged<Organization>> =>
        normalisePaged(await http.get<unknown>("/organizations", { query: params }), same<Organization>),
      get: (orgId: string) => http.get<Organization>(`/organizations/${id(orgId)}`),
      create: (input: { name: string }) => http.post<Organization>("/organizations", { body: input }),
      update: (orgId: string, input: { name?: string; suspended?: boolean }) =>
        http.patch<Organization>(`/organizations/${id(orgId)}`, { body: input }),
      remove: (orgId: string) => http.delete<unknown>(`/organizations/${id(orgId)}`),
    },

    domains: {
      list: async (params?: DomainListParams): Promise<Paged<Domain>> =>
        normalisePaged(await http.get<unknown>("/domains", { query: params }), normaliseDomain),
      get: async (domainId: string): Promise<Domain> =>
        normaliseDomain(await http.get<unknown>(`/domains/${id(domainId)}`)),
      create: async (input: DomainCreateInput): Promise<Domain> =>
        normaliseDomain(await http.post<unknown>("/domains", { body: input })),
      update: async (domainId: string, input: DomainUpdateInput): Promise<Domain> =>
        normaliseDomain(await http.patch<unknown>(`/domains/${id(domainId)}`, { body: input })),
      remove: (domainId: string) => http.delete<unknown>(`/domains/${id(domainId)}`),
      /** Asks the API to look for the ownership TXT record now. */
      verify: (domainId: string) => http.post<unknown>(`/domains/${id(domainId)}/verify`),
      dns: async (domainId: string): Promise<DnsReport> =>
        normaliseDns(await http.get<unknown>(`/domains/${id(domainId)}/dns`)),
      rotateDkim: (domainId: string) => http.post<unknown>(`/domains/${id(domainId)}/dkim/rotate`),
    },

    mailboxes: {
      list: async (params?: MailboxListParams): Promise<Paged<Mailbox>> =>
        normalisePaged(await http.get<unknown>("/mailboxes", { query: params }), same<Mailbox>),
      get: (mailboxId: string) => http.get<Mailbox>(`/mailboxes/${id(mailboxId)}`),
      create: (input: MailboxCreateInput) => http.post<Mailbox>("/mailboxes", { body: input }),
      update: (mailboxId: string, input: MailboxUpdateInput) =>
        http.patch<Mailbox>(`/mailboxes/${id(mailboxId)}`, { body: input }),
      setPassword: (mailboxId: string, password: string) =>
        http.post<unknown>(`/mailboxes/${id(mailboxId)}/password`, { body: { password } }),
      remove: (mailboxId: string) => http.delete<unknown>(`/mailboxes/${id(mailboxId)}`),
    },

    aliases: {
      list: async (params?: MailboxListParams): Promise<Paged<Alias>> =>
        normalisePaged(await http.get<unknown>("/aliases", { query: params }), same<Alias>),
      create: (input: AliasCreateInput) => http.post<Alias>("/aliases", { body: input }),
      remove: (aliasId: string) => http.delete<unknown>(`/aliases/${id(aliasId)}`),
    },

    admins: {
      list: async (params?: ListParams): Promise<Paged<Admin>> =>
        normalisePaged(await http.get<unknown>("/admins", { query: params }), normaliseAdmin),
      create: async (input: AdminCreateInput): Promise<Admin> =>
        normaliseAdmin(await http.post<unknown>("/admins", { body: input })),
      update: async (adminId: string, input: AdminUpdateInput): Promise<Admin> =>
        normaliseAdmin(await http.patch<unknown>(`/admins/${id(adminId)}`, { body: input })),
      remove: (adminId: string) => http.delete<unknown>(`/admins/${id(adminId)}`),
    },

    tokens: {
      list: async (params?: ListParams): Promise<Paged<ApiToken>> =>
        normalisePaged(await http.get<unknown>("/api-tokens", { query: params }), normaliseApiToken),
      create: async (input: ApiTokenCreateInput): Promise<CreatedApiToken> =>
        normaliseCreatedToken(await http.post<unknown>("/api-tokens", { body: input })),
      remove: (tokenId: string) => http.delete<unknown>(`/api-tokens/${id(tokenId)}`),
    },

    queue: {
      list: async (params: ListParams = {}): Promise<Paged<QueueItem>> =>
        normaliseQueue(await http.get<unknown>("/queue", { query: params }), params),
      flush: () => http.post<unknown>("/queue/flush"),
      retry: (queueId: string) => http.post<unknown>(`/queue/${id(queueId)}/retry`),
      remove: (queueId: string) => http.delete<unknown>(`/queue/${id(queueId)}`),
    },

    services: async (): Promise<ServiceStatus[]> => normaliseServices(await http.get<unknown>("/services")),

    audit: async (params?: AuditParams): Promise<Paged<AuditEvent>> =>
      normalisePaged(await http.get<unknown>("/audit", { query: params }), normaliseAuditEvent),

    /** `organizationId` is an assumed filter; the API scopes to the caller regardless. */
    overview: (params?: { organizationId?: string }) => http.get<Overview>("/stats/overview", { query: params }),
  };
}

export type Api = ReturnType<typeof createApi>;

/** Same-origin `/api/v1` in production; a full address only when one is set for development. */
export const API_BASE_URL = process.env.NEXT_PUBLIC_API_URL || "/api/v1";

export const api = createApi(createHttp({ baseUrl: API_BASE_URL }));
