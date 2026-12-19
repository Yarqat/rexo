/**
 * mail-ops: outbound relay, MTA-STS, DMARC and TLS reports, and held mail.
 * Shapes and paths match apps/api/src/mail-ops (mail-ops.dto.ts and
 * mail-ops.controller.ts) field for field; test/contract checks them
 * against the real API.
 */

import type { Http } from "./client";
import type { ListParams, Ok, Paged } from "./types";

/* Outbound relay */

export type RelayTlsMode = "starttls" | "tls";

export interface RelayInput {
  host: string;
  port: number;
  tlsMode: RelayTlsMode;
  /** Leave out to keep the stored one. */
  username?: string;
  /** Leave out to keep the stored one. Never returned. */
  password?: string;
  /** Remove the stored user name and password. Not together with new ones. */
  clearCredentials?: boolean;
  enabled?: boolean;
}

export interface RelayLastTest {
  at: string;
  ok: boolean;
  message: string;
}

export interface Relay {
  id: string;
  scope: "server" | "domain";
  domainId: string | null;
  domainName: string | null;
  host: string;
  port: number;
  tlsMode: RelayTlsMode;
  username: string | null;
  passwordSet: boolean;
  /** Last 4 characters of the stored password. */
  passwordHint: string | null;
  enabled: boolean;
  lastTest: RelayLastTest | null;
  updatedAt: string;
}

export interface RelaySync {
  /** True when Postfix uses exactly the settings stored here. */
  applied: boolean;
  checkedAt: string | null;
  message: string | null;
}

export interface RelayOverview {
  server: Relay | null;
  domains: Relay[];
  sync: RelaySync;
}

export interface DomainRelay {
  relay: Relay | null;
  /** The server-wide relay used when the domain has none of its own. */
  server: { host: string; port: number } | null;
}

export interface RelayTestInput {
  to: string;
  from?: string;
}

export type RelayTestStage = "connect" | "tls" | "auth" | "send" | "done";

export interface RelayTestResult {
  ok: boolean;
  stage: RelayTestStage;
  message: string;
  testedAt: string;
}

/* MTA-STS */

export type MtaStsMode = "off" | "testing" | "enforce" | "none";

export interface MtaStsInput {
  mode: MtaStsMode;
  extraMx?: string[];
}

export interface DnsRecordSuggestion {
  name: string;
  type: string;
  value: string;
}

export interface MtaSts {
  domainId: string;
  mode: MtaStsMode;
  extraMx: string[];
  /** The policy file as served; null while MTA-STS is off. */
  policy: string | null;
  policyUrl: string;
  policyId: string | null;
  maxAgeSeconds: number | null;
  records: { txt: DnsRecordSuggestion; host: DnsRecordSuggestion; tlsRpt: DnsRecordSuggestion };
  domainVerified: boolean;
  updatedAt: string | null;
}

/* Reports */

export type ReportDays = 7 | 30 | 90;

export interface DmarcTotals {
  messages: number;
  passed: number;
  failed: number;
  dkimAligned: number;
  spfAligned: number;
}

export interface DmarcSource {
  sourceIp: string;
  messages: number;
  passed: number;
  failed: number;
  dkimAligned: number;
  spfAligned: number;
  thisServer: boolean;
  headerFrom: string[];
  reporters: string[];
}

export interface DmarcDay {
  /** YYYY-MM-DD (UTC). */
  date: string;
  messages: number;
  passed: number;
  failed: number;
}

export interface DmarcReporter {
  org: string;
  reports: number;
  messages: number;
}

export interface DmarcSummary {
  domainId: string;
  reportAddress: string;
  suggestedRecord: string;
  days: number;
  totals: DmarcTotals;
  sources: DmarcSource[];
  unknownSenders: DmarcSource[];
  daily: DmarcDay[];
  reporters: DmarcReporter[];
  lastReportAt: string | null;
}

export interface DmarcReportItem {
  id: string;
  reporter: string;
  reporterEmail: string;
  reportId: string;
  rangeBegin: string;
  rangeEnd: string;
  policyDomain: string;
  policy: string;
  messages: number;
  passed: number;
  failed: number;
  receivedAt: string;
}

export interface TlsFailure {
  resultType: string;
  sessions: number;
  receivingMx: string;
  reporters: string[];
}

export interface TlsReportItem {
  id: string;
  reporter: string;
  reportId: string;
  rangeStart: string;
  rangeEnd: string;
  success: number;
  failure: number;
  policyTypes: string[];
  receivedAt: string;
}

export interface TlsSummary {
  domainId: string;
  reportAddress: string;
  suggestedRecord: string;
  days: number;
  totals: { sessions: number; success: number; failure: number };
  failures: TlsFailure[];
  reports: TlsReportItem[];
  lastReportAt: string | null;
}

/* Held mail (quarantine) */

export interface QuarantinePolicyInput {
  mode: "refuse" | "hold";
  userRelease: boolean;
  digest: boolean;
  /** 1 to 30. */
  retentionDays: number;
}

