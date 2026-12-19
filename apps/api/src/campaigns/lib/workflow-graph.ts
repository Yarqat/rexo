import { cleanCondition, type SegmentCondition } from './segments';

/**
 * Workflows as data: the trigger, the step types and their settings, the
 * shape of the tree of steps, and the checks that tell an administrator
 * what to fix. Pure functions only, shared by the service (on save), the
 * engine (on every step) and the unit tests.
 *
 * The steps form a tree: the workflow's root step, then each step's `next`
 * outputs (next; yes/no; a/b/c/d) lead to one child each, or to nothing,
 * which ends the path. "Go to" steps and goal jumps are the only ways to
 * revisit a step, and the engine limits visits per step (the loop guard).
 */

export const STEP_TYPES = ['email', 'wait', 'branch', 'split', 'goal', 'end', 'tag', 'list', 'field', 'webhook', 'notify', 'workflow', 'goto'] as const;
export type StepType = (typeof STEP_TYPES)[number];

export const TRIGGER_TYPES = ['list_join', 'tag_added', 'field_changed', 'link_clicked', 'campaign_opened', 'date', 'event', 'manual'] as const;
export type TriggerType = (typeof TRIGGER_TYPES)[number];

export const DURATION_UNITS = ['minutes', 'hours', 'days', 'weeks'] as const;
export type DurationUnit = (typeof DURATION_UNITS)[number];
export const UNIT_MINUTES: Record<DurationUnit, number> = { minutes: 1, hours: 60, days: 1440, weeks: 10080 };

export const MAX_STEPS = 100;
export const MAX_WAIT_MINUTES = 366 * 1440;
export const MAX_ACTIVITY_DAYS = 90;
export const MAX_VISITS = 10;
export const MAX_SUBJECT = 200;
export const MAX_PREHEADER = 200;
export const MAX_HTML = 400_000;
export const MAX_TEXT = 100_000;
export const MAX_NOTIFY = 5_000;
export const MAX_TAG = 50;
export const FIELD_KEY_RE = /^[a-zA-Z][a-zA-Z0-9_-]{0,39}$/;
export const EVENT_NAME_RE = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,63}$/;
export const EVENT_KEY_RE = /^[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,63}$/;
export const CLOCK_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface WorkflowTrigger {
  type: TriggerType;
  includeImports?: boolean;
  tag?: string;
  field?: string;
  value?: string;
  campaignId?: string | null;
  url?: string;
  dateField?: string;
  offsetDays?: number;
  repeat?: 'yearly' | 'once';
  time?: string;
  eventName?: string;
}

export interface EmailConfig {
  subject: string;
  preheader: string;
  html: string;
  text: string;
}

export type WaitConfig =
  | { kind: 'duration'; amount: number; unit: DurationUnit }
  | { kind: 'weekday'; days: number[]; time: string }
  | { kind: 'date'; field: string; offsetDays: number; time: string }
  | { kind: 'activity'; activity: 'open' | 'click'; stepId: string; maxDays: number };

export type WorkflowCondition =
  | SegmentCondition
  | { field: 'event'; op: string; key: string; value?: string }
  | { field: 'activity'; op: 'opened' | 'not_opened' | 'clicked' | 'not_clicked'; stepId: string; value?: string };

export interface ConditionConfig {
  match: 'all' | 'any';
  conditions: WorkflowCondition[];
}

export interface SplitPath {
  key: string;
  label: string;
  percent: number;
}

export interface StepConfigs {
  email: EmailConfig;
  wait: WaitConfig;
  branch: ConditionConfig;
  split: { paths: SplitPath[] };
  goal: ConditionConfig & { ifNotMet: 'continue' | 'wait' };
  end: Record<string, never>;
  tag: { action: 'add' | 'remove'; tag: string };
  list: { action: 'add' | 'remove' | 'unsubscribe'; listId: string };
  field: { key: string; value: string };
  webhook: { url: string; allowInternal: boolean };
  notify: { to: string; subject: string; message: string };
  workflow: { workflowId: string; mode: 'start' | 'move' };
  goto: { stepId: string };
}

