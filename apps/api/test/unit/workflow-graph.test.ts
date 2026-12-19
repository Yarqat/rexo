import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  ancestorsOf,
  type CheckContext,
  cleanTrigger,
  describeStep,
  describeTrigger,
  graphProblems,
  outputsOf,
  pickPath,
  readGraph,
  subtreeOf,
} from '../../src/campaigns/lib/workflow-graph';
import { workflowTemplates } from '../../src/campaigns/lib/workflow-templates';
import { addDays, dateTriggerTarget, fieldDate, waitUntil, zonedInstant } from '../../src/campaigns/lib/workflow-time';
import { contextFields, withPreheader } from '../../src/campaigns/workflows.engine';

type Raw = { id: string; type: string; name?: string; config: Record<string, unknown>; next: Record<string, string | null> };

const raw = (type: string, config: Record<string, unknown> = {}, next: Record<string, string | null> = {}): Raw => ({ id: randomUUID(), type, config, next });
const mail = (subject = 'Hello') => raw('email', { subject, html: '<p>Hi</p>' });

function ctx(over: Partial<CheckContext> = {}): CheckContext {
  return {
    workflowId: 'w0000000-0000-4000-8000-000000000000',
    listId: '11111111-1111-4111-8111-111111111111',
    hasSender: true,
    listIds: new Set(['11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222']),
    workflowIds: new Set(['33333333-3333-4333-8333-333333333333']),
    campaignIds: new Set(),
    domains: ['example.org'],
    ...over,
  };
}

function graph(rootId: string | null, steps: Raw[]) {
  const read = readGraph(rootId, steps);
  if (!read.ok) throw new Error(read.message);
  return read.graph;
}

describe('workflow graphs: shape', () => {
  it('accepts a tree and fills in missing outputs as path ends', () => {
    const a = mail();
    const b = raw('branch', { match: 'all', conditions: [{ field: 'tag', op: 'has', value: 'vip' }] });
    const c = mail('Yes');
    a.next = { next: b.id };
    b.next = { yes: c.id };
    const g = graph(a.id, [a, b, c]);
    expect(g.steps.find((s) => s.id === b.id)?.next).toEqual({ yes: c.id, no: null });
    expect(g.steps.find((s) => s.id === c.id)?.next).toEqual({ next: null });
  });

  it('drops outputs a step does not have', () => {
    const end = raw('end', {}, { next: randomUUID() });
    expect(graph(end.id, [end]).steps[0]?.next).toEqual({});
  });

  it('refuses cycles, shared children, loops to the root, orphans and unknown targets', () => {
    const a = mail();
    const b = mail();
    a.next = { next: b.id };
    b.next = { next: a.id };
    expect(readGraph(a.id, [a, b])).toMatchObject({ ok: false, message: expect.stringMatching(/first step/) });
    const c = mail();
    const d = raw('branch', { conditions: [] });
    const e = mail();
    d.next = { yes: e.id, no: e.id };
    c.next = { next: d.id };
    expect(readGraph(c.id, [c, d, e])).toMatchObject({ ok: false, message: expect.stringMatching(/same step/) });
    const f = mail();
    const lonely = mail();
    expect(readGraph(f.id, [f, lonely])).toMatchObject({ ok: false, message: expect.stringMatching(/not connected/) });
    const g = mail();
    g.next = { next: randomUUID() };
    expect(readGraph(g.id, [g])).toMatchObject({ ok: false, message: expect.stringMatching(/does not exist/) });
    const self = mail();
    self.next = { next: self.id };
    expect(readGraph(self.id, [self]).ok).toBe(false);
    // Three steps in a circle below the root, each with one parent.
    const r = mail();
    const x = mail();
    const y = mail();
    const z = mail();
    x.next = { next: y.id };
    y.next = { next: z.id };
    z.next = { next: x.id };
    expect(readGraph(r.id, [r, x, y, z]).ok).toBe(false);
  });

  it('refuses bad ids, duplicates, unknown types, too many steps and a missing first step', () => {
    expect(readGraph(null, [{ id: 'nope', type: 'email', config: {}, next: {} }]).ok).toBe(false);
    const a = mail();
    expect(readGraph(a.id, [a, { ...a }])).toMatchObject({ ok: false, message: expect.stringMatching(/same id/) });
    expect(readGraph(a.id, [{ ...a, type: 'rocket' }]).ok).toBe(false);
    expect(readGraph(null, [a])).toMatchObject({ ok: false, message: expect.stringMatching(/comes first/) });
    expect(readGraph(null, []).ok).toBe(true);
    const many = Array.from({ length: 101 }, () => mail());
    expect(readGraph(many[0]?.id, many)).toMatchObject({ ok: false, message: expect.stringMatching(/at most 100/) });
  });

  it('knows each step type’s outputs', () => {
    expect(outputsOf({ type: 'branch', config: {} })).toEqual(['yes', 'no']);
    expect(outputsOf({ type: 'wait', config: { kind: 'activity' } as never })).toEqual(['yes', 'no']);
    expect(outputsOf({ type: 'wait', config: { kind: 'duration' } as never })).toEqual(['next']);
    expect(outputsOf({ type: 'split', config: { paths: [{ key: 'a' }, { key: 'b' }, { key: 'c' }] } as never })).toEqual(['a', 'b', 'c']);
    expect(outputsOf({ type: 'workflow', config: { mode: 'move' } as never })).toEqual([]);
    expect(outputsOf({ type: 'workflow', config: { mode: 'start' } as never })).toEqual(['next']);
    expect(outputsOf({ type: 'goto', config: {} })).toEqual([]);
    expect(outputsOf({ type: 'end', config: {} })).toEqual([]);
  });

  it('walks up and down the tree', () => {
    const a = mail();
    const b = raw('branch', { conditions: [] });
    const c = mail();
    const d = mail();
    a.next = { next: b.id };
    b.next = { yes: c.id, no: d.id };
    const g = graph(a.id, [a, b, c, d]);
    expect(ancestorsOf(g, c.id)).toEqual([b.id, a.id]);
    expect([...subtreeOf(g, b.id)].sort()).toEqual([b.id, c.id, d.id].sort());
  });
});

