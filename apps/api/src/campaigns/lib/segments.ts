import { Prisma } from '@prisma/client';

/**
 * Segments: saved conditions on a list's subscribers, turned into SQL so a
 * count or a campaign's recipient snapshot never loads the list into
 * memory. Everything here is pure; the SQL refers to the subscriber as `s`
 * (campaign_subscribers).
 */

export const SEGMENT_FIELDS = ['email', 'domain', 'name', 'field', 'joined', 'source', 'check', 'clicked', 'opened', 'inactive', 'campaign', 'tag'] as const;
export type SegmentField = (typeof SEGMENT_FIELDS)[number];
export const SEGMENT_MATCH = ['all', 'any'] as const;
export type SegmentMatch = (typeof SEGMENT_MATCH)[number];

export const MAX_CONDITIONS = 20;
const MAX_VALUE = 200;
const MAX_DAYS = 3650;
const MAX_CAMPAIGNS = 50;
const FIELD_KEY_RE = /^[a-zA-Z][a-zA-Z0-9_-]{0,39}$/;

/** Operators each field accepts. */
export const SEGMENT_OPS: Record<SegmentField, readonly string[]> = {
  email: ['is', 'is_not', 'contains', 'ends_with'],
  domain: ['is', 'is_not', 'contains', 'ends_with'],
  name: ['is', 'is_not', 'contains', 'is_empty', 'is_not_empty'],
  field: ['is', 'is_not', 'contains', 'is_empty', 'is_not_empty'],
  joined: ['before', 'after', 'in_last_days'],
  source: ['is', 'is_not'],
  check: ['is', 'is_not'],
  clicked: ['in_last_days'],
  opened: ['in_last_days'],
  inactive: ['last_campaigns'],
  // What the person did with one campaign; the value is the campaign's id.
  campaign: ['sent', 'opened', 'not_opened', 'clicked', 'not_clicked', 'bounced'],
  tag: ['has', 'has_not'],
};

/** The comparisons of a "campaign" condition: what a person did with that campaign. */
export const CAMPAIGN_ACTIVITY = ['sent', 'opened', 'not_opened', 'clicked', 'not_clicked', 'bounced'] as const;
export type CampaignActivityOp = (typeof CAMPAIGN_ACTIVITY)[number];
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export const JOIN_SOURCES = ['form', 'import', 'manual', 'api', 'workflow'] as const;
/** Tag names: what people type, trimmed; compared without regard to case. */
export const MAX_TAG_LENGTH = 50;
export const CHECK_RESULTS = ['good', 'risky', 'unchecked'] as const;

export interface SegmentCondition {
  field: SegmentField;
  op: string;
  /** The merge field's name, for field "field". */
  key?: string;
  value?: string;
}

export interface SegmentRule {
  match: SegmentMatch;
  conditions: SegmentCondition[];
}

const FIELD_LABEL: Record<SegmentField, string> = {
  email: 'Email address',
  domain: 'Email domain',
  name: 'Name',
  field: 'Merge field',
  joined: 'Date joined',
  source: 'How they joined',
  check: 'Address check',
  clicked: 'Clicked',
  opened: 'Opened',
  inactive: 'No opens or clicks',
  campaign: 'Activity in a campaign',
  tag: 'Tag',
};

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function validDate(value: string): boolean {
  if (!DATE_RE.test(value)) return false;
  const d = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
}

function wholeNumber(value: string | undefined, min: number, max: number): number | null {
  if (value === undefined || !/^\d{1,5}$/.test(value.trim())) return null;
  const n = Number(value.trim());
  return n >= min && n <= max ? n : null;
}

/**
 * Checks and tidies one condition. Returns the clean condition, or a
 * message in plain words saying what to fix.
 */
