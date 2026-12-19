import type { Prisma } from '@prisma/client';

/**
 * An admin-panel account can be linked to a mailbox (campaign access given
 * to a mailbox user). It then signs in with the mailbox's own password, and
 * only while the mailbox itself could sign in to webmail.
 */

/** What decides whether a linked mailbox may sign in right now. */
export const LINKED_MAILBOX_STATUS = {
  canLogin: true,
  // A web sign-in with the mailbox's password follows the webmail switch.
  loginWebmail: true,
  shared: true,
  domain: { select: { verifiedAt: true, suspended: true, organization: { select: { suspended: true } } } },
} satisfies Prisma.MailboxSelect;

/** The status, plus the mailbox's password hash, for checking a password. */
export const LINKED_MAILBOX_SECRET = { ...LINKED_MAILBOX_STATUS, passwordHash: true } satisfies Prisma.MailboxSelect;

export type LinkedMailboxStatus = Prisma.MailboxGetPayload<{ select: typeof LINKED_MAILBOX_STATUS }>;

/**
 * The same rule as `can_webmail` in the mail_mailboxes view Dovecot reads:
 * the mailbox's own sign-in and webmail switches are on, it is not a shared
 * mailbox, and its domain is verified and neither the domain nor its
 * organisation is suspended.
 */
export function mailboxCanSignIn(mailbox: LinkedMailboxStatus | null | undefined): boolean {
  if (!mailbox) return false;
  return (
    mailbox.canLogin &&
    mailbox.loginWebmail &&
    !mailbox.shared &&
    mailbox.domain.verifiedAt !== null &&
    !mailbox.domain.suspended &&
    !mailbox.domain.organization.suspended
  );
}

/** For an account that is not linked, always true; for a linked one, whether its mailbox can sign in. */
export function linkedMailboxAllows(admin: { mailboxId: string | null; mailbox?: LinkedMailboxStatus | null }): boolean {
  return admin.mailboxId === null || mailboxCanSignIn(admin.mailbox);
}
