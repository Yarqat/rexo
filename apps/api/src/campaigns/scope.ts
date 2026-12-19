import type { Actor } from '../auth/actor';
import { notFound, validationFailed } from '../common/errors';
import type { PrismaService } from '../infra/prisma.service';

/**
 * Campaigns belong to an organisation. The server owner, that organisation's
 * administrators and the people given campaign access there (campaign_manager)
 * may use them (see the controllers' @Roles); this is where their reach is
 * turned into query filters.
 *
 * `use` (the default) is everyday campaign work. `manage` is what stays with
 * the owner and organisation administrators: changing sending domains and
 * their warm-up, and the address-verification account.
 */
export type CampaignReach = 'use' | 'manage';

// Matches no organisation: a caller asking for one they cannot see gets an empty list.
const NOTHING = ['00000000-0000-0000-0000-000000000000'];

export type OrgFilter = { organizationId?: string | { in: string[] } };

function orgIdsFor(actor: Actor, reach: CampaignReach): string[] {
  return reach === 'manage' ? actor.orgIds : actor.campaignOrgIds;
}

/** Filter for lists: the caller's organisations, narrowed to one when asked. */
export function orgFilter(actor: Actor, organizationId?: string, reach: CampaignReach = 'use'): OrgFilter {
  if (actor.isOwner) return organizationId ? { organizationId } : {};
  const ids = orgIdsFor(actor, reach);
  if (organizationId) return { organizationId: ids.includes(organizationId) ? organizationId : { in: NOTHING } };
  return { organizationId: { in: ids.length ? ids : NOTHING } };
}

/** Filter for one item by id: the same scope, so another organisation's id answers 404. */
export function scoped<T extends object>(actor: Actor, where: T, reach: CampaignReach = 'use'): T & OrgFilter {
  return { ...where, ...orgFilter(actor, undefined, reach) };
}

/**
 * The organisation something new is created in. Someone with one
 * organisation needs not say which; the owner must when there is more than one.
 */
export async function resolveOrganization(
  prisma: PrismaService,
  actor: Actor,
  organizationId?: string,
  reach: CampaignReach = 'use',
): Promise<string> {
  const ids = orgIdsFor(actor, reach);
  if (organizationId) {
    if (!actor.isOwner && !ids.includes(organizationId)) throw notFound('The organisation');
    const exists = await prisma.organization.findUnique({ where: { id: organizationId }, select: { id: true } });
    if (!exists) throw notFound('The organisation');
    return organizationId;
  }
  if (!actor.isOwner && ids.length === 1) return ids[0] as string;
  if (actor.isOwner) {
    const orgs = await prisma.organization.findMany({ select: { id: true }, take: 2 });
    if (orgs.length === 1) return orgs[0]?.id as string;
  }
  throw validationFailed({ organizationId: 'Choose the organisation this belongs to.' });
}
