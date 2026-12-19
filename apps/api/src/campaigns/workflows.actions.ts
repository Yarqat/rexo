import { Injectable } from '@nestjs/common';
import type { CampaignWorkflow, CampaignWorkflowRun, Prisma } from '@prisma/client';
import { EventsService } from '../events/events.service';
import { merge, type MergeContext } from './lib/render';
import { eligibleWhere } from './lib/segments';
import { describeStep, type StepConfigs, type WorkflowStep } from './lib/workflow-graph';
import { cleanFields } from './lists.service';
import { addTags, fieldSignals, fieldsOf, recordSignals, removeTags, tagsOf } from './tags';

type Tx = Prisma.TransactionClient;
type Run = CampaignWorkflowRun;
type Workflow = CampaignWorkflow & { list: { id: string; name: string } };

/** Chains of "start another workflow" stop after this many. */
export const MAX_CHAIN = 5;

function contextOf(run: Pick<Run, 'context'>): Record<string, unknown> {
  return run.context && typeof run.context === 'object' && !Array.isArray(run.context) ? run.context : {};
}

/**
 * What action steps do to a person: tags, lists, fields, and queueing
 * webhooks and team notifications in the outbox. Every method runs inside
 * the engine's transaction for the step visit, so its changes and the move
 * to the next step are committed together, exactly once. Returns a few
 * words for the activity log.
 */
@Injectable()
export class WorkflowStepActions {
  constructor(private readonly events: EventsService) {}

  private async subscriber(tx: Tx, run: Run) {
    return run.subscriberId ? tx.campaignSubscriber.findUnique({ where: { id: run.subscriberId } }) : null;
  }

  /** Merge fields for text the step writes (field values, notifications). */
  private async mergeContext(tx: Tx, wf: Workflow, run: Run): Promise<MergeContext> {
    const s = await this.subscriber(tx, run);
    const fields: Record<string, unknown> = { ...fieldsOf(s?.fields) };
    const event = contextOf(run).event as { name?: string; properties?: Record<string, unknown> } | undefined;
    if (event) {
      fields['event.name'] = event.name ?? '';
      for (const [k, v] of Object.entries(event.properties ?? {})) fields[`event.${k}`] = v;
    }
    return { email: run.email, name: s?.name ?? '', fields, unsubscribeUrl: '', postalAddress: '', listName: wf.list.name };
  }

  /** Stops the person here because a step took them off this workflow's list. */
  private async stopHere(tx: Tx, run: Run, reason: string, detail: string, now: Date): Promise<void> {
    await tx.campaignWorkflowVisit.updateMany({ where: { runId: run.id, stepId: run.stepId ?? undefined, round: run.round, visit: run.visit }, data: { leftAt: now, outcome: 'exit', detail } });
    await tx.campaignWorkflowRun.update({ where: { id: run.id }, data: { status: 'stopped', stopReason: reason, dueAt: null, jumpTo: null, endedAt: now } });
  }

  async perform(tx: Tx, wf: Workflow, run: Run, step: WorkflowStep, now: Date): Promise<string> {
    switch (step.type) {
      case 'tag':
        return this.tag(tx, wf, run, step.config as StepConfigs['tag']);
      case 'list':
        return this.list(tx, wf, run, step.config as StepConfigs['list'], now);
      case 'field':
        return this.field(tx, wf, run, step.config as StepConfigs['field']);
      case 'webhook':
        return this.webhook(tx, wf, run, step, now);
      case 'notify':
        return this.notify(tx, wf, run, step, now);
      default:
        return '';
    }
  }

  private async tag(tx: Tx, wf: Workflow, run: Run, config: StepConfigs['tag']): Promise<string> {
    const s = await this.subscriber(tx, run);
    if (!s) return 'Skipped: the person is no longer on the list';
    if (config.action === 'add') {
      const added = await addTags(tx, [s], [config.tag], wf.id);
      return added > 0 ? `Tag ${config.tag} added` : `Already had the tag ${config.tag}`;
    }
    const removed = await removeTags(tx, s.organizationId, [s.id], [config.tag]);
    return removed > 0 ? `Tag ${config.tag} removed` : `Did not have the tag ${config.tag}`;
  }

