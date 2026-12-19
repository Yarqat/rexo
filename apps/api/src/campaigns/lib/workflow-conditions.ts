import { Prisma } from '@prisma/client';
import { cleanCondition, conditionSql, likeEscape, textCompare } from './segments';
import { type ConditionConfig, EVENT_KEY_RE, isUuid, type WorkflowCondition } from './workflow-graph';

/**
 * Workflow conditions as SQL. The person is `s` (campaign_subscribers) and
 * their place in the workflow is `r` (campaign_workflow_runs), so segment
 * conditions work unchanged and event properties and activity in the
 * workflow are read from the run. Activity lookups go through the
 * (run_id, step_id, round, visit) unique index, never a scan.
 */

function activitySql(c: Extract<WorkflowCondition, { field: 'activity' }>): Prisma.Sql {
  const stepId = isUuid(c.stepId) ? c.stepId : '00000000-0000-0000-0000-000000000000';
  const base = Prisma.sql`FROM campaign_workflow_messages m WHERE m.run_id = r.id AND m.step_id = ${stepId}::uuid AND m.round = r.round`;
  const opened = Prisma.sql`EXISTS (SELECT 1 ${base} AND m.opened_at IS NOT NULL)`;
  const link = (c.value ?? '').trim().toLowerCase();
  const clicked = link
    ? Prisma.sql`EXISTS (SELECT 1 ${base} AND EXISTS (SELECT 1 FROM campaign_workflow_clicks k WHERE k.message_id = m.id AND lower(k.url) LIKE ${`%${likeEscape(link)}%`}))`
    : Prisma.sql`EXISTS (SELECT 1 ${base} AND m.clicked_at IS NOT NULL)`;
  switch (c.op) {
    case 'opened':
      return opened;
    case 'not_opened':
      return Prisma.sql`NOT ${opened}`;
    case 'clicked':
      return clicked;
    case 'not_clicked':
      return Prisma.sql`NOT ${clicked}`;
    default:
      return Prisma.sql`FALSE`;
  }
}

/** One condition as SQL; anything that does not check out matches nobody. */
export function workflowConditionSql(raw: WorkflowCondition, now: Date): Prisma.Sql {
  const c = raw as unknown as Record<string, unknown>;
  if (c.field === 'event') {
    const key = typeof c.key === 'string' && EVENT_KEY_RE.test(c.key) ? c.key : null;
    if (!key) return Prisma.sql`FALSE`;
    return textCompare(Prisma.sql`btrim(coalesce(r.context -> 'event' -> 'properties' ->> ${key}, ''))`, String(c.op), typeof c.value === 'string' ? c.value.trim() : undefined);
  }
  if (c.field === 'activity') return activitySql(raw as Extract<WorkflowCondition, { field: 'activity' }>);
  const clean = cleanCondition(raw);
  return clean.ok ? conditionSql(clean.value, now) : Prisma.sql`FALSE`;
}

/** A condition list as SQL. An empty list matches nobody. */
export function conditionsSql(config: ConditionConfig, now: Date): Prisma.Sql {
  if (config.conditions.length === 0) return Prisma.sql`FALSE`;
  const parts = config.conditions.map((c) => Prisma.sql`(${workflowConditionSql(c, now)})`);
  return Prisma.sql`(${Prisma.join(parts, config.match === 'any' ? ' OR ' : ' AND ')})`;
}
