import type { Mailbox, Prisma } from '@prisma/client';
import { conflict, unprocessable } from '../common/errors';
import { normalizeEmailAddress } from '../common/names';
import type { PrismaService } from '../infra/prisma.service';

type Db = PrismaService | Prisma.TransactionClient;

/** What an address already is on this server, if anything. */
export async function addressUse(db: Db, address: string): Promise<'mailbox' | 'alias' | 'group' | null> {
  const [mailbox, alias, group] = await Promise.all([
    db.mailbox.count({ where: { address } }),
    db.alias.count({ where: { source: address } }),
    db.distributionGroup.count({ where: { address } }),
  ]);
  if (mailbox > 0) return 'mailbox';
  if (alias > 0) return 'alias';
  if (group > 0) return 'group';
  return null;
}

/** Refuses an address that is already a mailbox, alias or group, with a message that says which. */
export async function requireFreeAddress(db: Db, address: string, field = 'localPart'): Promise<void> {
  const use = await addressUse(db, address);
  if (!use) return;
  const what = use === 'mailbox' ? 'a mailbox' : use === 'alias' ? 'an alias' : 'a group';
  throw conflict('address_taken', `${address} is already ${what}. Choose another address, or delete the ${use} first.`, {
    [field]: `This address is already ${what}.`,
  });
}

export function parseAddress(raw: string, field: string): string {
  const parsed = normalizeEmailAddress(raw);
  if (!parsed.ok) throw unprocessable('mailbox_not_found', parsed.message, { [field]: parsed.message });
  return parsed.value;
}

export type MailboxInOrg = Mailbox & { domain: { name: string; organizationId: string } };

/**
 * Finds a mailbox by address inside one organisation. A mailbox in another
 * organisation gets the same answer as one that does not exist, so nobody
 * can find out which addresses other tenants have.
 */
export async function findMailboxInOrg(
  db: Db,
  rawAddress: string,
  organizationId: string,
  options: { field: string; personalOnly?: boolean; scope?: Prisma.MailboxWhereInput },
): Promise<MailboxInOrg> {
  const address = parseAddress(rawAddress, options.field);
  const row = await db.mailbox.findFirst({
    where: {
      AND: [
        options.scope ?? {},
        { address, domain: { organizationId } },
        options.personalOnly ? { shared: false } : {},
      ],
    },
    include: { domain: { select: { name: true, organizationId: true } } },
  });
  if (!row) {
    const what = options.personalOnly ? 'personal mailbox' : 'mailbox';
    throw unprocessable('mailbox_not_found', `${address} is not a ${what} in this organisation.`, {
      [options.field]: `There is no ${what} with this address in this organisation.`,
    });
  }
  return row;
}
