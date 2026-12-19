import type { MailboxGrant } from '@prisma/client';
import { validationFailed } from '../common/errors';
import type { RightsDto } from './sharing.dto';

export interface RightsInput {
  read?: boolean;
  write?: boolean;
  sendAs?: boolean;
  sendOnBehalf?: boolean;
}

export function rightsOf(grant: Pick<MailboxGrant, 'canRead' | 'canWrite' | 'canSendAs' | 'canSendOnBehalf'>): RightsDto {
  return { read: grant.canRead, write: grant.canWrite, sendAs: grant.canSendAs, sendOnBehalf: grant.canSendOnBehalf };
}

/**
 * Applies a partial change to existing rights (all false for a new grant)
 * and checks the result the same way the table's constraints do, so the
 * caller gets a field error instead of a database error.
 */
export function mergeRights(current: RightsDto, change: RightsInput): RightsDto {
  const next: RightsDto = {
    read: change.read ?? current.read,
    write: change.write ?? current.write,
    sendAs: change.sendAs ?? current.sendAs,
    sendOnBehalf: change.sendOnBehalf ?? current.sendOnBehalf,
  };
  if (next.write && !next.read) {
    throw validationFailed(
      { write: 'Moving and deleting messages also needs the right to read them. Turn on Read as well.' },
      'Write access needs read access too.',
    );
  }
  if (!next.read && !next.sendAs && !next.sendOnBehalf) {
    throw validationFailed(
      { read: 'Choose at least one right. To take all access away, remove the person instead.' },
      'Choose at least one right.',
    );
  }
  return next;
}

export function grantData(rights: RightsDto): Pick<MailboxGrant, 'canRead' | 'canWrite' | 'canSendAs' | 'canSendOnBehalf'> {
  return { canRead: rights.read, canWrite: rights.write, canSendAs: rights.sendAs, canSendOnBehalf: rights.sendOnBehalf };
}

export const NO_RIGHTS: RightsDto = { read: false, write: false, sendAs: false, sendOnBehalf: false };
