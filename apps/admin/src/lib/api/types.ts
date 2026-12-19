/**
 * Shapes exchanged with the Rexo API, written to match its DTOs
 * (apps/api/src, the *.dto.ts files) field for field. Dates arrive as ISO
 * strings. test/contract runs the real API against these types.
 */

import type {
  AuthenticationResponseJSON,
  PublicKeyCredentialCreationOptionsJSON,
  PublicKeyCredentialRequestOptionsJSON,
  RegistrationResponseJSON,
} from "@simplewebauthn/browser";

export type {
  AuthenticationResponseJSON,
  PublicKeyCredentialCreationOptionsJSON,
  PublicKeyCredentialRequestOptionsJSON,
  RegistrationResponseJSON,
};

/** campaign_manager: campaigns only, in one organisation (given under Campaigns, People). */
export type Role = "owner" | "org_admin" | "domain_admin" | "campaign_manager";

/** The roles the Administrators page gives; campaign access is given under Campaigns. */
export type AdminRole = Exclude<Role, "campaign_manager">;

/** One role held by an administrator. A domain administrator has one grant per domain. */
export interface RoleGrant {
  role: Role;
  /** Set for org_admin, domain_admin and campaign_manager. */
  organizationId: string | null;
  /** Set for domain_admin. */
  domainId: string | null;
}

/** A role as it is sent when creating or changing an administrator. */
export interface RoleInput {
  role: AdminRole;
  /** Required for org_admin. */
  organizationId?: string;
  /** Required for domain_admin; the API works out the organisation. */
  domainId?: string;
}

export interface AdminProfile {
  id: string;
  email: string;
  name: string;
  /** A disabled account cannot sign in. */
  disabled: boolean;
  mfaEnabled: boolean;
  createdAt: string;
  lastLoginAt: string | null;
  /**
   * Signs in with a mailbox's address and password (campaign access given to
   * a mailbox user). The password is changed in webmail, not here.
   */
  mailboxSignIn: boolean;
}

export interface Admin extends AdminProfile {
  /** How many passkeys the account has. Passkeys are asked for as the second step of sign-in, like an authenticator code. */
  passkeys: number;
  roles: RoleGrant[];
}

/** A one-time link with which an administrator chooses a new password. Shown once. */
export interface PasswordResetLink {
  /** Built from the server's hostname; the panel builds its own from the address it is open at. */
  url: string;
  /** The part of the link after `#`. */
  token: string;
  /** It stops working at this time (24 hours after it was made), or once it is used. */
  expiresAt: string;
}

export interface SignedOut {
  /** How many sessions were ended. */
  signedOut: number;
}

/** Who a reset link is for, while it still works. */
export interface PasswordResetInfo {
  email: string;
  name: string;
  expiresAt: string;
}

export interface Me {
  admin: AdminProfile;
  roles: RoleGrant[];
  /** From GET /auth/me only: the organisations the roles refer to, by name. */
  organizations?: { id: string; name: string }[];
  /**
   * From GET /auth/me only: whether marketing (lists, campaigns, workflows,
   * sending domains) is turned on for this server. Off hides Campaigns.
   */
  campaignsEnabled?: boolean;
}

export interface Paged<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
}

/** The query every list accepts. The API refuses parameters it does not know. */
export interface ListParams {
  page?: number;
  /** 1 to 100. */
  pageSize?: number;
  q?: string;
}

/** What most deletes and one-off actions answer with. */
export interface Ok {
  ok: true;
}

/** Deleting a mailbox never deletes its mail; the answer says where the mail still is. */
export interface DeletedMailbox {
  ok: true;
  mailKeptOnDisk: boolean;
  /** Folder that still holds the mail, relative to /var/vmail on the server. */
  maildir: string;
  /** What happened and what to do about the mail that is left. */
  message: string;
}

export interface DeletedDomain extends DeletedMailbox {
  /** How many mailboxes were deleted with the domain. */
  mailboxesDeleted: number;
}

/** A git commit id, whole and as the first 7 characters GitHub shows. */
export interface CommitIds {
  full: string;
  short: string;
}

