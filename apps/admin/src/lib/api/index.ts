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
import { createMailOpsApi } from "./mail-ops";
// campaigns
import { createCampaignsApi } from "./campaigns";
import { createCampaignAccessApi } from "./campaign-access";
import { createTagsApi, createWorkflowsApi } from "./workflows";
import { createAnalyticsApi } from "./analytics";
// updates
import { createSystemApi } from "./system";
// search
import { createSearchApi } from "./search";
import { createNetworkApi } from "./network";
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
  // encrypted storage
  EncryptionChoice,
  MailboxEncryption,
  OrganizationEncryption,
  Me,
  MfaConfirmed,
  MfaEnrollment,
  MfaRemoveInput,
  Ok,
  Organization,
  OrganizationCreateInput,
  OrganizationMailSettings,
  OrganizationMailSettingsInput,
  OrganizationUpdateInput,
  Overview,
  Paged,
  PasswordResetInfo,
  PasswordResetLink,
  QueueItem,
  RecoveryCodes,
  RecoveryCodesInput,
  ServiceStatus,
  SetupStatus,
  SignedOut,
  // sharing
  Delegate,
  DelegateAddInput,
  DelegateUpdateInput,
  DeletedSharedMailbox,
  Group,
  GroupCreateInput,
  GroupDetail,
  GroupListParams,
  GroupUpdateInput,
  HeldMessage,
  MemberAddInput,
  MemberUpdateInput,
  SharedMailbox,
  SharedMailboxCreateInput,
  SharedMailboxDetail,
  SharedMailboxListParams,
  SharedMailboxMember,
  SharedMailboxUpdateInput,
  // delivery
  DeliverySettings,
  DeliverySettingsInput,
  TraceMessage,
  TraceMessageSummary,
  TraceParams,
  // identity
  CreatedWebhook,
  LdapLoginInput,
  MailboxAppPasswordList,
  OrganizationIdentity,
  OrganizationIdentityInput,
  PasskeyChallenge,
  PasskeyList,
  PasskeyLoginInput,
  PasskeyRegistered,
  PasskeyRegisterInput,
  PasskeyRemoveInput,
  PublicKeyCredentialCreationOptionsJSON,
  SsoProvider,
  SsoProviderCreateInput,
  SsoProviderList,
  SsoProviderUpdateInput,
  SsoPublic,
  SsoSettings,
  SsoSettingsInput,
  SsoStart,
  SsoTestResult,
  Webhook,
  WebhookCreateInput,
  WebhookDelivery,
  WebhookDeliveryParams,
  WebhookEventTypeList,
  WebhookListParams,
  WebhookSecret,
  WebhookTestResult,
  WebhookUpdateInput,
} from "./types";
// --- AI drafting ---
import type {
  AiCatalogItem,
  AiDomain,
  AiDomainListParams,
  AiDomainUpdateInput,
  AiLimits,
  AiLimitsInput,
  AiModelList,
  AiProvider,
  AiProviderCreateInput,
  AiProviderUpdateInput,
  AiTestResult,
  AiUsage,
  ExampleReply,
  SavedAnswer,
} from "./ai-types";