export interface WorkflowStep<T extends StepType = StepType> {
  id: string;
  type: T;
  name: string;
  config: StepConfigs[T];
  next: Record<string, string | null>;
}

export interface Graph {
  rootId: string | null;
  steps: WorkflowStep[];
}

export interface GraphProblem {
  stepId: string | null;
  message: string;
}

const SPLIT_KEYS = ['a', 'b', 'c', 'd'];

/** The outputs a step has, in display order. */
export function outputsOf(step: Pick<WorkflowStep, 'type' | 'config'>): string[] {
  switch (step.type) {
    case 'branch':
      return ['yes', 'no'];
    case 'wait':
      return (step.config as WaitConfig).kind === 'activity' ? ['yes', 'no'] : ['next'];
    case 'split':
      return ((step.config as StepConfigs['split']).paths ?? []).map((p) => p.key);
    case 'end':
    case 'goto':
      return [];
    case 'workflow':
      return (step.config as StepConfigs['workflow']).mode === 'move' ? [] : ['next'];
    default:
      return ['next'];
  }
}

// --- reading input -----------------------------------------------------------

type Raw = Record<string, unknown>;

function obj(value: unknown): Raw {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Raw) : {};
}

function str(value: unknown, max: number): string {
  return typeof value === 'string' ? value.slice(0, max) : typeof value === 'number' ? String(value).slice(0, max) : '';
}

function int(value: unknown, fallback: number, min: number, max: number): number {
  const n = typeof value === 'number' ? value : typeof value === 'string' && value.trim() !== '' ? Number(value) : NaN;
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.round(n)));
}

function oneOf<T extends string>(value: unknown, options: readonly T[], fallback: T): T {
  return typeof value === 'string' && (options as readonly string[]).includes(value) ? (value as T) : fallback;
}

export function isUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID_RE.test(value);
}

/** The trigger as stored: only the keys its type uses, with defaults. */
export function cleanTrigger(input: unknown): WorkflowTrigger {
  const raw = obj(input);
  const type = oneOf(raw.type, TRIGGER_TYPES, 'list_join');
  switch (type) {
    case 'list_join':
      return { type, includeImports: raw.includeImports === true };
    case 'tag_added':
      return { type, tag: str(raw.tag, MAX_TAG).trim() };
    case 'field_changed':
      return { type, field: str(raw.field, 40).trim(), value: str(raw.value, 500).trim() };
    case 'link_clicked':
      return { type, campaignId: isUuid(raw.campaignId) ? raw.campaignId.toLowerCase() : null, url: str(raw.url, 500).trim() };
    case 'campaign_opened':
      return { type, campaignId: isUuid(raw.campaignId) ? raw.campaignId.toLowerCase() : null };
    case 'date':
      return {
        type,
        dateField: str(raw.dateField, 40).trim(),
        offsetDays: int(raw.offsetDays, 0, -365, 365),
        repeat: oneOf(raw.repeat, ['yearly', 'once'] as const, 'yearly'),
        time: CLOCK_RE.test(str(raw.time, 5)) ? str(raw.time, 5) : '09:00',
      };
    case 'event':
      return { type, eventName: str(raw.eventName, 64).trim() };
    case 'manual':
      return { type };
  }
}

function cleanConditions(raw: Raw): ConditionConfig {
  const list = Array.isArray(raw.conditions) ? raw.conditions.slice(0, 20) : [];
  return {
    match: oneOf(raw.match, ['all', 'any'] as const, 'all'),
    // Kept as given (only trimmed to objects); checked by conditionProblem.
    conditions: list.filter((c): c is Raw => Boolean(c) && typeof c === 'object' && !Array.isArray(c)).map((c) => c as unknown as WorkflowCondition),
  };
}

