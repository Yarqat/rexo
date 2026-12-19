import type { AdminRoleKind, Prisma } from '@prisma/client';
import type { Request } from 'express';
import type { MailboxActor } from '../internal/mailbox-actor';

export interface RoleGrant {
  role: AdminRoleKind;
  organizationId: string | null;
  domainId: string | null;
}

// A filter that can never match. Used when a caller has no access at all so
// the query still runs but returns nothing: deny by default.
const NOTHING: string[] = [];

/**
 * The authenticated caller, and the only place tenant scope is computed.
 * Every service takes an Actor and builds its Prisma `where` from these
 * helpers, so a query cannot be written without a scope.
 */
export class Actor {
  readonly isOwner: boolean;
  /** Organisations this caller administers as org_admin. */
  readonly orgIds: string[];
  /** Domains this caller administers as domain_admin. */
  readonly domainIds: string[];
  /** Organisations whose campaigns this caller may use: org_admin and campaign_manager. */
  readonly campaignOrgIds: string[];
  /**
   * Holds only campaign_manager roles. Such a caller reaches campaign routes
   * and their own account routes, nothing else (see AccessGuard).
   */
  readonly campaignOnly: boolean;

  constructor(
    readonly adminId: string,
    readonly email: string,
    readonly name: string,
    readonly roles: RoleGrant[],
    readonly via: 'session' | 'token',
    readonly sessionId: string | null,
    readonly tokenId: string | null,
  ) {
    this.isOwner = roles.some((r) => r.role === 'owner');
    this.orgIds = [
      ...new Set(
        roles.filter((r) => r.role === 'org_admin' && r.organizationId).map((r) => r.organizationId as string),
      ),
    ];
    this.domainIds = [
      ...new Set(roles.filter((r) => r.role === 'domain_admin' && r.domainId).map((r) => r.domainId as string)),
    ];
    this.campaignOrgIds = [
      ...new Set(
        roles
          .filter((r) => (r.role === 'org_admin' || r.role === 'campaign_manager') && r.organizationId)
          .map((r) => r.organizationId as string),
      ),
    ];
    this.campaignOnly = roles.length > 0 && roles.every((r) => r.role === 'campaign_manager');
  }

  get roleKinds(): AdminRoleKind[] {
    return [...new Set(this.roles.map((r) => r.role))];
  }

  hasAnyRole(kinds: readonly AdminRoleKind[]): boolean {
    return this.roles.some((r) => kinds.includes(r.role));
  }

  /** Organisations the caller may see. */
  orgWhere(): Prisma.OrganizationWhereInput {
    if (this.isOwner) return {};
    return { id: { in: this.orgIds.length ? this.orgIds : NOTHING } };
  }

  /** Domains the caller may see and manage mail for. */
  domainWhere(): Prisma.DomainWhereInput {
    if (this.isOwner) return {};
    return {
      OR: [
        { organizationId: { in: this.orgIds.length ? this.orgIds : NOTHING } },
        { id: { in: this.domainIds.length ? this.domainIds : NOTHING } },
      ],
    };
  }

  /** Domains the caller may change settings on (owner or that organisation's admin). */
  domainManageWhere(): Prisma.DomainWhereInput {
    if (this.isOwner) return {};
    return { organizationId: { in: this.orgIds.length ? this.orgIds : NOTHING } };
  }

  mailboxWhere(): Prisma.MailboxWhereInput {
    if (this.isOwner) return {};
    return { domain: this.domainWhere() };
  }

  aliasWhere(): Prisma.AliasWhereInput {
    if (this.isOwner) return {};
    return { domain: this.domainWhere() };
  }

  auditWhere(): Prisma.AuditEventWhereInput {
    if (this.isOwner) return {};
    return { organizationId: { in: this.orgIds.length ? this.orgIds : NOTHING } };
  }

  canManageOrganization(organizationId: string): boolean {
    return this.isOwner || this.orgIds.includes(organizationId);
  }

  /** Owner, that organisation's administrator, or someone given campaign access there. */
  canUseCampaigns(organizationId: string): boolean {
    return this.isOwner || this.campaignOrgIds.includes(organizationId);
  }
}

export interface RexoRequest extends Request {
  requestId: string;
  actor?: Actor;
  /** Set by the auth guard when the caller presented a Bearer token. */
  tokenRateKey?: string;
  /** Set by InternalGuard on webmail's internal routes. */
  mailbox?: MailboxActor;
}

export function clientIp(req: Request): string {
  return req.ip ?? req.socket.remoteAddress ?? 'unknown';
}