describe('workflow graphs: problems in plain words', () => {
  it('names what each step is missing', () => {
    const empty = raw('email', { subject: ' ', html: '' });
    const w = raw('wait', { kind: 'duration', amount: 0, unit: 'minutes' });
    const split = raw('split', { paths: [{ percent: 70 }, { percent: 20 }] });
    const t = raw('tag', { tag: '' });
    const l = raw('list', { action: 'add', listId: '11111111-1111-4111-8111-111111111111' });
    const f = raw('field', { key: '9bad' });
    const h = raw('webhook', { url: 'http://insecure.example.com' });
    const n = raw('notify', { to: 'boss@elsewhere.example', subject: '' });
    const wf = raw('workflow', { workflowId: 'w0000000-0000-4000-8000-000000000000' });
    const go = raw('goto', { stepId: '' });
    const chain = [empty, w, split, t, l, f, h, n, wf, go];
    chain.forEach((s, i) => {
      const next = chain[i + 1];
      if (s.type === 'split') s.next = { a: next?.id ?? null, b: null };
      else if (s.type !== 'goto') s.next = { next: next?.id ?? null };
    });
    const problems = graphProblems(cleanTrigger({ type: 'list_join' }), graph(empty.id, chain), ctx({ hasSender: false })).map((p) => p.message);
    expect(problems).toEqual([
      'Choose a sending domain and a from address in the settings: this workflow sends email.',
      'This email has no subject.',
      'This email has no message.',
      'Wait at least one minute.',
      'The paths must add up to 100 percent.',
      'Choose the tag.',
      'Everyone in this workflow is already on its list. Choose another list.',
      'Choose the field to change: letters, digits, _ or -, starting with a letter.',
      'Enter a web address that starts with https://, without a user name or password.',
      'Notifications only go to addresses on this organisation’s own domains.',
      'This notification has no subject.',
      'Choose another workflow of this organisation.',
      'Choose the step to go to.',
    ]);
  });

  it('checks that activity waits and conditions look at an email above them', () => {
    const later = mail('Later');
    const w = raw('wait', { kind: 'activity', activity: 'click', stepId: later.id, maxDays: 3 });
    w.next = { yes: later.id, no: null };
    const p1 = graphProblems(cleanTrigger({ type: 'manual' }), graph(w.id, [w, later]), ctx()).map((p) => p.message);
    expect(p1).toEqual(['Choose an email step above this one to wait for.']);
    const first = mail('First');
    const b = raw('branch', { match: 'any', conditions: [{ field: 'activity', op: 'clicked', stepId: first.id }, { field: 'event', op: 'is', key: 'plan' }, { field: 'nope', op: 'x' }] });
    first.next = { next: b.id };
    const p2 = graphProblems(cleanTrigger({ type: 'manual' }), graph(first.id, [first, b]), ctx()).map((p) => p.message);
    expect(p2).toEqual(['Condition 2: enter the value to compare with.', 'Condition 3: Choose what the condition looks at.']);
  });

  it('checks the trigger', () => {
    const one = [mail()];
    const problems = (trigger: Record<string, unknown>) => graphProblems(cleanTrigger(trigger), graph(one[0]!.id, one), ctx()).map((p) => p.message);
    expect(problems({ type: 'tag_added' })).toEqual(['Choose the tag that starts the workflow.']);
    expect(problems({ type: 'field_changed', field: '' })).toEqual(['Choose the field that starts the workflow.']);
    expect(problems({ type: 'date', dateField: 'birthday', time: '25:00' })).toEqual([]);
    expect(problems({ type: 'event', eventName: 'bad name' })).toEqual(['Enter the event name: letters, digits, dots, dashes or underscores.']);
    expect(problems({ type: 'link_clicked', campaignId: randomUUID() })).toEqual(['The campaign of the trigger no longer exists. Choose another, or any campaign.']);
    expect(problems({ type: 'link_clicked', campaignId: null })).toEqual([]);
    expect(graphProblems(cleanTrigger({ type: 'list_join' }), { rootId: null, steps: [] }, ctx()).map((p) => p.message)).toEqual(['Add at least one step.']);
  });

  it('keeps only the trigger keys its type uses, with defaults', () => {
    expect(cleanTrigger({ type: 'date', dateField: 'birthday' })).toEqual({ type: 'date', dateField: 'birthday', offsetDays: 0, repeat: 'yearly', time: '09:00' });
    expect(cleanTrigger({ type: 'rocket' })).toEqual({ type: 'list_join', includeImports: false });
    expect(cleanTrigger({ type: 'tag_added', tag: '  vip ', extra: 1 })).toEqual({ type: 'tag_added', tag: 'vip' });
  });

  it('describes triggers and steps', () => {
    expect(describeTrigger({ type: 'list_join', includeImports: true }, { list: 'News' })).toBe('Joins News (imports included)');
    expect(describeTrigger({ type: 'date', dateField: 'birthday', offsetDays: -3, repeat: 'yearly' })).toBe('3 days before the date in birthday, every year');
    expect(describeTrigger({ type: 'field_changed', field: 'plan', value: 'pro' })).toBe('plan becomes pro');
    expect(describeStep({ type: 'wait', name: '', config: { kind: 'duration', amount: 1, unit: 'days' } })).toBe('Wait 1 day');
    expect(describeStep({ type: 'split', name: '', config: { paths: [{ key: 'a', label: '', percent: 30 }, { key: 'b', label: '', percent: 70 }] } })).toBe('Random split 30% / 70%');
    expect(describeStep({ type: 'email', name: 'Named', config: { subject: 'x', preheader: '', html: '', text: '' } })).toBe('Named');
  });

  it('ships templates that are valid trees without problems', () => {
    for (const t of workflowTemplates()) {
      const read = readGraph(t.rootId, t.steps);
      expect(read.ok, t.key).toBe(true);
      if (read.ok) expect(graphProblems(t.trigger, read.graph, ctx()).filter((p) => p.stepId), t.key).toEqual([]);
    }
  });
});