export interface Health {
  status: "ok" | "degraded";
  /** The product version, such as 1.0.0. Null on a server installed before the VERSION file, until its next update. */
  version: string | null;
  /** The commit of the running source, when known. */
  commit: CommitIds | null;
  /** How the server was installed: from a signed release, or from a branch such as main. */
  channel: "release" | "branch";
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
  /** Sign `email` up for security alerts and release news from rexo.email. Left out: nothing is sent. */
  releaseNews?: boolean;
}

/** Bootstrap also signs the new owner in (it sets the session cookies). */
export interface BootstrapResult {
  admin: AdminProfile;
  roles: RoleGrant[];
  organization: { id: string; name: string; slug: string };
}

export interface LoginInput {
  email: string;
  password: string;
  /** Six-digit code from the authenticator app, or a recovery code. */
  totp?: string;
  /** A passkey as the second factor: the result of `startAuthentication`. */
  passkey?: AuthenticationResponseJSON;
}

export interface MfaEnrollment {
  otpauthUrl: string;
  secret: string;
}

/** One of the two is needed to turn two-step sign-in off. */
export interface MfaRemoveInput {
  currentPassword?: string;
  /** A current 6-digit code from the authenticator app, or a recovery code. */
  code?: string;
}

/** Either is enough. Recovery codes are not accepted here. */
export interface RecoveryCodesInput {
  currentPassword?: string;
  /** A current 6-digit code from the authenticator app. */
  code?: string;
}

export interface RecoveryCodes {
  /** Shown once. The previous codes stop working. */
  recoveryCodes: string[];
}

export interface MfaConfirmed {
  mfaEnabled: boolean;
  /** Shown once. Each signs in one time if the authenticator is lost. */
  recoveryCodes: string[];
}

export interface Organization {
  id: string;
  name: string;
  slug: string;
  suspended: boolean;
  createdAt: string;
  counts: { domains: number; mailboxes: number };
}

export interface OrganizationCreateInput {
  name: string;
  slug?: string;
}

export interface OrganizationUpdateInput {
  name?: string;
  slug?: string;
  /** Owner only. */
  suspended?: boolean;
}

export type DomainStatus = "pending" | "verified" | "suspended";

export interface DnsRecordHint {
  name: string;
  value: string;
}

export interface Domain {
  id: string;
  organizationId: string;
  /** Lowercase ASCII name (punycode for international domains). */
  name: string;
  /** The name as people read it. */
  displayName: string;
  status: DomainStatus;
  verificationToken: string;
  /** The TXT record that proves ownership. */
  verification: DnsRecordHint;
  /** Null until ownership is proven, even while the domain is suspended. */
  verifiedAt: string | null;
  defaultQuotaMb: number;
  catchAllEnabled: boolean;
  dkimSelector: string | null;
  createdAt: string;
  counts: { mailboxes: number; aliases: number };
}

export interface DomainListParams extends ListParams {
  organizationId?: string;
  status?: DomainStatus;
}

export interface DomainCreateInput {
  /** May be left out when the caller administers exactly one organisation. */
  organizationId?: string;
  name: string;
  defaultQuotaMb?: number;
}

export interface DomainUpdateInput {
  defaultQuotaMb?: number;
  suspended?: boolean;
  catchAllEnabled?: boolean;
}

/** The domain as it is after the check, plus what the check saw. Always a 200. */
export interface DomainVerifyResult extends Domain {
  verified: boolean;
  /** TXT values found at the verification name. */
  found: string[];
  /** What happened and what to do next. */
  message: string;
}

/** TLS-RPT is always checked; MTA-STS and MTA-STS host only while MTA-STS is on for the domain. */
export type DnsCheck = "MX" | "SPF" | "DKIM" | "DMARC" | "PTR" | "TLS-RPT" | "MTA-STS" | "MTA-STS host";
export type DnsStatus = "ok" | "missing" | "mismatch";

export interface DnsRecord {
  type: DnsCheck;
  /** The kind of DNS record to create. */
  recordType: "MX" | "TXT" | "PTR" | "CNAME";
  name: string;
  expected: string;
  found: string[];
  status: DnsStatus;
  /** Written for every status, including "ok". */
  help: string;
  /** True when DNS could not be asked, so the status is not certain. */
  lookupFailed: boolean;
}

export interface DnsReport {
  records: DnsRecord[];
  checkedAt: string;
}