/** One step's settings as stored: only known keys, of the right kinds. */
export function cleanConfig(type: StepType, input: unknown): StepConfigs[StepType] {
  const raw = obj(input);
  switch (type) {
    case 'email':
      return { subject: str(raw.subject, MAX_SUBJECT), preheader: str(raw.preheader, MAX_PREHEADER), html: str(raw.html, MAX_HTML), text: str(raw.text, MAX_TEXT) };
    case 'wait': {
      const kind = oneOf(raw.kind, ['duration', 'weekday', 'date', 'activity'] as const, 'duration');
      if (kind === 'duration') return { kind, amount: int(raw.amount, 1, 0, 1_000_000), unit: oneOf(raw.unit, DURATION_UNITS, 'days') };
      if (kind === 'weekday') {
        const days = Array.isArray(raw.days) ? [...new Set(raw.days.filter((d): d is number => Number.isInteger(d) && d >= 0 && d <= 6))].sort((a, b) => a - b) : [];
        return { kind, days, time: str(raw.time, 5) };
      }
      if (kind === 'date') return { kind, field: str(raw.field, 40).trim(), offsetDays: int(raw.offsetDays, 0, -365, 365), time: str(raw.time, 5) };
      return { kind, activity: oneOf(raw.activity, ['open', 'click'] as const, 'click'), stepId: isUuid(raw.stepId) ? raw.stepId.toLowerCase() : '', maxDays: int(raw.maxDays, 3, 0, 10_000) };
    }
    case 'branch':
      return cleanConditions(raw);
    case 'goal':
      return { ...cleanConditions(raw), ifNotMet: oneOf(raw.ifNotMet, ['continue', 'wait'] as const, 'continue') };
    case 'split': {
      const paths = Array.isArray(raw.paths) ? raw.paths.slice(0, 4) : [];
      return {
        paths: paths.map((p, i) => {
          const r = obj(p);
          return { key: SPLIT_KEYS[i] as string, label: str(r.label, 40).trim(), percent: int(r.percent, 0, 0, 100) };
        }),
      };
    }
    case 'end':
      return {};
    case 'tag':
      return { action: oneOf(raw.action, ['add', 'remove'] as const, 'add'), tag: str(raw.tag, MAX_TAG).trim() };
    case 'list':
      return { action: oneOf(raw.action, ['add', 'remove', 'unsubscribe'] as const, 'add'), listId: isUuid(raw.listId) ? raw.listId.toLowerCase() : '' };
    case 'field':
      return { key: str(raw.key, 40).trim(), value: str(raw.value, 500) };
    case 'webhook':
      return { url: str(raw.url, 2000).trim(), allowInternal: raw.allowInternal === true };
    case 'notify':
      return { to: str(raw.to, 320).trim().toLowerCase(), subject: str(raw.subject, MAX_SUBJECT), message: str(raw.message, MAX_NOTIFY) };
    case 'workflow':
      return { workflowId: isUuid(raw.workflowId) ? raw.workflowId.toLowerCase() : '', mode: oneOf(raw.mode, ['start', 'move'] as const, 'start') };
    case 'goto':
      return { stepId: isUuid(raw.stepId) ? raw.stepId.toLowerCase() : '' };
  }
}

/**
 * Reads a graph sent by a client. Returns the clean graph, or a message
 * saying why its shape cannot be accepted at all (those are never saved,
 * draft or not). Settings that are merely incomplete are not errors here;
 * see graphProblems.
 */
