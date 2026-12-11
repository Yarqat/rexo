/**
 * Campaign endpoints (apps/api/src/campaigns/campaigns.controller.ts). Kept
 * apart from index.ts so the feature's calls live in one place; index.ts
 * mounts them as `api.campaigns`.
 */

import type { Http } from "./client";
import type {
  AddressCheck,
  Campaign,
  CampaignImport,
  CampaignInput,
  CampaignList,
  CampaignListInput,
  CampaignListParams,
  CampaignPreview,
  CampaignReport,
  DomainHealth,
  ImportPreview,
  ImportRow,
  ImportRowsResult,
  OrgListParams,
  Recipient,
  RecipientListParams,
  SendingDomain,
  SendingDomainCreateInput,
  SignupForm,
  Subscriber,
  SubscriberCreateInput,
  SubscriberListParams,
  Suppression,
  SuppressionListParams,
  Template,
  TemplateInput,
  TestSendResult,
  VerificationCredits,
  VerificationRun,
  VerificationSettings,
} from "./campaigns-types";
import type { Ok, Paged } from "./types";

const id = (value: string) => encodeURIComponent(value);
const org = (organizationId?: string) => (organizationId ? { organizationId } : undefined);

export function createCampaignsApi(http: Http) {
  return {
    sendingDomains: {
      list: (params?: OrgListParams) => http.get<Paged<SendingDomain>>("/sending-domains", { query: params }),
      get: (domainId: string) => http.get<SendingDomain>(`/sending-domains/${id(domainId)}`),
      create: (input: SendingDomainCreateInput) => http.post<SendingDomain>("/sending-domains", { body: input }),
      update: (domainId: string, input: { dailyCap?: number }) =>
        http.patch<SendingDomain>(`/sending-domains/${id(domainId)}`, { body: input }),
      /** Refused with 409 `sending_domain_in_use` while campaigns are scheduled, sending or paused. */
      remove: (domainId: string) => http.delete<Ok>(`/sending-domains/${id(domainId)}`),
      /** Live DNS check; the domain becomes verified once all five records pass. */
      check: (domainId: string) => http.post<SendingDomain>(`/sending-domains/${id(domainId)}/check`),
      /** Refused with 422 `dns_not_ready` until DNS passes. */
      startWarmup: (domainId: string, target: number) =>
        http.post<SendingDomain>(`/sending-domains/${id(domainId)}/warmup`, { body: { target } }),
      stopWarmup: (domainId: string) => http.delete<SendingDomain>(`/sending-domains/${id(domainId)}/warmup`),
      health: (domainId: string, days = 30) => http.get<DomainHealth>(`/sending-domains/${id(domainId)}/health`, { query: { days } }),
    },

    lists: {
      list: (params?: OrgListParams) => http.get<Paged<CampaignList>>("/campaign-lists", { query: params }),
      get: (listId: string) => http.get<CampaignList>(`/campaign-lists/${id(listId)}`),
      create: (input: CampaignListInput) => http.post<CampaignList>("/campaign-lists", { body: input }),
      update: (listId: string, input: CampaignListInput) => http.patch<CampaignList>(`/campaign-lists/${id(listId)}`, { body: input }),
      /** Refused with 409 `list_in_use` while campaigns refer to it. */
      remove: (listId: string) => http.delete<Ok>(`/campaign-lists/${id(listId)}`),
      form: (listId: string) => http.get<SignupForm>(`/campaign-lists/${id(listId)}/form`),
      subscribers: (listId: string, params?: SubscriberListParams) =>
        http.get<Paged<Subscriber>>(`/campaign-lists/${id(listId)}/subscribers`, { query: params }),
      addSubscriber: (listId: string, input: SubscriberCreateInput) =>
        http.post<Subscriber>(`/campaign-lists/${id(listId)}/subscribers`, { body: input }),
      /** Up to 1000 rows; nothing is saved. */
      previewImport: (listId: string, rows: ImportRow[]) =>
        http.post<ImportPreview>(`/campaign-lists/${id(listId)}/imports/preview`, { body: { rows } }),
      startImport: (listId: string, input: { fileName?: string; consentStatement: string; consentConfirmed: boolean }) =>
        http.post<CampaignImport>(`/campaign-lists/${id(listId)}/imports`, { body: input }),
      verify: (listId: string) => http.post<VerificationRun>(`/campaign-lists/${id(listId)}/verify`),
      verifications: (listId: string) => http.get<{ items: VerificationRun[] }>(`/campaign-lists/${id(listId)}/verify`),
    },

    /** Up to 1000 rows per call. */
    importRows: (importId: string, rows: ImportRow[]) => http.post<ImportRowsResult>(`/campaign-imports/${id(importId)}/rows`, { body: { rows } }),

    subscribers: {
      get: (subscriberId: string) => http.get<Subscriber>(`/campaign-subscribers/${id(subscriberId)}`),
      update: (subscriberId: string, input: { name?: string; fields?: Record<string, string>; status?: "unsubscribed" }) =>
        http.patch<Subscriber>(`/campaign-subscribers/${id(subscriberId)}`, { body: input }),
      remove: (subscriberId: string) => http.delete<Ok>(`/campaign-subscribers/${id(subscriberId)}`),
    },

    suppressions: {
      list: (params?: SuppressionListParams) => http.get<Paged<Suppression>>("/campaign-suppressions", { query: params }),
      create: (input: { organizationId?: string; email: string; detail?: string }) =>
        http.post<Suppression>("/campaign-suppressions", { body: input }),
      /** Only bounce and manual entries; 409 `suppression_locked` otherwise. */
      remove: (suppressionId: string) => http.delete<Ok>(`/campaign-suppressions/${id(suppressionId)}`),
    },

    templates: {
      list: (params?: OrgListParams) => http.get<Paged<Template>>("/campaign-templates", { query: params }),
      get: (templateId: string) => http.get<Template>(`/campaign-templates/${id(templateId)}`),
      create: (input: TemplateInput) => http.post<Template>("/campaign-templates", { body: input }),
      update: (templateId: string, input: TemplateInput) => http.patch<Template>(`/campaign-templates/${id(templateId)}`, { body: input }),
      remove: (templateId: string) => http.delete<Ok>(`/campaign-templates/${id(templateId)}`),
    },

    campaigns: {
      list: (params?: CampaignListParams) => http.get<Paged<Campaign>>("/campaigns", { query: params }),
      get: (campaignId: string) => http.get<Campaign>(`/campaigns/${id(campaignId)}`),
      create: (input: CampaignInput) => http.post<Campaign>("/campaigns", { body: input }),
      update: (campaignId: string, input: CampaignInput) => http.patch<Campaign>(`/campaigns/${id(campaignId)}`, { body: input }),
      remove: (campaignId: string) => http.delete<Ok>(`/campaigns/${id(campaignId)}`),
      preview: (campaignId: string, subscriberId?: string) =>
        http.post<CampaignPreview>(`/campaigns/${id(campaignId)}/preview`, { body: subscriberId ? { subscriberId } : {} }),
      test: (campaignId: string, to: string[]) => http.post<TestSendResult>(`/campaigns/${id(campaignId)}/test`, { body: { to } }),
      /** No `at` sends now. 422 `campaign_not_ready` says what is missing. */
      schedule: (campaignId: string, at?: string) => http.post<Campaign>(`/campaigns/${id(campaignId)}/schedule`, { body: at ? { at } : {} }),
      pause: (campaignId: string) => http.post<Campaign>(`/campaigns/${id(campaignId)}/pause`),
      resume: (campaignId: string) => http.post<Campaign>(`/campaigns/${id(campaignId)}/resume`),
      cancel: (campaignId: string) => http.post<Campaign>(`/campaigns/${id(campaignId)}/cancel`),
      report: (campaignId: string) => http.get<CampaignReport>(`/campaigns/${id(campaignId)}/report`),
      recipients: (campaignId: string, params?: RecipientListParams) =>
        http.get<Paged<Recipient>>(`/campaigns/${id(campaignId)}/recipients`, { query: params }),
    },

    verification: {
      get: (organizationId?: string) => http.get<VerificationSettings>("/campaign-verification", { query: org(organizationId) }),
      /** The key is checked with the provider before it is stored. */
      save: (input: { organizationId?: string; provider: string; apiKey: string }) =>
        http.post<VerificationSettings>("/campaign-verification", { body: input }),
      remove: (organizationId?: string) => http.delete<Ok>("/campaign-verification", { query: org(organizationId) }),
      credits: (organizationId?: string) => http.get<VerificationCredits>("/campaign-verification/credits", { query: org(organizationId) }),
      check: (email: string, organizationId?: string) =>
        http.post<AddressCheck>("/campaign-verification/check", { body: { email, ...(organizationId ? { organizationId } : {}) } }),
    },
  };
}

export type CampaignsApi = ReturnType<typeof createCampaignsApi>;