export interface DkimRotation {
  selector: string;
  /** The TXT record to publish for the new key. */
  record: DnsRecordHint;
  previousSelector: string | null;
  previousExpiresAt: string | null;
  message: string;
}

export interface Mailbox {
  id: string;
  domainId: string;
  address: string;
  localPart: string;
  displayName: string;
  /** 0 means no limit. */
  quotaMb: number;
  /**
   * Mail stored, in MB to one decimal place, as counted by Dovecot. Null when
   * it is not known (no figures yet, figures older than 30 minutes, or a
   * mailbox newer than the last count). Null never means empty.
   */
  usedMb: number | null;
  /** When Dovecot last counted usage. Null when there are no figures at all. */
  usageUpdatedAt: string | null;
  /** True while any sign-in switch is on; a suspended domain or organisation blocks sign-in as well. */
  canLogin: boolean;
  /** The mailbox's own switch; an unverified or suspended domain blocks sending as well. */
  canSend: boolean;
  /** Sign-in to webmail. */
  loginWebmail: boolean;
  /** Sign-in from mail apps (IMAP and ManageSieve). */
  loginImap: boolean;
  /** Sign-in from apps to send mail (SMTP). */
  loginSmtp: boolean;
  /** False: incoming mail is refused during the SMTP conversation. */
  canReceive: boolean;
  /** Encrypted storage (zero-access encryption at rest). */
  encryption: MailboxEncryption;
  createdAt: string;
}

// --- encrypted storage ---

/**
 * `on`: new mail is encrypted with the person's own key. `waiting`: switched
 * on; the keys are made at the person's next webmail sign-in. `locked`: an
 * administrator reset the password, so only the person's recovery key opens
 * the encrypted mail. `off`: not switched on.
 */
export type EncryptionState = "on" | "waiting" | "locked" | "off";
/** `organization` follows the organisation's switch. */
export type EncryptionChoice = "organization" | "on" | "off";

export interface MailboxEncryption {
  state: EncryptionState;
  choice: EncryptionChoice;
  /** The mailbox has keys: mail stored while it was on stays encrypted even when it is off now. */
  keys: boolean;
  /** The person confirmed they saved their recovery key. */
  recoveryKeySaved: boolean;
}

export interface OrganizationEncryption {
  organizationId: string;
  encryptedStorage: boolean;
  counts: { mailboxes: number; on: number; waiting: number; locked: number; off: number };
}

export interface MailboxListParams extends ListParams {
  domainId?: string;
  organizationId?: string;
}

export interface MailboxCreateInput {
  domainId: string;
  localPart: string;
  displayName?: string;
  password: string;
  /** Defaults to the domain's default. */
  quotaMb?: number;
}

export interface MailboxUpdateInput {
  displayName?: string;
  quotaMb?: number;
  /** All three sign-in switches at once; not with the separate ones. */
  canLogin?: boolean;
  canSend?: boolean;
  loginWebmail?: boolean;
  loginImap?: boolean;
  loginSmtp?: boolean;
  canReceive?: boolean;
}

export interface Alias {
  id: string;
  domainId: string;
  /** Full address; "@domain" for a catch-all. */
  source: string;
  /**
   * Where mail is delivered. New aliases may only name mailboxes and aliases
   * in the same organisation (a catch-all: mailboxes only); the API refuses
   * anything else with 422 and a message for the `destinations` field.
   */
  destinations: string[];
  catchAll: boolean;
  createdAt: string;
}

export type AliasListParams = MailboxListParams;

export interface AliasCreateInput {
  domainId: string;
  /** The part before the @. Send this or `source`, never both. */
  localPart?: string;
  /** "*" asks for a catch-all, which the domain must allow first. */
  source?: string;
  destinations: string[];
}

export interface AdminCreateInput {
  email: string;
  name: string;
  password: string;
  roles: RoleInput[];
}

export interface AdminUpdateInput {
  name?: string;
  /**
   * New sign-in address. Owners may change anyone's; others only their own,
   * with `currentPassword`. Changing someone else's signs them out everywhere.
   */
  email?: string;
  /** Changing your own also needs `currentPassword`. */
  password?: string;
  currentPassword?: string;
  disabled?: boolean;
  /** Replaces every role. Not allowed on your own account. */
  roles?: RoleInput[];
  /** Removes two-step sign-in from someone else's account. */
  resetMfa?: boolean;
}

