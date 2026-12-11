/**
 * Settings for the providers people most often move from. Host, port and
 * encryption are filled in for them; folder rules turn the old provider's
 * folder names into Rexo's (Sent, Drafts, Trash, Junk, Archive) and skip
 * folders that only repeat mail found elsewhere. Everything can be changed
 * before a migration starts.
 */

export type TlsMode = 'imaps' | 'starttls';

export interface FolderMapping {
  from: string;
  to: string;
}

export interface ProviderPreset {
  id: string;
  name: string;
  /** Empty for "another server": the person types it. */
  host: string;
  port: number;
  tls: TlsMode;
  /** What to type as the user name. */
  usernameHint: string;
  /** Plain-language notes: app passwords, what has to be switched on, limits. */
  notes: string[];
  /** Where to make an app password, when the provider needs one. */
  helpUrl: string | null;
  exclude: string[];
  folderMap: FolderMapping[];
}

export const PROVIDER_PRESETS: ProviderPreset[] = [
  {
    id: 'gmail',
    name: 'Gmail and Google Workspace',
    host: 'imap.gmail.com',
    port: 993,
    tls: 'imaps',
    usernameHint: 'The full Gmail or Google Workspace address',
    notes: [
      'Use an app password, not the normal Google password. It needs 2-Step Verification to be on for the account.',
      'In a Google Workspace organisation, the Google administrator may have turned app passwords or IMAP off. Ask them to allow both for the move.',
      'Sign-in with a Google account button (OAuth) is not supported here.',
      'Gmail labels arrive as folders. "All Mail", "Important" and "Starred" are skipped because they repeat mail that is already in other folders; mail you only archived in Gmail lives in "All Mail", so add a mapping from "[Gmail]/All Mail" to Archive if you want it too.',
    ],
    helpUrl: 'https://myaccount.google.com/apppasswords',
    exclude: ['\\All', '\\Important', '\\Flagged', '[Gmail]/All Mail', '[Gmail]/Important', '[Gmail]/Starred', '[Google Mail]/All Mail', '[Google Mail]/Important', '[Google Mail]/Starred'],
    folderMap: [
      { from: '[Gmail]/Sent Mail', to: 'Sent' },
      { from: '[Gmail]/Drafts', to: 'Drafts' },
      { from: '[Gmail]/Trash', to: 'Trash' },
      { from: '[Gmail]/Bin', to: 'Trash' },
      { from: '[Gmail]/Spam', to: 'Junk' },
      { from: '[Google Mail]/Sent Mail', to: 'Sent' },
      { from: '[Google Mail]/Drafts', to: 'Drafts' },
      { from: '[Google Mail]/Bin', to: 'Trash' },
      { from: '[Google Mail]/Spam', to: 'Junk' },
    ],
  },
  {
    id: 'microsoft',
    name: 'Microsoft 365 and Outlook.com',
    host: 'outlook.office365.com',
    port: 993,
    tls: 'imaps',
    usernameHint: 'The full email address',
    notes: [
      'Microsoft has switched off password sign-in for IMAP on most accounts and only allows its own sign-in screen (OAuth), which is not supported here.',
      'It works only where IMAP with an app password is still allowed: ask your Microsoft 365 administrator before you start, and use the connection test to check.',
    ],
    helpUrl: 'https://account.microsoft.com/security',
    exclude: ['Conversation History', 'Sync Issues', 'Sync Issues/*', 'Outbox', 'RSS Feeds', 'RSS Subscriptions'],
    folderMap: [
      { from: 'Sent Items', to: 'Sent' },
      { from: 'Deleted Items', to: 'Trash' },
      { from: 'Junk Email', to: 'Junk' },
    ],
  },
  {
    id: 'yahoo',
    name: 'Yahoo Mail',
    host: 'imap.mail.yahoo.com',
    port: 993,
    tls: 'imaps',
    usernameHint: 'The full Yahoo address',
    notes: ['Yahoo needs an app password: Account security, then Generate app password.'],
    helpUrl: 'https://login.yahoo.com/account/security',
    exclude: [],
    folderMap: [
      { from: 'Draft', to: 'Drafts' },
      { from: 'Bulk', to: 'Junk' },
      { from: 'Bulk Mail', to: 'Junk' },
    ],
  },
  {
    id: 'icloud',
    name: 'iCloud Mail',
    host: 'imap.mail.me.com',
    port: 993,
    tls: 'imaps',
    usernameHint: 'Your iCloud address, for example name@icloud.com',
    notes: ['iCloud needs an app-specific password, made at account.apple.com under Sign-In and Security.'],
    helpUrl: 'https://account.apple.com',
    exclude: [],
    folderMap: [
      { from: 'Sent Messages', to: 'Sent' },
      { from: 'Deleted Messages', to: 'Trash' },
    ],
  },
  {
    id: 'zoho',
    name: 'Zoho Mail',
    host: 'imap.zoho.com',
    port: 993,
    tls: 'imaps',
    usernameHint: 'The full Zoho address',
    notes: [
      'IMAP access must be turned on in Zoho Mail settings first.',
      'With two-factor sign-in on, use an application-specific password.',
      'Accounts hosted in Europe use imap.zoho.eu, in India imap.zoho.in: change the server name if yours is one of those.',
    ],
    helpUrl: 'https://accounts.zoho.com/home#security/app_password',
    exclude: [],
    folderMap: [{ from: 'Spam', to: 'Junk' }],
  },
  {
    id: 'other',
    name: 'cPanel, Plesk or another mail server',
    host: '',
    port: 993,
    tls: 'imaps',
    usernameHint: 'Usually the full email address',
    notes: [
      'Use the incoming mail (IMAP) server name your current host gives for mail apps, often mail.yourdomain.com.',
      'The connection must be encrypted. Port 993 is the usual one; use 143 with STARTTLS only if the host says so.',
      'If the old server shows folders as INBOX.Sent and so on, enter INBOX as the folder prefix.',
    ],
    helpUrl: null,
    exclude: [],
    folderMap: [
      { from: 'Sent Items', to: 'Sent' },
      { from: 'Sent Messages', to: 'Sent' },
      { from: 'Deleted Items', to: 'Trash' },
      { from: 'Spam', to: 'Junk' },
    ],
  },
];

export const PROVIDER_IDS = PROVIDER_PRESETS.map((p) => p.id);

export function presetFor(id: string): ProviderPreset {
  return PROVIDER_PRESETS.find((p) => p.id === id) ?? (PROVIDER_PRESETS.find((p) => p.id === 'other') as ProviderPreset);
}