  /**
   * Lists. Adding is only for people subscribed to this workflow's list
   * and not suppressed, never brings back someone who left the other list,
   * and records the consent as given through this workflow. Unsubscribing
   * is from that one list only; it does not suppress the address for the
   * whole organisation the way a person's own unsubscribe does.
   */
  private async list(tx: Tx, wf: Workflow, run: Run, config: StepConfigs['list'], now: Date): Promise<string> {
    const target = await tx.campaignList.findFirst({ where: { id: config.listId, organizationId: wf.organizationId } });
    if (!target) return 'Skipped: the list no longer exists';
    const existing = await tx.campaignSubscriber.findUnique({ where: { listId_email: { listId: target.id, email: run.email } } });
    if (config.action === 'add') {
      const s = await this.subscriber(tx, run);
      if (!s || s.listId !== wf.listId || s.status !== 'subscribed') return `Not added to "${target.name}": not subscribed to "${wf.list.name}"`;
      const suppressed = await tx.campaignSuppression.findUnique({ where: { organizationId_email: { organizationId: wf.organizationId, email: run.email } } });
      if (suppressed) return `Not added to "${target.name}": the address is suppressed`;
      if (existing) {
        return existing.status === 'subscribed' || existing.status === 'pending'
          ? `Already on "${target.name}"`
          : `Not added to "${target.name}": they left that list before (${existing.status})`;
      }
      const created = await tx.campaignSubscriber.create({
        data: {
          organizationId: wf.organizationId,
          listId: target.id,
          email: run.email,
          name: s.name,
          fields: fieldsOf(s.fields) as Prisma.InputJsonValue,
          status: 'subscribed',
          consentSource: 'workflow',
          consentAt: now,
          consentBy: `Workflow: ${wf.name}`.slice(0, 200),
          consentIp: null,
          consentNote: `Added by the workflow "${wf.name}" while subscribed to "${wf.list.name}" (${s.consentSource}, ${s.consentAt.toISOString().slice(0, 10)}).`.slice(0, 500),
        },
      });
      await this.events.emit('subscriber.subscribed', { listId: target.id, subscriberId: created.id, source: 'workflow', workflowId: wf.id }, { organizationId: wf.organizationId }, tx);
      return `Added to "${target.name}"`;
    }
    if (!existing) return `Was not on "${target.name}"`;
    if (config.action === 'remove') {
      await tx.campaignSubscriber.delete({ where: { id: existing.id } });
      if (target.id === wf.listId) await this.stopHere(tx, run, 'removed', `Removed from "${target.name}"`, now);
      return `Removed from "${target.name}"`;
    }
    if (existing.status !== 'subscribed' && existing.status !== 'pending') return `Already not subscribed to "${target.name}"`;
    await tx.campaignSubscriber.update({ where: { id: existing.id }, data: { status: 'unsubscribed', unsubscribedAt: now } });
    await this.events.emit('subscriber.unsubscribed', { listId: target.id, subscriberId: existing.id, by: 'workflow', workflowId: wf.id }, { organizationId: wf.organizationId }, tx);
    if (target.id === wf.listId) await this.stopHere(tx, run, 'unsubscribed', `Unsubscribed from "${target.name}"`, now);
    return `Unsubscribed from "${target.name}"`;
  }

  private async field(tx: Tx, wf: Workflow, run: Run, config: StepConfigs['field']): Promise<string> {
    const s = await this.subscriber(tx, run);
    if (!s) return 'Skipped: the person is no longer on the list';
    const value = merge(config.value, await this.mergeContext(tx, wf, run), 'text').slice(0, 500);
    const before = fieldsOf(s.fields);
    const after: Record<string, unknown> = { ...before };
    if (value === '') delete after[config.key];
    else after[config.key] = value;
    const clean = cleanFields(after);
    if (!clean.ok) return `Not changed: ${clean.message}`;
    await tx.campaignSubscriber.update({ where: { id: s.id }, data: { fields: clean.value } });
    await recordSignals(tx, fieldSignals(s, before, clean.value, wf.id));
    return value === '' ? `${config.key} cleared` : `${config.key} set to ${value.slice(0, 80)}`;
  }

  private async visitId(tx: Tx, run: Run, stepId: string): Promise<string> {
    const visit = await tx.campaignWorkflowVisit.findUniqueOrThrow({ where: { runId_stepId_round_visit: { runId: run.id, stepId, round: run.round, visit: run.visit } } });
    return visit.id;
  }

