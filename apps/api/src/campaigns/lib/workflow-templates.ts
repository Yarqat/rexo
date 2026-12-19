import { randomUUID } from 'node:crypto';
import type { Graph, WorkflowStep, WorkflowTrigger } from './workflow-graph';

/**
 * Starting points for new workflows. Each call makes fresh step ids. The
 * messages are short drafts to be rewritten; nothing here sends until the
 * workflow is turned on.
 *
 * There is deliberately no "finish signing up" reminder: people who have
 * not confirmed their address have not agreed to receive mail, so Rexo
 * never writes to them beyond the one confirmation message.
 */

export interface WorkflowTemplate {
  key: string;
  name: string;
  description: string;
  trigger: WorkflowTrigger;
  rootId: string | null;
  steps: WorkflowStep[];
}

function html(...paragraphs: string[]): string {
  return `<p>Hi {{ first_name | there }},</p>\n${paragraphs.map((p) => `<p>${p}</p>`).join('\n')}`;
}

/** Builds a tree from nested descriptions: `then` follows "next", `yes`/`no`/`a`/`b` follow those outputs. */
type Node = Omit<WorkflowStep, 'id' | 'next' | 'name'> & { name?: string; then?: Node; paths?: Record<string, Node | undefined> };

function build(root: Node | null): Graph {
  const steps: WorkflowStep[] = [];
  const add = (node: Node): string => {
    const id = randomUUID();
    const step: WorkflowStep = { id, type: node.type, name: node.name ?? '', config: node.config, next: {} };
    steps.push(step);
    if (node.then) step.next.next = add(node.then);
    for (const [key, child] of Object.entries(node.paths ?? {})) step.next[key] = child ? add(child) : null;
    return id;
  };
  const rootId = root ? add(root) : null;
  // Outputs not given end the path there.
  for (const step of steps) {
    const outputs = step.type === 'branch' || (step.type === 'wait' && (step.config as { kind: string }).kind === 'activity') ? ['yes', 'no'] : step.type === 'end' ? [] : ['next'];
    for (const key of outputs) if (!(key in step.next)) step.next[key] = null;
  }
  return { rootId, steps };
}

const email = (subject: string, body: string, then?: Node): Node => ({ type: 'email', config: { subject, preheader: '', html: body, text: '' }, then });
const wait = (amount: number, unit: 'hours' | 'days', then?: Node): Node => ({ type: 'wait', config: { kind: 'duration', amount, unit }, then });
const tag = (name: string, then?: Node): Node => ({ type: 'tag', config: { action: 'add', tag: name }, then });

/** Activity waits point at an email step above them, so they are wired after the tree is built. */
function waitForClick(days: number, yes?: Node, no?: Node): Node {
  return { type: 'wait', config: { kind: 'activity', activity: 'click', stepId: '', maxDays: days }, paths: { yes, no } };
}

/** Points each activity wait at the nearest email step above it. */
function wireActivity(graph: Graph): Graph {
  const parent = new Map<string, string>();
  for (const s of graph.steps) for (const t of Object.values(s.next)) if (t) parent.set(t, s.id);
  for (const s of graph.steps) {
    const c = s.config as { kind?: string; stepId?: string };
    if (s.type !== 'wait' || c.kind !== 'activity') continue;
    let p = parent.get(s.id);
    while (p && graph.steps.find((x) => x.id === p)?.type !== 'email') p = parent.get(p);
    c.stepId = p ?? '';
  }
  return graph;
}

export function workflowTemplates(): WorkflowTemplate[] {
  const make = (key: string, name: string, description: string, trigger: WorkflowTrigger, root: Node | null): WorkflowTemplate => ({
    key,
    name,
    description,
    trigger,
    ...wireActivity(build(root)),
  });
  return [
    make('blank', 'Blank', 'Start from an empty workflow and add your own steps.', { type: 'list_join', includeImports: false }, null),
    make(
      'welcome',
      'Welcome series',
      'Three emails over a week for everyone who joins the list.',
      { type: 'list_join', includeImports: false },
      email(
        'Welcome to {{ list_name }}',
        html('Thanks for joining. Here is what to expect from us.'),
        wait(2, 'days', email('A few tips to get started', html('Here are three things most people find useful in their first week.'), wait(5, 'days', email('Something for you', html('As a thank-you for staying with us, here is something special.'))))),
      ),
    ),
    make(
      'reengage',
      'Re-engage inactive people',
      'Add people who stopped opening or clicking. Those who click get the tag engaged; the rest get the tag inactive, ready for a segment.',
      { type: 'manual' },
      email(
        'We miss you',
        html('It has been a while. Here is what you missed: <a href="https://example.com/news">the latest news</a>.'),
        waitForClick(
          7,
          tag('engaged'),
          email(
            'Do you still want to hear from us?',
            html('If you would like to keep getting our emails, <a href="https://example.com/stay">click here</a>. Otherwise you can unsubscribe below.'),
            waitForClick(7, tag('engaged'), tag('inactive')),
          ),
        ),
      ),
    ),
    make(
      'birthday',
      'Birthday',
      'An email on each person’s birthday, from a date in their "birthday" field (YYYY-MM-DD or MM-DD).',
      { type: 'date', dateField: 'birthday', offsetDays: 0, repeat: 'yearly', time: '09:00' },
      email('Happy birthday, {{ first_name | there }}!', html('Everyone here wishes you a very happy birthday.')),
    ),
    make(
      'onboarding',
      'Onboarding with a branch on click',
      'A getting-started email; people who click get the next step, the others get a helping hand first.',
      { type: 'list_join', includeImports: false },
      email(
        'Getting started',
        html('The first step takes two minutes: <a href="https://example.com/start">set up your account</a>.'),
        waitForClick(
          3,
          email('Your next step', html('Nice work. Next, <a href="https://example.com/next">try this</a>.')),
          email('Need a hand getting started?', html('Reply to this email and we will help you set up. Or <a href="https://example.com/start">start here</a>.')),
        ),
      ),
    ),
    make(
      'tag_followup',
      'Tag-based follow-up',
      'When someone gets the tag customer: a thank-you the next day, and a note a week later for those who also have the tag vip.',
      { type: 'tag_added', tag: 'customer' },
      wait(
        1,
        'days',
        email(
          'Thank you for your order',
          html('Thank you for becoming a customer. Here is how to get the most out of it.'),
          wait(7, 'days', {
            type: 'branch',
            config: { match: 'all', conditions: [{ field: 'tag', op: 'has', value: 'vip' }] },
            paths: { yes: email('A thank-you for our best customers', html('You are one of our best customers. Here is something just for you.')), no: undefined },
          }),
        ),
      ),
    ),
  ];
}

export function templateByKey(key: string | undefined): WorkflowTemplate {
  const all = workflowTemplates();
  return all.find((t) => t.key === key) ?? (all[0] as WorkflowTemplate);
}