export interface ApiToken {
  id: string;
  name: string;
  /** First characters of the token, to tell tokens apart. */
  prefix: string;
  createdAt: string;
  lastUsedAt: string | null;
  expiresAt: string | null;
}

export interface ApiTokenCreateInput {
  name: string;
  /** ISO date after which the token stops working. */
  expiresAt?: string;
  /** The caller's own password, asked again before a token is made. */
  currentPassword: string;
}

export interface CreatedApiToken extends ApiToken {
  /** The token itself. Returned only here; it cannot be read again. */
  token: string;
}

export interface QueueRecipient {
  address: string;
  delayReason: string | null;
}

export interface QueueItem {
  /** Postfix queue id. */
  id: string;
  /** active, deferred, hold or incoming. */
  queueName: string;
  sender: string;
  recipients: QueueRecipient[];
  /** Bytes. */
  size: number;
  arrivedAt: string | null;
  /** The first delay reason among the recipients. */
  reason: string | null;
}

export type ServiceState = "up" | "down";

/** Like ServiceState, plus "disabled" for a service switched off on this server (only the virus scanner). */
export type ServiceRunState = "up" | "down" | "disabled";

export interface ServiceStatus {
  /** postgres, redis, postfix, dovecot, rspamd, clamav, and resolver when the server has the local DNS resolver. */
  name: string;
  /** Kept for older clients: a switched-off service also reads "down" here. Use `state`. */
  status: ServiceState;
  state: ServiceRunState;
  detail: string;
  checkedAt: string;
}

export interface AuditEvent {
  id: string;
  at: string;
  /** Email address of who did it, or "system" / "setup". */
  actor: string;
  actorId: string | null;
  action: string;
  target: string;
  targetType: string | null;
  targetId: string | null;
  organizationId: string | null;
  ip: string | null;
}

export interface AuditParams extends ListParams {
  /** An exact action such as `mailbox.create`, or a prefix ending in `*` such as `mailbox.*`. */
  action?: string;
  from?: string;
  to?: string;
}

export interface Overview {
  /** The organisation the figures were limited to, or null for everything the caller administers. */
  organizationId: string | null;
  organizations: number;
  domains: number;
  mailboxes: number;
  /** Mail stored across the caller's mailboxes. Null when not known; null never means empty. */
  storageUsedMb: number | null;
  /** When Dovecot last counted usage. Null when there are no figures at all. */
  usageUpdatedAt: string | null;
  /** The whole server's queue, never limited to an organisation. Null when the caller is not the owner or the queue cannot be reached. */
  queueSize: number | null;
}

/* --- sharing: shared mailboxes, delegation, groups (apps/api/src/sharing/sharing.dto.ts) --- */

/** What a person may do with a shared mailbox or someone else's mailbox. */
export interface Rights {
  /** Open the mailbox, read messages, mark them read or unread and flag them. */
  read: boolean;
  /** Move and delete messages, and manage folders. Needs `read`. */
  write: boolean;
  /** Send with the mailbox's address in From. */
  sendAs: boolean;
  /** Send with the mailbox's address in From and the person's own in Sender. */
  sendOnBehalf: boolean;
}

export interface SharedMailbox {
  id: string;
  domainId: string;
  organizationId: string;
  address: string;
  localPart: string;
  displayName: string;
  /** 0 means no limit. */
  quotaMb: number;
  /** Null when not known; never means empty. */
  usedMb: number | null;
  /** False stops every member sending from it. Mail still arrives. */
  canSend: boolean;
  memberCount: number;
  createdAt: string;
}

export interface SharedMailboxMember {
  /** The member's own mailbox. */
  mailboxId: string;
  address: string;
  displayName: string;
  rights: Rights;
  createdAt: string;
  updatedAt: string;
}

export interface SharedMailboxDetail extends SharedMailbox {
  members: SharedMailboxMember[];
}

export type SharedMailboxListParams = MailboxListParams;

export interface SharedMailboxCreateInput {
  domainId: string;
  localPart: string;
  displayName?: string;
  /** Defaults to the domain's default. */
  quotaMb?: number;
}