export function readGraph(rootId: unknown, input: unknown): { ok: true; graph: Graph } | { ok: false; message: string } {
  if (!Array.isArray(input)) return { ok: false, message: 'Send the steps as a list.' };
  if (input.length > MAX_STEPS) return { ok: false, message: `A workflow has at most ${MAX_STEPS} steps.` };
  const steps: WorkflowStep[] = [];
  const ids = new Set<string>();
  for (const item of input) {
    const raw = obj(item);
    if (!isUuid(raw.id)) return { ok: false, message: 'Every step needs an id (a UUID).' };
    const id = raw.id.toLowerCase();
    if (ids.has(id)) return { ok: false, message: 'Two steps have the same id.' };
    ids.add(id);
    if (typeof raw.type !== 'string' || !(STEP_TYPES as readonly string[]).includes(raw.type)) return { ok: false, message: `A step has an unknown type.` };
    const type = raw.type as StepType;
    const config = cleanConfig(type, raw.config);
    const step: WorkflowStep = { id, type, name: str(raw.name, 80).trim(), config, next: {} };
    const next = obj(raw.next);
    for (const key of outputsOf(step)) {
      const target = next[key];
      step.next[key] = isUuid(target) ? target.toLowerCase() : null;
    }
    steps.push(step);
  }
  const root = rootId === null || rootId === undefined || rootId === '' ? null : isUuid(rootId) ? rootId.toLowerCase() : 'bad';
  if (root === 'bad' || (root !== null && !ids.has(root))) return { ok: false, message: 'The first step is not one of the steps.' };
  if (root === null && steps.length > 0) return { ok: false, message: 'Say which step comes first.' };
  const structural = structureProblem({ rootId: root, steps });
  if (structural) return { ok: false, message: structural };
  return { ok: true, graph: { rootId: root, steps } };
}

/** Why the steps do not form one tree from the root, or null when they do. */
export function structureProblem(graph: Graph): string | null {
  const byId = new Map(graph.steps.map((s) => [s.id, s]));
  const parents = new Map<string, number>();
  for (const step of graph.steps) {
    for (const target of Object.values(step.next)) {
      if (target === null) continue;
      if (!byId.has(target)) return 'A step leads to a step that does not exist.';
      if (target === step.id) return 'A step cannot lead to itself. Use a "Go to" step to repeat steps.';
      if (target === graph.rootId) return 'No step can lead back to the first step. Use a "Go to" step to repeat steps.';
      parents.set(target, (parents.get(target) ?? 0) + 1);
    }
  }
  for (const [id, count] of parents) if (count > 1 && byId.has(id)) return 'Two steps lead to the same step. Each step follows exactly one other; use a "Go to" step to join paths.';
  // Everything must be reachable from the root, which also rules out cycles
  // (a cycle with one parent per step cannot be reached from a root outside it).
  const seen = new Set<string>();
  const stack = graph.rootId ? [graph.rootId] : [];
  while (stack.length) {
    const id = stack.pop() as string;
    if (seen.has(id)) return 'The steps go round in a circle. Use a "Go to" step to repeat steps.';
    seen.add(id);
    for (const target of Object.values(byId.get(id)?.next ?? {})) if (target) stack.push(target);
  }
  if (seen.size !== graph.steps.length) return 'Some steps are not connected to the rest. Delete them or connect them.';
  return null;
}

// --- walking the tree --------------------------------------------------------------

/** Parent of each step (by id). */
export function parentsOf(graph: Graph): Map<string, string> {
  const out = new Map<string, string>();
  for (const step of graph.steps) for (const target of Object.values(step.next)) if (target) out.set(target, step.id);
  return out;
}

/** Steps above `stepId` on its path, nearest first. */
export function ancestorsOf(graph: Graph, stepId: string, parents = parentsOf(graph)): string[] {
  const out: string[] = [];
  let current = parents.get(stepId);
  while (current && !out.includes(current)) {
    out.push(current);
    current = parents.get(current);
  }
  return out;
}

/** `stepId` and every step below it. */
export function subtreeOf(graph: Graph, stepId: string): Set<string> {
  const byId = new Map(graph.steps.map((s) => [s.id, s]));
  const out = new Set<string>();
  const stack = [stepId];
  while (stack.length) {
    const id = stack.pop() as string;
    if (out.has(id)) continue;
    out.add(id);
    for (const target of Object.values(byId.get(id)?.next ?? {})) if (target) stack.push(target);
  }
  return out;
}

/** Which output a split takes for a random number in [0, 1). */
export function pickPath(paths: SplitPath[], random: number): string | null {
  const total = paths.reduce((sum, p) => sum + p.percent, 0);
  if (total <= 0) return paths[0]?.key ?? null;
  let point = random * total;
  for (const p of paths) {
    if (point < p.percent) return p.key;
    point -= p.percent;
  }
  return paths.at(-1)?.key ?? null;
}

