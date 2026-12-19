/**
 * Event types an endpoint can subscribe to. Patterns end in `.*`; `*` is
 * everything. The exact types are the ones Rexo records today; features
 * added later record more types under the same areas, and a pattern such as
 * `campaign.*` picks those up without any change here.
 */
export const EVENT_TYPE_CATALOG: Array<{ type: string; description: string }> = [
  { type: '*', description: 'Everything that happens' },
  { type: 'organization.*', description: 'Any organisation change' },
  { type: 'organization.app_passwords_policy_changed', description: 'The "require app passwords" option was changed' },
  { type: 'organization.encrypted_storage_changed', description: 'Encrypted storage was turned on or off' },
  { type: 'domain.*', description: 'Any domain change' },
  { type: 'domain.created', description: 'A domain was added' },
  { type: 'domain.verified', description: 'A domain was verified' },
  { type: 'domain.deleted', description: 'A domain was removed' },
  { type: 'mailbox.*', description: 'Any mailbox change' },
  { type: 'mailbox.created', description: 'A mailbox was created' },
  { type: 'mailbox.suspended', description: 'A mailbox was suspended' },
  { type: 'mailbox.deleted', description: 'A mailbox was removed' },
  { type: 'mailbox.app_password_created', description: 'An app password was made for a mailbox' },
  { type: 'mailbox.app_password_revoked', description: 'An app password was revoked' },
  { type: 'admin.*', description: 'Any administrator change' },
  { type: 'admin.created', description: 'An administrator was added' },
  { type: 'message.*', description: 'Message delivery events' },
  { type: 'campaign.*', description: 'Campaign events' },
  { type: 'campaign.message.*', description: 'Anything that happens to one campaign message' },
  { type: 'campaign.message.sent', description: 'A campaign message left the server' },
  { type: 'campaign.message.delivered', description: "The receiving server accepted a campaign message" },
  { type: 'campaign.message.opened', description: 'A campaign message was opened for the first time (an estimate)' },
  { type: 'campaign.message.clicked', description: 'A link in a campaign message was clicked' },
  { type: 'campaign.message.unsubscribed', description: 'Someone unsubscribed from a campaign message' },
  { type: 'campaign.message.bounced', description: 'A campaign message bounced' },
  { type: 'campaign.message.complained', description: 'Someone reported a campaign message as spam' },
  { type: 'backup.*', description: 'Backup events' },
  { type: 'webhook.*', description: 'Webhook events' },
  { type: 'webhook.disabled', description: 'A webhook was turned off after failing for too long' },
  { type: 'system.*', description: 'Server events' },
  { type: 'system.update_requested', description: 'The server owner started an update from the admin panel' },
  { type: 'system.release_news_signed_up', description: 'An address was signed up for security alerts and release news' },
  { type: 'system.release_news_failed', description: 'A sign-up for security alerts and release news could not be sent' },
];

/** `*`, `area.*`, `area.sub.*` or an exact `area.verb`. */
export const EVENT_PATTERN_RE = /^(\*|[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)*\.\*|[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+)$/;

export function matchesEventType(patterns: readonly string[], type: string): boolean {
  return patterns.some((p) => p === '*' || p === type || (p.endsWith('.*') && type.startsWith(p.slice(0, -1))));
}