export interface SharedMailboxUpdateInput {
  displayName?: string;
  quotaMb?: number;
  canSend?: boolean;
}

export interface MemberAddInput extends Partial<Rights> {
  /** A mailbox in the same organisation. */
  address: string;
}

export type MemberUpdateInput = Partial<Rights>;

/** Deleting a shared mailbox never deletes its mail. */
export type DeletedSharedMailbox = DeletedMailbox;

export interface Delegate {
  /** The delegate's own mailbox. */
  mailboxId: string;
  address: string;
  displayName: string;
  read: boolean;
  sendOnBehalf: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface DelegateAddInput {
  address: string;
  read?: boolean;
  sendOnBehalf?: boolean;
}

export interface DelegateUpdateInput {
  read?: boolean;
  sendOnBehalf?: boolean;
}

/**
 * anyone: everyone, including people outside. members: the group's members.
 * organization: any mailbox in the organisation. list: only `allowedSenders`.
 * Moderators may always send.
 */
export type SenderPolicy = "anyone" | "members" | "organization" | "list";

export interface Group {
  id: string;
  domainId: string;
  organizationId: string;
  address: string;
  localPart: string;
  name: string;
  senderPolicy: SenderPolicy;
  moderated: boolean;
  memberCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface GroupMember {
  kind: "mailbox" | "group";
  /** The mailbox's or the nested group's id. */
  id: string;
  address: string;
  name: string;
}

export interface GroupModerator {
  mailboxId: string;
  address: string;
  displayName: string;
}

export interface GroupDetail extends Group {
  members: GroupMember[];
  /** Full addresses, or "@example.com" for a whole domain. */
  allowedSenders: string[];
  moderators: GroupModerator[];
}

export type GroupListParams = MailboxListParams;

export interface GroupCreateInput {
  domainId: string;
  localPart: string;
  name?: string;
  senderPolicy?: SenderPolicy;
  moderated?: boolean;
  members?: string[];
  allowedSenders?: string[];
  moderators?: string[];
}

/** Each list given replaces the whole list. */
export interface GroupUpdateInput {
  name?: string;
  senderPolicy?: SenderPolicy;
  moderated?: boolean;
  members?: string[];
  allowedSenders?: string[];
  moderators?: string[];
}

/** A message to a moderated group, waiting in the mail queue for a moderator. */
export interface HeldMessage {
  /** Postfix queue id. */
  id: string;
  groupId: string;
  groupAddress: string;
  /** Envelope sender; empty for bounces. */
  sender: string;
  /** The From header as the sender wrote it. */
  from: string;
  subject: string;
  /** Bytes. */
  size: number;
  arrivedAt: string | null;
}
// --- delivery ----------------------------------------------------------------

/** What happened for one recipient, in plain terms: Postfix's "sent" is "delivered", "expired" is "bounced". */
export type RecipientState = "delivered" | "deferred" | "bounced";

/** One delivery result for one recipient, from Postfix's log. */
export interface DeliveryEvent {
  id: string;
  /** Postfix's own word: sent, deferred, bounced or expired. */
  status: string;
  at: string;
  /** Delivery status code such as 5.1.1, when Postfix gave one. */
  dsn: string | null;
  /** What the receiving server (or Postfix) said, word for word. */
  detail: string;
  /** The server the message was handed to, e.g. mx.example.net[203.0.113.25]:25, or "none". */
  relay: string | null;
  /** One plain sentence about this result. */
  reason: string;
}

export interface TraceRecipientSummary {
  address: string;
  /** The address the sender used when an alias led here. */
  origAddress: string | null;
  state: RecipientState;
  at: string;
  reason: string;
  /** Delivered to a mailbox on this server. */
  local: boolean;
}

export interface TraceRecipient extends TraceRecipientSummary {
  /** Every result for this recipient, oldest first. */
  events: DeliveryEvent[];
}

/** One message as Postfix handled it (one queue id). */
export interface TraceMessageSummary {
  id: string;
  queueId: string;
  /** The Message-ID header without angle brackets, once known. */
  messageId: string | null;
  /** Envelope sender; empty for bounce notices. */
  sender: string;
  /** The mailbox that signed in to send it; null for mail from other servers. */
  login: string | null;
  organizationId: string | null;
  domainId: string | null;
  firstAt: string;
  lastAt: string;
  recipients: TraceRecipientSummary[];
  /** tracking: counts when the sender tracked opens or clicks; null otherwise. */
  tracking: TraceTracking | null;
}

/** tracking: opens and link clicks of a message whose sender chose to track it. */
export interface TraceTracking {
  opens: number;
  /** Opens from different networks. */
  uniqueOpens: number;
  clicks: number;
}

export interface TraceMessage extends Omit<TraceMessageSummary, "recipients"> {
  recipients: TraceRecipient[];
}

export interface TraceParams extends ListParams {
  /** Part of the sender address. */
  sender?: string;
  /** Part of a recipient address. */
  recipient?: string;
  /** The exact Message-ID, with or without angle brackets. */
  messageId?: string;
  /** The exact Postfix queue id. */
  queueId?: string;
  from?: string;
  to?: string;
  organizationId?: string;
}

export interface DeliverySettings {
  /** Days delivery results are kept (1 to 365). */
  retentionDays: number;
  /** Whether webmail offers open tracking ("Tell me when it is opened"). */
  readSignalAllowed: boolean;
  /** tracking: whether webmail offers link-click tracking. */
  clickTrackingAllowed: boolean;
}

export type DeliverySettingsInput = Partial<DeliverySettings>;

/* --- identity: passkeys, app passwords, webhooks, single sign-on --- */

export interface Passkey {
  id: string;
  name: string;
  createdAt: string;
  lastUsedAt: string | null;
  /** "multiDevice" passkeys are synced between devices by the password manager. */
  deviceType: "singleDevice" | "multiDevice";
  backedUp: boolean;
}

export interface PasskeyList {
  items: Passkey[];
}

export interface PasskeyRegisterInput {
  name: string;
  response: RegistrationResponseJSON;
}

export interface PasskeyRegistered {
  passkey: Passkey;
  /** Only when the account had no second factor before. Shown once. */
  recoveryCodes?: string[];
}

/** One of the two is needed to remove a passkey. */
export interface PasskeyRemoveInput {
  currentPassword?: string;
  code?: string;
}

export interface PasskeyChallenge {
  challengeId: string;
  options: PublicKeyCredentialRequestOptionsJSON;
}

export interface PasskeyLoginInput {
  challengeId: string;
  response: AuthenticationResponseJSON;
}

export type AppPasswordKind = "app" | "webmail";

export interface MailboxAppPassword {
  id: string;
  name: string;
  /** "webmail" is a webmail sign-in made while app passwords are required. */
  kind: AppPasswordKind;
  createdAt: string;
  expiresAt: string | null;
  /** Set when it no longer works, e.g. because the mailbox password was changed. */
  stoppedReason: "password_changed" | null;
}

export interface MailboxAppPasswordList {
  items: MailboxAppPassword[];
}

export interface OrganizationIdentity {
  organizationId: string;
  /** When true, mail apps must use app passwords; the mailbox password works only in webmail. */
  requireAppPasswords: boolean;
}

export interface OrganizationIdentityInput {
  requireAppPasswords: boolean;
}

export interface Webhook {
  id: string;
  /** Null for a server-wide webhook (owner only). */
  organizationId: string | null;
  url: string;
  description: string;
  eventTypes: string[];
  enabled: boolean;
  /** Why Rexo turned it off, when it did. */
  disabledReason: string | null;
  disabledAt: string | null;
  consecutiveFailures: number;
  secretLast4: string;
  createdAt: string;
  updatedAt: string;
}

export interface CreatedWebhook extends Webhook {
  /** The signing secret. Returned only here. */
  secret: string;
}

export interface WebhookSecret {
  secret: string;
}

export interface WebhookListParams extends ListParams {
  organizationId?: string;
}

export interface WebhookCreateInput {
  /** Null or left out: server-wide (owner only). */
  organizationId?: string | null;
  url: string;
  description?: string;
  eventTypes: string[];
}

export interface WebhookUpdateInput {
  url?: string;
  description?: string;
  eventTypes?: string[];
  /** Turning it back on clears the failure count. */
  enabled?: boolean;
}

export interface WebhookEventType {
  /** An exact type such as `domain.verified`, or a pattern such as `domain.*` or `*`. */
  type: string;
  description: string;
}

export interface WebhookEventTypeList {
  items: WebhookEventType[];
}

export interface WebhookTestResult {
  ok: boolean;
  statusCode: number | null;
  error: string | null;
}

export type WebhookDeliveryStatus = "pending" | "delivered" | "failed";

export interface WebhookDelivery {
  id: string;
  eventId: string;
  eventType: string;
  status: WebhookDeliveryStatus;
  attempts: number;
  lastStatusCode: number | null;
  lastError: string | null;
  nextAttemptAt: string | null;
  deliveredAt: string | null;
  createdAt: string;
}

export interface WebhookDeliveryParams {
  status?: WebhookDeliveryStatus;
  page?: number;
  pageSize?: number;
}

export type SsoKind = "oidc" | "ldap";

export interface SsoPublicProvider {
  id: string;
  kind: SsoKind;
  name: string;
}

export interface SsoPublic {
  providers: SsoPublicProvider[];
  requireSso: boolean;
}

export interface SsoStart {
  url: string;
}

export interface LdapLoginInput {
  username: string;
  password: string;
}

export interface SsoOidcSettings {
  issuer: string;
  clientId: string;
  clientSecretSet: boolean;
  clientSecretLast4: string | null;
  scopes: string;
  emailClaim: string;
  requireVerifiedEmail: boolean;
  /** The address to register with the identity provider. */
  redirectUri: string;
}

export interface SsoGroupMapping {
  group: string;
  organizationId: string;
}

export interface SsoLdapSettings {
  url: string;
  startTls: boolean;
  bindDn: string;
  bindPasswordSet: boolean;
  bindPasswordLast4: string | null;
  baseDn: string;
  userFilter: string;
  emailAttribute: string;
  groupAttribute: string;
  groupMappings: SsoGroupMapping[];
}

export interface SsoAutoProvision {
  enabled: boolean;
  organizationId: string | null;
}

export interface SsoProvider {
  id: string;
  kind: SsoKind;
  name: string;
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
  oidc: SsoOidcSettings | null;
  ldap: SsoLdapSettings | null;
  autoProvision: SsoAutoProvision;
}

export interface SsoProviderList {
  items: SsoProvider[];
}

export interface SsoOidcInput {
  issuer: string;
  clientId: string;
  /** Write-only. Left out on update: the stored one is kept. */
  clientSecret?: string;
  scopes?: string;
  emailClaim?: string;
  requireVerifiedEmail?: boolean;
}

export interface SsoLdapInput {
  url: string;
  startTls?: boolean;
  bindDn: string;
  /** Write-only. Left out on update: the stored one is kept. */
  bindPassword?: string;
  baseDn: string;
  userFilter?: string;
  emailAttribute?: string;
  groupAttribute?: string;
  groupMappings?: SsoGroupMapping[];
}

export interface SsoProviderCreateInput {
  kind: SsoKind;
  name: string;
  enabled?: boolean;
  oidc?: SsoOidcInput;
  ldap?: SsoLdapInput;
  autoProvision?: SsoAutoProvision;
}

export interface SsoProviderUpdateInput {
  name?: string;
  enabled?: boolean;
  oidc?: Partial<SsoOidcInput>;
  ldap?: Partial<SsoLdapInput>;
  autoProvision?: SsoAutoProvision;
}

export interface SsoTestResult {
  ok: boolean;
  message: string;
}

export interface SsoSettings {
  requireSso: boolean;
  /** Owners who may still sign in with a password while SSO is required. */
  breakGlassAdminIds: string[];
}

export interface SsoSettingsInput {
  requireSso?: boolean;
  breakGlassAdminIds?: string[];
}

// --- mail-rules -----------------------------------------------------------------

/** An organisation's mail settings. Domain administrators may read them; owners and organisation administrators may change them. */
export interface OrganizationMailSettings {
  organizationId: string;
  /** Aliases may deliver to addresses on other servers, and people's filters may forward mail. Off by default. */
  allowExternalForwarding: boolean;
  /** Null while the settings are the defaults. */
  updatedAt: string | null;
}

export interface OrganizationMailSettingsInput {
  allowExternalForwarding: boolean;
}
