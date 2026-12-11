/**
 * What each role is offered in the interface. This only decides which
 * menus and buttons appear: the API checks every request itself, and every
 * screen still handles a "permission denied" answer.
 */

import type { Role, RoleGrant } from "./api/types";

export type Capability =
  | "organizations"
  | "domains.manage" // add, suspend, delete, rotate keys
  | "mail" // domains (view), mailboxes, aliases
  | "queue"
  | "services"
  | "admins"
  | "audit"
  | "tokens"
  // identity
  | "webhooks" // owner: server-wide and every organisation; org_admin: their organisations
  | "sso" // owner only
  | "relay" // mail-ops: the server-wide outbound relay
  // campaigns: owner and organisation administrators (see apps/api/src/campaigns)
  | "campaigns";

const RANK: Record<Role, number> = { owner: 3, org_admin: 2, domain_admin: 1 };

const GRANTS: Record<Role, Capability[]> = {
  owner: ["organizations", "domains.manage", "mail", "queue", "services", "admins", "audit", "tokens", "webhooks", "sso", "relay", "campaigns"],
  org_admin: ["domains.manage", "mail", "admins", "audit", "tokens", "webhooks", "campaigns"],
  domain_admin: ["mail", "tokens"],
};

export const ROLE_LABEL: Record<Role, string> = {
  owner: "Server owner",
  org_admin: "Organisation administrator",
  domain_admin: "Domain administrator",
};

export const ROLE_HELP: Record<Role, string> = {
  owner: "Can do everything on this server, in every organisation.",
  org_admin: "Manages the domains, mailboxes and administrators of one organisation.",
  domain_admin: "Manages mailboxes and aliases for the domains you choose.",
};

export function highestRole(roles: RoleGrant[]): Role | null {
  let best: Role | null = null;
  for (const grant of roles) {
    if (!best || RANK[grant.role] > RANK[best]) best = grant.role;
  }
  return best;
}

export function isOwner(roles: RoleGrant[]): boolean {
  return roles.some((grant) => grant.role === "owner");
}

export function can(roles: RoleGrant[], capability: Capability): boolean {
  return roles.some((grant) => GRANTS[grant.role].includes(capability));
}

/** One line describing what an administrator may reach, for lists. */
export function describeRoles(roles: RoleGrant[], orgName: (id: string) => string | undefined): string {
  if (roles.length === 0) return "No access yet";
  if (roles.some((grant) => grant.role === "owner")) return ROLE_LABEL.owner;
  const parts: string[] = [];
  for (const grant of roles.filter((g) => g.role === "org_admin")) {
    const org = grant.organizationId ? orgName(grant.organizationId) : undefined;
    parts.push(org ? `Administrator of ${org}` : ROLE_LABEL.org_admin);
  }
  // A domain administrator holds one grant per domain; say how many.
  const domains = roles.filter((g) => g.role === "domain_admin").length;
  if (domains > 0) parts.push(`Domain administrator (${domains} domain${domains === 1 ? "" : "s"})`);
  return parts.join(", ");
}

/** Only allows redirects back into the panel after sign-in, never to another site. */
export function safeNext(next: string | null | undefined): string {
  if (!next || !next.startsWith("/") || next.startsWith("//") || next.includes("\\")) return "/";
  if (next.startsWith("/login")) return "/";
  return next;
}
