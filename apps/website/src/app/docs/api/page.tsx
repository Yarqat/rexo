import { A, Callout, Code, DocPage, H2, H3, Later, List, Mono, P, Table } from "@/components/docs";
import { pageMeta } from "@/lib/seo";

export const metadata = pageMeta({
  title: "API reference",
  description:
    "The Rexo.email REST API: base URL, API tokens and browser sessions, errors, pagination, rate limits, and every endpoint for organisations, domains, mailboxes, aliases, shared mailboxes, the message trace, delegates, groups, administrators, tokens, the queue, the audit log, the outbound relay, MTA-STS, DMARC and TLS reports, held mail and campaigns, plus passkeys, app passwords, single sign-on and signed webhooks with signature checking examples.",
  path: "/docs/api",
});

type Field = [name: string, type: string, note: string];
type Endpoint = {
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  path: string;
  who: string;
  does: string;
  query?: Field[];
  body?: Field[];
  returns: string;
};
type Group = {
  id: string;
  title: string;
  intro: string;
  object?: { name: string; fields: Field[] };
  endpoints: Endpoint[];
  example: { label: string; code: string };
};

const ANY = "Any administrator";
const OWNER = "Server owner";
const MANAGERS = "Server owner, organisation administrator";
const PAGING: Field[] = [
  ["page", "integer", "Page number, from 1. Default 1"],
  ["pageSize", "integer", "Items per page, 1 to 100. Default 25"],
  ["q", "string", "Free-text search"],
];

