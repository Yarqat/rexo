/**
 * Campaign reports and analytics (apps/api/src/campaigns/analytics.controller.ts).
 * index.ts mounts them as `api.analytics`.
 */

import type {
  ActivityParams,
  ActivityRow,
  CampaignActivityOp,
  CampaignAnalytics,
  CampaignOverview,
  OverviewParams,
  Profile,
  ProfileEvent,
} from "./analytics-types";
import type { Segment } from "./campaigns-types";
import { buildQuery, type Http } from "./client";
import type { ListParams, Paged } from "./types";

const id = (value: string) => encodeURIComponent(value);

export function createAnalyticsApi(http: Http, baseUrl: string) {
  return {
    report: (campaignId: string) => http.get<CampaignAnalytics>(`/campaigns/${id(campaignId)}/analytics`),
    /** The message with every tracked link labelled with its share of clicks; show it in a sandboxed frame. */
    clickMap: (campaignId: string) => http.get<{ html: string }>(`/campaigns/${id(campaignId)}/click-map`),
    recipients: (campaignId: string, params?: ActivityParams) =>
      http.get<Paged<ActivityRow>>(`/campaigns/${id(campaignId)}/activity`, { query: params }),
    /** Address of the CSV download (same filters and search as the table); the browser sends the session cookie. */
    exportUrl: (campaignId: string, params?: { filter?: string; q?: string }) =>
      `${baseUrl.replace(/\/+$/, "")}/campaigns/${id(campaignId)}/activity/export${buildQuery(params)}`,
    /** A segment of the campaign's list from what people did with it. */
    segmentFromReport: (campaignId: string, input: { name: string; activity: CampaignActivityOp }) =>
      http.post<Segment>(`/campaigns/${id(campaignId)}/report-segments`, { body: input }),
    overview: (params?: OverviewParams) => http.get<CampaignOverview>("/campaign-analytics", { query: params }),
    profile: (subscriberId: string) => http.get<Profile>(`/campaign-subscribers/${id(subscriberId)}/profile`),
    profileActivity: (subscriberId: string, params?: ListParams) =>
      http.get<Paged<ProfileEvent>>(`/campaign-subscribers/${id(subscriberId)}/activity`, { query: params }),
  };
}

export type AnalyticsApi = ReturnType<typeof createAnalyticsApi>;