export function cleanCondition(input: unknown): { ok: true; value: SegmentCondition } | { ok: false; message: string } {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return { ok: false, message: 'Each condition needs a field, a comparison and a value.' };
  const raw = input as Record<string, unknown>;
  const field = raw.field;
  if (typeof field !== 'string' || !(SEGMENT_FIELDS as readonly string[]).includes(field)) return { ok: false, message: 'Choose what the condition looks at.' };
  const f = field as SegmentField;
  const op = typeof raw.op === 'string' ? raw.op : '';
  if (!SEGMENT_OPS[f].includes(op)) return { ok: false, message: `Choose how to compare the ${FIELD_LABEL[f].toLowerCase()}.` };
  const rawValue = raw.value === undefined || raw.value === null ? undefined : typeof raw.value === 'number' ? String(raw.value) : raw.value;
  if (rawValue !== undefined && typeof rawValue !== 'string') return { ok: false, message: 'The value must be text.' };
  const value = rawValue?.trim();
  if (value !== undefined && value.length > MAX_VALUE) return { ok: false, message: `Keep the value under ${MAX_VALUE} characters.` };

  switch (f) {
    case 'email':
    case 'domain': {
      let v = (value ?? '').toLowerCase();
      if (f === 'domain' && (op === 'is' || op === 'is_not')) v = v.replace(/^@/, '');
      if (!v) return { ok: false, message: `Enter the ${f === 'email' ? 'address or part of it' : 'domain, such as example.com'}.` };
      return { ok: true, value: { field: f, op, value: v } };
    }
    case 'name':
    case 'field': {
      let key: string | undefined;
      if (f === 'field') {
        key = typeof raw.key === 'string' ? raw.key.trim() : '';
        if (!FIELD_KEY_RE.test(key)) return { ok: false, message: 'Choose the merge field to look at.' };
      }
      if (op === 'is_empty' || op === 'is_not_empty') return { ok: true, value: { field: f, op, ...(key ? { key } : {}) } };
      if (!value) return { ok: false, message: 'Enter the text to compare with.' };
      return { ok: true, value: { field: f, op, ...(key ? { key } : {}), value } };
    }
    case 'joined': {
      if (op === 'in_last_days') {
        const n = wholeNumber(value, 1, MAX_DAYS);
        return n === null ? { ok: false, message: `Enter a number of days from 1 to ${MAX_DAYS}.` } : { ok: true, value: { field: f, op, value: String(n) } };
      }
      if (!value || !validDate(value)) return { ok: false, message: 'Enter a date as YYYY-MM-DD.' };
      return { ok: true, value: { field: f, op, value } };
    }
    case 'tag':
      if (!value) return { ok: false, message: 'Enter the tag.' };
      if (value.length > MAX_TAG_LENGTH) return { ok: false, message: `Tags are at most ${MAX_TAG_LENGTH} characters.` };
      return { ok: true, value: { field: f, op, value } };
    case 'source':
      if (!value || !(JOIN_SOURCES as readonly string[]).includes(value)) return { ok: false, message: 'Choose how they joined: sign-up form, import, added by hand, API or a workflow.' };
      return { ok: true, value: { field: f, op, value } };
    case 'check':
      if (!value || !(CHECK_RESULTS as readonly string[]).includes(value)) return { ok: false, message: 'Choose an address check result: good, risky or not checked.' };
      return { ok: true, value: { field: f, op, value } };
    case 'clicked':
    case 'opened': {
      const n = wholeNumber(value, 1, MAX_DAYS);
      return n === null ? { ok: false, message: `Enter a number of days from 1 to ${MAX_DAYS}.` } : { ok: true, value: { field: f, op, value: String(n) } };
    }
    case 'inactive': {
      const n = wholeNumber(value, 1, MAX_CAMPAIGNS);
      return n === null ? { ok: false, message: `Enter a number of campaigns from 1 to ${MAX_CAMPAIGNS}.` } : { ok: true, value: { field: f, op, value: String(n) } };
    }
    case 'campaign': {
      const id = (value ?? '').toLowerCase();
      return UUID_RE.test(id) ? { ok: true, value: { field: f, op, value: id } } : { ok: false, message: 'Choose the campaign.' };
    }
  }
}

