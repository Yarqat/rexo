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
  { type: 'backup.*', description: 'Backup events' },
  { type: 'webhook.*', description: 'Webhook events' },
  { type: 'webhook.disabled', description: 'A webhook was turned off after failing for too long' },
];

/** `*`, `area.*`, `area.sub.*` or an exact `area.verb`. */
export const EVENT_PATTERN_RE = /^(\*|[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)*\.\*|[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+)$/;

export function matchesEventType(patterns: readonly string[], type: string): boolean {
  return patterns.some((p) => p === '*' || p === type || (p.endsWith('.*') && type.startsWith(p.slice(0, -1))));
}