const groups: Group[] = [
  {
    id: "system",
    title: "System",
    intro: "Health and totals. The health check and the OpenAPI document need no credentials.",
    endpoints: [
      { method: "GET", path: "/health", who: "Anyone", does: "Whether the API can reach its database and Redis.", returns: "{ status: \"ok\", version }. Answers 503 with status \"degraded\" when either is unreachable." },
      { method: "GET", path: "/openapi.json", who: "Anyone", does: "The OpenAPI 3.1 description of this API, generated from the running server.", returns: "The OpenAPI document." },
      { method: "GET", path: "/services", who: OWNER, does: "Whether each mail service answers.", returns: "An array of { name, status (\"up\" or \"down\"), state, detail, checkedAt } for postgres, redis, postfix, dovecot, rspamd, clamav and resolver (the local DNS resolver; its detail says whether a blocklist test query works). state is \"up\", \"down\" or \"disabled\": disabled (only ever clamav) means virus scanning is turned off on this server, where status still says \"down\"." },
      { method: "GET", path: "/stats/overview", who: ANY, does: "Totals over what the caller administers, or over one organisation.", query: [["organizationId", "uuid", "Count only this organisation, still limited to what the caller administers. 404 when it is not one the caller can see"]], returns: "{ organizationId, organizations, domains, mailboxes, storageUsedMb, usageUpdatedAt, queueSize }. organizationId echoes the filter, or is null. storageUsedMb is null when usage figures are missing or more than 30 minutes old; null never means empty. queueSize counts the whole server's queue whatever the filter, and is null for anyone but a server owner, or when the queue cannot be reached." },
    ],
    example: { label: "Check the API", code: `curl https://mail.example.org/api/v1/health` },
  },
  {
    id: "auth",
    title: "Sign-in and two-step",
    intro: "Used by the admin panel. Scripts normally use an API token instead. Two-step setup can only be done from a browser session.",
    endpoints: [
      {
        method: "POST", path: "/auth/login", who: "Anyone", does: "Sign in. Sets the rexo_session and rexo_csrf cookies.",
        body: [["email", "string", "Required"], ["password", "string", "Required"], ["totp", "string", "The 6-digit code, or a recovery code, when two-step sign-in is on"], ["passkey", "object", "The browser's answer from a passkey (AuthenticationResponseJSON), instead of a code, when the account has passkeys"]],
        returns: "{ admin, roles }. 401 with mfaRequired: true and code mfa_required when a second step is needed; that answer also lists mfaMethods (\"totp\", \"passkey\") and, when the account has passkeys, passkeyOptions to hand to the browser. 401 invalid_mfa_code or invalid_passkey; 403 sso_required while single sign-on is required and the account is not a break-glass owner; 401 invalid_credentials; 403 account_disabled; 429 too_many_attempts after 5 failed attempts in 15 minutes from one address for one account, or 20 from one address across all accounts (an IPv6 address counts by its /64 network). Failures spread over many addresses also put the account under a lock, but the right password (and code, when two-step sign-in is on) still signs in during it; a wrong one locks that address at once.",
      },
      { method: "POST", path: "/auth/logout", who: ANY, does: "End the current session.", returns: "{ ok: true }" },
      { method: "GET", path: "/auth/me", who: ANY, does: "The signed-in administrator.", returns: "{ admin: { id, email, name, disabled, mfaEnabled, createdAt, lastLoginAt }, roles: [{ role, organizationId, domainId }] }" },
      { method: "POST", path: "/auth/mfa/enroll", who: `${ANY}, browser session only`, does: "Start two-step setup.", returns: "{ otpauthUrl, secret } to show as a QR code or type into an authenticator app." },
      { method: "POST", path: "/auth/mfa/confirm", who: `${ANY}, browser session only`, does: "Finish two-step setup with a code from the app.", body: [["code", "string", "Required. The 6-digit code"]], returns: "{ mfaEnabled: true, recoveryCodes: [...] }. The recovery codes are shown only in this response; each signs in once." },
      { method: "POST", path: "/auth/mfa/recovery-codes", who: `${ANY}, browser session only`, does: "Replace your recovery codes with a new set while two-step sign-in is on. Needs your password or a current code from the app; a recovery code is not accepted.", body: [["currentPassword", "string", "Your current password. Send this or code"], ["code", "string", "A current 6-digit code from your authenticator app. Send this or currentPassword"]], returns: "{ recoveryCodes: [...] }, shown only in this response. The previous codes stop working. 409 mfa_not_enabled when two-step sign-in is off; 400 validation_failed when the password or code is not right." },
      { method: "DELETE", path: "/auth/mfa", who: `${ANY}, browser session only`, does: "Turn off two-step sign-in for yourself. Needs your password or a current code, so an unlocked browser alone is not enough.", body: [["currentPassword", "string", "Your current password. Send this or code"], ["code", "string", "A current 6-digit code from your authenticator app, or a recovery code. Send this or currentPassword"]], returns: "{ ok: true }. 400 validation_failed with fields.currentPassword (or fields.code) when neither is right." },
      { method: "GET", path: "/auth/passkeys", who: ANY, does: "Your passkeys.", returns: "{ items: [{ id, name, createdAt, lastUsedAt, deviceType, backedUp }] }" },
      { method: "POST", path: "/auth/passkeys/registration-options", who: `${ANY}, browser session only`, does: "Start adding a passkey.", returns: "Options to hand to the browser (PublicKeyCredentialCreationOptionsJSON)." },
      { method: "POST", path: "/auth/passkeys", who: `${ANY}, browser session only`, does: "Finish adding a passkey with the browser's answer. Your other sessions are signed out.", body: [["name", "string", "Required. A name you will recognise, such as Work laptop"], ["response", "object", "Required. The browser's RegistrationResponseJSON"]], returns: "201 { passkey, recoveryCodes? }. recoveryCodes is present, once, when the account had no second step before." },
      { method: "DELETE", path: "/auth/passkeys/{id}", who: `${ANY}, browser session only`, does: "Remove one of your passkeys.", body: [["currentPassword", "string", "Your current password. Send this or code"], ["code", "string", "A current code from your authenticator app, or a recovery code. Send this or currentPassword"]], returns: "{ ok: true }" },
      { method: "POST", path: "/auth/passkey/options", who: "Anyone", does: "Start signing in with a passkey alone, without a password.", returns: "{ challengeId, options }" },
      { method: "POST", path: "/auth/passkey/login", who: "Anyone", does: "Sign in with a passkey. Sets the same cookies as /auth/login.", body: [["challengeId", "string", "Required. From /auth/passkey/options"], ["response", "object", "Required. The browser's AuthenticationResponseJSON"]], returns: "{ admin, roles }. 401 invalid_passkey; 403 sso_required." },
      { method: "GET", path: "/auth/sso", who: "Anyone", does: "Single sign-on choices for the sign-in page.", returns: "{ providers: [{ id, kind (\"oidc\" or \"ldap\"), name }], requireSso }" },
      { method: "POST", path: "/auth/sso/oidc/{id}/start", who: "Anyone", does: "Start signing in through an OpenID Connect provider.", returns: "{ url }: send the browser there. The provider sends it back to /auth/sso/oidc/callback, which signs in and redirects to the admin panel, or to /admin/login?sso_error=<code>." },
      { method: "POST", path: "/auth/sso/ldap/{id}/login", who: "Anyone", does: "Sign in with a directory (LDAP) user name and password.", body: [["username", "string", "Required"], ["password", "string", "Required"]], returns: "{ admin, roles }. 401 invalid_credentials; 403 account_disabled." },
    ],
    example: { label: "Who am I?", code: `curl https://mail.example.org/api/v1/auth/me \\
  -H "Authorization: Bearer $REXO_TOKEN"` },
  },
  {
    id: "organizations",
    title: "Organisations",
    intro: "Companies or clients hosted on the server. Each has its own domains, mailboxes and administrators.",
    object: { name: "Organisation", fields: [["id", "uuid", ""], ["name", "string", ""], ["slug", "string", "Short name for links"], ["suspended", "boolean", "Stops sign-in, sending and delivery for all its domains"], ["createdAt", "date-time", ""], ["counts", "object", "{ domains, mailboxes }"]] },
    endpoints: [
      { method: "GET", path: "/organizations", who: ANY, does: "Organisations the caller administers.", query: PAGING, returns: "A page of organisations." },
      { method: "POST", path: "/organizations", who: OWNER, does: "Add an organisation.", body: [["name", "string", "Required, up to 120 characters"], ["slug", "string", "Lowercase letters, numbers and hyphens. Made from the name when left out"]], returns: "The organisation. 409 slug_taken." },
      { method: "GET", path: "/organizations/{id}", who: ANY, does: "One organisation.", returns: "The organisation." },
      { method: "PATCH", path: "/organizations/{id}", who: MANAGERS, does: "Rename. Only a server owner can change the slug or suspend.", body: [["name", "string", ""], ["slug", "string", "Owner only"], ["suspended", "boolean", "Owner only"]], returns: "The organisation." },
      { method: "DELETE", path: "/organizations/{id}", who: OWNER, does: "Delete an organisation that has no domains.", returns: "{ ok: true }. 409 organization_not_empty while it has domains." },
      { method: "GET", path: "/organizations/{id}/mail-settings", who: ANY, does: "Whether the organisation's aliases and filters may forward to other servers. Domain administrators may read it for their domains' organisation.", returns: "{ organizationId, allowExternalForwarding, updatedAt }. updatedAt is null while the settings are the defaults." },
      { method: "PATCH", path: "/organizations/{id}/mail-settings", who: MANAGERS, does: "Turn forwarding to other servers on or off. Off stops aliases delivering outside the organisation at once; they stay saved.", body: [["allowExternalForwarding", "boolean", "Required"]], returns: "The settings." },
    ],
    example: { label: "Add an organisation", code: `curl -X POST https://mail.example.org/api/v1/organizations \\
  -H "Authorization: Bearer $REXO_TOKEN" \\
  -H "Content-Type: application/json" \\
  -d '{"name": "Novak Bakery"}'` },
  },
  {
    id: "domains",
    title: "Domains",
    intro: "A new domain starts as pending. It receives and sends mail, and its mailboxes can sign in, only after its ownership TXT record has been verified. A domain still pending 7 days after it was added is removed, with its mailboxes and aliases (audit action domain.expire). A DKIM key is created with the domain.",
    object: {
      name: "Domain",
      fields: [
        ["id", "uuid", ""], ["organizationId", "uuid", ""], ["name", "string", "Lowercase; international names as punycode"], ["displayName", "string", "The name as people read it"],
        ["status", "string", "pending, verified or suspended"], ["verificationToken", "string", ""], ["verification", "object", "{ name, value } of the TXT record that proves ownership"],
        ["verifiedAt", "date-time | null", ""], ["defaultQuotaMb", "integer", "Space for new mailboxes; 0 is unlimited"], ["catchAllEnabled", "boolean", "Whether a catch-all alias is allowed"],
        ["dkimSelector", "string | null", "Selector of the current DKIM key"], ["createdAt", "date-time", ""], ["counts", "object", "{ mailboxes, aliases }"],
      ],
    },
    endpoints: [
      { method: "GET", path: "/domains", who: ANY, does: "Domains the caller can see.", query: [...PAGING, ["organizationId", "uuid", "Only this organisation"], ["status", "string", "pending, verified or suspended"]], returns: "A page of domains." },
      { method: "POST", path: "/domains", who: MANAGERS, does: "Add a domain.", body: [["name", "string", "Required, for example example.org"], ["organizationId", "uuid", "Required unless the caller administers exactly one organisation"], ["defaultQuotaMb", "integer", "0 to 1048576. 0 is unlimited"]], returns: "The domain. 409 domain_exists when your organisation already has it. 409 domain_unavailable (\"This domain cannot be added.\") when another organisation has verified it; a server owner is told the real reason instead. A name another organisation has added but not verified is taken over: the pending one is removed and recorded in that organisation's audit log as domain.release." },
      { method: "GET", path: "/domains/{id}", who: ANY, does: "One domain.", returns: "The domain." },
      { method: "PATCH", path: "/domains/{id}", who: MANAGERS, does: "Change settings, suspend or resume.", body: [["defaultQuotaMb", "integer", "0 to 1048576"], ["suspended", "boolean", "Suspend (true) or resume (false). Data is kept"], ["status", "string", "Another way to suspend (\"suspended\") or resume (\"verified\" or \"pending\"). Cannot mark a domain verified"], ["catchAllEnabled", "boolean", "Allow a catch-all alias. Off by default"]], returns: "The domain." },
      { method: "DELETE", path: "/domains/{id}", who: MANAGERS, does: "Delete a domain. Refused while it has mailboxes or aliases unless force=true. Stored mail stays on the server's disk.", query: [["force", "boolean", "Also delete its mailboxes and aliases"]], returns: "{ ok, mailKeptOnDisk, maildir, mailboxesDeleted, message }. maildir is the folder under /var/vmail that still holds the mail: <domain id>/. 409 domain_not_empty." },
      { method: "POST", path: "/domains/{id}/verify", who: ANY, does: "Check the ownership record now.", returns: "The domain plus { verified, found, message }. Always 200; read verified for the outcome." },
      { method: "GET", path: "/domains/{id}/dns", who: ANY, does: "Live check of MX, SPF, DKIM, DMARC (with the rua report address), reverse DNS and TLS reporting, plus the MTA-STS policy record and host when MTA-STS is on.", returns: "{ records: [{ type (MX, SPF, DKIM, DMARC, PTR, MTA-STS, MTA-STS host or TLS-RPT), recordType, name, expected, found, status (ok, missing or mismatch), help, lookupFailed }], checkedAt }" },
      { method: "POST", path: "/domains/{id}/dkim/rotate", who: MANAGERS, does: "Create a new DKIM key and selector. The old key is kept for 7 days.", returns: "{ selector, record: { name, value }, previousSelector, previousExpiresAt, message }" },
    ],
    example: { label: "Add a domain, then check its DNS", code: `curl -X POST https://mail.example.org/api/v1/domains \\
  -H "Authorization: Bearer $REXO_TOKEN" \\
  -H "Content-Type: application/json" \\
  -d '{"name": "example.org", "defaultQuotaMb": 2048}'

curl https://mail.example.org/api/v1/domains/<id>/dns \\
  -H "Authorization: Bearer $REXO_TOKEN"` },
  },
  {
    id: "mailboxes",
    title: "Mailboxes",
    intro: "Domain administrators can manage mailboxes on their own domains.",
    object: {
      name: "Mailbox",
      fields: [
        ["id", "uuid", ""], ["domainId", "uuid", ""], ["address", "string", "Full lowercase address"], ["localPart", "string", "The part before the @"], ["displayName", "string", ""],
        ["quotaMb", "integer", "Space limit; 0 is unlimited"], ["usedMb", "number | null", "Mail stored, in MB to one decimal place. Null when not known (figures missing or more than 30 minutes old, or the mailbox is newer than the last count). Null never means empty"],
        ["usageUpdatedAt", "date-time | null", "When usage was last counted"], ["canLogin", "boolean", "The mailbox's own switch. Sign-in is also blocked while its domain is not yet verified, or its domain or organisation is suspended"],
        ["canSend", "boolean", "The mailbox's own switch. Sending is also blocked while its domain is unverified or suspended"], ["createdAt", "date-time", ""],
      ],
    },
    endpoints: [
      { method: "GET", path: "/mailboxes", who: ANY, does: "Mailboxes the caller can see.", query: [...PAGING, ["domainId", "uuid", "Only this domain"], ["organizationId", "uuid", "Only this organisation"]], returns: "A page of mailboxes." },
      { method: "POST", path: "/mailboxes", who: ANY, does: "Create a mailbox.", body: [["domainId", "uuid", "Required"], ["localPart", "string", "Required. The part before the @"], ["password", "string", "Required. 10 to 72 characters"], ["displayName", "string", "Up to 120 characters"], ["quotaMb", "integer", "0 to 1048576. Defaults to the domain's default"]], returns: "The mailbox. 409 address_taken if the address is already a mailbox or an alias." },
      { method: "GET", path: "/mailboxes/{id}", who: ANY, does: "One mailbox.", returns: "The mailbox." },
      { method: "PATCH", path: "/mailboxes/{id}", who: ANY, does: "Change name, space or access.", body: [["displayName", "string", ""], ["quotaMb", "integer", "0 to 1048576"], ["canLogin", "boolean", "False blocks webmail, IMAP and sending. Mail is still delivered"], ["canSend", "boolean", "False blocks sending only"]], returns: "The mailbox." },
      { method: "POST", path: "/mailboxes/{id}/password", who: ANY, does: "Set a new password.", body: [["password", "string", "Required. 10 to 72 characters"]], returns: "{ ok: true }" },
      { method: "DELETE", path: "/mailboxes/{id}", who: ANY, does: "Delete the mailbox. It can no longer sign in or receive mail; its stored mail stays on the server's disk.", returns: "{ ok, mailKeptOnDisk, maildir, message }. maildir is the folder under /var/vmail that still holds the mail: <domain id>/<mailbox id>/ (<domain>/<name>/ for mailboxes created before Rexo.email named folders by id). A new mailbox with the same address gets a new, empty folder." },
    ],
    example: { label: "Create a mailbox", code: `curl -X POST https://mail.example.org/api/v1/mailboxes \\
  -H "Authorization: Bearer $REXO_TOKEN" \\
  -H "Content-Type: application/json" \\
  -d '{
    "domainId": "<domain id>",
    "localPart": "hana",
    "displayName": "Hana Novak",
    "password": "a long unique password",
    "quotaMb": 5120
  }'` },
  },
  {
    id: "aliases",
    title: "Aliases",
    intro: "Extra addresses that deliver to one or more other addresses. Aliases that would loop are refused.",
    object: { name: "Alias", fields: [["id", "uuid", ""], ["domainId", "uuid", ""], ["source", "string", "Full address, or \"@domain\" for a catch-all"], ["destinations", "string[]", "Where mail is delivered"], ["catchAll", "boolean", ""], ["createdAt", "date-time", ""]] },
    endpoints: [
      { method: "GET", path: "/aliases", who: ANY, does: "Aliases the caller can see.", query: [...PAGING, ["domainId", "uuid", "Only this domain"], ["organizationId", "uuid", "Only this organisation"]], returns: "A page of aliases." },
      { method: "POST", path: "/aliases", who: ANY, does: "Create an alias.", body: [["domainId", "uuid", "Required"], ["source", "string", "The alias: \"sales\" or \"sales@example.org\". \"*\" or \"@example.org\" is a catch-all, which the domain must allow first"], ["localPart", "string", "Same as source given as the part before the @. Send one or the other"], ["destinations", "string[]", "Required. 1 to 50 full addresses. Addresses on the organisation's own domains must exist; other addresses need the organisation's forwarding switch"]], returns: "The alias. 400 catch_all_disabled, 400 alias_loop, 409 address_taken, 422 destination_not_found, 422 forwarding_disabled, 422 destination_not_allowed (the server's own name), 422 catch_all_needs_mailbox or destination_not_local (a catch-all only delivers to mailboxes of the organisation)." },
      { method: "DELETE", path: "/aliases/{id}", who: ANY, does: "Delete an alias.", returns: "{ ok: true }" },
    ],
    example: { label: "Create an alias", code: `curl -X POST https://mail.example.org/api/v1/aliases \\
  -H "Authorization: Bearer $REXO_TOKEN" \\
  -H "Content-Type: application/json" \\
  -d '{"domainId": "<domain id>", "source": "sales", "destinations": ["hana@example.org", "tomas@example.org"]}'` },
  },
  // --- sharing ---
  {
    id: "shared-mailboxes",
    title: "Shared mailboxes",
    intro: "Mailboxes such as support@ that nobody signs in to directly. Members reach them with their own sign-in, with the rights given here. Changes reach the mail server within about a minute. Members must be personal mailboxes in the same organisation; any other address answers 422 mailbox_not_found.",
    object: {
      name: "Shared mailbox",
      fields: [
        ["id", "uuid", ""], ["domainId", "uuid", ""], ["organizationId", "uuid", ""], ["address", "string", "Full lowercase address"], ["localPart", "string", "The part before the @"],
        ["displayName", "string", ""], ["quotaMb", "integer", "Space limit; 0 is unlimited"], ["usedMb", "number | null", "Mail stored, in MB. Null when not known"],
        ["canSend", "boolean", "False stops every member sending from it. Mail still arrives"], ["memberCount", "integer", ""], ["createdAt", "date-time", ""],
        ["members", "array", "Single shared mailbox only: [{ mailboxId, address, displayName, rights: { read, write, sendAs, sendOnBehalf }, createdAt, updatedAt }]"],
      ],
    },
    endpoints: [
      { method: "GET", path: "/shared-mailboxes", who: ANY, does: "Shared mailboxes the caller can see.", query: [...PAGING, ["domainId", "uuid", "Only this domain"], ["organizationId", "uuid", "Only this organisation"]], returns: "A page of shared mailboxes (without members)." },
      { method: "POST", path: "/shared-mailboxes", who: ANY, does: "Create a shared mailbox.", body: [["domainId", "uuid", "Required"], ["localPart", "string", "Required. The part before the @"], ["displayName", "string", "Up to 120 characters"], ["quotaMb", "integer", "0 to 1048576. Defaults to the domain's default"]], returns: "The shared mailbox with members. 409 address_taken if the address is already a mailbox, alias or group." },
      { method: "GET", path: "/shared-mailboxes/{id}", who: ANY, does: "One shared mailbox with its members.", returns: "The shared mailbox." },
      { method: "PATCH", path: "/shared-mailboxes/{id}", who: ANY, does: "Change name, space or sending.", body: [["displayName", "string", ""], ["quotaMb", "integer", "0 to 1048576"], ["canSend", "boolean", ""]], returns: "The shared mailbox." },
      { method: "DELETE", path: "/shared-mailboxes/{id}", who: ANY, does: "Delete the shared mailbox and everyone's access to it. Stored mail stays on the server's disk.", returns: "{ ok, mailKeptOnDisk, maildir, message }" },
      { method: "POST", path: "/shared-mailboxes/{id}/members", who: ANY, does: "Add a member.", body: [["address", "string", "Required. A mailbox in the same organisation"], ["read", "boolean", "Open, read, mark and flag"], ["write", "boolean", "Move, delete and manage folders. Needs read"], ["sendAs", "boolean", "Send with the shared address in From"], ["sendOnBehalf", "boolean", "Send with the shared address in From and the member's in Sender"]], returns: "The member. At least one right is required. 409 already_member." },
      { method: "PATCH", path: "/shared-mailboxes/{id}/members/{mailboxId}", who: ANY, does: "Change a member's rights. mailboxId is the member's own mailbox.", body: [["read", "boolean", ""], ["write", "boolean", ""], ["sendAs", "boolean", ""], ["sendOnBehalf", "boolean", ""]], returns: "The member. Taking every right away is refused; remove the member instead." },
      { method: "DELETE", path: "/shared-mailboxes/{id}/members/{mailboxId}", who: ANY, does: "Remove a member.", returns: "{ ok: true }" },
    ],
    example: { label: "Create support@ and give Hana full access", code: `curl -X POST https://mail.example.org/api/v1/shared-mailboxes \\
  -H "Authorization: Bearer $REXO_TOKEN" \\
  -H "Content-Type: application/json" \\
  -d '{"domainId": "<domain id>", "localPart": "support", "displayName": "Customer support"}'

curl -X POST https://mail.example.org/api/v1/shared-mailboxes/<id>/members \\
  -H "Authorization: Bearer $REXO_TOKEN" \\
  -H "Content-Type: application/json" \\
  -d '{"address": "hana@example.org", "read": true, "write": true, "sendAs": true}'` },
  },
  {
    id: "delegates",
    title: "Delegates",
    intro: "Colleagues in the same organisation who may read a personal mailbox or send on its behalf. Mailbox owners can manage their own delegates in webmail; these endpoints are for administrators.",
    object: { name: "Delegate", fields: [["mailboxId", "uuid", "The delegate's own mailbox"], ["address", "string", ""], ["displayName", "string", ""], ["read", "boolean", "May open and read the mailbox, mark and flag messages"], ["sendOnBehalf", "boolean", "May send with the mailbox's address in From and their own in Sender"], ["createdAt", "date-time", ""], ["updatedAt", "date-time", ""]] },
    endpoints: [
      { method: "GET", path: "/mailboxes/{id}/delegates", who: ANY, does: "The mailbox's delegates.", returns: "{ items: [delegate] }" },
      { method: "POST", path: "/mailboxes/{id}/delegates", who: ANY, does: "Add a delegate.", body: [["address", "string", "Required. Another mailbox in the same organisation"], ["read", "boolean", ""], ["sendOnBehalf", "boolean", ""]], returns: "The delegate. At least one right is required. 422 mailbox_not_found unless the address is a personal mailbox in the same organisation; 409 already_delegate." },
      { method: "PATCH", path: "/mailboxes/{id}/delegates/{mailboxId}", who: ANY, does: "Change a delegate's rights.", body: [["read", "boolean", ""], ["sendOnBehalf", "boolean", ""]], returns: "The delegate." },
      { method: "DELETE", path: "/mailboxes/{id}/delegates/{mailboxId}", who: ANY, does: "Remove a delegate.", returns: "{ ok: true }" },
    ],
    example: { label: "Let Tomas read Hana's mailbox", code: `curl -X POST https://mail.example.org/api/v1/mailboxes/<hana's id>/delegates \\
  -H "Authorization: Bearer $REXO_TOKEN" \\
  -H "Content-Type: application/json" \\
  -d '{"address": "tomas@example.org", "read": true}'` },
  },
  {
    id: "groups",
    title: "Groups",
    intro: "Addresses that deliver to member mailboxes and nested groups in the same organisation. Who may send is enforced by the mail server while it receives the message. Members that would make the group contain itself are refused with 400 group_loop.",
    object: {
      name: "Group",
      fields: [
        ["id", "uuid", ""], ["domainId", "uuid", ""], ["organizationId", "uuid", ""], ["address", "string", ""], ["localPart", "string", ""], ["name", "string", ""],
        ["senderPolicy", "string", "anyone, members, organization or list"], ["moderated", "boolean", "Messages from anyone but a moderator wait for release"], ["memberCount", "integer", ""],
        ["createdAt", "date-time", ""], ["updatedAt", "date-time", ""],
        ["members", "array", "Single group only: [{ kind (mailbox or group), id, address, name }]"], ["allowedSenders", "string[]", "Single group only. Full addresses or @domain"], ["moderators", "array", "Single group only: [{ mailboxId, address, displayName }]"],
      ],
    },
    endpoints: [
      { method: "GET", path: "/groups", who: ANY, does: "Groups the caller can see.", query: [...PAGING, ["domainId", "uuid", "Only this domain"], ["organizationId", "uuid", "Only this organisation"]], returns: "A page of groups (without member lists)." },
      { method: "POST", path: "/groups", who: ANY, does: "Create a group.", body: [["domainId", "uuid", "Required"], ["localPart", "string", "Required. The part before the @"], ["name", "string", "Up to 120 characters"], ["senderPolicy", "string", "anyone, members, organization (default) or list. Moderators may always send"], ["moderated", "boolean", "Needs at least one moderator"], ["members", "string[]", "Addresses of mailboxes or groups in the same organisation, up to 500"], ["allowedSenders", "string[]", "For list: full addresses or @example.com, up to 200"], ["moderators", "string[]", "Addresses of personal mailboxes in the same organisation, up to 50"]], returns: "The group with its lists. 409 address_taken; 422 member_not_found." },
      { method: "GET", path: "/groups/{id}", who: ANY, does: "One group with members, allowed senders and moderators.", returns: "The group." },
      { method: "PATCH", path: "/groups/{id}", who: ANY, does: "Change a group. Each list sent replaces the old one.", body: [["name", "string", ""], ["senderPolicy", "string", ""], ["moderated", "boolean", ""], ["members", "string[]", ""], ["allowedSenders", "string[]", ""], ["moderators", "string[]", ""]], returns: "The group." },
      { method: "DELETE", path: "/groups/{id}", who: ANY, does: "Delete a group. It stops receiving mail at once.", returns: "{ ok: true }" },
      { method: "GET", path: "/groups/{id}/held", who: ANY, does: "Messages waiting for a moderator.", returns: "{ items: [{ id, groupId, groupAddress, sender, from, subject, size, arrivedAt }] }. id is the mail queue id. 502 queue_unavailable when the mail service cannot be reached." },
      { method: "POST", path: "/groups/{id}/held/{queueId}/release", who: ANY, does: "Release a waiting message to the group's members.", returns: "{ ok: true }. 404 when it is no longer waiting." },
      { method: "DELETE", path: "/groups/{id}/held/{queueId}", who: ANY, does: "Decline a waiting message. It is deleted and the sender is not told.", returns: "{ ok: true }" },
    ],
    example: { label: "A team address only colleagues can write to", code: `curl -X POST https://mail.example.org/api/v1/groups \\
  -H "Authorization: Bearer $REXO_TOKEN" \\
  -H "Content-Type: application/json" \\
  -d '{
    "domainId": "<domain id>",
    "localPart": "team",
    "name": "Everyone",
    "senderPolicy": "organization",
    "members": ["hana@example.org", "tomas@example.org", "sales@example.org"]
  }'` },
  },
  // --- end sharing ---
  {
    id: "admins",
    title: "Administrators",
    intro: "People who can sign in to the admin panel, with their roles. Anyone may change their own name and password; everything else needs a server owner or organisation administrator.",
    object: { name: "Administrator", fields: [["id", "uuid", ""], ["email", "string", ""], ["name", "string", ""], ["disabled", "boolean", ""], ["mfaEnabled", "boolean", "Whether two-step sign-in is on"], ["createdAt", "date-time", ""], ["lastLoginAt", "date-time | null", ""], ["roles", "array", "[{ role, organizationId, domainId }]"]] },
    endpoints: [
      { method: "GET", path: "/admins", who: MANAGERS, does: "Administrators the caller may manage.", query: PAGING, returns: "A page of administrators." },
      { method: "POST", path: "/admins", who: MANAGERS, does: "Add an administrator.", body: [["email", "string", "Required"], ["name", "string", "Required"], ["password", "string", "Required. 10 to 200 characters"], ["roles", "array", "Required. One or more { role, organizationId, domainId }: role is owner, org_admin or domain_admin; org_admin needs organizationId; domain_admin needs domainId. Only an owner can grant owner"]], returns: "The administrator. 409 email_taken." },
      { method: "PATCH", path: "/admins/{id}", who: `${ANY} for their own name, password and email address; otherwise ${MANAGERS.toLowerCase()}`, does: "Change an administrator.", body: [["name", "string", ""], ["email", "string", "New sign-in address. Your own needs currentPassword; only a server owner may change someone else's. 409 email_taken when another administrator uses it"], ["password", "string", "New password. Changing your own also needs currentPassword"], ["currentPassword", "string", ""], ["disabled", "boolean", "Turn the account off or on. Not for yourself"], ["roles", "array", "Replaces all roles. Not for yourself"], ["resetMfa", "boolean", "Remove two-step sign-in, for someone who lost their device. Not for yourself"]], returns: "The administrator. Changing someone else's password, email address, roles, disabled or two-step sign-in also signs them out everywhere and deletes all their API tokens. 409 last_owner if this would leave no active owner." },
      { method: "DELETE", path: "/admins/{id}", who: MANAGERS, does: "Delete an administrator. Not yourself, and not the last active owner.", returns: "{ ok: true }" },
      { method: "GET", path: "/admins/{id}/api-tokens", who: MANAGERS, does: "Another administrator's API tokens, for an administrator the caller may manage. Token values are never listed.", query: PAGING, returns: "A page of tokens. 404 when the administrator is not one the caller may manage." },
      { method: "DELETE", path: "/admins/{id}/api-tokens/{tokenId}", who: MANAGERS, does: "Revoke one of that administrator's tokens. It stops working at once.", returns: "{ ok: true }. 404 when it is not that administrator's token." },
    ],
    example: { label: "Change your own password", code: `curl -X PATCH https://mail.example.org/api/v1/admins/<your id> \\
  -H "Authorization: Bearer $REXO_TOKEN" \\
  -H "Content-Type: application/json" \\
  -d '{"currentPassword": "the old one", "password": "a new long password"}'` },
  },
  {
    id: "tokens",
    title: "API tokens",
    intro: "Each administrator's own tokens. A token cannot create tokens, so creation must be done while signed in to the admin panel, and it needs your password again. Server owners, and organisation administrators for the people they manage, can also list and revoke other administrators' tokens under /admins/{id}/api-tokens.",
    object: { name: "Token", fields: [["id", "uuid", ""], ["name", "string", ""], ["prefix", "string", "First characters, to tell tokens apart"], ["createdAt", "date-time", ""], ["lastUsedAt", "date-time | null", ""], ["expiresAt", "date-time | null", ""]] },
    endpoints: [
      { method: "GET", path: "/api-tokens", who: ANY, does: "Your tokens. Token values are never listed.", query: PAGING, returns: "A page of tokens." },
      { method: "POST", path: "/api-tokens", who: `${ANY}, browser session only`, does: "Create a token that acts with your roles.", body: [["name", "string", "Required, up to 80 characters"], ["expiresAt", "date-time", "Optional. When it stops working"], ["currentPassword", "string", "Required. Your own password"]], returns: "The token plus token, the value itself, shown only in this response. 400 validation_failed with fields.currentPassword when the password is missing or wrong. 409 too_many_tokens above 50." },
      { method: "DELETE", path: "/api-tokens/{id}", who: ANY, does: "Delete one of your tokens. It stops working at once.", returns: "{ ok: true }" },
    ],
    example: { label: "List your tokens", code: `curl https://mail.example.org/api/v1/api-tokens \\
  -H "Authorization: Bearer $REXO_TOKEN"` },
  },
  {
    id: "queue",
    title: "Mail queue",
    intro: "Messages waiting to be delivered. Server owner only, because the queue holds every organisation's mail. Answers 502 queue_unavailable when the mail service cannot be reached.",
    object: { name: "Queue item", fields: [["id", "string", "Postfix queue id"], ["queueName", "string", "active, deferred, hold or incoming"], ["sender", "string", ""], ["recipients", "array", "[{ address, delayReason }]"], ["size", "integer", "Bytes"], ["arrivedAt", "date-time | null", ""], ["reason", "string | null", "The first delay reason, as a one-line summary"]] },
    endpoints: [
      { method: "GET", path: "/queue", who: OWNER, does: "Waiting messages, oldest first.", query: PAGING, returns: "A page of queue items." },
      { method: "POST", path: "/queue/flush", who: OWNER, does: "Try delivering everything now.", returns: "{ ok: true }" },
      { method: "POST", path: "/queue/{id}/retry", who: OWNER, does: "Try delivering one message now.", returns: "{ ok: true }" },
      { method: "DELETE", path: "/queue/{id}", who: OWNER, does: "Remove a message. It will not be delivered and the sender is not told.", returns: "{ ok: true }" },
    ],
    example: { label: "See what is waiting", code: `curl https://mail.example.org/api/v1/queue \\
  -H "Authorization: Bearer $REXO_TOKEN"` },
  },
  {
    id: "delivery",
    title: "Message trace",
    intro: "What the mail server did with each message, per recipient: delivered, delayed or bounced, with every attempt. Results arrive a few seconds after the mail server acts and are kept for the number of days in the delivery settings (30 to start with). Server owners see every message; organisation and domain administrators see messages sent from their domains and mail from outside to them. Read receipts are not included: only the sender sees those, in webmail. For messages sent with tracking, only the totals are included. The tracking addresses inside sent mail (https://mail.example.org/t/o/… for the open image and /t/c/… for links) are answered by the API but are not meant to be called: a link address only ever leads to the page recorded when the message was sent, and anything else gets 404.",
    object: {
      name: "Message",
      fields: [
        ["id", "uuid", ""],
        ["queueId", "string", "The mail server's queue id, as in the Mail queue"],
        ["messageId", "string | null", "The Message-ID header without angle brackets"],
        ["sender", "string", "Envelope sender; empty for bounce notices"],
        ["login", "string | null", "The mailbox that signed in to send it; null for mail from other servers"],
        ["organizationId", "uuid | null", ""],
        ["domainId", "uuid | null", ""],
        ["firstAt", "date-time", ""],
        ["lastAt", "date-time", "Time of the latest result"],
        ["recipients", "array", "[{ address, origAddress, state, at, reason, local }]. state is delivered, deferred or bounced (the latest result); reason is one plain sentence; origAddress is the address used when an alias led here; local is true for a mailbox on this server. The single-message endpoint adds events: [{ id, status, at, dsn, detail, relay, reason }] per recipient, oldest first, where status is the mail server's own word (sent, deferred, bounced or expired) and detail what the receiving server said"],
        ["tracking", "object | null", "{ opens, uniqueOpens, clicks } when the sender tracked this message in webmail, otherwise null. uniqueOpens counts opens from different networks. The individual opens and clicks are only shown to the sender"],
      ],
    },
    endpoints: [
      {
        method: "GET", path: "/delivery/messages", who: ANY, does: "Search messages, newest first.",
        query: [
          ...PAGING,
          ["sender", "string", "Part of the sender address"],
          ["recipient", "string", "Part of a recipient address (or of the alias it was sent to)"],
          ["messageId", "string", "The exact Message-ID, with or without angle brackets"],
          ["queueId", "string", "The exact queue id"],
          ["from", "date-time", "Messages with a result at or after"],
          ["to", "date-time", "Messages first seen at or before"],
          ["organizationId", "uuid", "Only this organisation"],
        ],
        returns: "A page of messages.",
      },
      { method: "GET", path: "/delivery/messages/{id}", who: ANY, does: "One message with every result for every recipient.", returns: "The message, with events. 404 for a message outside the caller's organisations." },
      { method: "GET", path: "/delivery/settings", who: ANY, does: "How long results (and tracking) are kept, and which kinds of opt-in tracking webmail offers.", returns: "{ retentionDays, readSignalAllowed, clickTrackingAllowed }" },
      {
        method: "PATCH", path: "/delivery/settings", who: OWNER, does: "Change them.",
        body: [
          ["retentionDays", "integer", "1 to 365"],
          ["readSignalAllowed", "boolean", "Offer open tracking"],
          ["clickTrackingAllowed", "boolean", "Offer link-click tracking"],
        ],
        returns: "{ retentionDays, readSignalAllowed, clickTrackingAllowed }",
      },
    ],
    example: { label: "What happened to one message", code: `curl "https://mail.example.org/api/v1/delivery/messages?messageId=%3Cabc123%40example.org%3E" \\
  -H "Authorization: Bearer $REXO_TOKEN"` },
  },
  {
    id: "audit",
    title: "Audit log",
    intro: "Every sign-in and change, newest first. Server owners see everything; organisation administrators see their organisation's events.",
    object: { name: "Event", fields: [["id", "string", ""], ["at", "date-time", ""], ["actor", "string", "Email of who did it, or system or setup"], ["actorId", "uuid | null", ""], ["action", "string", "For example mailbox.create"], ["target", "string", "What it was done to"], ["targetType", "string | null", ""], ["targetId", "string | null", ""], ["organizationId", "uuid | null", ""], ["ip", "string | null", ""]] },
    endpoints: [
      { method: "GET", path: "/audit", who: MANAGERS, does: "Search the audit log.", query: [...PAGING, ["action", "string", "An action such as mailbox.create, or a prefix such as mailbox.*"], ["from", "date-time", "Events at or after"], ["to", "date-time", "Events at or before"]], returns: "A page of events." },
    ],
    example: { label: "Mailbox changes this month", code: `curl "https://mail.example.org/api/v1/audit?action=mailbox.*&from=2026-12-01T00:00:00Z" \\
  -H "Authorization: Bearer $REXO_TOKEN"` },
  },
  {
    id: "app-passwords",
    title: "App passwords",
    intro: "Mailbox users create app passwords for their mail apps in webmail settings. Administrators can see them and revoke them, and choose per organisation whether mail apps must use them. Values are never listed.",
    object: { name: "App password", fields: [["id", "uuid", ""], ["name", "string", "The name the person gave it, such as Phone"], ["kind", "string", "app, or webmail for a webmail sign-in while app passwords are required"], ["createdAt", "date-time", ""], ["expiresAt", "date-time | null", "Set only for webmail sign-ins"], ["stoppedReason", "string | null", "password_changed when the mailbox password has changed since it was made, so it no longer works"]] },
    endpoints: [
      { method: "GET", path: "/mailboxes/{id}/app-passwords", who: ANY, does: "A mailbox's app passwords.", returns: "{ items: [...] }" },
      { method: "DELETE", path: "/mailboxes/{id}/app-passwords/{appPasswordId}", who: ANY, does: "Revoke one. Mail apps using it are refused from then on.", returns: "{ ok: true }" },
      { method: "GET", path: "/organizations/{id}/identity", who: MANAGERS, does: "The organisation's sign-in options.", returns: "{ organizationId, requireAppPasswords }" },
      { method: "PATCH", path: "/organizations/{id}/identity", who: MANAGERS, does: "Require app passwords for mail apps, or stop requiring them. While required, the mailbox password works only in webmail.", body: [["requireAppPasswords", "boolean", "Required"]], returns: "{ organizationId, requireAppPasswords }" },
    ],
    example: { label: "Require app passwords for an organisation", code: `curl -X PATCH https://mail.example.org/api/v1/organizations/<id>/identity \\
  -H "Authorization: Bearer $REXO_TOKEN" \\
  -H "Content-Type: application/json" \\
  -d '{"requireAppPasswords": true}'` },
  },
  {
    id: "webhooks",
    title: "Webhooks",
    intro: "Endpoints on your own systems that Rexo notifies when something happens. Server owners can add server-wide endpoints (all events) and endpoints for any organisation; organisation administrators add endpoints for their own organisations, which receive only that organisation's events. How deliveries look and how to check them is described in Receiving webhooks below.",
    object: { name: "Webhook", fields: [["id", "uuid", ""], ["organizationId", "uuid | null", "null for a server-wide endpoint"], ["url", "string", "https only"], ["description", "string", ""], ["eventTypes", "string[]", "Exact types such as domain.verified, or patterns such as mailbox.* or *"], ["enabled", "boolean", ""], ["disabledReason", "string | null", "Why Rexo turned it off, after sustained failures"], ["disabledAt", "date-time | null", ""], ["consecutiveFailures", "integer", ""], ["secretLast4", "string", "Last 4 characters of the signing secret"], ["createdAt", "date-time", ""], ["updatedAt", "date-time", ""]] },
    endpoints: [
      { method: "GET", path: "/webhooks/event-types", who: MANAGERS, does: "The event types and patterns you can choose.", returns: "{ items: [{ type, description }] }" },
      { method: "GET", path: "/webhooks", who: MANAGERS, does: "Endpoints the caller can see.", query: [...PAGING, ["organizationId", "uuid", "Only this organisation"]], returns: "A page of webhooks." },
      { method: "POST", path: "/webhooks", who: MANAGERS, does: "Add an endpoint.", body: [["organizationId", "uuid | null", "null (server-wide) is for server owners only"], ["url", "string", "Required. https; addresses on private networks, the server itself and cloud metadata addresses are refused"], ["description", "string", ""], ["eventTypes", "string[]", "Required"]], returns: "201, the webhook plus secret (whsec_...), shown only in this response." },
      { method: "GET", path: "/webhooks/{id}", who: MANAGERS, does: "One endpoint.", returns: "The webhook." },
      { method: "PATCH", path: "/webhooks/{id}", who: MANAGERS, does: "Change an endpoint, or turn it off and on. Turning it back on clears its failure count.", body: [["url", "string", ""], ["description", "string", ""], ["eventTypes", "string[]", ""], ["enabled", "boolean", ""]], returns: "The webhook." },
      { method: "DELETE", path: "/webhooks/{id}", who: MANAGERS, does: "Delete an endpoint and its delivery history.", returns: "{ ok: true }" },
      { method: "POST", path: "/webhooks/{id}/secret", who: MANAGERS, does: "Make a new signing secret. The old one stops at once.", returns: "{ secret }, shown only in this response." },
      { method: "POST", path: "/webhooks/{id}/test", who: MANAGERS, does: "Send a webhook.test event now.", returns: "{ ok, statusCode, error }" },
      { method: "GET", path: "/webhooks/{id}/deliveries", who: MANAGERS, does: "Recent deliveries, newest first.", query: [["status", "string", "pending, delivered or failed"], ["page", "integer", ""], ["pageSize", "integer", ""]], returns: "A page of { id, eventId, eventType, status, attempts, lastStatusCode, lastError, nextAttemptAt, deliveredAt, createdAt }." },
      { method: "POST", path: "/webhooks/{id}/deliveries/{deliveryId}/resend", who: MANAGERS, does: "Send one delivery again now.", returns: "The delivery." },
    ],
    example: { label: "Add an endpoint", code: `curl -X POST https://mail.example.org/api/v1/webhooks \\
  -H "Authorization: Bearer $REXO_TOKEN" \\
  -H "Content-Type: application/json" \\
  -d '{"organizationId": "<org id>", "url": "https://hooks.example.com/rexo", "eventTypes": ["domain.*", "mailbox.created"]}'` },
  },
  {
    id: "sso",
    title: "Single sign-on",
    intro: "Server owner only. Lets administrators sign in through your company's identity provider (OpenID Connect) or directory (LDAP). Client secrets and bind passwords are stored encrypted and never returned; only whether one is set and its last 4 characters.",
    object: { name: "Provider", fields: [["id", "uuid", ""], ["kind", "string", "oidc or ldap"], ["name", "string", "Shown on the sign-in button"], ["enabled", "boolean", ""], ["oidc", "object | null", "{ issuer, clientId, clientSecretSet, clientSecretLast4, scopes, emailClaim, requireVerifiedEmail, redirectUri }"], ["ldap", "object | null", "{ url, startTls, bindDn, bindPasswordSet, bindPasswordLast4, baseDn, userFilter, emailAttribute, groupAttribute, groupMappings: [{ group, organizationId }] }"], ["autoProvision", "object", "{ enabled, organizationId }: create an organisation administrator for people who have no account yet"], ["createdAt", "date-time", ""], ["updatedAt", "date-time", ""]] },
    endpoints: [
      { method: "GET", path: "/sso/providers", who: OWNER, does: "The configured providers.", returns: "{ items: [...] }" },
      { method: "POST", path: "/sso/providers", who: OWNER, does: "Add a provider.", body: [["kind", "string", "Required. oidc or ldap"], ["name", "string", "Required"], ["enabled", "boolean", ""], ["oidc", "object", "{ issuer, clientId, clientSecret?, scopes?, emailClaim?, requireVerifiedEmail? }"], ["ldap", "object", "{ url, startTls?, bindDn, bindPassword?, baseDn, userFilter?, emailAttribute?, groupAttribute?, groupMappings? }"], ["autoProvision", "object", "{ enabled, organizationId }"]], returns: "201, the provider." },
      { method: "PATCH", path: "/sso/providers/{id}", who: OWNER, does: "Change a provider. Secrets are replaced only when you send new ones.", returns: "The provider." },
      { method: "DELETE", path: "/sso/providers/{id}", who: OWNER, does: "Remove a provider.", returns: "{ ok: true }" },
      { method: "POST", path: "/sso/providers/{id}/test", who: OWNER, does: "Check that Rexo can reach the provider with these settings.", returns: "{ ok, message }" },
      { method: "GET", path: "/sso/settings", who: OWNER, does: "Whether single sign-on is required.", returns: "{ requireSso, breakGlassAdminIds }" },
      { method: "PATCH", path: "/sso/settings", who: OWNER, does: "Require single sign-on for administrators. Needs an enabled provider and at least one break-glass account, which must be an active server owner; those accounts can still sign in with a password.", body: [["requireSso", "boolean", ""], ["breakGlassAdminIds", "uuid[]", ""]], returns: "{ requireSso, breakGlassAdminIds }" },
    ],
    example: { label: "Add an OpenID Connect provider", code: `curl -X POST https://mail.example.org/api/v1/sso/providers \\
  -H "Authorization: Bearer $REXO_TOKEN" \\
  -H "Content-Type: application/json" \\
  -d '{"kind": "oidc", "name": "Company sign-in", "enabled": true,
       "oidc": {"issuer": "https://id.example.com", "clientId": "rexo", "clientSecret": "..."}}'` },
  },
  {
    id: "relay",
    title: "Outbound relay",
    intro: "Send outgoing mail through another mail service, for the whole server or for one domain. A domain's relay wins over the server-wide one. Passwords are stored encrypted and never returned. A relay only affects sending, never receiving.",
    object: { name: "Relay", fields: [["id", "uuid", ""], ["scope", "string", "server or domain"], ["domainId", "uuid | null", ""], ["domainName", "string | null", ""], ["host", "string", "Relay host name"], ["port", "integer", "1 to 65535"], ["tlsMode", "string", "starttls (encryption required after connecting, usually port 587) or tls (from the first byte, usually 465)"], ["username", "string | null", ""], ["passwordSet", "boolean", ""], ["passwordHint", "string | null", "The last four characters of the password"], ["enabled", "boolean", ""], ["lastTest", "object | null", "{ at, ok, message } from the last test"], ["updatedAt", "date-time", ""]] },
    endpoints: [
      { method: "GET", path: "/relay", who: OWNER, does: "The server-wide relay, every domain's relay, and whether the mail server has the latest settings.", returns: "{ server: relay | null, domains: [relay], sync }" },
      { method: "PUT", path: "/relay", who: OWNER, does: "Set the server-wide relay.", body: [["host", "string", "Required"], ["port", "integer", "Required"], ["tlsMode", "string", "Required. starttls or tls"], ["username", "string", "Needed with a password"], ["password", "string", "Leave out to keep the stored one"], ["clearCredentials", "boolean", "Remove the stored user name and password"], ["enabled", "boolean", "Default true"]], returns: "The relay." },
      { method: "DELETE", path: "/relay", who: OWNER, does: "Remove the server-wide relay. Mail is then delivered directly.", returns: "{ ok: true }" },
      { method: "POST", path: "/relay/test", who: OWNER, does: "Connect to the server-wide relay now, sign in and send one test message.", body: [["to", "string", "Required. Where to send the test"], ["from", "string", "Sender address. Defaults to postmaster at the server's hostname"]], returns: "{ ok, stage (connect, tls, auth, send or done), message, testedAt }" },
      { method: "GET", path: "/domains/{id}/relay", who: ANY, does: "This domain's relay, and the server-wide relay's host and port.", returns: "{ relay: relay | null, server: { host, port } | null }" },
      { method: "PUT", path: "/domains/{id}/relay", who: MANAGERS, does: "Set this domain's relay. Same body as PUT /relay.", returns: "The relay." },
      { method: "DELETE", path: "/domains/{id}/relay", who: MANAGERS, does: "Remove this domain's relay.", returns: "{ ok: true }" },
      { method: "POST", path: "/domains/{id}/relay/test", who: MANAGERS, does: "Test this domain's relay. Same body as POST /relay/test; the sender defaults to postmaster at the domain.", returns: "{ ok, stage, message, testedAt }" },
    ],
    example: { label: "Use a relay on port 587", code: `curl -X PUT https://mail.example.org/api/v1/relay \\
  -H "Authorization: Bearer $REXO_TOKEN" \\
  -H "Content-Type: application/json" \\
  -d '{"host": "smtp.relay.example.net", "port": 587, "tlsMode": "starttls", "username": "apikey", "password": "…"}'` },
  },
  {
    id: "mta-sts",
    title: "MTA-STS",
    intro: "Ask other servers to deliver to a domain only over encrypted connections. Rexo serves the policy file at https://mta-sts.<domain>/.well-known/mta-sts.txt.",
    object: { name: "MTA-STS settings", fields: [["mode", "string", "off, testing, enforce or none (withdrawing)"], ["extraMx", "array", "Other mail servers that receive for the domain; *.example.net style names allowed"], ["policy", "string | null", "The policy file exactly as served, or null when off"], ["policyUrl", "string", ""], ["policyId", "string | null", "The id for the _mta-sts TXT record; changes when the policy changes"], ["maxAgeSeconds", "integer", "86400 for testing, 604800 otherwise"], ["records", "object", "{ txt, host, tlsRpt }, each { name, type, value } to publish"], ["updatedAt", "date-time | null", ""]] },
    endpoints: [
      { method: "GET", path: "/domains/{id}/mta-sts", who: ANY, does: "The domain's MTA-STS settings, policy and DNS records.", returns: "The MTA-STS settings." },
      { method: "PUT", path: "/domains/{id}/mta-sts", who: MANAGERS, does: "Change the mode or the extra mail servers.", body: [["mode", "string", "Required. off, testing, enforce or none"], ["extraMx", "array", "Up to 10 host names"]], returns: "The MTA-STS settings." },
      { method: "GET", path: "/mta-sts/policy", who: "Anyone", does: "The policy file for the domain named in the Host header (mta-sts.<domain>). Used by the web server.", returns: "text/plain policy, or 404." },
      { method: "GET", path: "/mta-sts/allow", who: "Anyone", does: "Whether the web server may get a certificate for a name. Says yes only for mta-sts.<verified domain> with MTA-STS on whose address points at this server.", query: [["domain", "string", "The host name"]], returns: "200 { ok: true }, or 404." },
    ],
    example: { label: "Start testing", code: `curl -X PUT https://mail.example.org/api/v1/domains/<id>/mta-sts \\
  -H "Authorization: Bearer $REXO_TOKEN" \\
  -H "Content-Type: application/json" \\
  -d '{"mode": "testing"}'` },
  },
  {
    id: "reports",
    title: "DMARC and TLS reports",
    intro: "Summaries of the reports other providers send to dmarc-reports@<domain> and tls-reports@<domain>. Kept for 180 days.",
    endpoints: [
      { method: "GET", path: "/domains/{id}/dmarc", who: ANY, does: "DMARC summary for the domain.", query: [["days", "integer", "7, 30 or 90. Default 30"]], returns: "{ domainId, rua, days, totals: { messages, passed, failed, dkimAligned, spfAligned }, daily: [{ date, messages, passed, failed }], sources: [{ sourceIp, messages, passed, failed, dkimAligned, spfAligned, thisServer, headerFrom, reporters }], unknownSenders: [same as sources], reporters: [{ org, reports, messages }], lastReportAt }. unknownSenders are sources that fail both DKIM and SPF alignment and are not this server." },
      { method: "GET", path: "/domains/{id}/dmarc/reports", who: ANY, does: "The individual DMARC reports, newest first.", query: PAGING, returns: "A page of { id, reporter, reporterEmail, reportId, rangeBegin, rangeEnd, messages, passed, failed, policy: { p, sp, adkim, aspf, pct }, receivedAt }." },
      { method: "GET", path: "/domains/{id}/tls-reports", who: ANY, does: "TLS report summary for the domain.", query: [["days", "integer", "7, 30 or 90. Default 30"]], returns: "{ domainId, rua, days, totals: { sessions, success, failure }, failures: [{ resultType, sessions, receivingMx, reporters }], reports: [{ id, reporter, reportId, rangeStart, rangeEnd, success, failure, policyTypes }], lastReportAt }" },
    ],
    example: { label: "Last week's DMARC results", code: `curl "https://mail.example.org/api/v1/domains/<id>/dmarc?days=7" \\
  -H "Authorization: Bearer $REXO_TOKEN"` },
  },
  {
    id: "quarantine",
    title: "Held mail",
    intro: "When a domain holds spam for review, mail the spam filter would refuse is kept on the server instead. Viruses and strict DMARC failures are always refused.",
    object: { name: "Held message", fields: [["id", "uuid", ""], ["domainId", "uuid", ""], ["domainName", "string", ""], ["sender", "string", ""], ["recipients", "array", ""], ["subject", "string", ""], ["score", "number | null", "Spam score"], ["size", "integer", "Bytes"], ["receivedAt", "date-time", ""], ["status", "string", "held, released, deleted, expired or gone (removed outside Rexo)"], ["decidedAt", "date-time | null", ""], ["decidedBy", "string | null", ""], ["expiresAt", "date-time", "When it is deleted if nobody acts"]] },
    endpoints: [
      { method: "GET", path: "/domains/{id}/quarantine-policy", who: ANY, does: "The domain's held-mail policy.", returns: "{ mode, userRelease, digest, retentionDays, updatedAt }" },
      { method: "PUT", path: "/domains/{id}/quarantine-policy", who: MANAGERS, does: "Change the policy.", body: [["mode", "string", "refuse (default) or hold"], ["userRelease", "boolean", "Recipients may deliver their own held mail from the daily summary"], ["digest", "boolean", "Send recipients a daily summary"], ["retentionDays", "integer", "1 to 30. Default 14"]], returns: "The policy." },
      { method: "GET", path: "/quarantine", who: ANY, does: "Held messages on the domains the caller administers.", query: [...PAGING, ["domainId", "uuid", ""], ["organizationId", "uuid", ""], ["status", "string", "held, released, deleted or expired"]], returns: "A page of held messages." },
      { method: "GET", path: "/quarantine/{id}", who: ANY, does: "One held message with its main headers and the start of its text.", returns: "The held message plus { headers: [{ name, value }], preview, symbols }." },
      { method: "POST", path: "/quarantine/{id}/release", who: ANY, does: "Deliver the message to all its recipients.", returns: "The held message." },
      { method: "DELETE", path: "/quarantine/{id}", who: ANY, does: "Delete the message. The sender is not told.", returns: "{ ok: true }" },
      { method: "GET", path: "/quarantine/link/{token}", who: "Anyone with the link from a daily summary", does: "What the recipient's link refers to.", returns: "{ subject, sender, recipient, receivedAt, status, expiresAt }" },
      { method: "POST", path: "/quarantine/link/{token}/release", who: "Anyone with the link", does: "Deliver the message, when the domain lets recipients do so.", returns: "{ ok, status }" },
      { method: "POST", path: "/quarantine/link/{token}/delete", who: "Anyone with the link", does: "Delete the message.", returns: "{ ok, status }" },
    ],
    example: { label: "Deliver a held message", code: `curl -X POST https://mail.example.org/api/v1/quarantine/<id>/release \\
  -H "Authorization: Bearer $REXO_TOKEN"` },
  },
  {
    id: "setup",
    title: "First-time setup",
    intro: "Used once by the setup wizard. The token is the one in the installer's setup link.",
    endpoints: [
      { method: "GET", path: "/setup/status", who: "Anyone", does: "Whether setup still has to be done.", returns: "{ needsSetup }" },
      { method: "POST", path: "/setup/bootstrap", who: "Anyone with the setup token", does: "Create the owner account and first organisation, and sign the owner in.", body: [["token", "string", "Required"], ["name", "string", "Required"], ["email", "string", "Required"], ["password", "string", "Required. 10 to 200 characters"], ["organizationName", "string", "Required"]], returns: "{ admin, roles, organization: { id, name, slug } }. 409 setup_already_done afterwards." },
    ],
    example: { label: "Is setup done?", code: `curl https://mail.example.org/api/v1/setup/status` },
  },
  // --- campaigns ---
  {
    id: "sending-domains",
    title: "Sending domains",
    intro: "Subdomains campaigns are sent from, such as news.example.org, each with its own DKIM key, daily limit and warm-up schedule. Campaign endpoints are for server owners and organisation administrators. The owner adds organizationId when there is more than one organisation.",
    object: {
      name: "Sending domain",
      fields: [
        ["id", "uuid", ""],
        ["organizationId", "uuid", ""],
        ["parentDomainId", "uuid", "The verified domain it belongs to"],
        ["name", "string", "For example news.example.org"],
        ["status", "string", "pending or verified (MX, SPF, DKIM, DMARC and PTR all passed once)"],
        ["dkimRecord", "object | null", "{ name, value } of the TXT record to publish"],
        ["dnsRecords", "array", "The last DNS check, in the same shape as a domain's DNS check"],
        ["dailyCap", "integer", "Messages a day while no warm-up runs"],
        ["todayCap", "integer", "Today's limit, from the warm-up schedule when one runs"],
        ["sentToday", "integer", "Messages sent today (UTC)"],
        ["warmup", "object", "{ enabled, target, day, startedAt, note, daysToTarget }"],
        ["slowdowns", "array", "[{ provider, factor, until, reason }] for providers being sent to more slowly"],
      ],
    },
    endpoints: [
      { method: "GET", path: "/sending-domains", who: MANAGERS, does: "List sending domains.", query: [...PAGING, ["organizationId", "uuid", "One organisation only"]], returns: "A page of sending domains." },
      { method: "POST", path: "/sending-domains", who: MANAGERS, does: "Add a subdomain of a verified domain. A DKIM key is made and a first DNS check is run.", body: [["parentDomainId", "uuid", "Required"], ["name", "string", "Required. The subdomain in full, or just its first part such as news"]], returns: "The sending domain. 422 domain_not_verified, 409 sending_domain_exists." },
      { method: "GET", path: "/sending-domains/{id}", who: MANAGERS, does: "One sending domain.", returns: "The sending domain." },
      { method: "PATCH", path: "/sending-domains/{id}", who: MANAGERS, does: "Change the daily limit.", body: [["dailyCap", "integer", "1 to 1,000,000"]], returns: "The sending domain." },
      { method: "DELETE", path: "/sending-domains/{id}", who: MANAGERS, does: "Delete it, with its key and its campaigns.", returns: "{ ok: true }. 409 sending_domain_in_use while a campaign is scheduled, sending or paused." },
      { method: "POST", path: "/sending-domains/{id}/check", who: MANAGERS, does: "Check its DNS records now.", returns: "The sending domain with dnsRecords filled in." },
      { method: "POST", path: "/sending-domains/{id}/warmup", who: MANAGERS, does: "Start a warm-up schedule. DNS is checked first.", body: [["target", "integer", "Required. Messages a day to grow to, 100 to 1,000,000"]], returns: "The sending domain. 422 dns_not_ready names the records that fail." },
      { method: "DELETE", path: "/sending-domains/{id}/warmup", who: MANAGERS, does: "Stop the warm-up; the fixed daily limit applies again.", returns: "The sending domain." },
      { method: "GET", path: "/sending-domains/{id}/health", who: MANAGERS, does: "Sent, delivered, delayed, bounced and spam reports per day, overall and per provider, and the schedule.", query: [["days", "integer", "1 to 90. Default 30"]], returns: "{ todayCap, warmup, slowdowns, days: [{ day, sent, delivered, deferred, bounced, complained, cap, providers }], schedule: [{ day, cap }] }" },
    ],
    example: { label: "Add news.example.org", code: `curl -X POST https://mail.example.org/api/v1/sending-domains \\
  -H "Authorization: Bearer $REXO_TOKEN" -H "Content-Type: application/json" \\
  -d '{"parentDomainId":"5f0c...","name":"news"}'` },
  },
  {
    id: "campaign-lists",
    title: "Lists and subscribers",
    intro: "Every subscriber keeps a consent record: how they joined (form, import, manual or api), when, who recorded it and how they agreed. Addresses on the organisation's suppression list cannot be added, by hand or by import.",
    object: {
      name: "Subscriber",
      fields: [
        ["id", "uuid", ""],
        ["listId", "uuid", ""],
        ["email", "string", "Lowercase"],
        ["name", "string", ""],
        ["fields", "object", "Custom fields for merge tags"],
        ["status", "string", "pending, subscribed, unsubscribed, bounced or complained"],
        ["consent", "object", "{ source, at, by, ip, note, confirmedAt }"],
        ["softBounces", "integer", "Delivery failures in a row"],
        ["verification", "string | null", "good, risky or bad after an address check"],
      ],
    },
    endpoints: [
      { method: "GET", path: "/campaign-lists", who: MANAGERS, does: "List lists, with counts by status.", query: [...PAGING, ["organizationId", "uuid", ""]], returns: "A page of lists." },
      { method: "POST", path: "/campaign-lists", who: MANAGERS, does: "Create a list.", body: [["name", "string", "Required"], ["sendingDomainId", "uuid", "Sends the sign-up confirmations"], ["fromName", "string", ""], ["fromLocalPart", "string", "Default news"], ["postalAddress", "string", "Needed before a campaign can be sent to the list"], ["redirectUrl", "string", "https:// page shown after signing up"], ["description", "string", ""]], returns: "The list, with formUrl." },
      { method: "PATCH", path: "/campaign-lists/{id}", who: MANAGERS, does: "Change a list. Same fields as creating.", returns: "The list." },
      { method: "DELETE", path: "/campaign-lists/{id}", who: MANAGERS, does: "Delete a list and its subscribers.", returns: "{ ok: true }. 409 list_in_use while campaigns refer to it." },
      { method: "GET", path: "/campaign-lists/{id}/form", who: MANAGERS, does: "The HTML sign-up form to paste into a website.", returns: "{ action, html, ready }" },
      { method: "GET", path: "/campaign-lists/{id}/subscribers", who: MANAGERS, does: "List subscribers.", query: [...PAGING, ["status", "string", ""], ["verification", "string", "good, risky, bad or unchecked"]], returns: "A page of subscribers." },
      { method: "POST", path: "/campaign-lists/{id}/subscribers", who: MANAGERS, does: "Add one person who agreed to receive mail.", body: [["email", "string", "Required"], ["name", "string", ""], ["fields", "object", "Text values"], ["consentNote", "string", "Required. How they agreed"], ["consentConfirmed", "boolean", "Required. Must be true"]], returns: "The subscriber. 409 address_suppressed, 409 subscriber_exists." },
      { method: "PATCH", path: "/campaign-subscribers/{id}", who: MANAGERS, does: "Change name or fields, or unsubscribe the person.", body: [["name", "string", ""], ["fields", "object", ""], ["status", "string", "unsubscribed (also suppresses the address)"]], returns: "The subscriber." },
      { method: "DELETE", path: "/campaign-subscribers/{id}", who: MANAGERS, does: "Delete a subscriber. A suppression stays.", returns: "{ ok: true }" },
      { method: "POST", path: "/campaign-lists/{id}/imports/preview", who: MANAGERS, does: "What importing these rows would do, row by row. Nothing is saved.", body: [["rows", "array", "Required. Up to 1000 of { email, name?, fields? }"]], returns: "{ rows: [{ row, email, outcome: add | skip, message }], add, skip }" },
      { method: "POST", path: "/campaign-lists/{id}/imports", who: MANAGERS, does: "Start an import, recording your consent confirmation.", body: [["consentStatement", "string", "Required. How the people agreed"], ["consentConfirmed", "boolean", "Required. Must be true"], ["fileName", "string", ""]], returns: "The import, with its id." },
      { method: "POST", path: "/campaign-imports/{id}/rows", who: MANAGERS, does: "Add rows to an import, up to 1000 per call, within a day of starting it.", body: [["rows", "array", "Required"]], returns: "{ added, skipped, rows }" },
    ],
    example: { label: "Add a subscriber", code: `curl -X POST https://mail.example.org/api/v1/campaign-lists/$LIST/subscribers \\
  -H "Authorization: Bearer $REXO_TOKEN" -H "Content-Type: application/json" \\
  -d '{"email":"ana@example.com","name":"Ana","consentNote":"Ticked the box at checkout","consentConfirmed":true}'` },
  },
  {
    id: "campaign-suppressions",
    title: "Suppression list and templates",
    intro: "The suppression list holds addresses that never receive campaigns from the organisation. Unsubscribes and spam reports can only be lifted by the person signing up again and confirming; bounces and manual entries can be removed. Templates are saved messages to start campaigns from.",
    endpoints: [
      { method: "GET", path: "/campaign-suppressions", who: MANAGERS, does: "List suppressed addresses.", query: [...PAGING, ["organizationId", "uuid", ""], ["reason", "string", "unsubscribed, hard_bounce, soft_bounce, complaint or manual"]], returns: "A page of { id, organizationId, email, reason, detail, removable, createdAt }." },
      { method: "POST", path: "/campaign-suppressions", who: MANAGERS, does: "Suppress an address.", body: [["email", "string", "Required"], ["detail", "string", ""], ["organizationId", "uuid", ""]], returns: "The entry." },
      { method: "DELETE", path: "/campaign-suppressions/{id}", who: MANAGERS, does: "Remove a bounce or manual entry.", returns: "{ ok: true }. 409 suppression_locked for unsubscribes and spam reports." },
      { method: "GET", path: "/campaign-templates", who: MANAGERS, does: "List templates. GET /campaign-templates/{id} returns one.", query: [...PAGING, ["organizationId", "uuid", ""]], returns: "A page of { id, organizationId, name, subject, html, text, createdAt, updatedAt }." },
      { method: "POST", path: "/campaign-templates", who: MANAGERS, does: "Create a template. PATCH /campaign-templates/{id} changes one; DELETE removes it.", body: [["name", "string", "Required"], ["subject", "string", ""], ["html", "string", "Up to 80,000 characters"], ["text", "string", ""]], returns: "The template." },
    ],
    example: { label: "Suppress an address", code: `curl -X POST https://mail.example.org/api/v1/campaign-suppressions \\
  -H "Authorization: Bearer $REXO_TOKEN" -H "Content-Type: application/json" \\
  -d '{"email":"someone@example.com","detail":"Asked by phone not to be mailed"}'` },
  },
  {
    id: "campaigns",
    title: "Campaigns",
    intro: "A campaign goes to everyone subscribed to its list when it starts, except suppressed addresses and addresses checked as bad. Sending is paced and stays within the sending domain's daily limit. A campaign pauses by itself when more than 5% of at least 50 messages bounce, or when more than 0.3% of at least 200 messages (or 10 in all) are reported as spam.",
    object: {
      name: "Campaign",
      fields: [
        ["id", "uuid", ""],
        ["name", "string", ""],
        ["listId, sendingDomainId", "uuid", ""],
        ["subject, html, text", "string", "Merge tags such as {{ first_name | there }} are filled in per person"],
        ["fromName, fromLocalPart, fromAddress", "string", "The sender, on the sending domain"],
        ["replyTo", "string", ""],
        ["status", "string", "draft, scheduled, sending, paused, sent or cancelled"],
        ["pausedReason, waitingReason", "string", "Why it paused, or what it is waiting for (daily limit, pacing)"],
        ["trackOpens, trackClicks", "boolean", "Off by default"],
        ["skipRisky", "boolean", "Leave out addresses checked as risky"],
        ["totalRecipients, sent", "integer", ""],
      ],
    },
    endpoints: [
      { method: "GET", path: "/campaigns", who: MANAGERS, does: "List campaigns.", query: [...PAGING, ["organizationId", "uuid", ""], ["status", "string", ""]], returns: "A page of campaigns." },
      { method: "POST", path: "/campaigns", who: MANAGERS, does: "Create a draft.", body: [["name", "string", "Required"], ["listId", "uuid", "Required"], ["sendingDomainId", "uuid", "Required"], ["fromLocalPart", "string", "Required"], ["templateId", "uuid", "Copies subject, HTML and text"], ["subject, html, text, fromName, replyTo", "string", ""], ["trackOpens, trackClicks, skipRisky", "boolean", ""]], returns: "The campaign." },
      { method: "PATCH", path: "/campaigns/{id}", who: MANAGERS, does: "Change a draft or scheduled campaign.", returns: "The campaign. 409 campaign_not_editable once it has started." },
      { method: "DELETE", path: "/campaigns/{id}", who: MANAGERS, does: "Delete a draft, sent or cancelled campaign and its report.", returns: "{ ok: true }" },
      { method: "POST", path: "/campaigns/{id}/preview", who: MANAGERS, does: "The message as one subscriber would get it.", body: [["subscriberId", "uuid", "Default: the first subscriber"]], returns: "{ subject, html, text, unknownTags, recipients }" },
      { method: "POST", path: "/campaigns/{id}/test", who: MANAGERS, does: "Send it to up to five addresses, marked [Test]. 20 an hour per campaign.", body: [["to", "array", "Required"]], returns: "{ sent, failed: [{ to, message }] }" },
      { method: "POST", path: "/campaigns/{id}/schedule", who: MANAGERS, does: "Send now, or at a later time.", body: [["at", "date-time", "Leave out to send now"]], returns: "The campaign. 422 campaign_not_ready says what is missing; 422 no_recipients." },
      { method: "POST", path: "/campaigns/{id}/pause", who: MANAGERS, does: "Pause sending. POST /campaigns/{id}/resume carries on.", returns: "The campaign." },
      { method: "POST", path: "/campaigns/{id}/cancel", who: MANAGERS, does: "Stop for good. Unsent messages are not sent.", returns: "The campaign." },
      { method: "GET", path: "/campaigns/{id}/report", who: MANAGERS, does: "Sent, delivered, delayed, bounced (hard and soft), spam reports, unsubscribes, and opens and clicks when tracking is on. Opens are always an estimate.", returns: "{ recipients, queued, sent, failed, skipped, delivered, deferred, bounced, hardBounced, softBounced, complained, unsubscribed, opens, clicks, byProvider }" },
      { method: "GET", path: "/campaigns/{id}/recipients", who: MANAGERS, does: "One row per recipient.", query: [...PAGING, ["status", "string", "queued, sent, failed, skipped, delivered, deferred, bounced, complained or unsubscribed"]], returns: "A page of { id, email, provider, status, delivery, bounceType, detail, sentAt, deliveredAt, complainedAt, unsubscribedAt }." },
    ],
    example: { label: "Send a campaign now", code: `curl -X POST https://mail.example.org/api/v1/campaigns/$CAMPAIGN/schedule \\
  -H "Authorization: Bearer $REXO_TOKEN" -H "Content-Type: application/json" -d '{}'` },
  },
  {
    id: "campaign-verification",
    title: "Address verification",
    intro: "Checks addresses with ZeroBounce or NeverBounce, using the organisation's own account and API key. The key is stored encrypted and never returned; only its last four characters are.",
    endpoints: [
      { method: "GET", path: "/campaign-verification", who: MANAGERS, does: "Which service is connected.", query: [["organizationId", "uuid", ""]], returns: "{ organizationId, provider, keySet, keyLast4, updatedAt, providers: [{ id, name, pricing }] }" },
      { method: "POST", path: "/campaign-verification", who: MANAGERS, does: "Connect a service. The key is tested with it first. DELETE /campaign-verification disconnects.", body: [["provider", "string", "Required. zerobounce or neverbounce"], ["apiKey", "string", "Required"], ["organizationId", "uuid", ""]], returns: "The settings. 400 when the service refuses the key." },
      { method: "GET", path: "/campaign-verification/credits", who: MANAGERS, does: "Credits left with the service, and what a check costs.", returns: "{ provider, credits, cost }" },
      { method: "POST", path: "/campaign-verification/check", who: MANAGERS, does: "Check one address (one credit). Subscribers with it get the result.", body: [["email", "string", "Required"]], returns: "{ email, result: good | risky | bad, detail }" },
      { method: "POST", path: "/campaign-lists/{id}/verify", who: MANAGERS, does: "Check every subscribed address on a list in the background. GET on the same path lists the checks and their progress.", returns: "{ id, status, total, checked, good, risky, bad, error }" },
    ],
    example: { label: "Check one address", code: `curl -X POST https://mail.example.org/api/v1/campaign-verification/check \\
  -H "Authorization: Bearer $REXO_TOKEN" -H "Content-Type: application/json" \\
  -d '{"email":"ana@example.com"}'` },
  },
];

