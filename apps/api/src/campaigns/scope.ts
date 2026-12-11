import type { Actor } from '../auth/actor';
import { notFound, validationFailed } from '../common/errors';
import type { PrismaService } from '../infra/prisma.service';

/**
 * Campaigns belong to an organisation. Only the server owner and that
 * organisation's administrators may touch them (see the controllers'
 * @Roles); this is where their reach is turned into query filters.
 */

// Matches no organisation: a caller asking for one they cannot see gets an empty list.
const NOTHING = ['00000000-0000-0000-0000-000000000000'];

export type OrgFilter = { organizationId?: string | { in: string[] } };

/** Filter for lists: the caller's organisations, narrowed to one when asked. */
export function orgFilter(actor: Actor, organizationId?: string): OrgFilter {
  if (actor.isOwner) return organizationId ? { organizationId } : {};
  if (organizationId) return { organizationId: actor.orgIds.includes(organizationId) ? organizationId : { in: NOTHING } };
  return { organizationId: { in: actor.orgIds.length ? actor.orgIds : NOTHING } };
}

/** Filter for one item by id: the same scope, so another organisation's id answers 404. */
export function scoped<T extends object>(actor: Actor, where: T): T & OrgFilter {
  return { ...where, ...orgFilter(actor) };
}

/**
 * The organisation something new is created in. An administrator of one
 * organisation needs not say which; the owner must when there is more than one.
 */
export async function resolveOrganization(prisma: PrismaService, actor: Actor, organizationId?: string): Promise<string> {
  if (organizationId) {
    if (!actor.canManageOrganization(organizationId)) throw notFound('The organisation');
    const exists = await prisma.organization.findUnique({ where: { id: organizationId }, select: { id: true } });
    if (!exists) throw notFound('The organisation');
    return organizationId;
  }
  if (!actor.isOwner && actor.orgIds.length === 1) return actor.orgIds[0] as string;
  if (actor.isOwner) {
    const orgs = await prisma.organization.findMany({ select: { id: true }, take: 2 });
    if (orgs.length === 1) return orgs[0]?.id as string;
  }
  throw validationFailed({ organizationId: 'Choose the organisation this belongs to.' });
}
