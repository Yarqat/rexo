/**
 * multi-ip: the server's public addresses, IP pools and which address each
 * organisation, domain and campaign sends from (/network, owner only).
 * Shapes match apps/api/src/network/network.dto.ts field for field;
 * test/contract/network.contract.test.ts checks them against the real API.
 */

import type { Http } from "./client";

export type IpPurpose = "general" | "campaigns" | "both";
export type CheckStatus = "ok" | "warn" | "unknown";
export type SendsFrom = "pool" | "domain" | "organization" | "default";

export interface IpCheck {
  status: CheckStatus;
  summary: string;
  fix: string;
}

export interface IpSpfDomain {
  domain: string;
  via: "domain" | "organization" | "pool" | "default";
  status: CheckStatus;
  found: string | null;
  suggested: string;
}

export interface IpBlocklist {
  id: string;
  name: string;
  zone: string;
  verdict: "clean" | "listed" | "unknown";
  detail: string;
  lookupUrl: string;
}

export interface IpHealth {
  checkedAt: string | null;
  ptr: IpCheck;
  helo: IpCheck;
  spf: IpCheck;
  spfDomains: IpSpfDomain[];
  blocklist: IpCheck;
  blocklists: IpBlocklist[];
}

export interface ServerIp {
  id: string;
  address: string;
  family: 4 | 6;
  label: string;
  heloName: string;
  enabled: boolean;
  acceptIncoming: boolean;
  purpose: IpPurpose;
  isDefault: boolean;
  /** The host's main address: its HELO name is the server's host name and it cannot be removed. */
  primary: boolean;
  presentOnHost: boolean;
  /** Postfix sends from it right now; null until the settings have been applied once. */
  live: boolean | null;
  liveMessage: string;
  usage: { domains: number; organizations: number; pools: number };
  sentLast24h: number;
  isNew: boolean;
  health: IpHealth;
  createdAt: string;
}

export interface DetectedIp {
  address: string;
  family: 4 | 6;
  interface: string;
  primary: boolean;
  configured: boolean;
}

export interface IpPool {
  id: string;
  name: string;
  rotate: boolean;
  ipIds: string[];
  campaigns: number;
}

export interface AssignmentRow {
  id: string;
  name: string;
  organizationId: string | null;
  ipId: string | null;
  effectiveAddress: string | null;
  effectiveFrom: SendsFrom;
}

export interface CampaignPoolRow {
  id: string;
  name: string;
  status: string;
  organizationId: string;
  poolId: string | null;
}

export type ApplyState = "idle" | "requested" | "running" | "succeeded" | "failed";

export interface NetworkApply {
  state: ApplyState;
  kind: "apply" | "detect";
  startedAt: string | null;
  finishedAt: string | null;
  message: string | null;
  changesWaiting: boolean;
  available: boolean;
  mode: "systemd" | "periodic" | null;
  log: string[];
}

export interface NetworkOverview {
  hostname: string;
  ips: ServerIp[];
  detected: DetectedIp[];
  detectedAt: string | null;
  pools: IpPool[];
  organizations: AssignmentRow[];
  domains: AssignmentRow[];
  campaigns: CampaignPoolRow[];
  apply: NetworkApply;
  serverRelay: string | null;
}

export interface IpInput {
  address?: string;
  label?: string;
  heloName?: string;
  purpose?: IpPurpose;
  enabled?: boolean;
  acceptIncoming?: boolean;
}

export interface PoolInput {
  name: string;
  rotate?: boolean;
  ipIds: string[];
}

export interface SendsFromState {
  ipId: string | null;
  effectiveAddress: string | null;
  effectiveFrom: SendsFrom;
  relay: string | null;
}

export interface CampaignPool {
  poolId: string | null;
  pools: { id: string; name: string }[];
  effectiveAddress: string | null;
  effectiveFrom: SendsFrom;
}

export interface IpOptions {
  ips: { id: string; address: string; label: string; isDefault: boolean }[];
}

const id = (value: string) => encodeURIComponent(value);

export function createNetworkApi(http: Http) {
  return {
    overview: () => http.get<NetworkOverview>("/network"),
    options: () => http.get<IpOptions>("/network/options"),
    createIp: (input: IpInput) => http.post<ServerIp>("/network/ips", { body: input }),
    updateIp: (ipId: string, input: IpInput) => http.patch<ServerIp>(`/network/ips/${id(ipId)}`, { body: input }),
    removeIp: (ipId: string) => http.delete<void>(`/network/ips/${id(ipId)}`),
    setDefault: (ipId: string) => http.post<ServerIp>(`/network/ips/${id(ipId)}/default`),
    check: (ipId: string) => http.post<IpHealth>(`/network/ips/${id(ipId)}/check`),
    createPool: (input: PoolInput) => http.post<IpPool>("/network/pools", { body: input }),
    updatePool: (poolId: string, input: PoolInput) => http.put<IpPool>(`/network/pools/${id(poolId)}`, { body: input }),
    removePool: (poolId: string) => http.delete<void>(`/network/pools/${id(poolId)}`),
    domain: (domainId: string) => http.get<SendsFromState>(`/network/domains/${id(domainId)}`),
    assignDomain: (domainId: string, ipId: string | null) => http.put<SendsFromState>(`/network/domains/${id(domainId)}`, { body: { ipId } }),
    organization: (organizationId: string) => http.get<SendsFromState>(`/network/organizations/${id(organizationId)}`),
    assignOrganization: (organizationId: string, ipId: string | null) =>
      http.put<SendsFromState>(`/network/organizations/${id(organizationId)}`, { body: { ipId } }),
    campaign: (campaignId: string) => http.get<CampaignPool>(`/network/campaigns/${id(campaignId)}`),
    assignCampaign: (campaignId: string, poolId: string | null) => http.put<CampaignPool>(`/network/campaigns/${id(campaignId)}`, { body: { poolId } }),
    applyStatus: (signal?: AbortSignal) => http.get<NetworkApply>("/network/apply", { signal }),
    /** From the admin panel only (a session, not an API token). */
    apply: () => http.post<NetworkApply>("/network/apply"),
    detect: () => http.post<NetworkApply>("/network/detect"),
  };
}

export type NetworkApi = ReturnType<typeof createNetworkApi>;
