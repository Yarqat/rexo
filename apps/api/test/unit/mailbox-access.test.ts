import { describe, expect, it } from 'vitest';
import { ApiError } from '../../src/common/errors';
import { applyAccess, type MailboxAccess } from '../../src/mailboxes/access';

const ALL_ON: MailboxAccess = { canLogin: true, loginWebmail: true, loginImap: true, loginSmtp: true, canReceive: true };

describe('mailbox access switches', () => {
  it('change only what is sent', () => {
    expect(applyAccess(ALL_ON, {})).toEqual(ALL_ON);
    expect(applyAccess(ALL_ON, { loginImap: false })).toEqual({ ...ALL_ON, loginImap: false });
    expect(applyAccess(ALL_ON, { canReceive: false })).toEqual({ ...ALL_ON, canReceive: false });
  });

  it('keep canLogin equal to "any sign-in switch is on"', () => {
    expect(applyAccess(ALL_ON, { loginWebmail: false, loginImap: false })).toEqual({ ...ALL_ON, loginWebmail: false, loginImap: false, canLogin: true });
    expect(applyAccess(ALL_ON, { loginWebmail: false, loginImap: false, loginSmtp: false })).toMatchObject({ canLogin: false });
  });

  it('let canLogin alone switch all three, as it always has', () => {
    expect(applyAccess(ALL_ON, { canLogin: false })).toEqual({ ...ALL_ON, canLogin: false, loginWebmail: false, loginImap: false, loginSmtp: false });
    const off = { ...ALL_ON, canLogin: false, loginWebmail: false, loginImap: false, loginSmtp: false };
    expect(applyAccess(off, { canLogin: true })).toEqual(ALL_ON);
  });

  it('read a row with canLogin off but switches on (written by older code) as everything off', () => {
    const legacy = { ...ALL_ON, canLogin: false };
    expect(applyAccess(legacy, { loginSmtp: true })).toEqual({ canLogin: true, loginWebmail: false, loginImap: false, loginSmtp: true, canReceive: true });
    expect(applyAccess(legacy, { canReceive: false })).toMatchObject({ canLogin: false, loginWebmail: false, loginImap: false, loginSmtp: false });
  });

  it('refuse canLogin sent together with a separate switch', () => {
    expect(() => applyAccess(ALL_ON, { canLogin: true, loginImap: false })).toThrow(ApiError);
    expect(() => applyAccess(ALL_ON, { canLogin: true, canReceive: false })).not.toThrow();
  });
});