/** Checks a whole segment. Messages name the condition by its position, counting from 1. */
export function cleanRule(match: unknown, conditions: unknown): { ok: true; value: SegmentRule } | { ok: false; field: 'match' | 'conditions'; message: string } {
  if (typeof match !== 'string' || !(SEGMENT_MATCH as readonly string[]).includes(match)) return { ok: false, field: 'match', message: 'Choose whether people must match all conditions or any of them.' };
  if (!Array.isArray(conditions) || conditions.length === 0) return { ok: false, field: 'conditions', message: 'Add at least one condition.' };
  if (conditions.length > MAX_CONDITIONS) return { ok: false, field: 'conditions', message: `Use at most ${MAX_CONDITIONS} conditions.` };
  const out: SegmentCondition[] = [];
  for (const [index, c] of conditions.entries()) {
    const result = cleanCondition(c);
    if (!result.ok) return { ok: false, field: 'conditions', message: `Condition ${index + 1}: ${result.message}` };
    out.push(result.value);
  }
  return { ok: true, value: { match: match as SegmentMatch, conditions: out } };
}

/** A stored segment read back; anything that no longer checks out matches nobody rather than everybody. */
export function storedRule(match: string, conditions: unknown): SegmentRule | null {
  const result = cleanRule(match, conditions);
  return result.ok ? result.value : null;
}

/** Escapes LIKE wildcards; PostgreSQL's default escape character is the backslash. */
export function likeEscape(value: string): string {
  return value.replace(/[\\%_]/g, (c) => `\\${c}`);
}

const DAY_MS = 86_400_000;

function startOfDay(value: string, plusDays = 0): Date {
  return new Date(new Date(`${value}T00:00:00Z`).getTime() + plusDays * DAY_MS);
}

export function textCompare(expr: Prisma.Sql, op: string, value: string | undefined): Prisma.Sql {
  const v = (value ?? '').toLowerCase();
  switch (op) {
    case 'is':
      return Prisma.sql`lower(${expr}) = ${v}`;
    case 'is_not':
      return Prisma.sql`lower(${expr}) <> ${v}`;
    case 'contains':
      return Prisma.sql`lower(${expr}) LIKE ${`%${likeEscape(v)}%`}`;
    case 'ends_with':
      return Prisma.sql`lower(${expr}) LIKE ${`%${likeEscape(v)}`}`;
    case 'is_empty':
      return Prisma.sql`${expr} = ''`;
    case 'is_not_empty':
      return Prisma.sql`${expr} <> ''`;
    default:
      return Prisma.sql`FALSE`;
  }
}