export function durationMinutes(config: { amount: number; unit: DurationUnit }): number {
  return config.amount * UNIT_MINUTES[config.unit];
}

// --- what to fix ----------------------------------------------------------------------

/** What the checks need to know about the workflow and its organisation. */
export interface CheckContext {
  workflowId: string;
  listId: string;
  hasSender: boolean;
  /** Lists, workflows and campaigns of the same organisation. */
  listIds: Set<string>;
  workflowIds: Set<string>;
  campaignIds: Set<string>;
  /** The organisation's own domain names, lower case. */
  domains: string[];
  /** Problems from checks that need the network or other services, by step id. */
  extra?: GraphProblem[];
}

function conditionProblem(raw: unknown, graph: Graph, stepId: string, ancestors: string[], position: number): string | null {
  const c = obj(raw);
  const label = `Condition ${position}`;
  if (c.field === 'event') {
    if (typeof c.key !== 'string' || !EVENT_KEY_RE.test(c.key)) return `${label}: enter the name of the event property.`;
    if (!['is', 'is_not', 'contains', 'is_empty', 'is_not_empty'].includes(String(c.op))) return `${label}: choose how to compare the property.`;
    if (!['is_empty', 'is_not_empty'].includes(String(c.op)) && !str(c.value, 200).trim()) return `${label}: enter the value to compare with.`;
    return null;
  }
  if (c.field === 'activity') {
    if (!['opened', 'not_opened', 'clicked', 'not_clicked'].includes(String(c.op))) return `${label}: choose opened or clicked.`;
    const target = graph.steps.find((s) => s.id === c.stepId);
    if (!target || target.type !== 'email' || !ancestors.includes(target.id)) return `${label}: choose an email step above this one.`;
    return null;
  }
  const result = cleanCondition(c);
  void stepId;
  return result.ok ? null : `${label}: ${result.message}`;
}

/** Checks one condition list; the messages name the condition by position. */
function conditionsProblems(config: ConditionConfig, graph: Graph, step: WorkflowStep, ancestors: string[]): string[] {
  if (config.conditions.length === 0) return ['Add at least one condition.'];
  return config.conditions.map((c, i) => conditionProblem(c, graph, step.id, ancestors, i + 1)).filter((m): m is string => m !== null);
}

/** Problems with the trigger, in plain words. */
export function triggerProblems(trigger: WorkflowTrigger, ctx: Pick<CheckContext, 'campaignIds'>): string[] {
  const out: string[] = [];
  switch (trigger.type) {
    case 'tag_added':
      if (!trigger.tag) out.push('Choose the tag that starts the workflow.');
      break;
    case 'field_changed':
      if (!trigger.field || !FIELD_KEY_RE.test(trigger.field)) out.push('Choose the field that starts the workflow.');
      break;
    case 'link_clicked':
    case 'campaign_opened':
      if (trigger.campaignId && !ctx.campaignIds.has(trigger.campaignId)) out.push('The campaign of the trigger no longer exists. Choose another, or any campaign.');
      break;
    case 'date':
      if (!trigger.dateField || !FIELD_KEY_RE.test(trigger.dateField)) out.push('Choose the field that holds the date.');
      if (!trigger.time || !CLOCK_RE.test(trigger.time)) out.push('Choose the time of day, such as 09:00.');
      break;
    case 'event':
      if (!trigger.eventName || !EVENT_NAME_RE.test(trigger.eventName)) out.push('Enter the event name: letters, digits, dots, dashes or underscores.');
      break;
    default:
      break;
  }
  return out;
}