export interface QuarantinePolicy extends QuarantinePolicyInput {
  domainId: string;
  updatedAt: string | null;
}

export type QuarantineStatus = "held" | "released" | "deleted" | "expired" | "gone";

export interface QuarantineListParams extends ListParams {
  domainId?: string;
  organizationId?: string;
  /** Defaults to held. "deleted" also lists messages that left the queue some other way. */
  status?: "held" | "released" | "deleted" | "expired";
}

export interface QuarantineItem {
  id: string;
  domainId: string;
  domainName: string;
  organizationId: string;
  sender: string;
  recipients: string[];
  subject: string;
  score: number | null;
  size: number;
  receivedAt: string;
  status: QuarantineStatus;
  decidedAt: string | null;
  decidedBy: string | null;
  /** Held messages only: when it is deleted if nobody acts. */
  expiresAt: string | null;
}

export interface QuarantineDetail extends QuarantineItem {
  headers: { name: string; value: string }[];
  /** Plain text, at most 2000 characters. */
  preview: string;
}

export interface QuarantineLink {
  subject: string;
  sender: string;
  recipient: string;
  receivedAt: string;
  status: QuarantineStatus;
  canRelease: boolean;
  expiresAt: string | null;
}

export interface QuarantineLinkResult {
  ok: boolean;
  status: QuarantineStatus;
  message: string;
}

const id = (value: string) => encodeURIComponent(value);

export function createMailOpsApi(http: Http) {
  return {
    /** The server-wide relay. Owner only. */
    relay: {
      overview: () => http.get<RelayOverview>("/relay"),
      save: (input: RelayInput) => http.put<Relay>("/relay", { body: input }),
      remove: () => http.delete<Ok>("/relay"),
      /** Always resolves for a saved relay; read `ok`. */
      test: (input: RelayTestInput) => http.post<RelayTestResult>("/relay/test", { body: input }),
    },

    /** Per-domain mail-ops settings and reports. Changes need the owner or the organisation's administrator. */
    domainMailOps: {
      relay: (domainId: string) => http.get<DomainRelay>(`/domains/${id(domainId)}/relay`),
      saveRelay: (domainId: string, input: RelayInput) => http.put<Relay>(`/domains/${id(domainId)}/relay`, { body: input }),
      removeRelay: (domainId: string) => http.delete<Ok>(`/domains/${id(domainId)}/relay`),
      testRelay: (domainId: string, input: RelayTestInput) =>
        http.post<RelayTestResult>(`/domains/${id(domainId)}/relay/test`, { body: input }),
      mtaSts: (domainId: string) => http.get<MtaSts>(`/domains/${id(domainId)}/mta-sts`),
      saveMtaSts: (domainId: string, input: MtaStsInput) => http.put<MtaSts>(`/domains/${id(domainId)}/mta-sts`, { body: input }),
      dmarc: (domainId: string, days: ReportDays = 30) => http.get<DmarcSummary>(`/domains/${id(domainId)}/dmarc`, { query: { days } }),
      dmarcReports: (domainId: string, params?: ListParams) =>
        http.get<Paged<DmarcReportItem>>(`/domains/${id(domainId)}/dmarc/reports`, { query: params }),
      tlsReports: (domainId: string, days: ReportDays = 30) =>
        http.get<TlsSummary>(`/domains/${id(domainId)}/tls-reports`, { query: { days } }),
      quarantinePolicy: (domainId: string) => http.get<QuarantinePolicy>(`/domains/${id(domainId)}/quarantine-policy`),
      saveQuarantinePolicy: (domainId: string, input: QuarantinePolicyInput) =>
        http.put<QuarantinePolicy>(`/domains/${id(domainId)}/quarantine-policy`, { body: input }),
    },

    /** Mail held for review. Answers 502 `mailops_unavailable` when Postfix cannot be reached. */
    quarantine: {
      list: (params?: QuarantineListParams) => http.get<Paged<QuarantineItem>>("/quarantine", { query: params }),
      get: (messageId: string) => http.get<QuarantineDetail>(`/quarantine/${id(messageId)}`),
      /** 409 `no_longer_held` when it was already delivered or deleted. */
      release: (messageId: string) => http.post<QuarantineItem>(`/quarantine/${id(messageId)}/release`),
      remove: (messageId: string) => http.delete<Ok>(`/quarantine/${id(messageId)}`),
      /** The recipient's review link from the daily summary. No sign-in. */
      link: (token: string) => http.get<QuarantineLink>(`/quarantine/link/${id(token)}`, { quietUnauthorized: true }),
      linkRelease: (token: string) =>
        http.post<QuarantineLinkResult>(`/quarantine/link/${id(token)}/release`, { quietUnauthorized: true }),
      linkDelete: (token: string) =>
        http.post<QuarantineLinkResult>(`/quarantine/link/${id(token)}/delete`, { quietUnauthorized: true }),
    },
  };
}
