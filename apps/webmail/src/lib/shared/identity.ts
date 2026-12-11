/** Shapes for app passwords and passkeys, as the API sends them through `/mailapi/identity`. */

export interface AppPassword {
  id: string;
  name: string;
  createdAt: string;
  /** Set when the app password no longer works, e.g. because the mailbox password was changed. */
  stoppedReason: null | "password_changed";
}

export interface AppPasswordList {
  items: AppPassword[];
  /** The organisation lets mail apps sign in only with app passwords. */
  requireAppPasswords: boolean;
  limit: number;
}

export interface CreatedAppPassword extends AppPassword {
  /** Shown once. */
  password: string;
}

export interface Passkey {
  id: string;
  name: string;
  createdAt: string;
  lastUsedAt: string | null;
  deviceType: "singleDevice" | "multiDevice";
  backedUp: boolean;
}

export interface PasskeyList {
  items: Passkey[];
}

/** The answer to a sign-in that needs a passkey as its second step. */
export interface PasskeyRequired {
  passkeyRequired: true;
  options: Record<string, unknown>;
}
