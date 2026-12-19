/**
 * The mailbox a webmail request is made for, as resolved by InternalGuard.
 * Every internal route scopes its queries by these ids.
 */
export interface MailboxActor {
  /** Lowercase full address, e.g. `hana@example.org`. */
  address: string;
  mailboxId: string;
  domainId: string;
  organizationId: string;
}