/** One condition as SQL on the subscriber `s`. */
export function conditionSql(c: SegmentCondition, now: Date): Prisma.Sql {
  switch (c.field) {
    case 'email':
      return textCompare(Prisma.sql`s.email`, c.op, c.value);
    case 'domain':
      return textCompare(Prisma.sql`split_part(s.email, '@', 2)`, c.op, c.value);
    case 'name':
      return textCompare(Prisma.sql`btrim(s.name)`, c.op, c.value?.trim());
    case 'field':
      return textCompare(Prisma.sql`btrim(coalesce(s.fields ->> ${c.key ?? ''}, ''))`, c.op, c.value?.trim());
    case 'joined': {
      const value = c.value ?? '';
      if (c.op === 'before') return Prisma.sql`s.consent_at < ${startOfDay(value)}`;
      if (c.op === 'after') return Prisma.sql`s.consent_at >= ${startOfDay(value, 1)}`;
      return Prisma.sql`s.consent_at >= ${new Date(now.getTime() - Number(value) * DAY_MS)}`;
    }
    case 'source':
      return c.op === 'is' ? Prisma.sql`s.consent_source = ${c.value ?? ''}` : Prisma.sql`s.consent_source <> ${c.value ?? ''}`;
    case 'check': {
      const match = c.value === 'unchecked' ? Prisma.sql`s.verification IS NULL` : Prisma.sql`s.verification IS NOT DISTINCT FROM ${c.value ?? ''}`;
      return c.op === 'is' ? match : Prisma.sql`NOT (${match})`;
    }
    case 'clicked':
    case 'opened': {
      const since = new Date(now.getTime() - Number(c.value) * DAY_MS);
      const column = c.field === 'clicked' ? Prisma.sql`m.clicked_at` : Prisma.sql`m.opened_at`;
      return Prisma.sql`EXISTS (SELECT 1 FROM campaign_messages m WHERE m.organization_id = s.organization_id AND m.email = s.email AND ${column} >= ${since})`;
    }
    case 'tag': {
      const has = Prisma.sql`EXISTS (SELECT 1 FROM campaign_subscriber_tags st JOIN campaign_tags t ON t.id = st.tag_id WHERE st.subscriber_id = s.id AND t.key = ${(c.value ?? '').toLowerCase()})`;
      return c.op === 'has' ? has : Prisma.sql`NOT ${has}`;
    }
    case 'inactive': {
      // The last N campaigns sent to this person that counted opens or
      // clicks; people sent fewer than N of those have too little data and
      // do not match.
      const n = Number(c.value);
      return Prisma.sql`(
        SELECT count(*) = ${n} AND count(*) FILTER (WHERE t.engaged) = 0
        FROM (
          SELECT (m.opened_at IS NOT NULL OR m.clicked_at IS NOT NULL) AS engaged
          FROM campaign_messages m JOIN campaigns c ON c.id = m.campaign_id
          WHERE m.organization_id = s.organization_id AND m.email = s.email AND m.status = 'sent' AND (c.track_opens OR c.track_clicks)
          ORDER BY m.sent_at DESC NULLS LAST
          LIMIT ${n}
        ) t
      )`;
    }
    case 'campaign': {
      // Only that campaign's messages to this address, in the same organisation.
      const what: Record<CampaignActivityOp, Prisma.Sql> = {
        sent: Prisma.sql`m.status = 'sent'`,
        opened: Prisma.sql`m.status = 'sent' AND m.open_count > 0`,
        not_opened: Prisma.sql`m.status = 'sent' AND m.open_count = 0`,
        clicked: Prisma.sql`m.status = 'sent' AND m.click_count > 0`,
        not_clicked: Prisma.sql`m.status = 'sent' AND m.click_count = 0`,
        bounced: Prisma.sql`m.delivery = 'bounced'`,
      };
      const test = what[c.op as CampaignActivityOp] ?? Prisma.sql`FALSE`;
      return Prisma.sql`EXISTS (SELECT 1 FROM campaign_messages m WHERE m.campaign_id = ${c.value ?? ''}::uuid AND m.organization_id = s.organization_id AND m.email = s.email AND ${test})`;
    }
  }
}

/** Campaign ids a rule refers to, for checking they belong to the organisation. */
export function campaignIdsOf(rule: SegmentRule): string[] {
  return [...new Set(rule.conditions.filter((c) => c.field === 'campaign' && c.value).map((c) => c.value as string))];
}

/** A whole segment as SQL; a stored segment that no longer checks out matches nobody. */
export function ruleSql(rule: SegmentRule | null, now: Date): Prisma.Sql {
  if (!rule || rule.conditions.length === 0) return Prisma.sql`FALSE`;
  const parts = rule.conditions.map((c) => Prisma.sql`(${conditionSql(c, now)})`);
  return Prisma.sql`(${Prisma.join(parts, rule.match === 'any' ? ' OR ' : ' AND ')})`;
}

/**
 * Who a campaign may go to: subscribed people on the list, minus suppressed
 * addresses and addresses checked as bad (and risky ones when asked), then
 * narrowed by the segment when there is one. `segment` undefined means the
 * whole list; null means a segment that cannot be read, which matches nobody.
 */
export function eligibleWhere(listId: string, skipRisky: boolean, segment: SegmentRule | null | undefined, now: Date): Prisma.Sql {
  const base = Prisma.sql`s.list_id = ${listId}::uuid AND s.status = 'subscribed'
    AND (s.verification IS NULL OR s.verification <> 'bad')
    AND (${skipRisky} = false OR s.verification IS NULL OR s.verification <> 'risky')
    AND NOT EXISTS (SELECT 1 FROM campaign_suppressions x WHERE x.organization_id = s.organization_id AND x.email = s.email)`;
  return segment === undefined ? base : Prisma.sql`${base} AND ${ruleSql(segment, now)}`;
}

/** Whether a segment uses engagement data, which needs tracking on earlier campaigns. */
export function usesEngagement(rule: SegmentRule): boolean {
  return rule.conditions.some((c) => c.field === 'clicked' || c.field === 'opened' || c.field === 'inactive' || c.field === 'campaign');
}
