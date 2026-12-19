import type { Actor } from '../auth/actor';
import { forbidden, notFound } from '../common/errors';
import type { PrismaService } from '../infra/prisma.service';

export interface ScopedDomain {
  id: string;
  name: string;
  organizationId: string;
  verified: boolean;
  /** Verified, not suspended, in an organisation that is not suspended: mail flows. */
  active: boolean;
}

/** A domain the caller may see. Out of scope and missing look the same: 404. */
export async function findDomain(prisma: PrismaService, actor: Actor, id: string): Promise<ScopedDomain> {
  const row = await prisma.domain.findFirst({
    where: { AND: [actor.domainWhere(), { id }] },
    select: { id: true, name: true, organizationId: true, verifiedAt: true, suspended: true, organization: { select: { suspended: true } } },
  });
  if (!row) throw notFound('This domain');
  return {
    id: row.id,
    name: row.name,
    organizationId: row.organizationId,
    verified: row.verifiedAt !== null,
    active: row.verifiedAt !== null && !row.suspended && !row.organization.suspended,
  };
}

/** A domain whose settings the caller may change: the owner, or an administrator of its organisation. */
export async function findManageableDomain(
  prisma: PrismaService,
  actor: Actor,
  id: string,
  what = "this domain's settings",
): Promise<ScopedDomain> {
  const domain = await findDomain(prisma, actor, id);
  if (!actor.canManageOrganization(domain.organizationId)) {
    throw forbidden(`Only an organisation administrator can change ${what}.`);
  }
  return domain;
}