const methodColour: Record<Endpoint["method"], string> = {
  GET: "bg-mint-tint text-mint",
  POST: "bg-brand-tint text-brand-text",
  PUT: "bg-sun-tint text-warn",
  PATCH: "bg-sun-tint text-warn",
  DELETE: "bg-blush text-ink",
};

function Fields({ rows }: { rows: Field[] }) {
  return <Table head={["Field", "Type", "Notes"]} rows={rows.map(([n, t, d]) => [<Mono key="n">{n}</Mono>, t, d])} />;
}

function EndpointBlock({ e }: { e: Endpoint }) {
  return (
    <section className="grid gap-3 rounded-2xl border border-line p-4 sm:p-5">
      <p className="flex flex-wrap items-center gap-2">
        <span className={`label rounded-md px-2 py-0.5 text-[0.7rem] ${methodColour[e.method]}`}>{e.method}</span>
        <code className="font-mono text-[0.95rem] font-semibold">/api/v1{e.path}</code>
      </p>
      <p className="prose-body text-ink/85">{e.does}</p>
      <p className="text-sm text-muted">
        <span className="font-semibold text-ink/80">Who:</span> {e.who}
      </p>
      {e.query && (
        <>
          <p className="text-sm font-semibold text-ink/80">Query parameters</p>
          <Fields rows={e.query} />
        </>
      )}
      {e.body && (
        <>
          <p className="text-sm font-semibold text-ink/80">Request body (JSON)</p>
          <Fields rows={e.body} />
        </>
      )}
      <p className="text-sm text-muted">
        <span className="font-semibold text-ink/80">Returns:</span> {e.returns}
      </p>
    </section>
  );
}