/** One step's problems. */
export function stepProblems(step: WorkflowStep, graph: Graph, ctx: CheckContext, ancestors: string[]): string[] {
  const out: string[] = [];
  switch (step.type) {
    case 'email': {
      const c = step.config as EmailConfig;
      if (!c.subject.trim()) out.push('This email has no subject.');
      if (!c.html.trim() && !c.text.trim()) out.push('This email has no message.');
      break;
    }
    case 'wait': {
      const c = step.config as WaitConfig;
      if (c.kind === 'duration') {
        const minutes = durationMinutes(c);
        if (minutes < 1) out.push('Wait at least one minute.');
        if (minutes > MAX_WAIT_MINUTES) out.push('Wait at most a year.');
      } else if (c.kind === 'weekday') {
        if (!CLOCK_RE.test(c.time)) out.push('Choose the time to wait until, such as 09:00.');
      } else if (c.kind === 'date') {
        if (!FIELD_KEY_RE.test(c.field)) out.push('Choose the field that holds the date.');
        if (!CLOCK_RE.test(c.time)) out.push('Choose the time of day, such as 09:00.');
      } else {
        const target = graph.steps.find((s) => s.id === c.stepId);
        if (!target || target.type !== 'email' || !ancestors.includes(target.id)) out.push('Choose an email step above this one to wait for.');
        if (c.maxDays < 1 || c.maxDays > MAX_ACTIVITY_DAYS) out.push(`Wait from 1 to ${MAX_ACTIVITY_DAYS} days at most.`);
      }
      break;
    }
    case 'branch':
    case 'goal':
      out.push(...conditionsProblems(step.config as ConditionConfig, graph, step, ancestors));
      break;
    case 'split': {
      const paths = (step.config as StepConfigs['split']).paths;
      if (paths.length < 2) out.push('A split needs at least two paths.');
      if (paths.some((p) => p.percent < 1 || p.percent > 99)) out.push('Give each path from 1 to 99 percent.');
      else if (paths.reduce((sum, p) => sum + p.percent, 0) !== 100) out.push('The paths must add up to 100 percent.');
      break;
    }
    case 'tag':
      if (!(step.config as StepConfigs['tag']).tag) out.push('Choose the tag.');
      break;
    case 'list': {
      const c = step.config as StepConfigs['list'];
      if (!c.listId || !ctx.listIds.has(c.listId)) out.push('Choose a list of this organisation.');
      else if (c.action === 'add' && c.listId === ctx.listId) out.push('Everyone in this workflow is already on its list. Choose another list.');
      break;
    }
    case 'field':
      if (!FIELD_KEY_RE.test((step.config as StepConfigs['field']).key)) out.push('Choose the field to change: letters, digits, _ or -, starting with a letter.');
      break;
    case 'webhook': {
      const url = (step.config as StepConfigs['webhook']).url;
      let parsed: URL | null;
      try {
        parsed = new URL(url);
      } catch {
        parsed = null;
      }
      if (!parsed || parsed.protocol !== 'https:' || parsed.username || parsed.password) out.push('Enter a web address that starts with https://, without a user name or password.');
      break;
    }
    case 'notify': {
      const c = step.config as StepConfigs['notify'];
      const domain = c.to.includes('@') ? c.to.split('@').pop() ?? '' : '';
      if (!/^[^\s@]+@[^\s@]+$/.test(c.to)) out.push('Enter the team member’s email address.');
      else if (!ctx.domains.includes(domain)) out.push('Notifications only go to addresses on this organisation’s own domains.');
      if (!c.subject.trim()) out.push('This notification has no subject.');
      break;
    }
    case 'workflow': {
      const c = step.config as StepConfigs['workflow'];
      if (!c.workflowId || c.workflowId === ctx.workflowId || !ctx.workflowIds.has(c.workflowId)) out.push('Choose another workflow of this organisation.');
      break;
    }
    case 'goto': {
      const c = step.config as StepConfigs['goto'];
      if (!c.stepId || c.stepId === step.id || !graph.steps.some((s) => s.id === c.stepId)) out.push('Choose the step to go to.');
      break;
    }
    default:
      break;
  }
  return out;
}

