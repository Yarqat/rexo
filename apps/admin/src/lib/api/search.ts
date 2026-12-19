/**
 * The "search anything" box (GET /search). Shapes match
 * apps/api/src/search/search.dto.ts; test/contract checks them against the
 * real API.
 */

import type { Http } from "./client";

export type SearchHitType =
  | "domain"
  | "mailbox"
  | "shared_mailbox"
  | "alias"
  | "group"
  | "organization"
  /** Any administrator other than an account with campaign access only. */
  | "admin"
  /** An account with campaign access only (Campaigns, People). */
  | "person"
  | "campaign"
  | "campaign_list"
  | "workflow"
  | "template"
  | "sending_domain"
  | "subscriber";

export interface SearchHit {
  type: SearchHitType;
  id: string;
  title: string;
  /** May be empty. */
  subtitle: string;
  /** A short state such as "Suspended" or "Draft", or null. */
  status: string | null;
  organizationId: string | null;
  organizationName: string | null;
  /** For a subscriber, the list they are on. */
  parentId: string | null;
}

export interface SearchResult {
  /** The query as the API searched it (trimmed). */
  query: string;
  /** Grouped by type; at most 5 of a type and `limit` (25) in all. */
  items: SearchHit[];
}

export interface SearchContext {
  /** The mail server's host name. */
  hostname: string;
}

export function createSearchApi(http: Http) {
  return {
    /** Under 2 characters answers no results; over 100 is refused. Pass `signal` to cancel a stale search. */
    find: (q: string, options: { limit?: number; signal?: AbortSignal } = {}) =>
      http.get<SearchResult>("/search", { query: { q, limit: options.limit }, signal: options.signal }),
    context: () => http.get<SearchContext>("/search/context"),
  };
}