  private async webhook(tx: Tx, wf: Workflow, run: Run, step: WorkflowStep, now: Date): Promise<string> {
    const config = step.config as StepConfigs['webhook'];
    const s = await this.subscriber(tx, run);
    const tags = s ? ((await tagsOf(tx, [s.id])).get(s.id) ?? []) : [];
    const visitId = await this.visitId(tx, run, step.id);
    const event = contextOf(run).event ?? null;
    const payload = {
      id: visitId,
      type: 'workflow.webhook',
      createdAt: now.toISOString(),
      workflow: { id: wf.id, name: wf.name },
      step: { id: step.id, name: describeStep(step) },
      person: { email: run.email, name: s?.name ?? '', subscriberId: s?.id ?? null, listId: s?.listId ?? wf.listId, fields: fieldsOf(s?.fields), tags },
      event,
    };
    await tx.campaignWorkflowAction.create({
      data: {
        workflowId: wf.id,
        stepId: step.id,
        runId: run.id,
        visitId,
        organizationId: wf.organizationId,
        kind: 'webhook',
        target: config.url,
        allowInternal: config.allowInternal,
        payload: payload as unknown as Prisma.InputJsonValue,
        nextAttemptAt: now,
      },
    });
    return 'Webhook queued';
  }

  private async notify(tx: Tx, wf: Workflow, run: Run, step: WorkflowStep, now: Date): Promise<string> {
    const config = step.config as StepConfigs['notify'];
    const domain = config.to.split('@').pop() ?? '';
    const own = await tx.domain.findFirst({ where: { organizationId: wf.organizationId, name: domain }, select: { id: true } });
    if (!own) return `Not sent: ${domain} is not one of the organisation's domains`;
    const ctx = await this.mergeContext(tx, wf, run);
    const subject = merge(config.subject, ctx, 'header').slice(0, 200);
    const intro = `${run.email} reached "${describeStep(step)}" in the workflow "${wf.name}".`;
    const text = `${merge(config.message, ctx, 'text')}\n\n--\n${intro}\n`;
    await tx.campaignWorkflowAction.create({
      data: {
        workflowId: wf.id,
        stepId: step.id,
        runId: run.id,
        visitId: await this.visitId(tx, run, step.id),
        organizationId: wf.organizationId,
        kind: 'notify',
        target: config.to,
        payload: { subject, text },
        nextAttemptAt: now,
      },
    });
    return `Notification to ${config.to} queued`;
  }

  /**
   * Starts this person in another workflow of the organisation (on or
   * paused), as a subscriber of that workflow's list. Someone who already
   * left it starts again. Chains stop after MAX_CHAIN workflows.
   */
  async startOther(tx: Tx, wf: Workflow, run: Run, targetId: string, now: Date): Promise<string> {
    const target = await tx.campaignWorkflow.findFirst({ where: { id: targetId, organizationId: wf.organizationId }, include: { list: true } });
    if (!target || target.id === wf.id) return 'Skipped: the other workflow no longer exists';
    if (target.status === 'draft') return `Skipped: "${target.name}" is off`;
    const context = contextOf(run);
    const hops = (typeof context.hops === 'number' ? context.hops : 0) + 1;
    if (hops > MAX_CHAIN) return `Skipped: more than ${MAX_CHAIN} workflows started each other in a row`;
    const rows = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT s.id FROM campaign_subscribers s WHERE s.email = ${run.email} AND ${eligibleWhere(target.listId, false, undefined, now)} LIMIT 1`;
    const sid = rows[0]?.id;
    if (!sid) return `Skipped: not subscribed to "${target.list.name}", the list of "${target.name}"`;
    const ctx = JSON.stringify({ ...(context.event ? { event: context.event } : {}), hops });
    const changed = await tx.$executeRaw`
      INSERT INTO campaign_workflow_runs (workflow_id, organization_id, subscriber_id, email, arrived_at, due_at, enrolled_at, context)
      VALUES (${target.id}::uuid, ${wf.organizationId}::uuid, ${sid}::uuid, ${run.email}, ${now}, ${now}, ${now}, ${ctx}::jsonb)
      ON CONFLICT (workflow_id, email) DO UPDATE
      SET status = 'active', round = campaign_workflow_runs.round + 1, step_id = NULL, visit = 1, arrived_at = ${now}, due_at = ${now},
          jump_to = NULL, jump_reason = '', subscriber_id = ${sid}::uuid, stop_reason = '', ended_at = NULL, enrolled_at = ${now}, context = ${ctx}::jsonb
      WHERE campaign_workflow_runs.status IN ('finished', 'stopped')`;
    return changed > 0 ? `Started "${target.name}"` : `Already in "${target.name}"`;
  }
}