/** Everything that stops the workflow from being turned on, in plain words. */
export function graphProblems(trigger: WorkflowTrigger, graph: Graph, ctx: CheckContext): GraphProblem[] {
  const out: GraphProblem[] = triggerProblems(trigger, ctx).map((message) => ({ stepId: null, message }));
  if (graph.steps.length === 0) out.push({ stepId: null, message: 'Add at least one step.' });
  const parents = parentsOf(graph);
  if (graph.steps.some((s) => s.type === 'email') && !ctx.hasSender) {
    out.push({ stepId: null, message: 'Choose a sending domain and a from address in the settings: this workflow sends email.' });
  }
  for (const step of graph.steps) {
    for (const message of stepProblems(step, graph, ctx, ancestorsOf(graph, step.id, parents))) out.push({ stepId: step.id, message });
  }
  for (const p of ctx.extra ?? []) out.push(p);
  return out;
}

// --- describing -------------------------------------------------------------------------

/** The trigger in plain words, for lists and the activity log. */
export function describeTrigger(trigger: WorkflowTrigger, names: { list?: string; campaign?: string | null } = {}): string {
  switch (trigger.type) {
    case 'list_join':
      return `Joins ${names.list ?? 'the list'}${trigger.includeImports ? ' (imports included)' : ''}`;
    case 'tag_added':
      return trigger.tag ? `Gets the tag ${trigger.tag}` : 'Gets a tag';
    case 'field_changed':
      return trigger.field ? (trigger.value ? `${trigger.field} becomes ${trigger.value}` : `${trigger.field} changes`) : 'A field changes';
    case 'link_clicked':
      return `Clicks a link in ${names.campaign ?? (trigger.campaignId ? 'a campaign' : 'any campaign')}`;
    case 'campaign_opened':
      return `Opens ${names.campaign ?? (trigger.campaignId ? 'a campaign' : 'any campaign')}`;
    case 'date': {
      const n = Math.abs(trigger.offsetDays ?? 0);
      const when = n === 0 ? 'On' : `${n} day${n === 1 ? '' : 's'} ${(trigger.offsetDays ?? 0) < 0 ? 'before' : 'after'}`;
      return `${when} the date in ${trigger.dateField || 'a field'}${trigger.repeat === 'once' ? '' : ', every year'}`;
    }
    case 'event':
      return trigger.eventName ? `The event ${trigger.eventName} is posted` : 'An event is posted';
    case 'manual':
      return 'Added by hand';
  }
}

/** A step in a few words, for reports and the activity log. */
export function describeStep(step: Pick<WorkflowStep, 'type' | 'config' | 'name'>): string {
  if (step.name) return step.name;
  switch (step.type) {
    case 'email':
      return (step.config as EmailConfig).subject || 'Email without a subject';
    case 'wait': {
      const c = step.config as WaitConfig;
      if (c.kind === 'duration') return `Wait ${c.amount} ${c.amount === 1 ? c.unit.slice(0, -1) : c.unit}`;
      if (c.kind === 'weekday') return `Wait until ${c.time}`;
      if (c.kind === 'date') return `Wait until the date in ${c.field}`;
      return `Wait for ${c.activity === 'open' ? 'an open' : 'a click'}, at most ${c.maxDays} days`;
    }
    case 'branch':
      return 'If/else';
    case 'split':
      return `Random split ${(step.config as StepConfigs['split']).paths.map((p) => `${p.percent}%`).join(' / ')}`;
    case 'goal':
      return 'Goal';
    case 'end':
      return 'End';
    case 'tag': {
      const c = step.config as StepConfigs['tag'];
      return `${c.action === 'add' ? 'Add' : 'Remove'} tag ${c.tag}`;
    }
    case 'list': {
      const c = step.config as StepConfigs['list'];
      return c.action === 'add' ? 'Add to a list' : c.action === 'remove' ? 'Remove from a list' : 'Unsubscribe from a list';
    }
    case 'field':
      return `Set ${(step.config as StepConfigs['field']).key}`;
    case 'webhook':
      return 'Send a webhook';
    case 'notify':
      return `Notify ${(step.config as StepConfigs['notify']).to}`;
    case 'workflow':
      return (step.config as StepConfigs['workflow']).mode === 'move' ? 'Move to another workflow' : 'Start another workflow';
    case 'goto':
      return 'Go to another step';
  }
}