export * from "./types";
export * from "./mail-ops";
// campaigns
export * from "./campaigns-types";
export * from "./send-through-types";
export * from "./campaign-access";
export * from "./workflows-types";
export * from "./analytics-types";
export * from "./system";
export * from "./search";
// multi-ip
export * from "./network";
export { ApiError, toApiError } from "./client";
// --- AI drafting ---
export * from "./ai-types";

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
      /** Who a reset link is for. Rejects with 410 `reset_link_invalid` once it expired or was used. */
      checkPasswordReset: (token: string) =>
        http.post<PasswordResetInfo>("/auth/password-reset/check", { body: { token }, quietUnauthorized: true }),
      /** Sets the new password with a reset link and uses the link up. Does not sign in. */
      resetPassword: (input: { token: string; password: string }) =>
        http.post<{ email: string }>("/auth/password-reset", { body: input, quietUnauthorized: true }),
    },

    organizations: {
      list: (params?: ListParams) => http.get<Paged<Organization>>("/organizations", { query: params }),
      get: (orgId: string) => http.get<Organization>(`/organizations/${id(orgId)}`),
      create: (input: OrganizationCreateInput) => http.post<Organization>("/organizations", { body: input }),
      update: (orgId: string, input: OrganizationUpdateInput) =>
        http.patch<Organization>(`/organizations/${id(orgId)}`, { body: input }),
      /** Refused with 409 `organization_not_empty` while it still has domains. */
      remove: (orgId: string) => http.delete<Ok>(`/organizations/${id(orgId)}`),
      // mail-rules
      /** Whether aliases and filters may forward to other servers. Domain administrators may read it. */
      mailSettings: (orgId: string) => http.get<OrganizationMailSettings>(`/organizations/${id(orgId)}/mail-settings`),
      /** Owner or the organisation's administrators. Turning forwarding off stops existing forwards at once. */
      updateMailSettings: (orgId: string, input: OrganizationMailSettingsInput) =>
        http.patch<OrganizationMailSettings>(`/organizations/${id(orgId)}/mail-settings`, { body: input }),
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
      /**
       * A mailbox with encrypted storage keys needs `confirmAddress` (its
       * address); without it the API answers 409 `encrypted_storage_reset`.
       */
      setPassword: (mailboxId: string, password: string, confirmAddress?: string) =>
        http.post<Ok>(`/mailboxes/${id(mailboxId)}/password`, { body: confirmAddress === undefined ? { password } : { password, confirmAddress } }),
      /** The mailbox goes; its mail stays on the server's disk, and the answer says where. */
      remove: (mailboxId: string) => http.delete<DeletedMailbox>(`/mailboxes/${id(mailboxId)}`),
    },

    // --- encrypted storage ---
    /** The organisation's switch and how many mailboxes are encrypted. */
    organizationEncryption: {
      get: (orgId: string) => http.get<OrganizationEncryption>(`/organizations/${id(orgId)}/encryption`),
      update: (orgId: string, input: { encryptedStorage: boolean }) =>
        http.patch<OrganizationEncryption>(`/organizations/${id(orgId)}/encryption`, { body: input }),
    },
    /** One mailbox: follow the organisation, or switch it on or off by itself. */
    mailboxEncryption: {
      get: (mailboxId: string) => http.get<MailboxEncryption>(`/mailboxes/${id(mailboxId)}/encryption`),
      update: (mailboxId: string, input: { choice: EncryptionChoice }) =>
        http.patch<MailboxEncryption>(`/mailboxes/${id(mailboxId)}/encryption`, { body: input }),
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
      /**
       * A one-time link with which someone who forgot their password chooses
       * a new one. Works once, for 24 hours; replaces an unused earlier link.
       * Not for your own account.
       */
      passwordResetLink: (adminId: string) => http.post<PasswordResetLink>(`/admins/${id(adminId)}/password-reset-link`),
      /** Ends every session of another administrator. Their API tokens are kept. */
      signOut: (adminId: string) => http.post<SignedOut>(`/admins/${id(adminId)}/sign-out`),
    },

    /** The caller's own tokens. Creating one needs the caller's current password. */
    tokens: {
      list: (params?: ListParams) => http.get<Paged<ApiToken>>("/api-tokens", { query: params }),
      create: (input: ApiTokenCreateInput) => http.post<CreatedApiToken>("/api-tokens", { body: input }),
      remove: (tokenId: string) => http.delete<Ok>(`/api-tokens/${id(tokenId)}`),
    },

    // --- sharing ---
    /** Mailboxes nobody signs in to, reached by their members. Not listed under `mailboxes`. */
    sharedMailboxes: {
      list: (params?: SharedMailboxListParams) => http.get<Paged<SharedMailbox>>("/shared-mailboxes", { query: params }),
      get: (sharedId: string) => http.get<SharedMailboxDetail>(`/shared-mailboxes/${id(sharedId)}`),
      create: (input: SharedMailboxCreateInput) => http.post<SharedMailboxDetail>("/shared-mailboxes", { body: input }),
      update: (sharedId: string, input: SharedMailboxUpdateInput) =>
        http.patch<SharedMailboxDetail>(`/shared-mailboxes/${id(sharedId)}`, { body: input }),
      /** The address goes; its mail stays on the server's disk, and the answer says where. */
      remove: (sharedId: string) => http.delete<DeletedSharedMailbox>(`/shared-mailboxes/${id(sharedId)}`),
      members: (sharedId: string) => http.get<{ items: SharedMailboxMember[] }>(`/shared-mailboxes/${id(sharedId)}/members`),
      /** 409 `already_member` when the mailbox is already a member. */
      addMember: (sharedId: string, input: MemberAddInput) =>
        http.post<SharedMailboxMember>(`/shared-mailboxes/${id(sharedId)}/members`, { body: input }),
      updateMember: (sharedId: string, mailboxId: string, input: MemberUpdateInput) =>
        http.patch<SharedMailboxMember>(`/shared-mailboxes/${id(sharedId)}/members/${id(mailboxId)}`, { body: input }),
      removeMember: (sharedId: string, mailboxId: string) =>
        http.delete<Ok>(`/shared-mailboxes/${id(sharedId)}/members/${id(mailboxId)}`),
    },

    /** People who may read or send on behalf of a personal mailbox. */
    delegates: {
      list: (mailboxId: string) => http.get<{ items: Delegate[] }>(`/mailboxes/${id(mailboxId)}/delegates`),
      add: (mailboxId: string, input: DelegateAddInput) =>
        http.post<Delegate>(`/mailboxes/${id(mailboxId)}/delegates`, { body: input }),
      update: (mailboxId: string, delegateId: string, input: DelegateUpdateInput) =>
        http.patch<Delegate>(`/mailboxes/${id(mailboxId)}/delegates/${id(delegateId)}`, { body: input }),
      remove: (mailboxId: string, delegateId: string) =>
        http.delete<Ok>(`/mailboxes/${id(mailboxId)}/delegates/${id(delegateId)}`),
    },

    /** Group addresses (distribution lists) with sender rules and moderation. */
    groups: {
      list: (params?: GroupListParams) => http.get<Paged<Group>>("/groups", { query: params }),
      get: (groupId: string) => http.get<GroupDetail>(`/groups/${id(groupId)}`),
      create: (input: GroupCreateInput) => http.post<GroupDetail>("/groups", { body: input }),
      /** Each list sent replaces the whole list. */
      update: (groupId: string, input: GroupUpdateInput) => http.patch<GroupDetail>(`/groups/${id(groupId)}`, { body: input }),
      remove: (groupId: string) => http.delete<Ok>(`/groups/${id(groupId)}`),
      /** Messages waiting for a moderator. 502 `queue_unavailable` when Postfix cannot be reached. */
      held: (groupId: string) => http.get<{ items: HeldMessage[] }>(`/groups/${id(groupId)}/held`),
      release: (groupId: string, queueId: string) => http.post<Ok>(`/groups/${id(groupId)}/held/${id(queueId)}/release`),
      /** Deletes the message. The sender is not told. */
      decline: (groupId: string, queueId: string) => http.delete<Ok>(`/groups/${id(groupId)}/held/${id(queueId)}`),
    },
    // --- end sharing ---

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

    // --- delivery ---
    /** The message trace. Owners see every message; other administrators their organisations' and domains'. */
    delivery: {
      messages: (params?: TraceParams) => http.get<Paged<TraceMessageSummary>>("/delivery/messages", { query: params }),
      message: (messageId: string) => http.get<TraceMessage>(`/delivery/messages/${id(messageId)}`),
      settings: () => http.get<DeliverySettings>("/delivery/settings"),
      /** Owner only. */
      updateSettings: (input: DeliverySettingsInput) => http.patch<DeliverySettings>("/delivery/settings", { body: input }),
    },

    // --- identity: passkeys, app passwords, webhooks, single sign-on ---

    /** The signed-in administrator's passkeys. */
    passkeys: {
      list: () => http.get<PasskeyList>("/auth/passkeys"),
      /** Options for `startRegistration({ optionsJSON })`. */
      registrationOptions: () =>
        http.post<PublicKeyCredentialCreationOptionsJSON>("/auth/passkeys/registration-options", { body: {} }),
      /** Saves the new passkey. Recovery codes come back once when it is the account's first second factor. */
      register: (input: PasskeyRegisterInput) => http.post<PasskeyRegistered>("/auth/passkeys", { body: input }),
      /** Needs the current password or a code, like turning off two-step sign-in. */
      remove: (passkeyId: string, input: PasskeyRemoveInput) => http.delete<Ok>(`/auth/passkeys/${id(passkeyId)}`, { body: input }),
      /** Sign-in with a passkey alone: first ask for a challenge... */
      loginOptions: () => http.post<PasskeyChallenge>("/auth/passkey/options", { body: {}, quietUnauthorized: true }),
      /** ...then send what the browser signed. Sets the session cookies like `auth.login`. */
      login: (input: PasskeyLoginInput) => http.post<Me>("/auth/passkey/login", { body: input, quietUnauthorized: true }),
    },

    /** App passwords of one mailbox, for administrators to see and revoke. */
    appPasswords: {
      list: (mailboxId: string) => http.get<MailboxAppPasswordList>(`/mailboxes/${id(mailboxId)}/app-passwords`),
      remove: (mailboxId: string, appPasswordId: string) =>
        http.delete<Ok>(`/mailboxes/${id(mailboxId)}/app-passwords/${id(appPasswordId)}`),
    },

    /** Per-organisation sign-in rules for mailboxes. */
    organizationIdentity: {
      get: (orgId: string) => http.get<OrganizationIdentity>(`/organizations/${id(orgId)}/identity`),
      update: (orgId: string, input: OrganizationIdentityInput) =>
        http.patch<OrganizationIdentity>(`/organizations/${id(orgId)}/identity`, { body: input }),
    },

    webhooks: {
      eventTypes: () => http.get<WebhookEventTypeList>("/webhooks/event-types"),
      list: (params?: WebhookListParams) => http.get<Paged<Webhook>>("/webhooks", { query: params }),
      get: (webhookId: string) => http.get<Webhook>(`/webhooks/${id(webhookId)}`),
      /** The answer carries the signing secret, this once. */
      create: (input: WebhookCreateInput) => http.post<CreatedWebhook>("/webhooks", { body: input }),
      update: (webhookId: string, input: WebhookUpdateInput) => http.patch<Webhook>(`/webhooks/${id(webhookId)}`, { body: input }),
      remove: (webhookId: string) => http.delete<Ok>(`/webhooks/${id(webhookId)}`),
      /** A new signing secret; the old one stops working at once. */
      rotateSecret: (webhookId: string) => http.post<WebhookSecret>(`/webhooks/${id(webhookId)}/secret`, { body: {} }),
      test: (webhookId: string) => http.post<WebhookTestResult>(`/webhooks/${id(webhookId)}/test`, { body: {} }),
      deliveries: (webhookId: string, params?: WebhookDeliveryParams) =>
        http.get<Paged<WebhookDelivery>>(`/webhooks/${id(webhookId)}/deliveries`, { query: params }),
      resend: (webhookId: string, deliveryId: string) =>
        http.post<WebhookDelivery>(`/webhooks/${id(webhookId)}/deliveries/${id(deliveryId)}/resend`, { body: {} }),
    },

    sso: {
      /** For the sign-in page; needs no session. */
      publicInfo: () => http.get<SsoPublic>("/auth/sso", { quietUnauthorized: true }),
      /** Returns the identity provider's address to send the browser to. */
      startOidc: (providerId: string) =>
        http.post<SsoStart>(`/auth/sso/oidc/${id(providerId)}/start`, { body: {}, quietUnauthorized: true }),
      loginLdap: (providerId: string, input: LdapLoginInput) =>
        http.post<Me>(`/auth/sso/ldap/${id(providerId)}/login`, { body: input, quietUnauthorized: true }),
      /** Owner only from here on. */
      providers: () => http.get<SsoProviderList>("/sso/providers"),
      createProvider: (input: SsoProviderCreateInput) => http.post<SsoProvider>("/sso/providers", { body: input }),
      updateProvider: (providerId: string, input: SsoProviderUpdateInput) =>
        http.patch<SsoProvider>(`/sso/providers/${id(providerId)}`, { body: input }),
      removeProvider: (providerId: string) => http.delete<Ok>(`/sso/providers/${id(providerId)}`),
      testProvider: (providerId: string) => http.post<SsoTestResult>(`/sso/providers/${id(providerId)}/test`, { body: {} }),
      settings: () => http.get<SsoSettings>("/sso/settings"),
      updateSettings: (input: SsoSettingsInput) => http.patch<SsoSettings>("/sso/settings", { body: input }),
    },

    // --- AI drafting ---
    ai: {
      catalog: () => http.get<{ items: AiCatalogItem[] }>("/ai/catalog"),
      providers: {
        /** Server-wide providers and the caller's organisations' own; with `organizationId`, the ones that organisation can use. */
        list: (params: { organizationId?: string } = {}) => http.get<{ items: AiProvider[] }>("/ai/providers", { query: params }),
        create: (input: AiProviderCreateInput) => http.post<AiProvider>("/ai/providers", { body: input }),
        update: (providerId: string, input: AiProviderUpdateInput) => http.patch<AiProvider>(`/ai/providers/${id(providerId)}`, { body: input }),
        /** Switches AI off on every domain that used it. */
        remove: (providerId: string) => http.delete<Ok>(`/ai/providers/${id(providerId)}`),
        /** Always resolves; read `ok`. `model` is needed only for providers without a model list (Azure). */
        test: (providerId: string, model?: string) =>
          http.post<AiTestResult>(`/ai/providers/${id(providerId)}/test`, { body: model ? { model } : {} }),
        models: (providerId: string) => http.get<AiModelList>(`/ai/providers/${id(providerId)}/models`),
      },
      domains: {
        list: (params?: AiDomainListParams) => http.get<Paged<AiDomain>>("/ai/domains", { query: params }),
        get: (domainId: string) => http.get<AiDomain>(`/ai/domains/${id(domainId)}`),
        update: (domainId: string, input: AiDomainUpdateInput) => http.patch<AiDomain>(`/ai/domains/${id(domainId)}`, { body: input }),
      },
      savedAnswers: {
        list: (domainId: string) => http.get<{ items: SavedAnswer[] }>(`/ai/domains/${id(domainId)}/saved-answers`),
        create: (domainId: string, input: { title: string; body: string }) =>
          http.post<SavedAnswer>(`/ai/domains/${id(domainId)}/saved-answers`, { body: input }),
        update: (answerId: string, input: { title?: string; body?: string }) =>
          http.patch<SavedAnswer>(`/ai/saved-answers/${id(answerId)}`, { body: input }),
        remove: (answerId: string) => http.delete<Ok>(`/ai/saved-answers/${id(answerId)}`),
      },
      examples: {
        list: (domainId: string) => http.get<{ items: ExampleReply[] }>(`/ai/domains/${id(domainId)}/examples`),
        create: (domainId: string, input: { incoming?: string; reply: string }) =>
          http.post<ExampleReply>(`/ai/domains/${id(domainId)}/examples`, { body: input }),
        update: (exampleId: string, input: { incoming?: string; reply?: string }) =>
          http.patch<ExampleReply>(`/ai/examples/${id(exampleId)}`, { body: input }),
        remove: (exampleId: string) => http.delete<Ok>(`/ai/examples/${id(exampleId)}`),
      },
      limits: {
        get: () => http.get<AiLimits>("/ai/limits"),
        /** Owner only. */
        setDefault: (input: AiLimitsInput) => http.put<AiLimits>("/ai/limits/default", { body: input }),
        /** Owner only. `useDefault` forgets the organisation's own limits. */
        setForOrganization: (organizationId: string, input: AiLimitsInput & { useDefault?: boolean }) =>
          http.put<AiLimits>(`/ai/limits/organizations/${id(organizationId)}`, { body: input }),
      },
      /** Counts and token totals for one month (YYYY-MM, default this month). Never any message content. */
      usage: (params: { month?: string; organizationId?: string } = {}) => http.get<AiUsage>("/ai/usage", { query: params }),
    },
    // mail-ops: relay, per-domain MTA-STS, reports and spam handling, held mail.
    ...createMailOpsApi(http),
    // campaigns: lists, subscribers, sending domains, campaigns, verification (./campaigns.ts)
    campaigns: createCampaignsApi(http),
    // Who may use campaigns and nothing else (./campaign-access.ts)
    campaignAccess: createCampaignAccessApi(http),
    // campaign workflows: triggers, steps and branches, such as a welcome series (./workflows.ts)
    workflows: createWorkflowsApi(http),
    // subscriber tags and events posted for workflows (./workflows.ts)
    tags: createTagsApi(http),
    // campaign reports, the analytics overview and subscriber profiles (./analytics.ts)
    analytics: createAnalyticsApi(http, API_BASE_URL),
    // the installed and newest version, and Update now (./system.ts)
    system: createSystemApi(http),
    // the "search anything" box: one scoped search across everything (./search.ts)
    search: createSearchApi(http),
    // multi-ip: the server's addresses, pools and which one each sender uses (./network.ts)
    network: createNetworkApi(http),
  };
}

export type Api = ReturnType<typeof createApi>;

/** Same-origin `/api/v1` in production; a full address only when one is set for development. */
export const API_BASE_URL = process.env.NEXT_PUBLIC_API_URL || "/api/v1";

export const api = createApi(createHttp({ baseUrl: API_BASE_URL }));
