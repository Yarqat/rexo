import { validationFailed } from '../common/errors';

/**
 * A mailbox's access controls: the three sign-in switches, the receive
 * switch, and the overall sign-in switch (canLogin) that follows them.
 *
 * Where each one is enforced:
 *   loginWebmail  Dovecot (IMAP on port 143 and ManageSieve on 4191, which
 *                 only webmail uses) and Postfix's webmail listener (10587);
 *                 also the API's internal routes for webmail.
 *   loginImap     Dovecot: IMAP on 993 and ManageSieve on 4190.
 *   loginSmtp     Postfix SASL on 587 and 465, checked by Dovecot.
 *   canReceive    Postfix refuses mail for the address during RCPT TO.
 */
export interface MailboxAccess {
  canLogin: boolean;
  loginWebmail: boolean;
  loginImap: boolean;
  loginSmtp: boolean;
  canReceive: boolean;
}

export interface AccessChange {
  canLogin?: boolean;
  loginWebmail?: boolean;
  loginImap?: boolean;
  loginSmtp?: boolean;
  canReceive?: boolean;
}

export const ACCESS_SWITCHES = ['loginWebmail', 'loginImap', 'loginSmtp', 'canReceive'] as const;
export type AccessSwitch = (typeof ACCESS_SWITCHES)[number];

/**
 * The access controls after a change. canLogin on its own turns all three
 * sign-in switches on or off (what it always meant); it cannot be sent with
 * any of them.
 */
export function applyAccess(current: MailboxAccess, change: AccessChange): MailboxAccess {
  const separate = change.loginWebmail !== undefined || change.loginImap !== undefined || change.loginSmtp !== undefined;
  if (change.canLogin !== undefined && separate) {
    throw validationFailed({
      canLogin: 'Send either canLogin or the separate sign-in switches (loginWebmail, loginImap, loginSmtp), not both.',
    });
  }
  let { loginWebmail, loginImap, loginSmtp } = current;
  // A row written by older code may say canLogin = false with the switches
  // still on; that has always meant "no sign-in at all", so start from there.
  if (!current.canLogin) loginWebmail = loginImap = loginSmtp = false;
  if (change.canLogin !== undefined) loginWebmail = loginImap = loginSmtp = change.canLogin;
  if (change.loginWebmail !== undefined) loginWebmail = change.loginWebmail;
  if (change.loginImap !== undefined) loginImap = change.loginImap;
  if (change.loginSmtp !== undefined) loginSmtp = change.loginSmtp;
  return {
    canLogin: loginWebmail || loginImap || loginSmtp,
    loginWebmail,
    loginImap,
    loginSmtp,
    canReceive: change.canReceive ?? current.canReceive,
  };
}
