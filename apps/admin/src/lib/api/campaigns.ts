/**
 * Campaign endpoints (apps/api/src/campaigns/campaigns.controller.ts). Kept
 * apart from index.ts so the feature's calls live in one place; index.ts
 * mounts them as `api.campaigns`.
 */

import type { Http } from "./client";
import type {
  AddressCheck,
  Campaign,
  CampaignImage,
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
  Segment,
  SegmentCount,
  SegmentInput,
  SegmentRule,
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
import type {
  CampaignEstimate,
  EstimateInput,
  OrgCampaignSettings,
  OrgCampaignSettingsInput,
  PresendCheck,
  ScheduleInput,
} from "./campaign-sending-types";
import type { ProviderCatalog, ProviderTestResult, SendingProviderInput, SendingProviderTestInput, SendThrough } from "./send-through-types";
import type { Ok, Paged } from "./types";

const id = (value: string) => encodeURIComponent(value);
const org = (organizationId?: string) => (organizationId ? { organizationId } : undefined);

/**
 * With a design the API renders the HTML itself and ignores HTML sent with
 * it, so it is left out: the request stays well inside the API's 100 kB limit.
 */
function designedBody<T extends { design?: unknown; html?: string }>(input: T): T {
  return input.design ? { ...input, html: undefined } : input;
}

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
      /** Send through: this server or an outside provider. */
      sendThrough: {
        get: (domainId: string) => http.get<SendThrough>(`/sending-domains/${id(domainId)}/send-through`),
        /** Applies the Postfix route at once; campaigns from the domain wait until it is in place. */
        save: (domainId: string, input: SendingProviderInput) => http.put<SendThrough>(`/sending-domains/${id(domainId)}/send-through`, { body: input }),
        /** Back to this server; the provider's credentials are deleted. */
        remove: (domainId: string) => http.delete<SendThrough>(`/sending-domains/${id(domainId)}/send-through`),
        test: (domainId: string, input: SendingProviderTestInput) =>
          http.post<ProviderTestResult>(`/sending-domains/${id(domainId)}/send-through/test`, { body: input }),
        /** A new events URL; the old one stops working at once. */
        rotateWebhook: (domainId: string) => http.post<SendThrough>(`/sending-domains/${id(domainId)}/send-through/webhook`),
      },
    },
    /** The providers a sending domain can send through, with presets and setup steps. */
    sendingProviders: () => http.get<ProviderCatalog>("/campaign-sending-providers"),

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
      /** Merge field names used on the list. */
      fields: (listId: string) => http.get<{ fields: string[] }>(`/campaign-lists/${id(listId)}/fields`),
      segments: (listId: string) => http.get<{ items: Segment[] }>(`/campaign-lists/${id(listId)}/segments`),
      createSegment: (listId: string, input: SegmentInput) => http.post<Segment>(`/campaign-lists/${id(listId)}/segments`, { body: input }),
      /** How many people match now; nothing is saved. */
      countSegment: (listId: string, rule: SegmentRule) => http.post<SegmentCount>(`/campaign-lists/${id(listId)}/segments/count`, { body: rule }),
    },

    segments: {
      get: (segmentId: string) => http.get<Segment>(`/campaign-segments/${id(segmentId)}`),
      update: (segmentId: string, input: SegmentInput) => http.patch<Segment>(`/campaign-segments/${id(segmentId)}`, { body: input }),
      /** Refused with 409 `segment_in_use` while a scheduled, sending or paused campaign uses it. */
      remove: (segmentId: string) => http.delete<Ok>(`/campaign-segments/${id(segmentId)}`),
    },

    /** Up to 1000 rows per call. */
    importRows: (importId: string, rows: ImportRow[]) => http.post<ImportRowsResult>(`/campaign-imports/${id(importId)}/rows`, { body: { rows } }),

    subscribers: {
      get: (subscriberId: string) => http.get<Subscriber>(`/campaign-subscribers/${id(subscriberId)}`),
      update: (subscriberId: string, input: { name?: string; fields?: Record<string, string>; status?: "unsubscribed"; tags?: string[] }) =>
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
      create: (input: TemplateInput) => http.post<Template>("/campaign-templates", { body: designedBody(input) }),
      update: (templateId: string, input: TemplateInput) =>
        http.patch<Template>(`/campaign-templates/${id(templateId)}`, { body: designedBody(input) }),
      remove: (templateId: string) => http.delete<Ok>(`/campaign-templates/${id(templateId)}`),
    },

    campaigns: {
      list: (params?: CampaignListParams) => http.get<Paged<Campaign>>("/campaigns", { query: params }),
      get: (campaignId: string) => http.get<Campaign>(`/campaigns/${id(campaignId)}`),
      create: (input: CampaignInput) => http.post<Campaign>("/campaigns", { body: designedBody(input) }),
      update: (campaignId: string, input: CampaignInput) => http.patch<Campaign>(`/campaigns/${id(campaignId)}`, { body: designedBody(input) }),
      remove: (campaignId: string) => http.delete<Ok>(`/campaigns/${id(campaignId)}`),
      preview: (campaignId: string, subscriberId?: string) =>
        http.post<CampaignPreview>(`/campaigns/${id(campaignId)}/preview`, { body: subscriberId ? { subscriberId } : {} }),
      test: (campaignId: string, to: string[]) => http.post<TestSendResult>(`/campaigns/${id(campaignId)}/test`, { body: { to } }),
      /** No `at` sends now. 422 `campaign_not_ready` says what is missing. */
      schedule: (campaignId: string, at?: string) => http.post<Campaign>(`/campaigns/${id(campaignId)}/schedule`, { body: at ? { at } : {} }),
      /** A wall-clock time in a zone (optionally in each person's own zone); `{}` sends now. */
      scheduleAt: (campaignId: string, input: ScheduleInput) => http.post<Campaign>(`/campaigns/${id(campaignId)}/schedule`, { body: input }),
      /** The pre-send check: blocks, warnings, spam score, links and the confirmation summary. */
      checks: (campaignId: string) => http.post<PresendCheck>(`/campaigns/${id(campaignId)}/checks`),
      /** Recipients after de-duplication, exclusions and the frequency cap, and the estimated finish; unsaved changes may be tried. */
      estimate: (campaignId: string, input: EstimateInput = {}) => http.post<CampaignEstimate>(`/campaigns/${id(campaignId)}/estimate`, { body: input }),
      pause: (campaignId: string) => http.post<Campaign>(`/campaigns/${id(campaignId)}/pause`),
      resume: (campaignId: string) => http.post<Campaign>(`/campaigns/${id(campaignId)}/resume`),
      cancel: (campaignId: string) => http.post<Campaign>(`/campaigns/${id(campaignId)}/cancel`),
      report: (campaignId: string) => http.get<CampaignReport>(`/campaigns/${id(campaignId)}/report`),
      recipients: (campaignId: string, params?: RecipientListParams) =>
        http.get<Paged<Recipient>>(`/campaigns/${id(campaignId)}/recipients`, { query: params }),
      /** "I'll choose" tests: 0 for subject A, 1 for B, and so on. */
      chooseWinner: (campaignId: string, variant: number) => http.post<Campaign>(`/campaigns/${id(campaignId)}/ab-winner`, { body: { variant } }),
    },

    images: {
      list: (params?: OrgListParams) => http.get<Paged<CampaignImage>>("/campaign-images", { query: params }),
      /** PNG, JPEG, GIF or WebP up to 2 MB; the file itself is the body. Returns the picture's public address. */
      upload: (file: Blob, params?: { organizationId?: string; fileName?: string }) =>
        http.post<CampaignImage>("/campaign-images", { query: params, raw: { body: file, contentType: file.type || "application/octet-stream" } }),
    },

    /** Campaigns -> Settings. Readable with campaign access; changed by the owner and organisation administrators. */
    settings: {
      get: (organizationId?: string) => http.get<OrgCampaignSettings>("/campaign-settings", { query: org(organizationId) }),
      update: (input: OrgCampaignSettingsInput) => http.patch<OrgCampaignSettings>("/campaign-settings", { body: input }),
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