describe('workflow traversal helpers', () => {
  it('picks split paths in proportion', () => {
    const paths = [
      { key: 'a', label: '', percent: 20 },
      { key: 'b', label: '', percent: 80 },
    ];
    expect(pickPath(paths, 0)).toBe('a');
    expect(pickPath(paths, 0.199)).toBe('a');
    expect(pickPath(paths, 0.2)).toBe('b');
    expect(pickPath(paths, 0.999)).toBe('b');
    const counts = { a: 0, b: 0 };
    for (let i = 0; i < 10_000; i += 1) counts[pickPath(paths, Math.random()) as 'a' | 'b'] += 1;
    expect(counts.a).toBeGreaterThan(1700);
    expect(counts.a).toBeLessThan(2300);
  });

  it('works out waits on the local clock, across summer time', () => {
    const london = 'Europe/London';
    // Wednesday 6 March 2030, noon: the next Monday at 10:00 (still winter time).
    expect(waitUntil({ kind: 'weekday', days: [1], time: '10:00' }, new Date('2030-03-06T12:00:00Z'), london)?.toISOString()).toBe('2030-03-11T10:00:00.000Z');
    // After the clocks go forward on 31 March, 10:00 London is 09:00 UTC.
    expect(waitUntil({ kind: 'weekday', days: [1], time: '10:00' }, new Date('2030-03-27T12:00:00Z'), london)?.toISOString()).toBe('2030-04-01T09:00:00.000Z');
    // Any day: later the same day if the time has not passed.
    expect(waitUntil({ kind: 'weekday', days: [], time: '18:00' }, new Date('2030-03-06T12:00:00Z'), london)?.toISOString()).toBe('2030-03-06T18:00:00.000Z');
    expect(waitUntil({ kind: 'duration', amount: 2, unit: 'weeks' }, new Date('2030-03-06T12:00:00Z'), london)?.toISOString()).toBe('2030-03-20T12:00:00.000Z');
    expect(waitUntil({ kind: 'date', field: 'renewal', offsetDays: -7, time: '09:00' }, new Date('2030-01-01T00:00:00Z'), 'America/New_York', { renewal: '2030-07-10' })?.toISOString()).toBe(
      '2030-07-03T13:00:00.000Z',
    );
    expect(waitUntil({ kind: 'date', field: 'renewal', offsetDays: 0, time: '09:00' }, new Date(), london, { renewal: 'next week' })).toBeNull();
    // 01:30 does not exist that night in London: it is read as 02:30 summer time.
    expect(zonedInstant('2030-03-31', 90, london).toISOString()).toBe('2030-03-31T01:30:00.000Z');
    expect(zonedInstant('2030-07-01', 600, london).toISOString()).toBe('2030-07-01T09:00:00.000Z');
  });

  it('finds the date a date trigger looks for, with 29 February in other years', () => {
    expect(dateTriggerTarget('2030-03-11', -3)).toEqual({ full: '2030-03-14', monthDay: '03-14', alsoLeapDay: false });
    expect(dateTriggerTarget('2030-03-17', 3)).toEqual({ full: '2030-03-14', monthDay: '03-14', alsoLeapDay: false });
    expect(dateTriggerTarget('2031-02-28', 0).alsoLeapDay).toBe(true);
    expect(dateTriggerTarget('2032-02-28', 0).alsoLeapDay).toBe(false);
    expect(addDays('2030-12-31', 1)).toBe('2031-01-01');
    expect(fieldDate('1990-02-30')).toBeNull();
    expect(fieldDate('1990-05-14T10:00:00Z')).toBe('1990-05-14');
  });

  it('puts a hidden preheader at the start of the body and event properties into merge fields', () => {
    const html = withPreheader('<html><body class="x"><p>Hi</p></body></html>', 'Short <note>');
    expect(html).toMatch(/^<html><body class="x"><div style="display:none[^>]*>Short &lt;note&gt;/);
    expect(withPreheader('<p>Hi</p>', '')).toBe('<p>Hi</p>');
    expect(contextFields({ event: { name: 'signed_up', properties: { plan: 'pro', seats: 3, nested: { no: 1 } } } })).toEqual({ 'event.name': 'signed_up', 'event.plan': 'pro', 'event.seats': '3' });
    expect(contextFields({})).toEqual({});
  });
});
