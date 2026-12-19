import type { Prisma } from '@prisma/client';
import { validationFailed } from '../common/errors';
import type { PrismaService } from '../infra/prisma.service';
import { MAX_TAG_LENGTH } from './lib/segments';

/**
 * Subscriber tags and workflow signals: small database helpers used by
 * the lists service, the public tracking links, the tags API and the
 * workflow steps. A signal is a row saying "this happened to this person"
 * (a tag added, a field changed, an event, a click or open in a campaign);
 * workflow triggers read new signals from a moving checkpoint.
 */

type Db = PrismaService | Prisma.TransactionClient;

export const MAX_TAGS_PER_CALL = 50;
const TAG_RE = /^[^\s,][^,]{0,49}$/;

export type SignalKind = 'tag_added' | 'field_changed' | 'event' | 'clicked' | 'opened';

export interface SignalInput {
  organizationId: string;
  subscriberId?: string | null;
  email: string;
  kind: SignalKind;
  name?: string;
  value?: string;
  data?: Record<string, unknown>;
  campaignId?: string | null;
  originWorkflowId?: string | null;
}

export async function recordSignals(db: Db, signals: SignalInput[]): Promise<void> {
  if (signals.length === 0) return;
  await db.campaignWorkflowSignal.createMany({
    data: signals.map((s) => ({
      organizationId: s.organizationId,
      subscriberId: s.subscriberId ?? null,
      email: s.email,
      kind: s.kind,
      name: (s.name ?? '').slice(0, 200),
      value: (s.value ?? '').slice(0, 2000),
      data: (s.data ?? {}) as Prisma.InputJsonValue,
      campaignId: s.campaignId ?? null,
      originWorkflowId: s.originWorkflowId ?? null,
    })),
  });
}

/** Tag names as given, tidied: trimmed, inner spaces collapsed, unique regardless of case. Throws on a bad name. */
export function cleanTagNames(input: unknown, field = 'tags'): string[] {
  if (input === undefined || input === null) return [];
  const list = Array.isArray(input) ? input : typeof input === 'string' ? input.split(',') : null;
  if (!list) throw validationFailed({ [field]: 'Send tags as a list of names.' });
  const out = new Map<string, string>();
  for (const raw of list) {
    if (typeof raw !== 'string') throw validationFailed({ [field]: 'Tags are text.' });
    const name = raw.trim().replace(/\s+/g, ' ');
    if (!name) continue;
    if (name.length > MAX_TAG_LENGTH || !TAG_RE.test(name)) {
      throw validationFailed({ [field]: `"${name.slice(0, 60)}" cannot be a tag. Use up to ${MAX_TAG_LENGTH} characters, without commas.` });
    }
    if (!out.has(name.toLowerCase())) out.set(name.toLowerCase(), name);
  }
  if (out.size > MAX_TAGS_PER_CALL) throw validationFailed({ [field]: `Use at most ${MAX_TAGS_PER_CALL} tags at once.` });
  return [...out.values()];
}

/** The organisation's tags with these names, created when missing. */
export async function ensureTags(db: Db, organizationId: string, names: string[]): Promise<Array<{ id: string; name: string; key: string }>> {
  if (names.length === 0) return [];
  await db.campaignTag.createMany({ data: names.map((name) => ({ organizationId, name, key: name.toLowerCase() })), skipDuplicates: true });
  return db.campaignTag.findMany({ where: { organizationId, key: { in: names.map((n) => n.toLowerCase()) } }, select: { id: true, name: true, key: true } });
}

interface Person {
  id: string;
  organizationId: string;
  email: string;
}

/** Puts tags on subscribers; records a tag_added signal for each tag that is new on the person. Returns how many were new. */
export async function addTags(db: Db, people: Person[], names: string[], originWorkflowId: string | null = null): Promise<number> {
  if (people.length === 0 || names.length === 0) return 0;
  const organizationId = (people[0] as Person).organizationId;
  const tags = await ensureTags(db, organizationId, names);
  const rows = await db.$queryRaw<Array<{ subscriber_id: string; tag_id: string }>>`
    INSERT INTO campaign_subscriber_tags (subscriber_id, tag_id)
    SELECT p.sid, t.tid FROM unnest(${people.map((p) => p.id)}::uuid[]) AS p(sid) CROSS JOIN unnest(${tags.map((t) => t.id)}::uuid[]) AS t(tid)
    ON CONFLICT DO NOTHING
    RETURNING subscriber_id, tag_id`;
  const byPerson = new Map(people.map((p) => [p.id, p]));
  const byTag = new Map(tags.map((t) => [t.id, t]));
  await recordSignals(
    db,
    rows.map((r) => ({
      organizationId,
      subscriberId: r.subscriber_id,
      email: byPerson.get(r.subscriber_id)?.email ?? '',
      kind: 'tag_added' as const,
      name: byTag.get(r.tag_id)?.key ?? '',
      originWorkflowId,
    })),
  );
  return rows.length;
}

export async function removeTags(db: Db, organizationId: string, subscriberIds: string[], names: string[]): Promise<number> {
  if (subscriberIds.length === 0 || names.length === 0) return 0;
  const result = await db.campaignSubscriberTag.deleteMany({
    where: { subscriberId: { in: subscriberIds }, tag: { organizationId, key: { in: names.map((n) => n.toLowerCase()) } } },
  });
  return result.count;
}

/** Sets a person's tags to exactly these names. */
export async function setTags(db: Db, person: Person, names: string[], originWorkflowId: string | null = null): Promise<void> {
  const current = (await tagsOf(db, [person.id])).get(person.id) ?? [];
  const wanted = new Set(names.map((n) => n.toLowerCase()));
  const gone = current.filter((n) => !wanted.has(n.toLowerCase()));
  await removeTags(db, person.organizationId, [person.id], gone);
  await addTags(db, [person], names, originWorkflowId);
}

/** Tag names per subscriber, sorted. */
export async function tagsOf(db: Db, subscriberIds: string[]): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  if (subscriberIds.length === 0) return out;
  const rows = await db.campaignSubscriberTag.findMany({ where: { subscriberId: { in: subscriberIds } }, select: { subscriberId: true, tag: { select: { name: true } } } });
  for (const r of rows) out.set(r.subscriberId, [...(out.get(r.subscriberId) ?? []), r.tag.name]);
  for (const [id, names] of out) out.set(id, names.sort((a, b) => a.localeCompare(b)));
  return out;
}

/** field_changed signals for the fields that differ between two versions of a person's fields. */
export function fieldSignals(
  person: Person,
  before: Record<string, unknown>,
  after: Record<string, unknown>,
  originWorkflowId: string | null = null,
): SignalInput[] {
  const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
  const out: SignalInput[] = [];
  const text = (value: unknown): string => (typeof value === 'string' ? value : typeof value === 'number' || typeof value === 'boolean' ? String(value) : '');
  for (const key of keys) {
    const a = text(before[key]);
    const b = text(after[key]);
    if (a !== b) out.push({ organizationId: person.organizationId, subscriberId: person.id, email: person.email, kind: 'field_changed', name: key, value: b, originWorkflowId });
  }
  return out;
}

export function fieldsOf(value: Prisma.JsonValue | null | undefined): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}
