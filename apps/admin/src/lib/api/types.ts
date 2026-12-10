/**
 * Shapes exchanged with the Rexo API (docs/architecture/CONTRACTS.md, section 7).
 *
 * Fields marked "assumed" are not spelled out in the contract. They are the
 * panel's best reading of it; correct them here and in normalise.ts, in one
 * place, once the real API is available.
 */

export type Role = "owner" | "org_admin" | "domain_admin";

/** One role held by an administrator. Assumed shape. */
export interface RoleGrant {
  role: Role;
  /** Set for org_admin and domain_admin. */
  organizationId: string | null;
  /** Set for domain_admin. */
  domainIds: string[];
}

export interface Admin {
  id: string;
  name: string;
  email: string;
  /** Assumed: whether two-step sign-in is switched on. */
  mfaEnabled: boolean;
  createdAt: string | null;
  roles: RoleGrant[];
}

export interface Me {
  admin: Admin;
  roles: RoleGrant[];
}

export interface Paged<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
}

export interface ListParams {
  page?: number;
  pageSize?: number;
  q?: string;
}

export interface Health {
  status: string;
  version: string;
}

export interface SetupStatus {
  needsSetup: boolean;
}

export interface BootstrapInput {
  token: string;
  name: string;
  email: string;
  password: string;
  organizationName: string;
}

export interface LoginInput {
  email: string;
  password: string;
  totp?: string;
}

export interface MfaEnrollment {
  otpauthUrl: string;
  secret: string;
}

export interface Organization {
  id: string;
  name: string;
  slug: string;
  suspended: boolean;
  createdAt: string;
  counts: { domains: number; mailboxes: number };
}

export type DomainStatus = "pending" | "verified" | "suspended";

export interface Domain {
  id: string;
  organizationId: string;
  name: string;
  status: DomainStatus;
  verificationToken: string;
  defaultQuotaMb: number;
  createdAt: string;
  /** Assumed keys; the contract only says "counts". */
  counts: { mailboxes: number; aliases: number };
}

export interface DomainListParams extends ListParams {
  /** Assumed filter. */
  organizationId?: string;
}

export interface DomainCreateInput {
  organizationId: string;
  name: string;
  defaultQuotaMb?: number;
}

export interface DomainUpdateInput {
  defaultQuotaMb?: number;
  /** Assumed: suspension is toggled with a boolean, as for organisations. */
  suspended?: boolean;
}

export type DnsStatus = "ok" | "missing" | "mismatch";

export interface DnsRecord {
  type: string;
  name: string;
  expected: string;
  found: string[];
  status: DnsStatus;
  help: string;
}

export interface DnsReport {
  records: DnsRecord[];
  checkedAt: string | null;
}

export interface Mailbox {
  id: string;
  domainId: string;
  address: string;
  displayName: string;
  /** 0 means no limit. */
  quotaMb: number;
  usedMb: number;
  canLogin: boolean;
  canSend: boolean;
  createdAt: string;
}

export interface MailboxListParams extends ListParams {
  /** Assumed filters. */
  domainId?: string;
  organizationId?: string;
}

export interface MailboxCreateInput {
  domainId: string;
  localPart: string;
  displayName: string;
  password: string;
  quotaMb: number;
}

export interface MailboxUpdateInput {
  displayName?: string;
  quotaMb?: number;
  canLogin?: boolean;
  canSend?: boolean;
}

export interface Alias {
  id: string;
  domainId: string;
  source: string;
  destinations: string[];
}

export interface AliasCreateInput {
  domainId: string;
  /** Assumed: the full address, e.g. sales@example.org. */
  source: string;
  destinations: string[];
}

export interface AdminCreateInput {
  name: string;
  email: string;
  password: string;
  roles: RoleGrant[];
}

export interface AdminUpdateInput {
  name?: string;
  roles?: RoleGrant[];
}

/** Assumed shape; the contract only names the endpoints. */
export interface ApiToken {
  id: string;
  name: string;
  createdAt: string | null;
  lastUsedAt: string | null;
  expiresAt: string | null;
}

export interface ApiTokenCreateInput {
  name: string;
  expiresAt?: string;
}

export interface CreatedApiToken {
  token: ApiToken;
  /** The secret value. The API returns it once and never again. */
  value: string;
}

/** A message waiting in the Postfix queue, normalised from `postqueue -j`. */
export interface QueueItem {
  id: string;
  queueName: string;
  sender: string;
  recipients: { address: string; reason: string }[];
  arrivedAt: string | null;
  sizeBytes: number | null;
}

export type ServiceState = "up" | "down";

export interface ServiceStatus {
  name: string;
  status: ServiceState;
  detail: string;
  checkedAt: string | null;
}

export interface AuditEvent {
  id: string;
  at: string;
  actor: string;
  action: string;
  target: string;
  ip: string;
}

export interface AuditParams extends ListParams {
  action?: string;
  from?: string;
  to?: string;
}

export interface Overview {
  organizations: number;
  domains: number;
  mailboxes: number;
  storageUsedMb: number;
  queueSize: number;
}