export default function Api() {
  return (
    <DocPage
      href="/docs/api"
      title="API reference"
      lede="Everything the admin panel does goes through this API, so your own scripts can do the same: create mailboxes from your sign-up flow, check DNS, or keep an eye on the queue."
    >
      <H2 id="basics">Basics</H2>
      <List
        items={[
          <>The API runs on your own server. The base URL is <Mono>https://&lt;your hostname&gt;/api/v1</Mono>, for example <Mono>https://mail.example.org/api/v1</Mono>.</>,
          <>Requests and responses are JSON. Send a body with <Mono>Content-Type: application/json</Mono>; anything else is refused with 415. Bodies are limited to 100 KB, and unknown fields are refused.</>,
          "Ids are UUIDs, except queue ids. Dates are ISO 8601 in UTC.",
          <>The full machine-readable description is at <Mono>/api/v1/openapi.json</Mono> (OpenAPI 3.1), so you can generate a client for your language.</>,
        ]}
      />

      <H2 id="auth">Authentication</H2>
      <H3 id="tokens">API tokens</H3>
      <P>
        Create a token in the admin panel under Access, API tokens. It is shown once and starts with{" "}
        <Mono>rexo_</Mono>. Send it as a Bearer token:
      </P>
      <Code label="Every request">{`curl https://mail.example.org/api/v1/domains \\
  -H "Authorization: Bearer $REXO_TOKEN"`}</Code>
      <List
        items={[
          "A token acts with the roles of the administrator who created it, and sees exactly what they see.",
          "When someone else changes that administrator's password or roles, turns the account off or resets its two-step sign-in, all of the administrator's tokens are deleted, so a script that used them needs a new one.",
          "A token can have an expiry date, and is deleted in the panel or with DELETE /api-tokens/{id}. Server owners, and organisation administrators for the people they manage, can see and revoke other administrators' tokens.",
          "A few actions need a browser session and refuse tokens with 403 session_required: creating tokens (which also asks for your password) and setting up or removing your own two-step sign-in.",
          "Every change made with a token is recorded in the audit log under the administrator's name.",
        ]}
      />
      <Callout tone="warn" title="Keep tokens out of your code">
        Store a token in an environment variable or a secrets manager. Never commit it to a repository or put it in a
        web page or mobile app. A token can do anything its administrator can.
      </Callout>
      <H3 id="sessions">Browser sessions</H3>
      <P>
        The admin panel signs in with <Mono>POST /auth/login</Mono>, which sets an HttpOnly <Mono>rexo_session</Mono>{" "}
        cookie and a readable <Mono>rexo_csrf</Mono> cookie. Every request that changes something must also send the
        header <Mono>X-Rexo-CSRF</Mono> with the value of the <Mono>rexo_csrf</Mono> cookie. A session ends after 8
        hours without activity, and after 7 days at most. Scripts should use tokens rather than sessions.
      </P>

      <H2 id="roles">Roles</H2>
      <P>
        Each endpoint below says who may call it. The roles are <strong>server owner</strong> (everything),{" "}
        <strong>organisation administrator</strong> (one organisation) and <strong>domain administrator</strong> (chosen
        domains). Lists only ever contain what the caller is allowed to see, and asking for something outside it
        answers 404, as if it did not exist.
      </P>

      <H2 id="errors">Errors</H2>
      <P>Every error has the same shape and a matching HTTP status:</P>
      <Code label="Error response">{`HTTP/1.1 400 Bad Request
X-Request-Id: 3f2b6c1e-…

{
  "error": {
    "code": "validation_failed",
    "message": "Some of the details are not valid. Check the highlighted fields and try again.",
    "fields": { "localPart": "This address is already a mailbox." },
    "requestId": "3f2b6c1e-…"
  }
}`}</Code>
      <List
        items={[
          <><Mono>code</Mono> is a stable identifier to check in your code; <Mono>message</Mono> is a sentence you can show a person.</>,
          <><Mono>fields</Mono>, when present, has a message per request field.</>,
          <><Mono>requestId</Mono> is also sent as the <Mono>X-Request-Id</Mono> header. Quote it when asking for help.</>,
          "Common statuses: 400 invalid request, 401 not signed in or bad token (invalid_token, token_expired), 403 not allowed, 404 not found, 409 conflict, 415 not JSON, 429 too many requests, 502 a mail service could not be reached.",
        ]}
      />

      <H2 id="pagination">Pagination</H2>
      <P>
        List endpoints accept <Mono>page</Mono> (from 1), <Mono>pageSize</Mono> (1 to 100, default 25) and{" "}
        <Mono>q</Mono> (search), and answer:
      </P>
      <Code label="A page">{`{
  "items": [ … ],
  "total": 42,
  "page": 1,
  "pageSize": 25
}`}</Code>

      <H2 id="limits">Rate limits</H2>
      <List
        items={[
          "300 requests a minute from one IP address, and 600 a minute for one token.",
          "Sign-in and setup are limited to 20 requests a minute from one IP address. Five failed sign-ins for one account within 15 minutes lock it for 15 minutes.",
          <>Responses carry <Mono>RateLimit-Limit</Mono>, <Mono>RateLimit-Remaining</Mono> and <Mono>RateLimit-Reset</Mono> headers. Over the limit, the API answers 429 with a <Mono>Retry-After</Mono> header in seconds.</>,
        ]}
      />

      <H2 id="endpoints">Endpoints</H2>
      <P>
        Paths below are relative to your server. Jump to:{" "}
        {groups.map((g, i) => (
          <span key={g.id}>
            {i > 0 && ", "}
            <A href={`#${g.id}`}>{g.title}</A>
          </span>
        ))}
        .
      </P>

      {groups.map((g) => (
        <div key={g.id} className="grid gap-4">
          <H2 id={g.id}>{g.title}</H2>
          <P>{g.intro}</P>
          {g.object && (
            <>
              <H3>The {g.object.name.toLowerCase()} object</H3>
              <Fields rows={g.object.fields} />
            </>
          )}
          {g.endpoints.map((e) => (
            <EndpointBlock key={`${e.method} ${e.path}`} e={e} />
          ))}
          <Code label={`Example: ${g.example.label}`}>{g.example.code}</Code>
        </div>
      ))}

      <H2 id="sharing-events">Events for shared mailboxes, delegates and groups</H2>
      <P>
        Besides the audit log entry, each change to shared mailboxes, delegates and groups is recorded as an event
        on the server, ready for webhooks when they arrive:
      </P>
      <Table
        head={["Area", "Event types"]}
        rows={[
          ["Shared mailboxes", <><Mono key="a">shared_mailbox.created</Mono>, <Mono key="b">shared_mailbox.updated</Mono>, <Mono key="c">shared_mailbox.deleted</Mono>, <Mono key="d">shared_mailbox.member_added</Mono>, <Mono key="e">shared_mailbox.member_updated</Mono>, <Mono key="f">shared_mailbox.member_removed</Mono></>],
          ["Delegates", <><Mono key="a">delegation.granted</Mono>, <Mono key="b">delegation.updated</Mono>, <Mono key="c">delegation.revoked</Mono></>],
          ["Groups", <><Mono key="a">group.created</Mono>, <Mono key="b">group.updated</Mono>, <Mono key="c">group.deleted</Mono>, <Mono key="d">group.message_released</Mono>, <Mono key="e">group.message_declined</Mono></>],
        ]}
      />

      <H2 id="campaign-links">Sign-up forms and unsubscribe links</H2>
      <P>
        These public addresses need no token and use no cookies. A list&apos;s sign-up form posts to{" "}
        <Mono>/api/v1/public/campaigns/subscribe/{"{formKey}"}</Mono> as an ordinary HTML form, or as JSON when you send{" "}
        <Mono>Accept: application/json</Mono> (answer <Mono>{"{ ok: true }"}</Mono>). Nobody is subscribed until they click
        the link in the confirmation message. Unsubscribe links in campaign messages work with one click from mail apps
        (RFC 8058) and from a page with a button; neither needs a sign-in.
      </P>
      <Code label="Sign up from your own code">{`curl -X POST https://mail.example.org/api/v1/public/campaigns/subscribe/$FORM_KEY \\
  -H "Content-Type: application/json" -H "Accept: application/json" \\
  -d '{"email":"ana@example.com","name":"Ana"}'`}</Code>

      <H2 id="sending">Sending mail from your application</H2>
      <P>
        The API manages the server; it does not send mail. Your application sends through Rexo over standard SMTP,
        signed in as a mailbox, like any mail app: the hostname, port 587 with STARTTLS (or 465 with TLS), and the full
        address and password of the sending mailbox. Messages are signed with the domain&apos;s DKIM key, and the
        mailbox&apos;s sending limit applies (a burst of 100, then about 200 an hour).
      </P>
      <Code label="Node.js with Nodemailer">{`import nodemailer from "nodemailer";

const transport = nodemailer.createTransport({
  host: "mail.example.org",
  port: 587,
  secure: false, // upgraded with STARTTLS
  auth: { user: "billing@example.org", pass: process.env.REXO_MAILBOX_PASSWORD },
});

await transport.sendMail({
  from: "Billing <billing@example.org>",
  to: "customer@example.com",
  subject: "Your receipt",
  text: "Thank you for your payment.",
});`}</Code>
      <P>
        Use a mailbox made for the purpose, so changing its password does not lock a person out. If the
        mailbox&apos;s organisation requires app passwords, create an app password for your application in webmail
        settings and use it in place of the mailbox password.
      </P>

      <H2 id="receiving-webhooks">Receiving webhooks</H2>
      <P>
        Add an endpoint under Access, Webhooks in the admin panel, or with <Mono>POST /webhooks</Mono>. Choose the
        events it should receive: an exact type such as <Mono>domain.verified</Mono>, every event of one area such as{" "}
        <Mono>mailbox.*</Mono>, or <Mono>*</Mono> for everything. The list of types on offer is in the admin panel and
        at <Mono>GET /webhooks/event-types</Mono>.
      </P>
      <Table
        head={["Area", "Examples"]}
        rows={[
          [<Mono key="d">domain.*</Mono>, "domain.created, domain.verified, domain.deleted"],
          [<Mono key="m">mailbox.*</Mono>, "mailbox.created, mailbox.suspended, mailbox.deleted"],
          [<Mono key="a">admin.*</Mono>, "admin.created"],
          [<Mono key="w">webhook.*</Mono>, "webhook.test (the Send test button), webhook.disabled"],
          ["Other areas", "message.*, campaign.* and backup.* events appear as those parts of Rexo record them; the event types list shows what your server offers"],
        ]}
      />
      <H3 id="webhook-request">What Rexo sends</H3>
      <P>One HTTPS <Mono>POST</Mono> per event, with a JSON body:</P>
      <Code label="Request">{`POST /rexo HTTP/1.1
Host: hooks.example.com
Content-Type: application/json
User-Agent: Rexo-Webhooks/1
X-Rexo-Event: domain.verified
X-Rexo-Event-Id: 6f1c2a4e-…
X-Rexo-Delivery: 0b7d9e33-…
X-Rexo-Timestamp: 1765459200
X-Rexo-Signature: sha256=5d2c…

{
  "id": "6f1c2a4e-…",
  "type": "domain.verified",
  "createdAt": "2026-12-11T13:20:00.000Z",
  "organizationId": "4a0e…",
  "domainId": "9c41…",
  "data": { "name": "example.org" }
}`}</Code>
      <List
        items={[
          <>Answer with any 2xx status to confirm delivery. Anything else, a redirect, no answer within 10 seconds, or a refused connection counts as a failure. Redirects are never followed.</>,
          <>Failed deliveries are tried again after 1 minute, 5 minutes, 15 minutes, 1 hour, 3 hours and 6 hours, then every 12 hours. Deliveries to one endpoint go out in the order the events happened, so a failing delivery holds back the ones after it.</>,
          <>After 3 days of failures (and at least 8 failed attempts) Rexo turns the endpoint off, records a <Mono>webhook.disabled</Mono> event and shows the reason on the Webhooks screen. Fix the receiver, turn the endpoint back on, and use Resend for any delivery you still need.</>,
          <>Delivery is at least once: the same event can arrive twice, for example after a timeout on your side. Use <Mono>X-Rexo-Event-Id</Mono> to ignore an event you have already handled.</>,
          <>Rexo only sends to public internet addresses. Endpoints on private networks, on the server itself, or on cloud metadata addresses are refused, also when a name later resolves to one.</>,
        ]}
      />
      <H3 id="webhook-signature">Checking the signature</H3>
      <P>
        Every request is signed with the endpoint&apos;s secret (shown once when you create the endpoint or make a new
        secret). The key is the whole secret, including <Mono>whsec_</Mono>. The signature is an HMAC-SHA256 of the timestamp, a full stop, and the raw request body, written as
        hex after <Mono>sha256=</Mono>. Check it before trusting the request, compare in constant time, and refuse
        timestamps more than 5 minutes old so a recorded request cannot be replayed. Always use the body exactly as it
        arrived: parsing the JSON and turning it back into text changes it and the signature will not match.
      </P>
      <Code label="Node.js (Express)">{`import crypto from "node:crypto";
import express from "express";

const secret = process.env.REXO_WEBHOOK_SECRET; // whsec_...
const app = express();

app.post("/rexo", express.raw({ type: "application/json" }), (req, res) => {
  const timestamp = req.get("X-Rexo-Timestamp") ?? "";
  const signature = req.get("X-Rexo-Signature") ?? "";
  const age = Math.abs(Date.now() / 1000 - Number(timestamp));
  if (!Number.isFinite(age) || age > 300) return res.status(400).send("stale");

  const expected = "sha256=" + crypto
    .createHmac("sha256", secret)
    .update(timestamp + "." + req.body.toString("utf8"))
    .digest("hex");
  const a = Buffer.from(signature);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return res.status(401).send("bad signature");
  }

  const event = JSON.parse(req.body.toString("utf8"));
  // Skip event.id if you have handled it already, then do the work.
  res.sendStatus(204);
});`}</Code>
      <Code label="Python (Flask)">{`import hashlib, hmac, os, time
from flask import Flask, abort, request

secret = os.environ["REXO_WEBHOOK_SECRET"].encode()  # whsec_...
app = Flask(__name__)

@app.post("/rexo")
def rexo():
    timestamp = request.headers.get("X-Rexo-Timestamp", "")
    signature = request.headers.get("X-Rexo-Signature", "")
    try:
        if abs(time.time() - int(timestamp)) > 300:
            abort(400)
    except ValueError:
        abort(400)

    body = request.get_data()  # raw bytes, not request.json
    expected = "sha256=" + hmac.new(
        secret, timestamp.encode() + b"." + body, hashlib.sha256
    ).hexdigest()
    if not hmac.compare_digest(signature, expected):
        abort(401)

    event = request.get_json()
    # Skip event["id"] if you have handled it already, then do the work.
    return "", 204`}</Code>

      <H2 id="later">Coming in a later release</H2>
      <P>These are planned and not available today. They will be documented here when they ship.</P>
      <List
        items={[
          <>An HTTP endpoint for sending mail.<Later /></>,
          <>DNS provider connectors.<Later /></>,
          <>Backups and restores through the API. Today they are made with the <A href="/docs/rexo-command">rexo command</A>.<Later /></>,
        ]}
      />
    </DocPage>
  );
}
